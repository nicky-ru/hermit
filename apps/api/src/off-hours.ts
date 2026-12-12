import {
  type AerodromeReader,
  dislocationBps,
  type StockSnapshot,
} from '@hermit/base-stocks';
import { boundedRead } from './evidence-response.js';
import { closeReferenceDay } from './market-hours.js';

const closed = 'The US equity market is closed.';

export async function offHours(
  market: StockSnapshot,
  tickers: readonly string[],
  aerodrome: Pick<AerodromeReader, 'quoteBuy'>,
  premiumBps: number,
  maxSpotAgeMs: number,
) {
  const now = new Date(market.observedAt);
  const rows = await Promise.all(
    tickers.map(async (ticker) => {
      const stock = market.stocks.find(({ symbol }) => symbol === ticker);
      const at = stock?.nav_price_updated_at;
      const day = at ? closeReferenceDay(now, new Date(at)) : undefined;
      const reference =
        day && at && stock?.nav_price
          ? {
              day,
              price: stock.nav_price,
              observedAt: at,
              sourceUrl: stock.sourceUrl,
            }
          : undefined;
      const mark = market.marks.find((item) => item.ticker === ticker);
      const age = mark ? now.getTime() - Date.parse(mark.observedAt) : Infinity;
      const spot =
        mark && age >= 0 && age < maxSpotAgeMs
          ? {
              price: mark.spot,
              observedAt: mark.observedAt,
              sourceUrl: mark.sourceUrl,
            }
          : undefined;
      const gapBps =
        spot && reference
          ? dislocationBps(spot.price, reference.price)
          : undefined;
      const slippage =
        spot && mark
          ? (
              await Promise.all(
                [100, 500].map(async (buyUsdc) => {
                  const bps = await boundedRead(
                    () =>
                      aerodrome.quoteBuy(mark, BigInt(buyUsdc) * 1_000_000n),
                    900,
                  );
                  return bps !== null && Number.isFinite(bps)
                    ? { buyUsdc, bps }
                    : undefined;
                }),
              )
            ).filter((quote) => quote !== undefined)
          : [];
      if (!reference && !spot) return;
      return {
        ticker,
        ...(reference && { reference }),
        ...(spot && { spot, poolReserveUsdc: mark?.quoteReserveUsdc }),
        ...(gapBps !== undefined && {
          gapBps,
          stance:
            gapBps >= premiumBps ? ('wait' as const) : ('neutral' as const),
        }),
        ...(slippage.length && { slippage }),
      };
    }),
  );
  return {
    message: closed,
    treasuryMessage: 'The treasury does not trade off-hours.',
    markets: rows.filter((row) => row !== undefined),
  };
}

export type OffHours = Awaited<ReturnType<typeof offHours>>;

export function offHoursDraftReason(result: OffHours) {
  const row = result.markets[0];
  const ref = row?.reference;
  const gap = row?.gapBps;
  return [
    result.message,
    ref &&
      `Using ${ref.day}’s Coinbase NAV as the close reference at ${ref.price} USDC per token, observed at ${ref.observedAt}.`,
    row?.spot &&
      `Aerodrome spot is ${row.spot.price} USDC per token${gap === undefined ? '' : ` (${gap > 0 ? '+' : ''}${gap} bps vs. the reference)`}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
