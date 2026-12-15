import type { Assessment } from '@hermit/agent-core';
import {
  baseUsdc,
  type ExecutionQuotes,
  type StockSnapshot,
  unsignedSwap,
} from '@hermit/base-stocks';
import { paidResearch } from '@hermit/base-stocks/erc8004';
import { getAddress, parseUnits, zeroAddress } from 'viem';
import { z } from 'zod';
import type { ResearchSummary } from './research-history.js';

export const tradePath = paidResearch.tradeDraft.path;
const amount = z.string().regex(/^(0|[1-9]\d{0,23})$/);
export const tradeDraftInput = z
  .object({
    ticker: z.string().min(1).max(24),
    side: z.enum(['buy', 'sell']),
    wallet: z
      .string()
      .regex(/^0x[0-9a-f]{40}$/i)
      .transform((value) => getAddress(value.toLowerCase()))
      .refine((value) => value !== zeroAddress),
    budgetUsdc: amount.refine((value) => value !== '0'),
    position: amount,
    positionCap: amount,
    maxSlippageBps: z.number().int().min(1).max(500),
    maxPriceImpactBps: z.number().int().min(1).max(1000),
    horizonHours: z.union([z.literal(1), z.literal(4), z.literal(24)]),
  })
  .strict();

export type TradeDraftInput = z.infer<typeof tradeDraftInput>;

export async function makeTradeDraft(input: {
  order: TradeDraftInput;
  quotes: ExecutionQuotes;
  market: StockSnapshot;
  assessment: Assessment | undefined;
  marketEligible: boolean;
  history: ResearchSummary | undefined;
  now: () => Date;
}) {
  const { order, quotes, market, assessment, marketEligible, history, now } =
    input;
  const context = {
    ticker: order.ticker,
    side: order.side,
    chainId: 8453,
    blockNumber: market.blockNumber.toString(),
    history:
      history?.summary.horizons.find(
        ({ hours }) => hours === order.horizonHours,
      ) ?? null,
    horizonHours: order.horizonHours,
  };
  const noTrade = (reason: string) => ({
    ...context,
    status: 'no_trade' as const,
    reason,
  });
  const mark = market.marks.find(({ ticker }) => ticker === order.ticker);
  const expiry = Math.min(
    assessment?.validUntil ? Date.parse(assessment.validUntil) : 0,
    mark ? Date.parse(mark.observedAt) + 60_000 : 0,
  );
  if (!mark || !assessment || now().getTime() >= expiry)
    return noTrade('Price evidence is unavailable or expired');
  if (!marketEligible) return noTrade('Market policy is blocking execution');
  const buy = order.side === 'buy';
  if (buy && assessment.stance === 'AVOID')
    return noTrade('The premium reached the avoid threshold');
  const notional = BigInt(order.budgetUsdc);
  const ref = parseUnits(mark.spot.toFixed(8), 8);
  if (ref <= 0n) return noTrade('The spot price cannot be used for sizing');
  const sizeFor = (usdc: bigint) =>
    buy ? usdc : (usdc * 10n ** BigInt(mark.decimals + 2)) / ref;
  const sizes = [
    ...new Set([100_000_000n, 500_000_000n, 2_000_000_000n, notional]),
  ]
    .map((budget) => ({
      budget,
      size: sizeFor(budget),
    }))
    .filter(({ size }) => size > 0n);
  const requested = sizeFor(notional);
  const position = BigInt(order.position);
  const tokenIn = buy ? baseUsdc : mark.token;
  const [marketQuotes, actualPosition, funds] = await Promise.all([
    quotes.quoteSizes(mark, buy, [...new Set(sizes.map(({ size }) => size))]),
    quotes.balance(mark.token, order.wallet, mark.blockNumber),
    buy
      ? quotes.balance(baseUsdc, order.wallet, mark.blockNumber)
      : Promise.resolve(position),
  ]);
  const matrix = sizes.map(({ budget, size }) => ({
    budgetUsdc: budget.toString(),
    routes: marketQuotes
      .filter(({ amountIn }) => amountIn === size)
      .map((quote) => ({
        venue: quote.venue,
        pool: quote.pool,
        router: quote.router,
        amountIn: quote.amountIn.toString(),
        amountOut: quote.amountOut.toString(),
        tokenIn: quote.tokenIn,
        tokenOut: quote.tokenOut,
        impactBps: quote.impactBps,
        sourceUrl: `https://basescan.org/address/${quote.pool}#readContract`,
      })),
  }));
  const largestWithinImpact = sizes.reduce<bigint | null>(
    (largest, { budget, size }) =>
      marketQuotes.some(
        (quote) =>
          quote.amountIn === size && quote.impactBps <= order.maxPriceImpactBps,
      ) &&
      (largest === null || budget > largest)
        ? budget
        : largest,
    null,
  );
  const comparison = {
    matrix,
    largestWithinImpactUsdc: largestWithinImpact?.toString() ?? null,
  };
  const decline = (reason: string) => ({ ...noTrade(reason), ...comparison });
  if (actualPosition !== position)
    return decline('Wallet position differs from the supplied position');
  if (requested <= 0n || funds < requested)
    return decline('Wallet input balance is insufficient');
  const cap = BigInt(order.positionCap);
  const route = marketQuotes
    .filter(
      (quote) =>
        quote.amountIn === requested &&
        quote.impactBps <= order.maxPriceImpactBps &&
        (!buy || position + quote.amountOut <= cap),
    )
    .sort((left, right) =>
      left.amountOut === right.amountOut
        ? left.impactBps - right.impactBps
        : left.amountOut > right.amountOut
          ? -1
          : 1,
    )[0];
  if (!route)
    return decline(
      'No route meets the liquidity, price impact, and position limits',
    );
  const validUntil = new Date(expiry).toISOString();
  const draft = unsignedSwap(
    route,
    order.wallet,
    BigInt(Math.floor(expiry / 1000)),
    order.maxSlippageBps,
  );
  const { amountOutMinimum, ...transaction } = draft;
  const allowance = await quotes.allowance(
    tokenIn,
    order.wallet,
    route.router,
    mark.blockNumber,
  );
  const approvalRequired = allowance < requested;
  if (!approvalRequired) {
    try {
      await quotes.simulate(draft, mark.blockNumber);
    } catch {
      return decline('The unsigned swap reverted in wallet simulation');
    }
  }
  if (now().getTime() >= expiry)
    return decline('The quote expired during verification');
  return {
    ...context,
    ...comparison,
    status: approvalRequired
      ? ('approval_required' as const)
      : ('quoted' as const),
    validUntil,
    pool: route.pool,
    router: route.router,
    venue: route.venue,
    tokenIn,
    tokenOut: route.tokenOut,
    amountIn: requested.toString(),
    amountOut: route.amountOut.toString(),
    minimumOut: amountOutMinimum.toString(),
    priceImpactBps: route.impactBps,
    swapType: buy ? ('exact_output' as const) : ('exact_input' as const),
    allowance: allowance.toString(),
    approval: approvalRequired
      ? { token: tokenIn, spender: route.router, amount: requested.toString() }
      : null,
    transaction,
  };
}
