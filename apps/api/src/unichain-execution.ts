import type { TidepoolProfile } from '@hermit/base-stocks';
import {
  type Address,
  createPublicClient,
  http,
  isAddressEqual,
  parseAbi,
  parseAbiItem,
  parseEventLogs,
  parseTransaction,
  TransactionReceiptNotFoundError,
  toHex,
} from 'viem';
import type { UnichainExecution } from './checkout.js';
import type { Store } from './store.js';
import { createTidepoolSweep, sweepLease } from './tidepool-sweep.js';
import { baseNetwork, type createPaymentWallets } from './x402-facilitator.js';

const opened = parseAbiItem(
  'event AutoSweepOpened(bytes32 indexed matchId, bytes32 indexed merchantId, uint256 indexed sourceChainId, address sourceVault, uint256 grossDebit, uint256 netCredit, uint256 totalBps)',
);
const finalized = parseAbiItem(
  'event MatchFinalized(bytes32 indexed matchId, uint8 decision)',
);
const leg = parseAbiItem(
  'event LegObserved(bytes32 indexed matchId, uint256 indexed chainId, uint8 state, uint256 blockNumber, uint256 logIndex)',
);
const evidence = parseAbiItem(
  'event Evidence(bytes32 deploymentId, address token, address vault, bytes32 subject, uint8 kind, bytes data)',
);
const transfer = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);
const callback = parseAbiItem(
  'event CallbackRequested(uint256 indexed chainId, address indexed recipient, uint256 indexed triggerTopic0, uint256 sourceTxHash)',
);
const triggered = parseAbiItem(
  'event RebalanceTriggered(uint64 indexed epoch, address indexed rvmSender)',
);
const executed = parseAbiItem(
  'event RebalanceExecuted(uint64 indexed epoch, uint256 totalPortfolioUsdc, uint256 swapsCount)',
);
const treasuryAbi = parseAbi([
  'function executor() view returns (address)',
  'function paused() view returns (bool)',
  'function operatingFloor() view returns (uint256)',
  'function minCashReserveBps() view returns (uint16)',
  'function investThreshold() view returns (uint256)',
  'function lastRebalanceAt() view returns (uint64)',
  'function minCooldown() view returns (uint64)',
  'function getPortfolioSnapshot() view returns (uint256, uint256, address[], uint256[], uint256[], uint256[])',
]);
const automatorAbi = parseAbi([
  'function lastCallbackAt() view returns (uint64)',
  'function reconcileCooldown() view returns (uint64)',
  'function subscriptionsActive() view returns (bool)',
]);

function* pages(first: bigint, last: bigint, size: bigint) {
  for (let fromBlock = first; fromBlock <= last; fromBlock += size) {
    const end = fromBlock + size - 1n;
    yield {
      fromBlock,
      toBlock: end < last ? end : last,
      strict: true,
    } as const;
  }
}

export function createUnichainExecution(input: {
  store: Store;
  profile: TidepoolProfile;
  treasury: Address;
  vault: Address;
  base: ReturnType<typeof createPaymentWallets>['basePublic'];
  rpc: string;
  key?: `0x${string}`;
  automator?: Address;
}): UnichainExecution {
  const { store, profile, treasury, vault, base, rpc, key, automator } = input;
  const { coordinator } = profile.reactiveLasna;
  const rail = profile.baseSepolia;
  const lasna = createPublicClient({
    transport: http(rpc, { timeout: 6_000 }),
  });
  const sweep = key
    ? createTidepoolSweep({ store, profile, vault, key, rpc })
    : undefined;

  async function openedMatch(id: string) {
    for (const attempt of [0, 1]) {
      const signed = await store.signedTransaction(
        `${sweepLease(profile)}:${id}:${attempt}`,
      );
      if (!signed) continue;
      const { to } = parseTransaction(signed.serialized);
      if (!to) continue;
      const receipt = await lasna
        .getTransactionReceipt({ hash: signed.hash })
        .catch((error) => {
          if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
          return undefined;
        });
      if (receipt?.status !== 'success') continue;
      const match = parseEventLogs({
        abi: [opened],
        logs: receipt.logs.filter((log) => isAddressEqual(log.address, to)),
      }).find(
        ({ args }) =>
          args.sourceChainId === BigInt(profile.unichainSepolia.chainId) &&
          isAddressEqual(args.sourceVault, vault),
      );
      if (match) return { match, receipt };
    }
    return undefined;
  }

  async function payoutTransfer(
    block: bigint,
    matchId: `0x${string}`,
    net: bigint,
  ) {
    const candidates = await base.getLogs({
      address: rail.pooledRouter,
      event: evidence,
      fromBlock: block,
      toBlock: block,
      strict: true,
    });
    for (const candidate of candidates) {
      const { args } = candidate;
      if (
        args.subject !== matchId ||
        args.kind !== 1 ||
        args.deploymentId !== profile.deploymentId ||
        !isAddressEqual(args.token, rail.usdc) ||
        !isAddressEqual(args.vault, rail.poolVault)
      )
        continue;
      const receipt = await base.getTransactionReceipt({
        hash: candidate.transactionHash,
      });
      if (receipt.status !== 'success') continue;
      const paid = parseEventLogs({
        abi: [transfer],
        logs: receipt.logs.filter((log) =>
          isAddressEqual(log.address, rail.usdc),
        ),
      }).find(
        ({ args }) =>
          isAddressEqual(args.from, rail.poolVault) &&
          isAddressEqual(args.to, treasury) &&
          args.value === net,
      );
      if (paid) return { receipt, paid };
    }
    return undefined;
  }

  return {
    vault,
    async payout(payment) {
      let opened = await openedMatch(payment.id);
      if (!opened && sweep) {
        await sweep(payment);
        opened = await openedMatch(payment.id);
      }
      if (!opened) return undefined;
      const { match, receipt: drain } = opened;
      const matchId = match.args.matchId;
      const [done] = await lasna.getLogs({
        address: coordinator,
        event: finalized,
        args: { matchId },
        fromBlock: drain.blockNumber,
        strict: true,
      });
      if (done?.args.decision !== 1) return undefined;
      const observed = await lasna.getLogs({
        address: coordinator,
        event: leg,
        args: { matchId, chainId: BigInt(rail.chainId) },
        fromBlock: drain.blockNumber,
        toBlock: done.blockNumber,
        strict: true,
      });
      for (const event of observed.filter(({ args }) => args.state === 5)) {
        const found = await payoutTransfer(
          event.args.blockNumber,
          matchId,
          match.args.netCredit,
        );
        if (!found) continue;
        return {
          matchId,
          drainTx: drain.transactionHash,
          finalizationTx: done.transactionHash,
          finalizationBlock: done.blockNumber.toString(),
          receipt: {
            network: baseNetwork,
            kind: 'tidepoolSweep',
            hash: found.receipt.transactionHash,
            block: found.receipt.blockNumber.toString(),
            logIndex: found.paid.logIndex,
            treasury,
            netFundingUsdc: found.paid.args.value.toString(),
          },
        };
      }
      return undefined;
    },
    async ready() {
      if (!automator) return false;
      const target = { address: treasury, abi: treasuryAbi } as const;
      const watcher = { address: automator, abi: automatorAbi } as const;
      const [
        baseHead,
        lasnaHead,
        balance,
        floor,
        reserve,
        threshold,
        paused,
        last,
        cooldown,
        lastCallback,
        callbackCooldown,
        active,
      ] = await Promise.all([
        base.getBlock(),
        lasna.getBlock(),
        base.readContract({ ...target, functionName: 'getPortfolioSnapshot' }),
        base.readContract({ ...target, functionName: 'operatingFloor' }),
        base.readContract({ ...target, functionName: 'minCashReserveBps' }),
        base.readContract({ ...target, functionName: 'investThreshold' }),
        base.readContract({ ...target, functionName: 'paused' }),
        base.readContract({ ...target, functionName: 'lastRebalanceAt' }),
        base.readContract({ ...target, functionName: 'minCooldown' }),
        lasna.readContract({ ...watcher, functionName: 'lastCallbackAt' }),
        lasna.readContract({ ...watcher, functionName: 'reconcileCooldown' }),
        lasna.readContract({ ...watcher, functionName: 'subscriptionsActive' }),
      ]);
      const requiredReserve = (balance[1] * BigInt(reserve)) / 10_000n;
      return (
        active &&
        !paused &&
        baseHead.timestamp >= last + cooldown &&
        lasnaHead.timestamp >= lastCallback + callbackCooldown &&
        balance[0] >=
          (requiredReserve > floor ? requiredReserve : floor) + threshold
      );
    },
    async rebalance({ commitment, payout }) {
      if (!automator || !payout || !commitment?.block || !commitment.epoch)
        return undefined;
      const commitBlock = BigInt(commitment.block);
      const epoch = BigInt(commitment.epoch);
      const [executor, baseEnd, lasnaEnd] = await Promise.all([
        base.readContract({
          address: treasury,
          abi: treasuryAbi,
          functionName: 'executor',
          blockNumber: commitBlock,
        }),
        base.getBlockNumber({ cacheTime: 0 }),
        lasna.getBlockNumber({ cacheTime: 0 }),
      ]);
      for (const range of pages(commitBlock, baseEnd, 200n)) {
        const logs = await base.getLogs({
          ...range,
          address: treasury,
          event: executed,
          args: { epoch },
        });
        for (const log of logs.filter(({ args }) => args.swapsCount > 0n)) {
          const receipt = await base.getTransactionReceipt({
            hash: log.transactionHash,
          });
          const byReactive = parseEventLogs({
            abi: [triggered],
            logs: receipt.logs.filter((entry) =>
              isAddressEqual(entry.address, executor),
            ),
          }).some(
            ({ args }) =>
              args.epoch === epoch && isAddressEqual(args.rvmSender, automator),
          );
          if (!byReactive || receipt.status !== 'success') continue;
          for (const lasnaRange of pages(
            BigInt(payout.finalizationBlock),
            lasnaEnd,
            1_000n,
          )) {
            const requests = await lasna.getLogs({
              ...lasnaRange,
              address: automator,
              event: callback,
              args: { recipient: executor, chainId: BigInt(rail.chainId) },
            });
            const request = requests.find(
              ({ args }) =>
                toHex(args.sourceTxHash, { size: 32 }) === commitment.hash,
            );
            if (!request) continue;
            return {
              callback: {
                network: `eip155:${profile.reactiveLasna.chainId}`,
                kind: 'reactiveCallback',
                hash: request.transactionHash,
                block: request.blockNumber.toString(),
                logIndex: request.logIndex,
                sourceTxHash: commitment.hash,
              },
              rebalance: {
                network: baseNetwork,
                kind: 'rebalance',
                hash: log.transactionHash,
                block: log.blockNumber.toString(),
                logIndex: log.logIndex,
                epoch: commitment.epoch,
                swapsCount: log.args.swapsCount.toString(),
              },
            };
          }
        }
      }
      return undefined;
    },
  };
}
