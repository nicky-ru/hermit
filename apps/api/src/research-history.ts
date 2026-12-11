import {
  type ComparisonSnapshot,
  GRADE_HOURS,
  type MarketMark,
  type Stance,
} from '@hermit/agent-core';

export const observationBucketMs = 300_000;
export const researchWindowMs = 30 * 86_400_000;

export interface ResearchObservation extends ComparisonSnapshot {
  readonly ticker: string;
  readonly collectedAt?: string;
  readonly bucket: number;
  readonly spotBlockNumber: string | null;
  readonly stance: Stance;
  readonly mark: MarketMark | null;
}

function convergence(entry: MarketMark, mark: MarketMark) {
  return Math.abs(entry.spreadBps) - Math.abs(mark.spreadBps);
}

export function summarizeHistory(samples: readonly ResearchObservation[]) {
  const usable = samples.flatMap((sample) =>
    sample.mark
      ? [{ ...sample, mark: sample.mark, time: Date.parse(sample.observedAt) }]
      : [],
  );
  const orderedSpreads = usable
    .map(({ mark }) => mark.spreadBps)
    .sort((a, b) => a - b);
  const middle = Math.floor(orderedSpreads.length / 2);
  const typicalSpreadBps =
    orderedSpreads.length === 0
      ? null
      : ((orderedSpreads[middle] ?? 0) +
          (orderedSpreads[Math.floor((orderedSpreads.length - 1) / 2)] ?? 0)) /
        2;

  let previous: ResearchObservation | undefined;
  let startedAt: string | undefined;
  let closed = 0;
  let elapsedMs = 0;
  let interrupted = 0;
  for (const sample of samples) {
    const contiguous =
      previous &&
      sample.bucket === previous.bucket + 1 &&
      sample.isMarketOpen === previous.isMarketOpen &&
      sample.mark;
    if (
      !contiguous ||
      (sample.stance !== 'NEUTRAL' && sample.stance !== previous?.stance)
    ) {
      if (startedAt) interrupted++;
      startedAt = undefined;
    }
    if (contiguous && startedAt && sample.stance === 'NEUTRAL') {
      elapsedMs += Date.parse(sample.observedAt) - Date.parse(startedAt);
      closed++;
      startedAt = undefined;
    }
    if (sample.mark && sample.stance !== 'NEUTRAL')
      startedAt ??= sample.observedAt;
    previous = sample;
  }

  return {
    observations: samples.length,
    usableObservations: usable.length,
    typicalSpreadBps,
    thresholds: {
      overweight: usable.filter(({ stance }) => stance === 'OVERWEIGHT').length,
      avoid: usable.filter(({ stance }) => stance === 'AVOID').length,
    },
    gaps: samples.reduce((count, sample, index) => {
      const prior = samples[index - 1];
      return (
        count + (prior ? Math.max(0, sample.bucket - prior.bucket - 1) : 0)
      );
    }, 0),
    closures: {
      completed: closed,
      interrupted,
      open: Boolean(startedAt),
      meanMs: closed ? elapsedMs / closed : null,
    },
    horizons: GRADE_HOURS.map((hours) => {
      let later = 0;
      let samples = 0;
      let net = 0;
      let directionalSamples = 0;
      let improved = 0;
      for (const entry of usable) {
        const due = entry.time + hours * 3_600_000;
        while (later < usable.length && (usable[later]?.time ?? Infinity) < due)
          later++;
        const mark = usable[later];
        if (!mark || mark.time >= due + 900_000) continue;
        const change = convergence(entry.mark, mark.mark);
        samples++;
        net += change;
        if (entry.stance !== 'NEUTRAL') {
          directionalSamples++;
          if (change > 0) improved++;
        }
      }
      return {
        hours,
        samples,
        directionalSamples,
        improved,
        meanConvergenceBps: samples ? net / samples : null,
      };
    }),
  };
}

export interface ResearchSummary {
  readonly ticker: string;
  readonly observedAt: string;
  readonly summary: ReturnType<typeof summarizeHistory>;
}
