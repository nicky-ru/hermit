import { tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { investigate } from './agent.js';
import { validateCitations } from './citations.js';
import type { SignalCard } from './collector.js';
import { buildEvidence } from './gate.js';
import { gradeOutcome, toolScoreboard } from './grader.js';
import { createModel } from './model-provider.js';
import { strategySpecSchema } from './strategy-spec.js';

const band = { entryBps: 50, exitBps: 20, maxBps: 250 };
const spec = strategySpecSchema.parse({
  name: 'Test basket',
  basket: ['TEST'],
  bands: { marketOpen: band, offHours: band },
  maxAssetWeightBps: 5000,
  minCashReserveBps: 1000,
  staleNavMinutes: 60,
  targetTtlMinutes: 30,
  allowOffHoursRebalance: false,
  enabledCollectors: ['oracle'],
  enabledTools: ['depth'],
});
const observedAt = new Date(86_400_000).toISOString();
const sourceUrl = 'https://example.com/quotes';
const cards: SignalCard[] = [
  {
    ticker: 'TEST',
    toolId: 'oracle',
    metric: 'nav_price',
    unit: 'USD',
    value: 100,
    observedAt,
    sourceUrl,
    confidence: 1,
    direction: 'neutral',
  },
  {
    ticker: 'TEST',
    toolId: 'spread',
    metric: 'dislocation_bps',
    unit: 'bps',
    value: -75,
    observedAt,
    sourceUrl,
    confidence: 1,
    direction: 'bullish',
  },
];
const open = buildEvidence({ spec, cards, observedAt, isMarketOpen: true });
const goodDecision = {
  action: 'UPDATE_WEIGHTS',
  allocations: [
    {
      ticker: 'TEST',
      stance: 'OVERWEIGHT',
      weightBps: 2000,
      rationale: 'Discount to the reference.',
      evidenceIds: ['e1'],
    },
  ],
  invalidation: 'Review when the discount closes.',
};
const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

function decisionModel(decision: unknown) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text: JSON.stringify(decision) }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

describe('deterministic gate', () => {
  it('checks stale NAV, circuit breakers, and off-hours before permitting writes', () => {
    expect(open).toMatchObject({
      stance: { TEST: 'OVERWEIGHT' },
      canUpdate: true,
    });
    expect(
      buildEvidence({ spec, cards, observedAt, isMarketOpen: false }).canUpdate,
    ).toBe(false);
    expect(
      buildEvidence({
        spec,
        cards,
        observedAt: new Date(2 * 86_400_000).toISOString(),
        isMarketOpen: true,
      }).blockers,
    ).toEqual(['TEST: stale or missing NAV']);
    expect(
      buildEvidence({
        spec,
        cards: cards.map((card) =>
          card.metric === 'dislocation_bps' ? { ...card, value: 251 } : card,
        ),
        observedAt,
        isMarketOpen: true,
      }).canUpdate,
    ).toBe(false);
  });

  it('rejects invalid URLs and non-finite numeric claims', () => {
    expect(() =>
      validateCitations(
        cards.map((card) => ({ ...card, sourceUrl: 'javascript:alert()' })),
      ),
    ).toThrow();
    expect(() =>
      validateCitations(cards.map((card) => ({ ...card, value: Infinity }))),
    ).toThrow();
  });
});

describe('ToolLoopAgent execution', () => {
  it('collects required evidence through a real tool step before structured synthesis', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      async doGenerate(options) {
        calls++;
        if (calls === 1) {
          expect(options.toolChoice).toEqual({
            type: 'tool',
            toolName: 'depth',
          });
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'depth-proof',
                toolName: 'depth',
                input: '{"ticker":"TEST"}',
              },
            ],
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
            warnings: [],
          };
        }
        expect(options.tools ?? []).toHaveLength(0);
        expect(JSON.stringify(options.prompt)).toContain('depth-proof:0');
        return {
          content: [{ type: 'text', text: JSON.stringify(goodDecision) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    const result = await investigate(
      model,
      open,
      {
        depth: tool({
          description: 'Depth',
          inputSchema: z.object({ ticker: z.string() }),
          execute: () => ({
            signals: cards
              .slice(0, 1)
              .map((card) => ({ ...card, toolId: 'depth' })),
          }),
        }),
      },
      'depth',
    );
    expect(calls).toBe(2);
    expect(result.action).toBe('UPDATE_WEIGHTS');
    expect(result.toolTrace).toMatchObject([
      { toolId: 'depth', failed: false },
    ]);
  });

  it('preserves a cited structured decision and vetoes an over-cap or uncited result', async () => {
    expect(
      await investigate(decisionModel(goodDecision), open, {}),
    ).toMatchObject(goodDecision);
    const item = goodDecision.allocations[0];
    for (const changes of [
      { weightBps: 5001 },
      { rationale: 'Discount of 75 bps' },
      { evidenceIds: ['fake'] },
    ]) {
      const decision = {
        ...goodDecision,
        allocations: [{ ...item, ...changes }],
      };
      expect(
        (await investigate(decisionModel(decision), open, {})).action,
      ).toBe('HOLD');
    }
  });

  it('blocks commits when the market is closed', async () => {
    const evidence = buildEvidence({
      spec,
      cards,
      isMarketOpen: false,
      observedAt,
    });
    const result = await investigate(decisionModel(goodDecision), evidence, {});
    expect(result).toMatchObject({
      action: 'PAUSE_OFF_HOURS',
      allocations: [{ weightBps: 0 }],
    });
  });

  it('runs six tool steps and synthesizes once without tools over the accumulated trace', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      async doGenerate(options) {
        calls++;
        if (calls === 7) {
          expect(options.tools ?? []).toHaveLength(0);
          expect(JSON.stringify(options.prompt)).toContain('d6:0');
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ...goodDecision,
                  allocations: [
                    { ...goodDecision.allocations[0], evidenceIds: ['d6:0'] },
                  ],
                }),
              },
            ],
            finishReason: { unified: 'stop', raw: undefined },
            usage,
            warnings: [],
          };
        }
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `d${calls}`,
              toolName: 'depth',
              input: '{"ticker":"TEST"}',
            },
          ],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    const result = await investigate(model, open, {
      depth: tool({
        description: 'Depth',
        inputSchema: z.object({ ticker: z.string() }),
        execute: () => ({
          signals: cards
            .map((card) => ({ ...card, toolId: 'depth' }))
            .slice(0, 1),
        }),
      }),
    });
    expect(calls).toBe(7);
    expect(result.toolTrace).toHaveLength(6);
    expect(result.action).toBe('UPDATE_WEIGHTS');
    expect(result.citations['d6:0']).toMatchObject({ sourceUrl });
  });
});

it('grades mark-to-market returns, spread convergence, and directional tool hits', () => {
  const entry = { ticker: 'TEST', price: 100, spreadBps: -100, sourceUrl };
  const mark = { ...entry, price: 101, spreadBps: -40 };
  const grade = gradeOutcome(entry, mark, 1, observedAt, {
    depth: 'bullish',
    nav: 'bearish',
  });
  expect(grade).toMatchObject({
    returnBps: 100,
    convergenceBps: 60,
    toolHits: { depth: true, nav: false },
  });
  expect(toolScoreboard([grade])).toEqual([
    { tool: 'depth', calls: 1, hits: 1, hitRate: 1 },
    { tool: 'nav', calls: 1, hits: 0, hitRate: 0 },
  ]);
});

it('routes each provider with explicitly supplied credentials', () => {
  for (const provider of [
    'google',
    'openrouter',
    'openai',
    'anthropic',
  ] as const) {
    expect(createModel(provider, 'test-model', 'in-memory-fake')).toMatchObject(
      { modelId: 'test-model' },
    );
    expect(() => createModel(provider, 'test-model', '')).toThrow();
  }
});
