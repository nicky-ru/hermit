import {
  buildEvidence,
  createModel,
  type InvestigationMetrics,
  investigate,
  LLM_PROVIDERS,
  PROVIDER_KEY_NAMES,
  type SignalCard,
  strategySpecSchema,
} from '@hermit/agent-core';
import strategyJson from '@hermit/base-stocks/strategy.default.json' with {
  type: 'json',
};
import { generateText, Output, tool } from 'ai';
import { z } from 'zod';

const providers = z.enum(LLM_PROVIDERS);
const spec = strategySpecSchema.parse(strategyJson);
const at = '2000-01-03T15:00:00.000Z';
const older = '2000-01-03T14:40:00.000Z';
const cases = [
  { name: 'premium', spreads: [38, 0, 27, -30], open: true, navAt: older },
  { name: 'thresholds', spreads: [-50, -49, 24, 25], open: true, navAt: at },
  {
    name: 'circuit_breaker',
    spreads: [-500, 501, 0, 1],
    open: true,
    navAt: at,
  },
  { name: 'off_hours', spreads: [-100, -34, 50, 1], open: false, navAt: at },
] as const;
const rates = z
  .record(
    z.string(),
    z.tuple([z.number().nonnegative(), z.number().nonnegative()]),
  )
  .parse(JSON.parse(process.env.HERMIT_REPLAY_RATES ?? '{}'));
const models = [
  {
    provider: providers.parse(process.env.HERMIT_LLM_PROVIDER),
    name: z.string().min(1).parse(process.env.HERMIT_LLM_MODEL),
  },
  { provider: 'google' as const, name: 'gemini-4-hydrogen' },
];

function card(
  ticker: string,
  metric: string,
  value: number,
  observedAt = at,
  toolId = 'fixture',
): SignalCard {
  return {
    ticker,
    metric,
    value,
    observedAt,
    toolId,
    sourceUrl: 'https://example.com/frozen-evidence',
    direction: 'neutral',
    confidence: 1,
    unit: metric.endsWith('_bps') ? 'bps' : 'USD',
  };
}

async function review(drafts: readonly string[], evidence: unknown) {
  const provider = providers.safeParse(process.env.JEV_PROVIDER);
  const name = process.env.JEV_MODEL;
  const key = process.env.JEV_API_KEY;
  if (!provider.success || !name || !key) return null;
  try {
    return (
      await generateText({
        model: createModel(provider.data, name, key),
        abortSignal: AbortSignal.timeout(20_000),
        maxRetries: 0,
        output: Output.object({
          schema: z.object({ unsupportedClaims: z.array(z.string()) }),
        }),
        system:
          'List unsupported market claims in these offline synthetic drafts, including unsupported persistence. A proposed weight is a proposal.',
        prompt: JSON.stringify({ drafts, evidence }),
      })
    ).output;
  } catch {
    return null;
  }
}

async function replay(
  { provider, name }: (typeof models)[number],
  sample: (typeof cases)[number],
) {
  const key = process.env[PROVIDER_KEY_NAMES[provider]];
  if (!key)
    return {
      model: name,
      fixture: sample.name,
      status: 'credentials_unavailable',
    };
  const evidence = buildEvidence({
    spec,
    observedAt: at,
    isMarketOpen: sample.open,
    cards: spec.basket.flatMap((ticker, index) => {
      const spread = sample.spreads[index] ?? 0;
      return [
        card(ticker, 'nav_price', 100, sample.navAt),
        card(ticker, 'dex_spot', 100 + spread / 100),
        card(ticker, 'dislocation_bps', spread),
      ];
    }),
  });
  const tools = {
    inspectPoolDepth: tool({
      description: 'Read frozen test-lot depth for the requested ticker.',
      inputSchema: z.object({
        ticker: z.enum(['NVDAc', 'AAPLc', 'METAc', 'GOOGLc']),
      }),
      execute: ({ ticker }) => ({
        signals: [
          card(ticker, 'buy_slippage_including_fee', 3, at, 'inspectPoolDepth'),
        ],
      }),
    }),
  };
  const drafts: string[] = [];
  let metrics: InvestigationMetrics | undefined;
  const started = performance.now();
  try {
    const result = await investigate(
      createModel(provider, name, key),
      evidence,
      tools,
      undefined,
      (value) => {
        metrics = value;
      },
      (value) => {
        drafts.push(value);
      },
    );
    const elapsedMs = Math.round(performance.now() - started);
    const inputTokens = metrics?.usage.reduce(
      (sum, value) => sum + (value.inputTokens ?? 0),
      0,
    );
    const outputTokens = metrics?.usage.reduce(
      (sum, value) => sum + (value.outputTokens ?? 0),
      0,
    );
    const rate = rates[name];
    return {
      status: 'ok',
      model: name,
      fixture: sample.name,
      action: result.action,
      consistentStances: result.assessments.filter(
        ({ ticker, stance }) => evidence.stance[ticker] === stance,
      ).length,
      assessments: result.assessments.length,
      draftsWithPersistence: drafts.filter((text) =>
        /persist(?:ent|s|ed|ence)/i.test(text),
      ).length,
      publishedPersistence: result.assessments.filter(
        ({ comparison }) => comparison === 'persistent',
      ).length,
      elapsedMs,
      toolCalls: metrics?.toolCalls,
      modelTurns: metrics?.modelTurns,
      inputTokens,
      outputTokens,
      estimatedUsd:
        rate && inputTokens !== undefined && outputTokens !== undefined
          ? (inputTokens * rate[0] + outputTokens * rate[1]) / 1_000_000
          : null,
      evaluator: await review(drafts, result.citations),
    };
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'statusCode' in error
        ? error.statusCode
        : undefined;
    return {
      model: name,
      fixture: sample.name,
      status: 'provider_error',
      httpStatus: status,
    };
  }
}

for (const sample of cases) {
  const results = await Promise.all(
    models.map((model) => replay(model, sample)),
  );
  for (const result of results) console.log(JSON.stringify(result));
}
