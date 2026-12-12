import { validateCitations } from './citations.js';
import type { SignalCard } from './collector.js';
import type { StrategySpec } from './strategy-spec.js';

export type Stance = 'OVERWEIGHT' | 'NEUTRAL' | 'AVOID';
type Band = StrategySpec['bands']['marketOpen'];

export interface ComparisonSnapshot {
  readonly observedAt: string;
  readonly isMarketOpen: boolean;
  readonly cards: readonly SignalCard[];
}

export interface Assessment {
  readonly ticker: string;
  readonly stance: Stance;
  readonly band: Band;
  readonly reason:
    | 'entry_threshold'
    | 'avoid_threshold'
    | 'inside_band'
    | 'nav_unavailable'
    | 'spot_unavailable'
    | 'spread_unavailable'
    | 'circuit_breaker';
  readonly rationale: string;
  readonly evidenceIds: readonly string[];
  readonly spreadBps: number | null;
  readonly navObservedAt: string | null;
  readonly spotObservedAt: string | null;
  readonly spotMinusNavMs: number | null;
  readonly validUntil: string | null;
  readonly comparison: 'point_in_time' | 'persistent' | 'unavailable';
  readonly persistentSince?: string;
}

export interface EvidenceBundle extends ComparisonSnapshot {
  readonly spec: StrategySpec;
  readonly canUpdate: boolean;
  readonly blockers: readonly string[];
  readonly stance: Readonly<Record<string, Stance>>;
  readonly assessments: readonly Assessment[];
  readonly citations: Readonly<Record<string, SignalCard>>;
  readonly validUntil: string | null;
}

const bucketMs = 5 * 60_000;

function isFresh(observedAt: string | undefined, now: number, limit: number) {
  const age = observedAt ? now - Date.parse(observedAt) : Infinity;
  return age >= 0 && age < limit;
}

function rationale(reason: Assessment['reason'], band: Band, value?: number) {
  const spread = value !== undefined && value > 0 ? `+${value}` : value;
  switch (reason) {
    case 'entry_threshold':
      return `${spread} bps meets the entry threshold of −${band.entryBps} bps.`;
    case 'avoid_threshold':
      return `${spread} bps meets the avoid threshold of +${band.exitBps} bps.`;
    case 'inside_band':
      return `${spread} bps is within the neutral band between −${band.entryBps} and +${band.exitBps} bps.`;
    case 'nav_unavailable':
      return 'The NAV is too old for execution, missing, or future-dated.';
    case 'spot_unavailable':
      return 'The spot observation is stale, missing, or future-dated.';
    case 'spread_unavailable':
      return 'A cited spread is unavailable.';
    case 'circuit_breaker':
      return `${spread} bps exceeds the ${band.maxBps} bps circuit breaker in absolute terms.`;
  }
}

function assess(
  spec: StrategySpec,
  ticker: string,
  snapshot: ComparisonSnapshot,
  ids: string,
): { assessment: Assessment; blockers: string[] } {
  const band = snapshot.isMarketOpen
    ? spec.bands.marketOpen
    : spec.bands.offHours;
  const now = Date.parse(snapshot.observedAt);
  const find = (metric: string) =>
    snapshot.cards.findIndex(
      (card) => card.ticker === ticker && card.metric === metric,
    );
  const navIndex = find('nav_price');
  const spreadIndex = find('dislocation_bps');
  const spotIndex = find('dex_spot');
  const nav = snapshot.cards[navIndex];
  const spread = snapshot.cards[spreadIndex];
  // A generic collector can cite the spot time on its spread card.
  const spot = snapshot.cards[spotIndex] ?? spread;
  const navLimit = spec.staleNavMinutes * 60_000;
  const spotLimit =
    Math.min(
      spec.targetTtlMinutes,
      spec.staleSpotMinutes ?? spec.targetTtlMinutes,
    ) * 60_000;
  const freshNav = isFresh(nav?.observedAt, now, navLimit);
  const freshSpot = isFresh(spot?.observedAt, now, spotLimit);
  const blockers: string[] = [];
  if (!freshNav) blockers.push(`${ticker}: stale or missing NAV`);
  if (spot && !freshSpot) blockers.push(`${ticker}: stale or missing spot`);
  if (!spread || Math.abs(spread.value) > band.maxBps)
    blockers.push(`${ticker}: missing spread or circuit breaker`);

  let reason: Assessment['reason'] = 'inside_band';
  let stance: Stance = 'NEUTRAL';
  if (!freshNav) reason = 'nav_unavailable';
  else if (!spread) reason = 'spread_unavailable';
  else if (!freshSpot) reason = 'spot_unavailable';
  else if (Math.abs(spread.value) > band.maxBps) reason = 'circuit_breaker';
  else if (spread.value <= -band.entryBps) {
    reason = 'entry_threshold';
    stance = 'OVERWEIGHT';
  } else if (spread.value >= band.exitBps) {
    reason = 'avoid_threshold';
    stance = 'AVOID';
  }

  const navTime = nav ? Date.parse(nav.observedAt) : null;
  const spotTime = spot ? Date.parse(spot.observedAt) : null;
  return {
    blockers,
    assessment: {
      ticker,
      stance,
      band,
      reason,
      rationale: rationale(reason, band, spread?.value),
      evidenceIds: [spreadIndex, navIndex, spotIndex]
        .filter((index) => index >= 0)
        .map((index) => `${ids}${index}`),
      spreadBps: spread?.value ?? null,
      navObservedAt: nav?.observedAt ?? null,
      spotObservedAt: spot?.observedAt ?? null,
      spotMinusNavMs:
        navTime !== null && spotTime !== null ? spotTime - navTime : null,
      validUntil:
        freshNav && freshSpot && navTime !== null && spotTime !== null
          ? new Date(
              Math.min(navTime + navLimit, spotTime + spotLimit),
            ).toISOString()
          : null,
      comparison: spread ? 'point_in_time' : 'unavailable',
    },
  };
}

function withHistory(
  spec: StrategySpec,
  current: ComparisonSnapshot,
  assessment: Assessment,
  history: readonly ComparisonSnapshot[],
): Assessment {
  if (!assessment.spotObservedAt || assessment.stance === 'NEUTRAL')
    return assessment;
  const spotTime = Date.parse(assessment.spotObservedAt);
  const latest = Math.floor(spotTime / bucketMs);
  const samples = history.flatMap((snapshot, index) => {
    if (!snapshot.cards.some((card) => card.ticker === assessment.ticker))
      return [];
    const item = assess(
      spec,
      assessment.ticker,
      snapshot,
      `h${index}:`,
    ).assessment;
    const spot = item.spotObservedAt
      ? Date.parse(item.spotObservedAt)
      : Date.parse(snapshot.observedAt);
    return Math.floor(spot / bucketMs) >= latest - 2 && spot < spotTime
      ? [{ snapshot, item, spot, bucket: Math.floor(spot / bucketMs) }]
      : [];
  });
  if (
    samples.some(
      ({ snapshot, item }) =>
        snapshot.isMarketOpen !== current.isMarketOpen ||
        item.stance !== assessment.stance,
    ) ||
    !samples.some(({ bucket }) => bucket === latest - 2) ||
    !samples.some(({ bucket }) => bucket === latest - 1) ||
    new Set(
      [
        assessment.navObservedAt,
        ...samples.map(({ item }) => item.navObservedAt),
      ].map((at) => Date.parse(at ?? '')),
    ).size < 2
  )
    return assessment;
  const persistentSince = new Date(
    Math.min(...samples.map(({ spot }) => spot)),
  ).toISOString();
  return {
    ...assessment,
    comparison: 'persistent',
    persistentSince,
    evidenceIds: [
      ...assessment.evidenceIds,
      ...samples.flatMap(({ item }) => item.evidenceIds),
    ],
  };
}

export function buildEvidence(
  input: ComparisonSnapshot & {
    spec: StrategySpec;
    history?: readonly ComparisonSnapshot[];
  },
): EvidenceBundle {
  const { spec, cards, observedAt, isMarketOpen, history = [] } = input;
  validateCitations(cards);
  for (const snapshot of history) {
    validateCitations(snapshot.cards);
    if (!Number.isFinite(Date.parse(snapshot.observedAt)))
      throw new Error('Invalid history timestamp');
  }
  if (!Number.isFinite(Date.parse(observedAt)))
    throw new Error('Invalid evidence timestamp');
  const blockers: string[] = [];
  if (!isMarketOpen && !spec.allowOffHoursRebalance)
    blockers.push('Market closed');

  const assessments = spec.basket.map((ticker) => {
    const result = assess(spec, ticker, input, 'e');
    blockers.push(...result.blockers);
    return withHistory(spec, input, result.assessment, history);
  });
  const citations = Object.fromEntries([
    ...cards.map((card, index) => [`e${index}`, card] as const),
    ...history.flatMap((snapshot, index) =>
      snapshot.cards.map(
        (card, cardIndex) => [`h${index}:${cardIndex}`, card] as const,
      ),
    ),
  ]);
  const deadlines = assessments.flatMap(({ validUntil }) => validUntil ?? []);
  return {
    spec,
    cards,
    observedAt,
    isMarketOpen,
    assessments,
    citations,
    stance: Object.fromEntries(
      assessments.map(({ ticker, stance }) => [ticker, stance]),
    ),
    canUpdate: blockers.length === 0,
    blockers,
    validUntil:
      deadlines.length === assessments.length
        ? (deadlines.sort()[0] ?? null)
        : null,
  };
}
