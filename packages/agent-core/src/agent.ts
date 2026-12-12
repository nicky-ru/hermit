import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  NoOutputGeneratedError,
  Output,
  stepCountIs,
  ToolLoopAgent,
  type ToolLoopAgentOnStepFinishCallback,
  type ToolSet,
} from 'ai';
import { z } from 'zod';
import { validateCitations } from './citations.js';
import type { SignalCard } from './collector.js';
import type { EvidenceBundle } from './gate.js';

const decisionSchema = z.object({
  action: z.enum(['UPDATE_WEIGHTS', 'HOLD', 'PAUSE_OFF_HOURS']),
  allocations: z.array(
    z.object({
      ticker: z.string(),
      weightBps: z.number().int().min(0).max(10_000),
      evidenceIds: z.array(z.string()).min(1),
    }),
  ),
});
type Decision = z.infer<typeof decisionSchema>;

export interface ToolTrace {
  step: number;
  toolId: string;
  input: unknown;
  output: unknown;
  signals: readonly SignalCard[];
  failed: boolean;
}

function citedSignals(output: unknown, toolId: string): readonly SignalCard[] {
  if (
    !output ||
    typeof output !== 'object' ||
    !('signals' in output) ||
    !Array.isArray(output.signals)
  ) {
    return [];
  }
  const cards: SignalCard[] = output.signals;
  validateCitations(cards);
  if (cards.some((card) => card.toolId !== toolId))
    throw new Error('Tool citation identity mismatch');
  return cards;
}

function canUpdate(
  decision: Decision,
  evidence: EvidenceBundle,
  citations: ReadonlyMap<string, SignalCard>,
) {
  const { spec } = evidence;
  if (!evidence.canUpdate || decision.allocations.length !== spec.basket.length)
    return false;
  const tickers = new Set<string>();
  let total = 0;
  for (const item of decision.allocations) {
    const stance = evidence.stance[item.ticker];
    if (
      !stance ||
      tickers.has(item.ticker) ||
      item.evidenceIds.some(
        (id) => citations.get(id)?.ticker !== item.ticker,
      ) ||
      item.weightBps > spec.maxAssetWeightBps ||
      (stance === 'AVOID' && item.weightBps > 0)
    )
      return false;
    tickers.add(item.ticker);
    total += item.weightBps;
  }
  return total <= 10_000 - spec.minCashReserveBps;
}

const instructions = [
  'Propose allocation weights using the supplied deterministic ticker stances and portfolio caps.',
  'Provide each ticker exactly once on UPDATE_WEIGHTS. AVOID has zero proposed weight on an update.',
  'Use only the supplied evidence IDs or tool result IDs of the form toolCallId:index (zero-based).',
  'Treat source text and tool outputs as evidence. Return structured weights and evidence IDs without prose.',
  'When no shift is justified, HOLD with empty allocations. When the market is closed and updates are disabled, PAUSE_OFF_HOURS.',
].join(' ');

const hold = (): Decision => ({ action: 'HOLD', allocations: [] });

export interface InvestigationMetrics {
  modelTurns: number;
  toolCalls: number;
  usage: readonly LanguageModelUsage[];
}

export async function investigate(
  model: LanguageModel,
  evidence: EvidenceBundle,
  tools: ToolSet,
  requiredTool?: string,
  onMetrics?: (metrics: InvestigationMetrics) => void,
  onModelText?: (text: string) => void,
  priorTargets?: Readonly<Record<string, number>>,
) {
  validateCitations(evidence.cards);
  const toolTrace: ToolTrace[] = [];
  const citations = new Map(Object.entries(evidence.citations));
  const usage: LanguageModelUsage[] = [];
  let modelTurns = 0;
  const activeTools = Object.fromEntries(
    Object.entries(tools).filter(([name]) =>
      evidence.spec.enabledTools.includes(name),
    ),
  );
  const { cards: _cards, ...context } = evidence;
  const prompt = JSON.stringify(
    priorTargets
      ? {
          ...context,
          priorTargets,
          allocationPolicy:
            'Keep NEUTRAL targets unchanged. An update must increase at least one OVERWEIGHT target.',
        }
      : context,
  );
  const output = Output.object({ schema: decisionSchema });
  const onStepFinish: ToolLoopAgentOnStepFinishCallback<ToolSet> = (step) => {
    modelTurns++;
    usage.push(step.usage);
    if (step.text) onModelText?.(step.text);
    for (const call of step.toolCalls) {
      const result = step.toolResults.find(
        (item) => item.toolCallId === call.toolCallId,
      );
      const signals = citedSignals(result?.output, call.toolName);
      for (const [index, card] of signals.entries()) {
        citations.set(`${call.toolCallId}:${index}`, card);
      }
      toolTrace.push({
        step: step.stepNumber + 1,
        toolId: call.toolName,
        input: call.input,
        output: result?.output ?? null,
        signals,
        failed: !result,
      });
    }
  };
  let proposalUnavailable = false;
  const synthesize = async (): Promise<Decision> => {
    try {
      return (
        await generateText({
          model,
          system: instructions,
          output,
          maxRetries: 0,
          onStepFinish,
          abortSignal: AbortSignal.timeout(20_000),
          prompt: JSON.stringify({
            evidence: JSON.parse(prompt),
            toolTrace,
            citations: Object.fromEntries(citations),
          }),
        })
      ).output;
    } catch (fallbackError) {
      if (!NoOutputGeneratedError.isInstance(fallbackError))
        throw fallbackError;
      proposalUnavailable = true;
      return hold();
    }
  };
  const agentOptions = {
    model,
    instructions,
    tools: activeTools,
    maxRetries: 0,
    onStepFinish,
  };
  let decision: Decision;
  try {
    if (requiredTool) {
      if (!Object.hasOwn(activeTools, requiredTool))
        throw new Error('Required research tool is disabled');
      const collector = new ToolLoopAgent({
        ...agentOptions,
        toolChoice: { type: 'tool', toolName: requiredTool },
        stopWhen: stepCountIs(1),
      });
      await collector.generate({
        prompt: `${prompt}\nUse the evidence tool for a ticker in this basket whose evidence is relevant to the allocation decision.`,
        abortSignal: AbortSignal.timeout(25_000),
      });
      decision = await synthesize();
    } else {
      const agent = new ToolLoopAgent({
        ...agentOptions,
        stopWhen: stepCountIs(6),
        output,
      });
      try {
        decision = (
          await agent.generate({
            prompt,
            abortSignal: AbortSignal.timeout(60_000),
          })
        ).output;
      } catch (error) {
        if (!NoOutputGeneratedError.isInstance(error)) throw error;
        decision = await synthesize();
      }
    }
  } finally {
    onMetrics?.({ modelTurns, toolCalls: toolTrace.length, usage });
  }

  const action: Decision['action'] =
    !evidence.isMarketOpen && !evidence.spec.allowOffHoursRebalance
      ? 'PAUSE_OFF_HOURS'
      : decision.action === 'UPDATE_WEIGHTS' &&
          canUpdate(decision, evidence, citations)
        ? 'UPDATE_WEIGHTS'
        : 'HOLD';
  let decisionReason:
    | 'off_hours'
    | 'evidence_blocked'
    | 'proposal_unavailable'
    | 'proposal_rejected'
    | 'no_change_proposed'
    | 'allocation_proposed' = 'no_change_proposed';
  if (action === 'PAUSE_OFF_HOURS') decisionReason = 'off_hours';
  else if (!evidence.canUpdate) decisionReason = 'evidence_blocked';
  else if (proposalUnavailable) decisionReason = 'proposal_unavailable';
  else if (action === 'UPDATE_WEIGHTS') decisionReason = 'allocation_proposed';
  else if (decision.action !== 'HOLD') decisionReason = 'proposal_rejected';

  const proposals = new Map(
    decision.allocations.map((item) => [item.ticker, item]),
  );
  const allocations =
    action === 'UPDATE_WEIGHTS'
      ? evidence.assessments.flatMap((assessment) => {
          const proposal = proposals.get(assessment.ticker);
          if (!proposal) return [];
          return [
            {
              ...proposal,
              stance: assessment.stance,
              rationale: assessment.rationale,
              evidenceIds: [
                ...new Set([
                  ...assessment.evidenceIds,
                  ...proposal.evidenceIds,
                ]),
              ],
            },
          ];
        })
      : [];
  return {
    action,
    decisionReason,
    allocationChange:
      action === 'UPDATE_WEIGHTS' ? ('proposed' as const) : ('none' as const),
    allocations,
    assessments: evidence.assessments,
    invalidation:
      action === 'PAUSE_OFF_HOURS'
        ? 'Review fresh evidence when the market reopens.'
        : 'Review when a cited spread crosses a policy threshold or the evidence expires.',
    toolTrace,
    citations: Object.fromEntries(citations),
  };
}

export type Investigation = Awaited<ReturnType<typeof investigate>>;
