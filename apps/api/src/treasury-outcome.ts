import { GRADE_HOURS } from '@hermit/agent-core';
import {
  type Address,
  formatUnits,
  type Hex,
  isAddressEqual,
  parseAbiItem,
  parseEventLogs,
  type TransactionReceipt,
} from 'viem';
import type { TxRecord } from './store.js';

export const committed = parseAbiItem(
  'event WeightsCommitted(uint64 indexed epoch, bytes32 indexed thesisHash, bytes32 dataSnapshotHash, uint64 mainnetBlockNumber, bool isMarketOpen)',
);
export const rebalanced = parseAbiItem(
  'event RebalanceExecuted(uint64 indexed epoch, uint256 totalPortfolioUsdc, uint256 swapsCount)',
);
export const purchased = parseAbiItem(
  'event StockPurchased(address indexed buyer, address indexed recipient, address indexed asset, uint256 usdcIn, uint256 tokenOut, uint256 price6Dec, uint256 multiplier)',
);
export const sold = parseAbiItem(
  'event StockSold(address indexed seller, address indexed recipient, address indexed asset, uint256 tokenIn, uint256 usdcOut, uint256 price6Dec, uint256 multiplier)',
);

export type Fill = {
  asset: Address;
  side: 'buy' | 'sell';
  quantity: string;
  usdc: string;
  priceUsdc: string;
  txHash: Hex;
  blockNumber: string;
  logIndex: number;
  sourceUrl: string;
};

export function baseReceiptUrl(hash: Hex) {
  return `https://sepolia.basescan.org/tx/${hash}`;
}

export function verifyCommitment(
  receipt: TransactionReceipt,
  treasury: Address,
  thesisHash: Hex,
) {
  if (receipt.status !== 'success') return undefined;
  return parseEventLogs({
    abi: [committed],
    logs: receipt.logs.filter(({ address }) =>
      isAddressEqual(address, treasury),
    ),
  }).find(
    ({ args }) => args.thesisHash.toLowerCase() === thesisHash.toLowerCase(),
  );
}

export function verifyRebalance(
  receipt: TransactionReceipt,
  treasury: Address,
  venue: Address,
  epoch: bigint,
  rebalanceLogIndex: number,
) {
  if (receipt.status !== 'success') return undefined;
  const treasuryEvents = parseEventLogs({
    abi: [rebalanced],
    logs: receipt.logs.filter(({ address }) =>
      isAddressEqual(address, treasury),
    ),
  });
  const execution = treasuryEvents.find(
    ({ args, logIndex }) =>
      args.epoch === epoch && logIndex === rebalanceLogIndex,
  );
  if (!execution) return undefined;
  const preceding =
    treasuryEvents.filter(({ logIndex }) => logIndex < rebalanceLogIndex).at(-1)
      ?.logIndex ?? -1;
  const fills = parseEventLogs({
    abi: [purchased, sold],
    logs: receipt.logs.filter(
      ({ address, logIndex }) =>
        isAddressEqual(address, venue) &&
        logIndex > preceding &&
        logIndex < rebalanceLogIndex,
    ),
  })
    .flatMap(({ args, logIndex }): Fill[] => {
      const buy = 'buyer' in args;
      const sender = buy ? args.buyer : args.seller;
      if (
        !isAddressEqual(sender, treasury) ||
        !isAddressEqual(args.recipient, treasury)
      )
        return [];
      const rawTokens = buy ? args.tokenOut : args.tokenIn;
      const rawUsdc = buy ? args.usdcIn : args.usdcOut;
      if (rawTokens === 0n || rawUsdc === 0n) return [];
      return [
        {
          asset: args.asset,
          side: buy ? 'buy' : 'sell',
          quantity: formatUnits(rawTokens, 18),
          usdc: formatUnits(rawUsdc, 6),
          priceUsdc: formatUnits((rawUsdc * 10n ** 18n) / rawTokens, 6),
          txHash: receipt.transactionHash,
          blockNumber: receipt.blockNumber.toString(),
          logIndex,
          sourceUrl: baseReceiptUrl(receipt.transactionHash),
        },
      ];
    })
    .sort((a, b) => a.logIndex - b.logIndex);
  return {
    fills,
    complete: BigInt(fills.length) === execution.args.swapsCount,
    swapsCount: execution.args.swapsCount.toString(),
  };
}

export const valuationIntervalMs = 5 * 60_000;
const hourMs = 60 * 60_000;

export interface TreasuryMark {
  ticker: string;
  priceMicrousdc: string;
  observedAt: string;
  blockNumber: string;
  sourceUrl: string;
}

export interface TreasuryValuation {
  blockNumber: string;
  observedAt: string;
  cashMicrousdc: string;
  holdings: readonly { asset: Address; ticker: string; rawTokens: string }[];
  marks: readonly TreasuryMark[];
}

export function markedNav(valuation: TreasuryValuation) {
  const at = Date.parse(valuation.observedAt);
  let nav = BigInt(valuation.cashMicrousdc);
  for (const { rawTokens, ticker } of valuation.holdings) {
    if (BigInt(rawTokens) === 0n) continue;
    const mark = valuation.marks.find((item) => item.ticker === ticker);
    if (
      !mark ||
      Math.abs(at - Date.parse(mark.observedAt)) > valuationIntervalMs
    )
      return null;
    nav += (BigInt(rawTokens) * BigInt(mark.priceMicrousdc)) / 10n ** 18n;
  }
  return nav;
}

export function reconcileWindow(
  entry: TreasuryValuation,
  end: TreasuryValuation,
  events: readonly TxRecord[],
) {
  let cash = BigInt(entry.cashMicrousdc);
  let flows = 0n;
  const balances = new Map(
    entry.holdings.map(({ asset, rawTokens }) => [
      asset.toLowerCase(),
      BigInt(rawTokens),
    ]),
  );
  const seenTransfers = new Map<string, bigint>();
  for (const { netFundingUsdc, trade, hash, logIndex } of events) {
    if (netFundingUsdc !== undefined) {
      const flow = BigInt(netFundingUsdc);
      if (logIndex !== undefined) {
        const key = `${hash.toLowerCase()}:${logIndex}`;
        const previous = seenTransfers.get(key);
        if (previous !== undefined) {
          if (previous !== flow) return null;
          continue;
        }
        seenTransfers.set(key, flow);
      }
      cash += flow;
      flows += flow;
    }
    if (trade) {
      const asset = trade.asset.toLowerCase();
      const multiplier = trade.side === 'buy' ? 1n : -1n;
      cash -= multiplier * BigInt(trade.rawUsdc);
      balances.set(
        asset,
        (balances.get(asset) ?? 0n) + multiplier * BigInt(trade.rawTokens),
      );
    }
  }
  if (cash !== BigInt(end.cashMicrousdc)) return null;
  for (const { asset, rawTokens } of end.holdings) {
    if ((balances.get(asset.toLowerCase()) ?? 0n) !== BigInt(rawTokens))
      return null;
    balances.delete(asset.toLowerCase());
  }
  return [...balances.values()].every((raw) => raw === 0n) ? flows : null;
}

export async function gradeTreasuryWindows(input: {
  entry: TreasuryValuation | null;
  at: string;
  now: string;
  samples: readonly TreasuryValuation[];
  events(after: string, through: string): Promise<readonly TxRecord[]>;
}) {
  const { samples, entry, events } = input;
  const started = Date.parse(input.at);
  const now = Date.parse(input.now);
  const entryNav = entry && markedNav(entry);
  return Promise.all(
    GRADE_HOURS.map(async (hours) => {
      const due = started + hours * hourMs;
      if (now < due) return { hours, status: 'pending' as const };
      const ungraded = (reason: string) => ({
        hours,
        status: 'ungraded' as const,
        reason,
      });
      const end = samples.find(({ observedAt }) => {
        const at = Date.parse(observedAt);
        return at >= due && at < due + 15 * 60_000;
      });
      if (!entry || entryNav === null || !end)
        return ungraded('A sourced entry or horizon mark is unavailable');
      const endNav = markedNav(end);
      if (endNav === null) return ungraded('A source mark is missing or stale');
      const flows = reconcileWindow(
        entry,
        end,
        await events(entry.blockNumber, end.blockNumber),
      );
      if (flows === null)
        return ungraded(
          'Treasury balances and indexed cash flows did not reconcile',
        );
      return {
        hours,
        status: 'graded' as const,
        entryBlockNumber: entry.blockNumber,
        markedBlockNumber: end.blockNumber,
        markedAt: end.observedAt,
        entryNavUsdc: formatUnits(entryNav, 6),
        endingNavUsdc: formatUnits(endNav, 6),
        netExternalFlowUsdc: formatUnits(flows, 6),
        pnlUsdc: formatUnits(endNav - entryNav - flows, 6),
        entryMarks: entry.marks,
        endingMarks: end.marks,
      };
    }),
  );
}
