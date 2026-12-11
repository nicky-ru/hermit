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
  const research = createResearch({
    spec,
    model,
    store,
    treasury,
    proofUrl: sourceUrl,
    clock: () => new Date(spotAt),
    aerodrome: {
      read: async () => ({
        marks: [mark],
        observedAt: spotAt,
        blockNumber: 50n,
      }),
      quoteBuy: vi.fn(),
    },
    stocks: async () => [stock],
  });
  try {
    const result = await research.brief('synthetic');
    expect(result.commit).toBeUndefined();
    expect(result.body).toMatchObject({
      action: 'HOLD',
      allocationChange: 'none',
      actionReason: { code: 'no_change_proposed' },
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
  } finally {
    store.close();
  }
});
