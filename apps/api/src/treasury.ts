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
import type { Store, TxRecord } from './store.js';
import type { transactionJournal } from './transactions.js';
import { baseNetwork, type createPaymentWallets } from './x402-facilitator.js';

const treasuryAbi = parseAbi([
  'struct Target { address[] assets; uint16[] weightsBps; uint256[] referencePrices; bytes32 thesisHash; bytes32 dataSnapshotHash; uint64 mainnetBlockNumber; bool isMarketOpen; uint64 expiresAt; uint64 epoch; }',
  'function getTargetPortfolio() view returns (Target)',
  'function commitWeights(Target target)',
  'function canRebalance() view returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch)',
  'function getPortfolioSnapshot() view returns (uint256 usdcBalance, uint256 totalPortfolioUsdc, address[] assets, uint256[] balances, uint256[] valuesUsdc, uint256[] multipliers)',
]);
const venueAbi = parseAbi([
  'function syncPrices(address[] assets, uint256[] prices6Dec, uint256[] multipliers18Dec, uint64 mainnetBlock)',
]);
const transferred = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);
const rebalanced = parseAbiItem(
  'event RebalanceExecuted(uint64 indexed epoch, uint256 totalPortfolioUsdc, uint256 swapsCount)',
);
const purchased = parseAbiItem(
  'event StockPurchased(address indexed buyer, address indexed recipient, address indexed asset, uint256 usdcIn, uint256 tokenOut, uint256 price6Dec, uint256 multiplier)',
);
const sold = parseAbiItem(
  'event StockSold(address indexed seller, address indexed recipient, address indexed asset, uint256 tokenIn, uint256 usdcOut, uint256 price6Dec, uint256 multiplier)',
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

const committed = parseAbiItem(
  'event WeightsCommitted(uint64 indexed epoch, bytes32 indexed thesisHash, bytes32 dataSnapshotHash, uint64 mainnetBlockNumber, bool isMarketOpen)',
);

export const hashJson = (data: unknown) =>
  keccak256(stringToHex(JSON.stringify(data)));

export function createTreasury(input: {
  wallets: ReturnType<typeof createPaymentWallets>;
  treasury: Address;
  venue: Address;
  tidepool: TidepoolProfile;
  builderCode: string;
  store: Pick<Store, 'cursor' | 'saveHistory' | 'fundingUsdc' | 'trades'>;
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
    args: { epoch: bigint };
  }): TxRecord {
    return {
      network: baseNetwork,
      kind: 'weightsCommitted',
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

  return {
    async commit(
      snapshot: StockSnapshot,
      inputWeights: ReadonlyMap<string, number>,
      thesisHash: Hex,
      ttlMinutes: number,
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
      const expiresAt = BigInt(
        Math.floor(Date.parse(snapshot.observedAt) / 1000) + 60 * ttlMinutes,
      );
      if (expiresAt <= BigInt(Math.floor(Date.now() / 1000)))
        throw new Error('Execution snapshot expired');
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
      const synced = journal
        ? await journal.send(`commit:${thesisHash}:prices`, {
            to: venue,
            data: concatHex([encodeFunctionData(sync), dataSuffix]),
          })
        : await wallet.writeContract(sync);
      await requireSuccess(synced);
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
      let start =
        (await store.cursor(cursorName)) ??
        input.proofStartBlock ??
        (safe > 199n ? safe - 199n : 0n);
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

      const [holdings, rebalance, target] = await client.multicall({
        allowFailure: false,
        blockNumber,
        contracts: [
          { ...targetContract, functionName: 'getPortfolioSnapshot' },
          { ...targetContract, functionName: 'canRebalance' },
          { ...targetContract, functionName: 'getTargetPortfolio' },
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
        address: treasury,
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
