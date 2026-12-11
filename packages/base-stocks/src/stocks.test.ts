import { describe, expect, it, vi } from 'vitest';
import { spotFromSqrtPrice } from './aerodrome-reader.js';
import {
  AerodromeCollector,
  DislocationCollector,
  NavCollector,
  type StockSnapshot,
} from './collectors/index.js';
import { fetchTokenizedStocks } from './tokenized-stocks-api.js';
import { createStockTools } from './tools/index.js';

const address = '0x0000000000000000000000000000000000000001';
const observedAt = new Date(60_000).toISOString();
const sourceUrl = 'https://example.com/pool';
const raw = {
  contract_address: address as typeof address,
  decimals: 8,
  multiplier: 1.1,
  nav_price: 100,
  nav_price_updated_at: observedAt,
};
const snapshot: StockSnapshot = {
  stocks: [{ ...raw, symbol: 'ABC', sourceUrl }],
  marks: [
    {
      ticker: 'ABC',
      token: address,
      decimals: 8,
      pool: address,
      quoter: address,
      tickSpacing: 100,
      blockNumber: 1n,
      observedAt,
      sourceUrl,
      spot: 98,
      quoteReserveUsdc: 200,
      swapFeeBps: 5,
    },
  ],
  observedAt,
  blockNumber: 1n,
  isMarketOpen: false,
};

describe('Coinbase stocks client', () => {
  it('uses the opaque page token and exits once the requested tickers are found', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          tokens: [{ ...raw, symbol: 'FOO' }],
          next_page_token: 'next+=?',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tokens: [{ ...raw, symbol: 'ABC' }],
          next_page_token: 'unused',
        }),
      );
    const stocks = await fetchTokenizedStocks(['ABC', 'FOO'], request);
    expect(stocks.map((stock) => stock.symbol)).toEqual(['ABC', 'FOO']);
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      new URL(stocks[0]?.sourceUrl ?? '').searchParams.get('page_token'),
    ).toBe('next+=?');
  });

  it('rejects a repeated cursor', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ tokens: [], next_page_token: 'loop' }),
      );
    await expect(fetchTokenizedStocks(['ABC'], request)).rejects.toThrow(
      /pagination/,
    );
  });
});

it('normalizes the onchain spot price in both token orderings', () => {
  expect(spotFromSqrtPrice(2n ** 97n, 8, true)).toBe(400);
  expect(spotFromSqrtPrice(2n ** 97n, 8, false)).toBe(25);
});

it('collectors cite NAV, multiplier, liquidity, and token-vs-token spread', async () => {
  expect(await NavCollector.collect(snapshot)).toEqual([
    expect.objectContaining({ metric: 'multiplier', value: 1.1, sourceUrl }),
    expect.objectContaining({
      metric: 'nav_price',
      value: 100,
      sourceUrl,
      observedAt,
    }),
  ]);
  expect(await AerodromeCollector.collect(snapshot)).toHaveLength(3);
  expect(await DislocationCollector.collect(snapshot)).toEqual([
    expect.objectContaining({ value: -200, direction: 'bullish', sourceUrl }),
  ]);
});

it('omits optional news and reuses a quote at the same block', async () => {
  const trackRecord = vi.fn(() => []);
  const quoteBuy = vi.fn(async () => 7);
  const tools = createStockTools({
    snapshot,
    aerodrome: { quoteBuy },
    lotUsdc: 0.25,
    trackRecord,
    trackRecordUrl: sourceUrl,
  });
  const options = { toolCallId: 'fake', messages: [] };
  const args = { ticker: 'ABC' };
  expect(await tools.inspectPoolDepth.execute?.(args, options)).toMatchObject({
    signals: expect.arrayContaining([expect.objectContaining({ value: 7 })]),
  });
  expect(quoteBuy).toHaveBeenCalledWith(snapshot.marks[0], 250000n);
  expect(
    await tools.checkCorporateActions.execute?.(args, options),
  ).toMatchObject({ corporateActions: null });
  expect(tools.searchCatalystNews).toBeUndefined();
  await tools.inspectPoolDepth.execute?.(args, options);
  expect(quoteBuy).toHaveBeenCalledTimes(1);
  expect(await tools.queryTrackRecord.execute?.(args, options)).toMatchObject({
    signals: [expect.objectContaining({ metric: 'graded_samples', value: 0 })],
  });
  expect(trackRecord).toHaveBeenCalledWith('ABC', false);
});
