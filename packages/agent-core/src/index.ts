export const AGENT_CORE_VERSION = '0.1.0' as const;

export interface SignalCard {
  readonly toolId: string;
  readonly ticker: string;
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
  readonly direction: 'bullish' | 'bearish' | 'neutral';
  readonly confidence: number;
  readonly sourceUrl: string;
  readonly observedAt: string;
}

export function hasValidSourceUrl(card: SignalCard): boolean {
  try {
    const parsed = new URL(card.sourceUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
