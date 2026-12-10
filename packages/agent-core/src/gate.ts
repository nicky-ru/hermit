import { validateCitations } from './citations.js';
import type { SignalCard } from './collector.js';
import type { StrategySpec } from './strategy-spec.js';

export type Stance = 'OVERWEIGHT' | 'NEUTRAL' | 'AVOID';

export interface EvidenceBundle {
  readonly spec: StrategySpec;
  readonly observedAt: string;
  readonly isMarketOpen: boolean;
  readonly canUpdate: boolean;
  readonly blockers: readonly string[];
  readonly stance: Readonly<Record<string, Stance>>;
  readonly cards: readonly SignalCard[];
}

export function buildEvidence(input: {
  spec: StrategySpec;
  cards: readonly SignalCard[];
  observedAt: string;
  isMarketOpen: boolean;
}): EvidenceBundle {
  const { spec, cards, observedAt, isMarketOpen } = input;
  validateCitations(cards);
  const now = Date.parse(observedAt);
  if (!Number.isFinite(now)) throw new Error('Invalid evidence timestamp');
  const blockers: string[] = [];
  const stance: Record<string, Stance> = Object.create(null);
  const band = isMarketOpen ? spec.bands.marketOpen : spec.bands.offHours;
  if (!isMarketOpen && !spec.allowOffHoursRebalance)
    blockers.push('Market closed');

  for (const ticker of spec.basket) {
    const metrics = cards.filter((card) => card.ticker === ticker);
    const nav = metrics.find((card) => card.metric === 'nav_price');
    const spread = metrics.find((card) => card.metric === 'dislocation_bps');
    const age = nav ? now - Date.parse(nav.observedAt) : Infinity;
    stance[ticker] = 'NEUTRAL';
    if (age < 0 || age > spec.staleNavMinutes * 60_000) {
      blockers.push(`${ticker}: stale or missing NAV`);
    }
    if (!spread || Math.abs(spread.value) > band.maxBps) {
      blockers.push(`${ticker}: missing spread or circuit breaker`);
      continue;
    }
    if (age >= 0 && age <= spec.staleNavMinutes * 60_000) {
      if (spread.value <= -band.entryBps) stance[ticker] = 'OVERWEIGHT';
      if (spread.value >= band.exitBps) stance[ticker] = 'AVOID';
    }
  }

  return { ...input, stance, canUpdate: blockers.length === 0, blockers };
}
