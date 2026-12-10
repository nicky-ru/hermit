import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TidepoolProfile } from '@hermit/base-stocks';
import {
  type Address,
  createPublicClient,
  defineChain,
  encodeFunctionData,
  type Hex,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseEventLogs,
  parseTransaction,
  type TransactionReceipt,
  TransactionReceiptNotFoundError,
  type Transport,
  zeroAddress,
  zeroHash,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { PaymentRecord, Store } from './store.js';
import { unichainNetwork } from './x402-facilitator.js';

const coordinatorAbi = parseAbi([
  'function automator() view returns (address)',
  'function activeMatch(bytes32 poolId) view returns (bytes32)',
  'function paused(bytes32 poolId) view returns (bool)',
  'function observation(uint256 chainId, address vault) view returns (bool ready, uint256 cash, uint256 reportedFree, uint256 generation, uint256 blockNumber, uint256 logIndex)',
]);
const automatorAbi = parseAbi([
  'function coordinator() view returns (address)',
  'function poolId() view returns (bytes32)',
  'function shareRegister() view returns (address)',
  'function queueHead() view returns (uint256)',
  'function queueTail() view returns (uint256)',
  'function drainQueue()',
  'event AutoSweepOpened(bytes32 indexed matchId, bytes32 indexed merchantId, uint256 indexed sourceChainId, address sourceVault, uint256 grossDebit, uint256 netCredit, uint256 totalBps)',
]);
const registerAbi = parseAbi(['function gated() view returns (bool)']);
const finalized = parseAbiItem(
  'event MatchFinalized(bytes32 indexed matchId, uint8 decision)',
);
const snapshot = parseAbiItem(
  'event VaultSnapshot(uint256 indexed chainId, address indexed vault, uint256 cash, uint256 free, uint256 generation, uint256 blockNumber, uint256 logIndex)',
);
const drainData = encodeFunctionData({
  abi: automatorAbi,
  functionName: 'drainQueue',
});
const gas = 2_000_000n;
const maxPriorityFeePerGas = 1n;

export function sweepLease(profile: TidepoolProfile) {
  const { chainId, coordinator } = profile.reactiveLasna;
  return `tidepool-drain:${chainId}:${coordinator.toLowerCase()}:${profile.poolId}`;
}

export function createTidepoolSweep({
  store,
  profile,
  vault,
  key,
  rpc,
  transport = http(rpc, { timeout: 4_000, retryCount: 0 }),
  timeoutMs = 60_000,
  pollMs = 2_000,
}: {
  store: Store;
  profile: TidepoolProfile;
  vault: Address;
  key: Hex;
  rpc: string;
  transport?: Transport;
  timeoutMs?: number;
  pollMs?: number;
}) {
  const { chainId, coordinator } = profile.reactiveLasna;
  const { poolId } = profile;
  const pools = [profile.baseSepolia, profile.unichainSepolia];
  const chain = defineChain({
    id: chainId,
    name: 'Reactive Lasna',
    nativeCurrency: { name: 'Lasna REACT', symbol: 'lREACT', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
  const client = createPublicClient({ chain, transport });
  const account = privateKeyToAccount(key);
  const signer = account.address.toLowerCase();
  const lease = sweepLease(profile);
  const leaseSeconds = Math.ceil(timeoutMs / 1_000) + 30;
  const currentAutomator = () =>
    client.readContract({
      address: coordinator,
      abi: coordinatorAbi,
      functionName: 'automator',
    });

  async function readyAutomator(blockNumber: bigint) {
    const coord = { address: coordinator, abi: coordinatorAbi, blockNumber };
    const [address, active, paused] = await Promise.all([
      client.readContract({ ...coord, functionName: 'automator' }),
      client.readContract({
        ...coord,
        functionName: 'activeMatch',
        args: [poolId],
      }),
      client.readContract({ ...coord, functionName: 'paused', args: [poolId] }),
    ]);
    if (active !== zeroHash || paused || isAddressEqual(address, zeroAddress))
      return undefined;

    const target = { address, abi: automatorAbi, blockNumber };
    const [head, tail, linkedCoordinator, linkedPool, register] =
      await Promise.all([
        client.readContract({ ...target, functionName: 'queueHead' }),
        client.readContract({ ...target, functionName: 'queueTail' }),
        client.readContract({ ...target, functionName: 'coordinator' }),
        client.readContract({ ...target, functionName: 'poolId' }),
        client.readContract({ ...target, functionName: 'shareRegister' }),
      ]);
    if (
      !isAddressEqual(linkedCoordinator, coordinator) ||
      linkedPool !== poolId
    )
      throw new Error('Tidepool automator does not match the configured pool');
    if (head >= tail) return undefined;
    const gated = await client.readContract({
      address: register,
      abi: registerAbi,
      blockNumber,
      functionName: 'gated',
    });
    return gated ? undefined : address;
  }

  async function send(
    to: Address,
    operation: string,
    ownsLease: () => Promise<void>,
  ) {
    const [nonce, pending, lastNonce] = await Promise.all([
      client.getTransactionCount({
        address: account.address,
        blockTag: 'latest',
      }),
      client.getTransactionCount({
        address: account.address,
        blockTag: 'pending',
      }),
      store.lastNonce(chainId, signer),
    ]);
    if (pending !== nonce || lastNonce >= nonce) return undefined;
    const [fees, balance] = await Promise.all([
      client.estimateFeesPerGas({ type: 'eip1559' }),
      client.getBalance({ address: account.address }),
    ]);
    const { maxFeePerGas } = fees;
    if (balance < gas * maxFeePerGas)
      throw new Error('Insufficient Lasna sweep gas balance');
    await client.call({ account: account.address, to, data: drainData, gas });
    if (!isAddressEqual(await currentAutomator(), to)) return undefined;
    const serialized = await account.signTransaction({
      to,
      data: drainData,
      gas,
      nonce,
      chainId,
      maxFeePerGas,
      maxPriorityFeePerGas,
      type: 'eip1559',
    });
    const hash = keccak256(serialized);
    await ownsLease();
    await store.saveSignedTransaction(operation, chainId, signer, {
      hash,
      nonce,
      serialized,
    });
    if ((await store.signedTransaction(operation))?.hash !== hash)
      return undefined;
    await ownsLease();
    await client.sendRawTransaction({ serializedTransaction: serialized });
    return hash;
  }

  async function receiptFor(hash: Hex) {
    try {
      return await client.getTransactionReceipt({ hash });
    } catch (error) {
      if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
      return undefined;
    }
  }

  async function waitForReceipt(hash: Hex, signal: AbortSignal) {
    for (;;) {
      signal.throwIfAborted();
      const receipt = await receiptFor(hash);
      if (receipt) {
        await store.confirmTransaction(hash);
        return receipt;
      }
      await delay(pollMs, undefined, { signal });
    }
  }

  async function recoverPending(
    signal: AbortSignal,
    ownsLease: () => Promise<void>,
  ) {
    for (const signed of await store.pendingTransactions(chainId, signer)) {
      const { to } = parseTransaction(signed.serialized);
      if (!to) throw new Error('Missing automator address for pending drain');
      let receipt = await receiptFor(signed.hash);
      if (receipt) {
        await store.confirmTransaction(signed.hash);
      } else {
        const visible = await client
          .getTransaction({ hash: signed.hash })
          .catch(() => undefined);
        if (!visible) {
          if (!isAddressEqual(await currentAutomator(), to))
            throw new Error('Pending drain targets a retired automator');
          await ownsLease();
          await client.sendRawTransaction({
            serializedTransaction: signed.serialized,
          });
        }
        receipt = await waitForReceipt(signed.hash, signal);
      }
      logReceipt(receipt, to);
    }
  }

  function logReceipt(receipt: TransactionReceipt, address: Address) {
    const opened = parseEventLogs({
      abi: automatorAbi,
      eventName: 'AutoSweepOpened',
      logs: receipt.logs.filter((log) => isAddressEqual(log.address, address)),
    })[0];
    const closed = parseEventLogs({
      abi: [finalized],
      logs: receipt.logs.filter((log) =>
        isAddressEqual(log.address, coordinator),
      ),
    })[0];
    const status =
      receipt.status === 'reverted'
        ? 'reverted'
        : closed
          ? 'match-finalized'
          : opened
            ? 'sweep-opened'
            : 'no-match-event';
    console.info('Tidepool checkout drain receipt', {
      hash: receipt.transactionHash,
      status,
      matchId: closed?.args.matchId ?? opened?.args.matchId,
      decision: closed?.args.decision,
    });
    return { status, matchId: opened?.args.matchId };
  }

  async function watchFinalization(
    matchId: Hex,
    fromBlock: bigint,
    signal: AbortSignal,
  ) {
    for (;;) {
      signal.throwIfAborted();
      const [event] = await client.getLogs({
        address: coordinator,
        event: finalized,
        args: { matchId },
        fromBlock,
        strict: true,
      });
      if (event) {
        console.info('Tidepool checkout match finalized', {
          hash: event.transactionHash,
          matchId,
          decision: event.args.decision,
        });
        return;
      }
      await delay(pollMs, undefined, { signal });
    }
  }

  async function snapshotsRefreshed(
    receipt: TransactionReceipt,
    block: bigint,
  ) {
    if (block < receipt.blockNumber) return false;
    const events = await client.getLogs({
      address: coordinator,
      event: snapshot,
      args: { vault: [vault, ...pools.map((pool) => pool.poolVault)] },
      fromBlock: receipt.blockNumber,
      toBlock: block,
      strict: true,
    });
    if (
      !events.some(
        (event) =>
          event.blockNumber > receipt.blockNumber ||
          event.transactionIndex > receipt.transactionIndex,
      )
    )
      return false;
    const observations = await Promise.all(
      pools.map((pool) =>
        client.readContract({
          address: coordinator,
          abi: coordinatorAbi,
          functionName: 'observation',
          args: [BigInt(pool.chainId), pool.poolVault],
          blockNumber: block,
        }),
      ),
    );
    return observations.every(([ready]) => ready);
  }

  async function drain(
    paymentId: string,
    signal: AbortSignal,
    ownsLease: () => Promise<void>,
  ) {
    if ((await client.getChainId()) !== chainId)
      throw new Error('Expected a Lasna RPC');
    await recoverPending(signal, ownsLease);
    let snapshotAfter: TransactionReceipt | undefined;
    for (let attempt = 0; attempt < 2; ) {
      signal.throwIfAborted();
      const operation = `${lease}:${paymentId}:${attempt}`;
      const saved = await store.signedTransaction(operation);
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const target = saved
        ? parseTransaction(saved.serialized).to
        : await readyAutomator(block);
      if (
        target &&
        (saved ||
          !snapshotAfter ||
          (await snapshotsRefreshed(snapshotAfter, block)))
      ) {
        const hash = saved?.hash ?? (await send(target, operation, ownsLease));
        if (!hash) return;
        const receipt = await waitForReceipt(hash, signal);
        const result = logReceipt(receipt, target);
        if (result.status === 'sweep-opened' && result.matchId) {
          await watchFinalization(result.matchId, receipt.blockNumber, signal);
          return;
        }
        if (result.status !== 'no-match-event') return;
        // A successful drain can request snapshots without opening a match.
        snapshotAfter = receipt;
        attempt++;
      }
      if (attempt < 2) await delay(pollMs, undefined, { signal });
    }
  }

  return async (payment: PaymentRecord) => {
    if (
      !payment.settlement.success ||
      payment.settlement.network !== unichainNetwork ||
      payment.toAddress.toLowerCase() !== vault.toLowerCase()
    )
      return;
    const owner = randomUUID();
    const signal = AbortSignal.timeout(timeoutMs);
    async function ownsLease() {
      signal.throwIfAborted();
      if (!(await store.renew(lease, owner, leaseSeconds)))
        throw new Error('Tidepool sweep lease expired');
      signal.throwIfAborted();
    }
    try {
      if (!(await store.claim(lease, owner, leaseSeconds))) return;
      try {
        await drain(payment.id, signal, ownsLease);
      } finally {
        await store.release(lease, owner);
      }
    } catch {
      console.warn('Tidepool checkout follow-up ended', {
        paymentId: payment.id,
        status: signal.aborted ? 'timed-out' : 'failed',
      });
    }
  };
}
