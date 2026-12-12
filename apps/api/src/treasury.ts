import { GRADE_HOURS } from '@hermit/agent-core';
import {
  builderCodeSuffix,
  type StockSnapshot,
  type TidepoolProfile,
} from '@hermit/base-stocks';
import {
  type Address,
  concatHex,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  type Hex,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseEventLogs,
  parseUnits,
  stringToHex,
  toHex,
  zeroHash,
} from 'viem';
import type { PaymentRecord, Store, TxRecord } from './store.js';
import type { transactionJournal } from './transactions.js';
import {
  baseReceiptUrl,
  committed,
  type Fill,
  gradeTreasuryWindows,
  markedNav,
  purchased,
  rebalanced,
  sold,
  type TreasuryMark,
  type TreasuryValuation,
  valuationIntervalMs,
  verifyCommitment,
  verifyRebalance,
} from './treasury-outcome.js';
import { baseNetwork, type createPaymentWallets } from './x402-facilitator.js';

const treasuryAbi = parseAbi([
  'struct Target { address[] assets; uint16[] weightsBps; uint256[] referencePrices; bytes32 thesisHash; bytes32 dataSnapshotHash; uint64 mainnetBlockNumber; bool isMarketOpen; uint64 expiresAt; uint64 epoch; }',
  'function getTargetPortfolio() view returns (Target)',
  'function commitWeights(Target target)',
  'function canRebalance() view returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch)',
  'function operatingFloor() view returns (uint256)',
  'function investThreshold() view returns (uint256)',
  'function minCashReserveBps() view returns (uint16)',
  'function getPortfolioSnapshot() view returns (uint256 usdcBalance, uint256 totalPortfolioUsdc, address[] assets, uint256[] balances, uint256[] valuesUsdc, uint256[] multipliers)',
]);
const venueAbi = parseAbi([
  'function syncPrices(address[] assets, uint256[] prices6Dec, uint256[] multipliers18Dec, uint64 mainnetBlock)',
]);
const transferred = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);
const callback = parseAbiItem(
  'event CallbackRequested(uint256 indexed chainId, address indexed recipient, uint256 indexed triggerTopic0, uint256 sourceTxHash)',
);

export function realizedPnl(trades: Awaited<ReturnType<Store['trades']>>) {
  const assets = new Map<string, { balance: bigint; basis: bigint }>();
  let realized = 0n;
  for (const trade of trades) {
    const position = assets.get(trade.asset) ?? { balance: 0n, basis: 0n };
    const rawTokens = BigInt(trade.rawTokens);
    const rawUsdc = BigInt(trade.rawUsdc);
    if (trade.side === 'buy') {
      position.balance += rawTokens;
      position.basis += rawUsdc;
      assets.set(trade.asset, position);
      continue;
    }
    if (rawTokens <= 0n || rawTokens > position.balance) return null;
    const reduction = (position.basis * rawTokens) / position.balance;
    realized += rawUsdc - reduction;
    position.balance -= rawTokens;
    position.basis -= reduction;
  }
  return realized;
}

export async function indexReactiveHistory(input: {
  rpc: string;
  automator: Address;
  store: Store;
}) {
  const { rpc, automator, store } = input;
  const client = createPublicClient({
    transport: http(rpc, { timeout: 8000 }),
  });
  const safeHeight = await client.getBlockNumber();
  const toBlock = safeHeight > 3n ? safeHeight - 3n : safeHeight;
  const name = `lasna:${automator.toLowerCase()}`;
  const cursor = await store.cursor(name);
  const fromBlock = cursor ?? (toBlock > 199n ? toBlock - 199n : 0n);
  if (fromBlock > toBlock) return;
  const end = fromBlock + 199n < toBlock ? fromBlock + 199n : toBlock;
  const logs = await client.getLogs({
    address: automator,
    event: callback,
    fromBlock,
    toBlock: end,
    strict: true,
  });
  await store.saveHistory(
    name,
    end + 1n,
    logs.map((log) => ({
      network: 'eip155:5318007',
      kind: 'reactiveCallback',
      hash: log.transactionHash,
      block: log.blockNumber.toString(),
      logIndex: log.logIndex,
      sourceTxHash: toHex(log.args.sourceTxHash, { size: 32 }),
    })),
  );
}

export const hashJson = (data: unknown) =>
  keccak256(stringToHex(JSON.stringify(data)));

export function createTreasury(input: {
  wallets: ReturnType<typeof createPaymentWallets>;
  treasury: Address;
  venue: Address;
  tidepool: TidepoolProfile;
  builderCode: string;
  store: Pick<
    Store,
    | 'cursor'
    | 'saveHistory'
    | 'fundingUsdc'
    | 'trades'
    | 'epochRebalances'
    | 'treasuryEvents'
    | 'saveTreasuryValuation'
    | 'treasuryValuations'
  >;
  proofStartBlock?: bigint;
  transactions?: ReturnType<typeof transactionJournal>;
}) {
  const {
    wallets: { base: wallet, basePublic: client },
    treasury,
    venue,
    tidepool,
    store,
  } = input;
  const dataSuffix = builderCodeSuffix(input.builderCode);
  const journal = input.transactions;
  const usdc = tidepool.baseSepolia.usdc;
  const targetContract = { address: treasury, abi: treasuryAbi } as const;
  const cursorName = `base:${treasury.toLowerCase()}:${input.proofStartBlock ?? 'recent'}`;
  const historyStartKey = `${cursorName}:start`;
  const isVenue = (address: Address) =>
    address.toLowerCase() === venue.toLowerCase();
  const tidepoolSenders = [
    tidepool.baseSepolia.poolVault,
    tidepool.baseSepolia.pooledRouter,
  ].map((value) => value.toLowerCase());

  async function requireSuccess(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 35_000,
    });
    if (receipt.status !== 'success')
      throw new Error('Treasury transaction reverted');
    return receipt;
  }

  async function getCurrentTarget() {
    const target = await client.readContract({
      ...targetContract,
      functionName: 'getTargetPortfolio',
    });
    const tickers = await client.multicall({
      allowFailure: false,
      contracts: target.assets.map((address) => ({
        address,
        abi: erc20Abi,
        functionName: 'symbol' as const,
      })),
    });
    return { target, tickers };
  }

  function commitment(log: {
    transactionHash: Hex;
    blockNumber: bigint;
    logIndex: number;
    args: { epoch: bigint; thesisHash: Hex };
  }): TxRecord {
    return {
      network: baseNetwork,
      kind: 'weightsCommitted',
      treasury,
      thesisHash: log.args.thesisHash,
      hash: log.transactionHash,
      block: log.blockNumber.toString(),
      epoch: log.args.epoch.toString(),
      logIndex: log.logIndex,
    };
  }

  async function scanHistory(fromBlock: bigint, toBlock: bigint) {
    const [inbound, outbound, rebalances, buys, sales, commits] =
      await Promise.all([
        client.getLogs({
          address: usdc,
          event: transferred,
          args: { to: treasury },
          fromBlock,
          toBlock,
          strict: true,
        }),
        client.getLogs({
          address: usdc,
          event: transferred,
          args: { from: treasury },
          fromBlock,
          toBlock,
          strict: true,
        }),
        client.getLogs({
          address: treasury,
          event: rebalanced,
          fromBlock,
          toBlock,
          strict: true,
        }),
        client.getLogs({
          address: venue,
          event: purchased,
          args: { buyer: treasury, recipient: treasury },
          fromBlock,
          toBlock,
          strict: true,
        }),
        client.getLogs({
          address: venue,
          event: sold,
          args: { seller: treasury, recipient: treasury },
          fromBlock,
          toBlock,
          strict: true,
        }),
        client.getLogs({
          address: treasury,
          event: committed,
          fromBlock,
          toBlock,
          strict: true,
        }),
      ]);
    const txs: TxRecord[] = rebalances.map((log) => ({
      network: baseNetwork,
      kind: 'rebalance',
      treasury,
      hash: log.transactionHash,
      epoch: log.args.epoch.toString(),
      swapsCount: log.args.swapsCount.toString(),
      block: log.blockNumber.toString(),
      logIndex: log.logIndex,
    }));
    txs.push(...commits.map(commitment));
    for (const log of [...buys, ...sales]) {
      const args = log.args;
      const buy = 'tokenOut' in args;
      txs.push({
        network: baseNetwork,
        kind: 'trade',
        treasury,
        hash: log.transactionHash,
        block: log.blockNumber.toString(),
        logIndex: log.logIndex,
        trade: {
          asset: args.asset,
          side: buy ? 'buy' : 'sell',
          rawTokens: (buy ? args.tokenOut : args.tokenIn).toString(),
          rawUsdc: (buy ? args.usdcIn : args.usdcOut).toString(),
        },
      });
    }
    for (const log of inbound) {
      if (isVenue(log.args.from) || getAddress(log.args.from) === treasury)
        continue;
      txs.push({
        network: baseNetwork,
        kind: tidepoolSenders.includes(log.args.from.toLowerCase())
          ? 'tidepoolSweep'
          : 'funding',
        hash: log.transactionHash,
        logIndex: log.logIndex,
        block: log.blockNumber.toString(),
        treasury,
        netFundingUsdc: log.args.value.toString(),
      });
    }
    for (const log of outbound) {
      if (isVenue(log.args.to) || getAddress(log.args.to) === treasury)
        continue;
      txs.push({
        network: baseNetwork,
        kind: 'funding',
        hash: log.transactionHash,
        logIndex: log.logIndex,
        block: log.blockNumber.toString(),
        treasury,
        netFundingUsdc: (-log.args.value).toString(),
      });
    }
    txs.sort((a, b) => {
      const difference = BigInt(a.block ?? '0') - BigInt(b.block ?? '0');
      return difference !== 0n
        ? difference < 0n
          ? -1
          : 1
        : (a.logIndex ?? 0) - (b.logIndex ?? 0);
    });
    return txs;
  }

  const walletProofUrl = `https://sepolia.basescan.org/address/${treasury}`;
  const identity = {
    chainId: 84532 as const,
    address: treasury,
    currency: 'testnet USDC' as const,
    sourceUrl: walletProofUrl,
  };

  function limits(
    operatingFloor: bigint,
    minCashReserveBps: number,
    investThreshold: bigint,
  ) {
    return {
      operatingFloorUsdc: formatUnits(operatingFloor, 6),
      minCashReserveBps,
      investThresholdUsdc: formatUnits(investThreshold, 6),
    };
  }

  async function symbols(assets: readonly Address[], blockNumber: bigint) {
    if (!assets.length) return [];
    return client.multicall({
      allowFailure: false,
      blockNumber,
      contracts: assets.map((address) => ({
        address,
        abi: erc20Abi,
        functionName: 'symbol' as const,
      })),
    });
  }

  function priceMarks(snapshot: StockSnapshot): TreasuryMark[] {
    return snapshot.marks.flatMap(
      ({ ticker, spot, observedAt, blockNumber, sourceUrl }) => {
        const price = parseUnits(spot.toFixed(6), 6);
        return price > 0n
          ? [
              {
                ticker,
                priceMicrousdc: price.toString(),
                observedAt,
                blockNumber: blockNumber.toString(),
                sourceUrl,
              },
            ]
          : [];
      },
    );
  }

  async function historicalValuation(
    blockNumber: bigint,
    observedAt: string,
    marks: readonly TreasuryMark[],
  ): Promise<TreasuryValuation> {
    const [cash, , assets, balances] = await client.readContract({
      ...targetContract,
      functionName: 'getPortfolioSnapshot',
      blockNumber,
    });
    const tickers = await symbols(assets, blockNumber);
    return {
      blockNumber: blockNumber.toString(),
      observedAt,
      cashMicrousdc: cash.toString(),
      holdings: assets.map((asset, index) => ({
        asset,
        ticker: tickers[index] ?? asset,
        rawTokens: (balances[index] ?? 0n).toString(),
      })),
      marks,
    };
  }

  async function valuationWindows(first: Fill, now: string) {
    const entryBlock = await client.getBlock({
      blockNumber: BigInt(first.blockNumber),
    });
    const at = new Date(Number(entryBlock.timestamp) * 1000).toISOString();
    const started = Date.parse(at);
    const samples = await store.treasuryValuations(
      treasury,
      new Date(started - valuationIntervalMs).toISOString(),
      new Date(started + 25 * 3_600_000).toISOString(),
    );
    const entrySample = samples.reduce<TreasuryValuation | undefined>(
      (closest, sample) => {
        const distance = Math.abs(Date.parse(sample.observedAt) - started);
        if (distance > valuationIntervalMs) return closest;
        return !closest ||
          distance < Math.abs(Date.parse(closest.observedAt) - started)
          ? sample
          : closest;
      },
      undefined,
    );
    const entry = entrySample
      ? await historicalValuation(
          entryBlock.number,
          at,
          entrySample.marks,
        ).catch(() => null)
      : null;
    return gradeTreasuryWindows({
      entry,
      at,
      now,
      samples,
      events: async (after, through) =>
        store.treasuryEvents(treasury, baseNetwork, after, through),
    });
  }

  async function verifiedEpochFills(
    epoch: bigint,
    start: bigint,
    indexed: bigint,
  ) {
    const rows = await store.epochRebalances(
      treasury,
      baseNetwork,
      epoch.toString(),
    );
    const fills: Fill[] = [];
    let zeroSwapHash: Hex | undefined;
    let incomplete = false;
    for (const row of rows) {
      if (!row.block || row.logIndex === undefined) continue;
      const block = BigInt(row.block);
      if (block < start) continue;
      if (block > indexed) {
        incomplete = true;
        continue;
      }
      const receipt = await client
        .getTransactionReceipt({ hash: row.hash })
        .catch(() => null);
      const result =
        receipt &&
        receipt.blockNumber === block &&
        receipt.transactionHash.toLowerCase() === row.hash.toLowerCase()
          ? verifyRebalance(receipt, treasury, venue, epoch, row.logIndex)
          : undefined;
      if (!result?.complete) {
        incomplete = true;
        continue;
      }
      if (result.swapsCount === '0') zeroSwapHash = row.hash;
      fills.push(...result.fills);
    }
    return { fills, zeroSwapHash, incomplete };
  }

  async function filledOutcome(
    fills: readonly Fill[],
    first: Fill,
    head: bigint,
    completeHistory: boolean,
  ) {
    const now = new Date(Number(head) * 1000).toISOString();
    const assets = [...new Set(fills.map(({ asset }) => asset))];
    const names = await symbols(assets, BigInt(first.blockNumber)).catch(
      () => [],
    );
    const grades = completeHistory
      ? await valuationWindows(first, now).catch(() => null)
      : null;
    const windows =
      grades ??
      GRADE_HOURS.map((hours) => ({
        hours,
        status: 'ungraded' as const,
        reason: 'Fill coverage or portfolio marks are incomplete',
      }));
    return {
      fills: fills.map((fill) => ({
        ...fill,
        ticker: names[assets.indexOf(fill.asset)],
      })),
      windows,
      status: 'filled' as const,
      fillCoverage: completeHistory
        ? ('complete' as const)
        : ('partial' as const),
      sampleCount: windows.filter(({ status }) => status === 'graded').length,
    };
  }

  return {
    identity,
    async decisionSnapshot(
      snapshot: StockSnapshot,
      maxSpotAgeMs: number,
      now: () => Date,
    ) {
      const head = await client.getBlock({ blockTag: 'latest' });
      const blockNumber = head.number;
      const observedAt = new Date(Number(head.timestamp) * 1000).toISOString();
      const [holdings, target, gate, floor, reserve, threshold] =
        await client.multicall({
          allowFailure: false,
          blockNumber,
          contracts: [
            { ...targetContract, functionName: 'getPortfolioSnapshot' },
            { ...targetContract, functionName: 'getTargetPortfolio' },
            { ...targetContract, functionName: 'canRebalance' },
            { ...targetContract, functionName: 'operatingFloor' },
            { ...targetContract, functionName: 'minCashReserveBps' },
            { ...targetContract, functionName: 'investThreshold' },
          ],
        });
      const [cash, , assets, balances] = holdings;
      const tickers = await symbols(assets, blockNumber);
      const prices = priceMarks(snapshot);
      const capturedAt = now().getTime();
      const blockAge = capturedAt - Date.parse(observedAt);
      return {
        ...identity,
        observedAt,
        blockNumber: blockNumber.toString(),
        status:
          blockAge >= 0 && blockAge <= 60_000
            ? ('available' as const)
            : ('stale' as const),
        cashUsdc: formatUnits(cash, 6),
        activeThesisHash:
          target.thesisHash === zeroHash ? null : target.thesisHash,
        positions: assets.flatMap((asset, index) => {
          const balance = balances[index] ?? 0n;
          if (balance === 0n) return [];
          const ticker = tickers[index] ?? asset;
          const mark = prices.find((item) => item.ticker === ticker);
          const markAge = mark
            ? capturedAt - Date.parse(mark.observedAt)
            : Infinity;
          const valuation =
            mark && markAge >= 0 && markAge < maxSpotAgeMs
              ? {
                  ...mark,
                  valueUsdc: formatUnits(
                    (balance * BigInt(mark.priceMicrousdc)) / 10n ** 18n,
                    6,
                  ),
                  referenceChainId: 8453 as const,
                }
              : null;
          return [
            {
              asset,
              ticker,
              quantity: formatUnits(balance, 18),
              kind: 'mirrored' as const,
              valuation,
            },
          ];
        }),
        reserve: limits(floor, reserve, threshold),
        canRebalance: {
          ready: gate[0],
          reason: gate[1],
          deployableUsdc: formatUnits(gate[2], 6),
          epoch: gate[3].toString(),
        },
      };
    },
    async recordValuation(snapshot: StockSnapshot) {
      const cursor = await store.cursor(cursorName);
      if (cursor === undefined || cursor === 0n) return;
      const block = await client.getBlock({ blockNumber: cursor - 1n });
      const observedAt = new Date(Number(block.timestamp) * 1000).toISOString();
      if (
        Math.abs(Date.parse(observedAt) - Date.parse(snapshot.observedAt)) >
        valuationIntervalMs
      )
        return;
      const bucket = Math.floor(Date.parse(observedAt) / valuationIntervalMs);
      const previous = await store.treasuryValuations(
        treasury,
        new Date(bucket * valuationIntervalMs).toISOString(),
        observedAt,
      );
      if (previous.length) return;
      const valuation = await historicalValuation(
        block.number,
        observedAt,
        priceMarks(snapshot),
      );
      if (markedNav(valuation) !== null)
        await store.saveTreasuryValuation(treasury, bucket, valuation);
    },
    async outcome(payment: PaymentRecord, deadline: bigint) {
      const call = payment.call;
      if (!call) return null;
      const result = {
        chainId: identity.chainId,
        treasury: identity.address,
        thesisHash: call.thesisHash,
        action: call.decision.action,
        fills: [] as Fill[],
        sampleCount: 0,
      };
      if (call.decision.action !== 'UPDATE_WEIGHTS')
        return { ...result, status: 'no_change' as const };
      const commitHash =
        payment.execution?.commitment?.hash ??
        payment.call?.commitTx ??
        (payment.body as { commitment?: { txHash?: Hex } } | null)?.commitment
          ?.txHash;
      if (!commitHash)
        return {
          ...result,
          status: payment.commitExpired
            ? ('expired' as const)
            : ('awaiting_commitment' as const),
        };
      const cursor = await store.cursor(cursorName);
      const receipt = await client
        .getTransactionReceipt({ hash: commitHash })
        .catch(() => null);
      const commit =
        receipt &&
        receipt.transactionHash.toLowerCase() === commitHash.toLowerCase() &&
        verifyCommitment(receipt, treasury, call.thesisHash);
      if (
        !receipt ||
        !commit ||
        cursor === undefined ||
        receipt.blockNumber >= cursor
      )
        return { ...result, status: 'indexing' as const };
      const { epoch } = commit.args;
      const commitment = {
        txHash: commitHash,
        blockNumber: receipt.blockNumber.toString(),
        epoch: epoch.toString(),
        sourceUrl: baseReceiptUrl(commitHash),
      };
      const [verified, head] = await Promise.all([
        verifiedEpochFills(epoch, receipt.blockNumber, cursor - 1n),
        client.getBlock({ blockNumber: cursor - 1n }),
      ]);
      const first = verified.fills[0];
      const indexedFrom =
        input.proofStartBlock ?? (await store.cursor(historyStartKey));
      const completeHistory =
        indexedFrom !== undefined && indexedFrom <= receipt.blockNumber;
      if (first)
        return {
          ...result,
          commitment,
          ...(await filledOutcome(
            verified.fills,
            first,
            head.timestamp,
            completeHistory && !verified.incomplete,
          )),
        };
      if (verified.incomplete || !completeHistory)
        return { ...result, commitment, status: 'indexing' as const };
      if (verified.zeroSwapHash)
        return {
          ...result,
          commitment,
          status: 'zero_swap_rebalance' as const,
          rebalance: {
            txHash: verified.zeroSwapHash,
            sourceUrl: baseReceiptUrl(verified.zeroSwapHash),
          },
        };
      if (head.timestamp >= deadline)
        return { ...result, commitment, status: 'expired' as const };
      const gate = await client
        .readContract({
          ...targetContract,
          functionName: 'canRebalance',
          blockNumber: head.number,
        })
        .catch(() => null);
      return {
        ...result,
        commitment,
        status: 'committed' as const,
        executionGate:
          gate && gate[3] === epoch && !gate[0]
            ? { reason: gate[1], observedAtBlock: head.number.toString() }
            : null,
      };
    },
    async currentTargets() {
      const { target, tickers } = await getCurrentTarget();
      return Object.fromEntries(
        tickers.flatMap((ticker, index) => {
          const weight = target.weightsBps[index];
          return ticker && weight !== undefined
            ? [[ticker, Number(weight)] as const]
            : [];
        }),
      );
    },
    async commit(
      snapshot: StockSnapshot,
      inputWeights: ReadonlyMap<string, number>,
      thesisHash: Hex,
      expiresAt: bigint,
      mayStartCommit: () => boolean,
    ) {
      await journal?.flush();
      const { target, tickers } = await getCurrentTarget();
      if (target.thesisHash === thesisHash) {
        const logs = await client.getLogs({
          address: treasury,
          event: committed,
          args: { thesisHash },
          fromBlock: (await client.getBlockNumber()) - 199n,
          strict: true,
        });
        const event = logs.at(-1);
        if (!event)
          throw new Error(
            'Previously committed thesis is awaiting chain history',
          );
        return [commitment(event)];
      }
      if (
        !target.assets.length ||
        tickers.length !== inputWeights.size ||
        tickers.some((ticker) => !inputWeights.has(ticker))
      ) {
        throw new Error(
          'The deployed mirrored basket differs from StrategySpec',
        );
      }
      if (snapshot.blockNumber < target.mainnetBlockNumber)
        throw new Error('A newer snapshot has already been committed');
      const weightsBps = tickers.map((ticker) => inputWeights.get(ticker) ?? 0);
      const prices = tickers.map((ticker) => {
        const stock = snapshot.stocks.find((item) => item.symbol === ticker);
        const mark = snapshot.marks.find((item) => item.ticker === ticker);
        if (!stock || !mark)
          throw new Error(`Missing execution reference for ${ticker}`);
        // The venue applies the multiplier itself to this per-share price.
        const price = parseUnits((mark.spot / stock.multiplier).toFixed(6), 6);
        const multiplier = parseUnits(stock.multiplier.toFixed(18), 18);
        if (price <= 0n || multiplier <= 0n)
          throw new Error('Invalid execution reference');
        return { price, multiplier };
      });
      const referencePrices = prices.map(({ price }) => price);
      if (!mayStartCommit()) throw new Error('Execution snapshot expired');
      const commit = {
        ...targetContract,
        functionName: 'commitWeights',
        dataSuffix,
        args: [
          {
            ...target,
            weightsBps,
            referencePrices,
            thesisHash,
            expiresAt,
            dataSnapshotHash: hashJson({
              stocks: snapshot.stocks,
              marks: snapshot.marks.map((mark) => ({
                ...mark,
                blockNumber: mark.blockNumber.toString(),
              })),
            }),
            mainnetBlockNumber: snapshot.blockNumber,
            isMarketOpen: snapshot.isMarketOpen,
          },
        ],
      } as const;
      await client.simulateContract({ ...commit, account: wallet.account });
      const sync = {
        address: venue,
        abi: venueAbi,
        functionName: 'syncPrices',
        dataSuffix,
        args: [
          target.assets,
          referencePrices,
          prices.map(({ multiplier }) => multiplier),
          snapshot.blockNumber,
        ],
      } as const;
      if (!mayStartCommit()) throw new Error('Execution snapshot expired');
      const synced = journal
        ? await journal.send(`commit:${thesisHash}:prices`, {
            to: venue,
            data: concatHex([encodeFunctionData(sync), dataSuffix]),
          })
        : await wallet.writeContract(sync);
      await requireSuccess(synced);
      if (!mayStartCommit()) throw new Error('Execution snapshot expired');
      const hash = journal
        ? await journal.send(`commit:${thesisHash}:weights`, {
            to: treasury,
            data: concatHex([encodeFunctionData(commit), dataSuffix]),
          })
        : await wallet.writeContract(commit);
      const receipt = await requireSuccess(hash);
      const event = parseEventLogs({
        abi: [committed],
        logs: receipt.logs.filter(
          (log) => log.address.toLowerCase() === treasury.toLowerCase(),
        ),
        strict: true,
      }).find((log) => log.args.thesisHash === thesisHash);
      if (!event)
        throw new Error('Commitment event missing from treasury receipt');
      return [
        { network: baseNetwork, kind: 'priceSync', hash: synced },
        commitment(event),
      ] satisfies TxRecord[];
    },

    async findCommit(thesisHash: Hex, start: bigint, expiresAt: bigint) {
      const head = await client.getBlockNumber({ cacheTime: 0 });
      for (let fromBlock = start; fromBlock <= head; fromBlock += 200n) {
        const toBlock = fromBlock + 199n < head ? fromBlock + 199n : head;
        const logs = await client.getLogs({
          address: treasury,
          event: committed,
          args: { thesisHash },
          fromBlock,
          toBlock,
          strict: true,
        });
        const match = logs[0];
        if (match) {
          return [commitment(match)];
        }
        if (
          toBlock < head &&
          (await client.getBlock({ blockNumber: toBlock })).timestamp >
            expiresAt
        )
          break;
      }
      return undefined;
    },

    async indexHistory() {
      const latest = await client.getBlockNumber({ cacheTime: 0 });
      const safe = latest > 5n ? latest - 5n : latest;
      const cursor = await store.cursor(cursorName);
      let start =
        cursor ?? input.proofStartBlock ?? (safe > 199n ? safe - 199n : 0n);
      if (cursor === undefined && input.proofStartBlock === undefined) {
        const savedStart = await store.cursor(historyStartKey);
        if (savedStart === undefined)
          await store.saveHistory(historyStartKey, start, []);
        else start = savedStart;
      }
      for (let batch = 0; batch < 10 && start <= safe; batch++) {
        const fromBlock = start;
        const toBlock = start + 199n < safe ? start + 199n : safe;
        const txs = await scanHistory(fromBlock, toBlock);
        start = toBlock + 1n;
        await store.saveHistory(cursorName, start, txs);
      }
    },

    async proof(snapshot: StockSnapshot | null) {
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const cursor = await store.cursor(cursorName);
      const indexedBlock = cursor === undefined ? undefined : cursor - 1n;
      const historyComplete =
        input.proofStartBlock !== undefined &&
        indexedBlock !== undefined &&
        indexedBlock >= input.proofStartBlock &&
        indexedBlock <= blockNumber &&
        blockNumber - indexedBlock <= 10n;
      const accounting =
        historyComplete && indexedBlock !== undefined
          ? {
              blockNumber: indexedBlock,
              funding: await store.fundingUsdc(treasury, indexedBlock),
              realized: realizedPnl(await store.trades(treasury, indexedBlock)),
            }
          : null;

      const [holdings, rebalance, target, floor, reserve, threshold] =
        await client.multicall({
          allowFailure: false,
          blockNumber,
          contracts: [
            { ...targetContract, functionName: 'getPortfolioSnapshot' },
            { ...targetContract, functionName: 'canRebalance' },
            { ...targetContract, functionName: 'getTargetPortfolio' },
            { ...targetContract, functionName: 'operatingFloor' },
            { ...targetContract, functionName: 'minCashReserveBps' },
            { ...targetContract, functionName: 'investThreshold' },
          ],
        });
      const [cash, onchainNav, assets, balances, valuesUsdc, multipliers] =
        holdings;
      const [tickers, indexedHoldings] = await Promise.all([
        client.multicall({
          allowFailure: false,
          blockNumber,
          contracts: assets.map((address) => ({
            address,
            abi: erc20Abi,
            functionName: 'symbol' as const,
          })),
        }),
        accounting && accounting.blockNumber !== blockNumber
          ? client
              .readContract({
                ...targetContract,
                functionName: 'getPortfolioSnapshot',
                blockNumber: accounting.blockNumber,
              })
              .catch(() => null)
          : holdings,
      ]);
      const positions = assets.map((address, index) => {
        const ticker = tickers[index];
        const price = snapshot?.marks.find((mark) => mark.ticker === ticker);
        const balance = Number(formatUnits(balances[index] ?? 0n, 18));
        return {
          ticker,
          address,
          balance,
          multiplier: formatUnits(multipliers[index] ?? 0n, 18),
          valueUsdc: formatUnits(valuesUsdc[index] ?? 0n, 6),
          targetWeightBps: target.weightsBps[index],
          markedValueUsdc: price ? balance * price.spot : null,
          markSourceUrl: price?.sourceUrl,
        };
      });
      const markedNavUsdc = positions.every(
        (item) => item.markedValueUsdc !== null,
      )
        ? Number(formatUnits(cash, 6)) +
          positions.reduce((sum, item) => sum + (item.markedValueUsdc ?? 0), 0)
        : null;
      let markedPnlUsdc = null;
      if (accounting && indexedHoldings && snapshot) {
        const [indexedCash, , indexedAssets, indexedBalances] = indexedHoldings;
        const prices = new Map(
          positions.map(({ address, ticker }) => [
            address,
            snapshot.marks.find((mark) => mark.ticker === ticker)?.spot,
          ]),
        );
        const indexedValues = indexedAssets.map((asset, index) => {
          const price = prices.get(asset);
          const balance = indexedBalances[index] ?? 0n;
          if (balance === 0n) return 0;
          return price === undefined
            ? null
            : Number(formatUnits(balance, 18)) * price;
        });
        if (indexedValues.every((value) => value !== null)) {
          markedPnlUsdc =
            Number(formatUnits(indexedCash - accounting.funding, 6)) +
            indexedValues.reduce((total, value) => total + value, 0);
        }
      }
      return {
        ...identity,
        reserve: limits(floor, reserve, threshold),
        blockNumber: blockNumber.toString(),
        positions,
        usdcBalance: formatUnits(cash, 6),
        onchainNavUsdc: formatUnits(onchainNav, 6),
        markedNavUsdc,
        markedPnlUsdc,
        realizedPnlUsdc:
          accounting?.realized == null
            ? null
            : formatUnits(accounting.realized, 6),
        accountingBlockNumber: accounting?.blockNumber.toString() ?? null,
        historyComplete,
        accountingHistory: historyComplete
          ? 'current'
          : input.proofStartBlock === undefined
            ? 'start_block_missing'
            : indexedBlock === undefined
              ? 'index_missing'
              : 'index_lagging',
        canRebalance: {
          ready: rebalance[0],
          reason: rebalance[1],
          deployableUsdc: formatUnits(rebalance[2], 6),
          epoch: rebalance[3].toString(),
        },
        thesisHash: target.thesisHash === zeroHash ? null : target.thesisHash,
      };
    },
  };
}

export type Treasury = ReturnType<typeof createTreasury>;
