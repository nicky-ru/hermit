import type { SignalCard } from './collector.js';

export function hasValidSourceUrl({
  sourceUrl,
}: Pick<SignalCard, 'sourceUrl'>): boolean {
  try {
    const url = new URL(sourceUrl);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function validateCitations(cards: readonly SignalCard[]): void {
  for (const card of cards) {
    if (
      !Number.isFinite(card.value) ||
      !Number.isFinite(card.confidence) ||
      card.confidence < 0 ||
      card.confidence > 1 ||
      !Number.isFinite(Date.parse(card.observedAt)) ||
      !hasValidSourceUrl(card) ||
      card.relatedSourceUrls?.some(
        (sourceUrl) => !hasValidSourceUrl({ sourceUrl }),
      )
    ) {
      throw new Error(
        `Invalid cited signal: ${card.toolId}/${card.ticker}/${card.metric}`,
      );
    }
  }
}
