import { strategySpecSchema } from '@hermit/agent-core';
import type { StockSnapshot, TokenizedStock } from '@hermit/base-stocks';
import { MockLanguageModelV3 } from 'ai/test';
import { expect, it, vi } from 'vitest';
import { createResearch } from './research.js';
import { summarizeHistory } from './research-history.js';
import { openStore } from './store.js';

const spotAt = '2000-01-03T15:00:00.000Z';
const navAt = '2000-01-03T14:40:00.000Z';
const address = '0x0000000000000000000000000000000000000001' as const;
const pool = '0x0000000000000000000000000000000000000002';
const sourceUrl = 'https://example.com/evidence';
const stock: TokenizedStock = {
  symbol: 'TEST',
  contract_address: address,
  decimals: 8,
  multiplier: 1,
  nav_price: 100,
  nav_price_updated_at: navAt,
  sourceUrl,
};
const mark: StockSnapshot['marks'][number] = {
  ticker: stock.symbol,
  token: address,
  decimals: 8,
  pool,
  quoter: pool,
  tickSpacing: 100,
  blockNumber: 50n,
  observedAt: spotAt,
  sourceUrl,
  spot: 100.38,
  quoteReserveUsdc: 10_000,
  swapFeeBps: 8,
};
const spec = strategySpecSchema.parse({
  name: 'Test',
  basket: ['TEST'],
  bands: {
    marketOpen: { entryBps: 50, exitBps: 25, maxBps: 500 },
    offHours: { entryBps: 100, exitBps: 50, maxBps: 750 },
  },
  maxAssetWeightBps: 5000,
  minCashReserveBps: 1000,
  staleNavMinutes: 60,
  staleSpotMinutes: 3,
  targetTtlMinutes: 90,
  allowOffHoursRebalance: false,
  enabledCollectors: ['nav', 'aerodrome', 'dislocation'],
  enabledTools: ['searchCatalystNews'],
});

it('serves a point-in-time paid HOLD without exposing holdings as targets', async () => {
  const store = openStore(':memory:');
  const commit = vi.fn();
  const treasury = {
    commit,
    findCommit: vi.fn(),
    currentTargets: vi.fn(async () => ({ TEST: 3000 })),
    proof: vi.fn(),
    decisionSnapshot: vi.fn(async () => ({
      chainId: 84532 as const,
      address,
      sourceUrl,
      currency: 'testnet USDC' as const,
      status: 'available' as const,
      blockNumber: '50',
      observedAt: spotAt,
      cashUsdc: '0.1',
      activeThesisHash: null,
      positions: [
        {
          asset: address,
          ticker: 'TEST',
          quantity: '0.4',
          kind: 'mirrored' as const,
          valuation: null,
        },
      ],
      canRebalance: {
        ready: false,
        reason: 15,
        deployableUsdc: '0',
        epoch: '1',
      },
      reserve: {
        operatingFloorUsdc: '0.1',
        minCashReserveBps: 1000,
        investThresholdUsdc: '0.05',
      },
    })),
  };
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      expect(options.tools ?? []).toHaveLength(0);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              action: 'HOLD',
              allocations: [
                {
                  ticker: 'TEST',
                  stance: 'NEUTRAL',
                  weightBps: 0,
                  rationale: 'Persistent premium',
                  evidenceIds: ['e0'],
                },
              ],
            }),
          },
        ],
        finishReason: { raw: undefined, unified: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 10, text: 10, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  let observedAt = spotAt;
  let currentStock = stock;
  let currentSpot = mark.spot;
  const executionQuotes = {
    quoteSizes: vi.fn(),
    balance: vi.fn(),
    allowance: vi.fn(),
    simulate: vi.fn(),
  };
  const research = createResearch({
    executionQuotes,
    spec,
    model,
    store,
    treasury,
    proofUrl: sourceUrl,
    clock: () => new Date(observedAt),
    aerodrome: {
      read: async () => ({
        marks: [{ ...mark, observedAt, spot: currentSpot }],
        observedAt,
        blockNumber: 50n,
      }),
      quoteBuy: vi.fn(async (_, size) => {
        if (size === 500_000_000n) throw new Error('Quote failed');
        return 8;
      }),
    },
    stocks: async () => [currentStock],
  });
  try {
    const result = await research.brief('synthetic');
    expect(result.commit).toBeUndefined();
    expect(result.body).toMatchObject({
      action: 'HOLD',
      allocationChange: 'none',
      actionReason: { code: 'no_eligible_entry' },
      treasuryAtDecision: {
        chainId: 84532,
        status: 'available',
        blockNumber: '50',
        positions: [{ ticker: 'TEST', quantity: '0.4', kind: 'mirrored' }],
      },
      allocations: [],
      coverage: { news: 'not_configured', gradedSamples: 0 },
      validUntil: '2000-01-03T15:03:00.000Z',
      assessments: [
        {
          stance: 'AVOID',
          spreadBps: 38,
          comparison: 'point_in_time',
          rationale: expect.stringContaining('+25 bps'),
          navObservedAt: navAt,
          spotObservedAt: spotAt,
          spotMinusNavMs: 1_200_000,
          spotBlockNumber: '50',
        },
      ],
    });
    expect(result.body).not.toHaveProperty('toolTrace');
    expect(result.body.citations).toEqual(
      expect.objectContaining({
        e1: expect.objectContaining({ ticker: 'TEST', sourceUrl }),
      }),
    );
    expect(result.body.assessments[0]).not.toHaveProperty('navBlockNumber');
    const signal = await research.signal('TEST');
    expect(signal.assessment).toMatchObject({
      spotMinusNavMs: 1_200_000,
      stance: 'AVOID',
    });
    expect(signal.validUntil).toBe(result.body.validUntil);
    expect(commit).not.toHaveBeenCalled();
    await research.grade();
    await research.grade();
    const samples = await store.observations(spotAt);
    expect(samples).toHaveLength(1);
    expect(summarizeHistory(samples)).toMatchObject({
      typicalSpreadBps: 38,
      observations: 1,
      thresholds: { avoid: 1 },
    });
    observedAt = '2000-01-08T06:00:00.000Z';
    const friday = '2000-01-07T21:10:00.000Z';
    currentStock = { ...stock, nav_price_updated_at: friday };
    currentSpot = 100.5;
    const weekend = await research.brief('weekend');
    expect(weekend.commit).toBeUndefined();
    expect(weekend.body).toMatchObject({
      action: 'PAUSE_OFF_HOURS',
      offHours: {
        markets: [
          {
            reference: {
              day: 'Friday',
              observedAt: friday,
              price: 100,
              sourceUrl,
            },
            spot: { price: 100.5, sourceUrl },
            gapBps: 50,
            stance: 'wait',
            slippage: [{ buyUsdc: 100, bps: 8 }],
          },
        ],
      },
    });
    expect(weekend.body.offHours?.markets[0]?.slippage).toHaveLength(1);
    expect((await research.signal('TEST')).offHours).toEqual(
      weekend.body.offHours,
    );
    const draft = await research.tradeDraft({
      ticker: 'TEST',
      side: 'buy',
      wallet: address,
      budgetUsdc: '1000000',
      position: '0',
      positionCap: '100000000',
      horizonHours: 1,
      maxSlippageBps: 50,
      maxPriceImpactBps: 100,
    });
    expect(draft).toMatchObject({
      status: 'no_trade',
      reason: expect.stringContaining('+50 bps'),
      offHours: weekend.body.offHours,
    });
    expect(draft).not.toHaveProperty('transaction');
    expect(executionQuotes.balance).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    observedAt = '2000-01-08T06:01:00.000Z';
    currentSpot = 99.4;
    expect((await research.signal('TEST')).offHours?.markets[0]).toMatchObject({
      gapBps: -60,
      stance: 'neutral',
    });
    observedAt = '2000-01-08T06:02:00.000Z';
    currentStock = { ...stock, nav_price: null };
    const partial = (await research.signal('TEST')).offHours?.markets[0];
    expect(partial).toHaveProperty('spot');
    expect(partial).not.toHaveProperty('reference');
    expect(partial).not.toHaveProperty('gapBps');
  } finally {
    store.close();
  }
});
