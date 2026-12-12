export const AGENT_CORE_VERSION = '0.1.0' as const;

export {
  type Investigation,
  type InvestigationMetrics,
  investigate,
  type ToolTrace,
} from './agent.js';
export { shadowTarget, targetPolicyReason } from './allocation.js';
export { hasValidSourceUrl, validateCitations } from './citations.js';
export type { SignalCard, SignalCollector } from './collector.js';
export {
  type Assessment,
  buildEvidence,
  type ComparisonSnapshot,
  type EvidenceBundle,
  type Stance,
} from './gate.js';
export {
  GRADE_HOURS,
  type Grade,
  type GradeHour,
  gradeOutcome,
  type MarketMark,
  scoreToolDirections,
  toolScoreboard,
} from './grader.js';
export {
  createModel,
  LLM_PROVIDERS,
  PROVIDER_KEY_NAMES,
} from './model-provider.js';
export { type StrategySpec, strategySpecSchema } from './strategy-spec.js';
