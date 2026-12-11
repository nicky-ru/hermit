import type { EvidenceBundle } from './gate.js';

/** Compute shadow targets from a prior committed portfolio and current policy. */
export function shadowTarget(
  evidence: EvidenceBundle,
  prior: Readonly<Record<string, number>> | undefined,
) {
  if (!evidence.canUpdate || !prior) return undefined;
  const { basket, maxAssetWeightBps, minCashReserveBps } = evidence.spec;
  const eligible = basket.filter(
    (ticker) => evidence.stance[ticker] === 'OVERWEIGHT',
  );
  if (!eligible.length) return undefined;

  const next: Record<string, number> = Object.create(null);
  let budget = 10_000 - minCashReserveBps;
  for (const ticker of basket) {
    const weight = prior[ticker];
    if (weight === undefined || !Number.isSafeInteger(weight) || weight < 0)
      return undefined;
    const neutral = evidence.stance[ticker] === 'NEUTRAL';
    if (neutral && weight > maxAssetWeightBps) return undefined;
    next[ticker] = neutral ? weight : 0;
    if (neutral) budget -= weight;
  }
  const unit = Math.min(
    maxAssetWeightBps,
    Math.floor(budget / eligible.length),
  );
  if (unit <= 0) return undefined;
  for (const ticker of eligible) next[ticker] = unit;
  return basket.some((ticker) => next[ticker] !== prior[ticker])
    ? next
    : undefined;
}
