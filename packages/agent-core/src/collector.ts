export interface SignalCard {
  readonly toolId: string;
  readonly ticker: string;
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
  readonly direction: 'bullish' | 'bearish' | 'neutral';
  readonly confidence: number;
  readonly sourceUrl: string;
  readonly relatedSourceUrls?: readonly string[];
  readonly observedAt: string;
}

export interface SignalCollector<Context> {
  readonly id: string;
  collect(
    context: Context,
  ): Promise<readonly SignalCard[]> | readonly SignalCard[];
}
