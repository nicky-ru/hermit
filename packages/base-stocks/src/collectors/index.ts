import type { SignalCard, SignalCollector } from '@hermit/agent-core';
import type { AerodromeMark } from '../aerodrome-reader.js';
import type { TokenizedStock } from '../tokenized-stocks-api.js';

export interface StockSnapshot {
  readonly stocks: readonly TokenizedStock[];
  readonly marks: readonly AerodromeMark[];
  readonly observedAt: string;
  readonly blockNumber: bigint;
  readonly isMarketOpen: boolean;
}

export function signal(
  origin: Pick<SignalCard, 'sourceUrl' | 'observedAt'>,
  ticker: string,
  toolId: string,
  metric: string,
  value: number,
  unit: string,
  direction: SignalCard['direction'] = 'neutral',
): SignalCard {
  return {
    ...origin,
    ticker,
    toolId,
    metric,
    value,
    unit,
    direction,
    confidence: 1,
  };
}

export const NavCollector: SignalCollector<StockSnapshot> = {
  id: 'nav',
  collect({ stocks, observedAt }) {
    return stocks.flatMap((stock) => {
      const origin = { sourceUrl: stock.sourceUrl, observedAt };
      const cards = [
        signal(
          origin,
          stock.symbol,
          this.id,
          'multiplier',
          stock.multiplier,
          'ratio',
        ),
      ];
      if (stock.nav_price != null && stock.nav_price_updated_at) {
        cards.push(
          signal(
            { ...origin, observedAt: stock.nav_price_updated_at },
            stock.symbol,
            this.id,
            'nav_price',
            stock.nav_price,
            'USDC/token',
          ),
        );
      }
      return cards;
    });
  },
};

export const AerodromeCollector: SignalCollector<StockSnapshot> = {
  id: 'aerodrome',
  collect({ marks }) {
    return marks.flatMap(
      ({
        sourceUrl,
        observedAt,
        ticker,
        spot,
        quoteReserveUsdc,
        swapFeeBps,
      }) => {
        const origin = { sourceUrl, observedAt };
        return [
          signal(origin, ticker, this.id, 'dex_spot', spot, 'USDC/token'),
          signal(
            origin,
            ticker,
            this.id,
            'quote_reserve',
            quoteReserveUsdc,
            'USDC',
          ),
          signal(origin, ticker, this.id, 'swap_fee', swapFeeBps, 'bps'),
        ];
      },
    );
  },
};

export function dislocationBps(spot: number, nav: number) {
  return Math.round(10_000 * (spot / nav - 1));
}

export const DislocationCollector: SignalCollector<StockSnapshot> = {
  id: 'dislocation',
  collect({ stocks, marks }) {
    return marks.flatMap(({ sourceUrl, observedAt, ticker, spot }) => {
      const stock = stocks.find((item) => item.symbol === ticker);
      if (!stock?.nav_price) return [];
      const value = dislocationBps(spot, stock.nav_price);
      return [
        {
          ...signal(
            { sourceUrl, observedAt },
            ticker,
            this.id,
            'dislocation_bps',
            value,
            'bps',
            value < 0 ? 'bullish' : value > 0 ? 'bearish' : 'neutral',
          ),
          relatedSourceUrls: [stock.sourceUrl],
        },
      ];
    });
  },
};

export const stockCollectors = [
  NavCollector,
  AerodromeCollector,
  DislocationCollector,
];
