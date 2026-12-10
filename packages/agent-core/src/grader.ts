export const GRADE_HOURS = [1, 4, 24] as const;
export type GradeHour = (typeof GRADE_HOURS)[number];

export interface MarketMark {
  readonly ticker: string;
  readonly price: number;
  readonly spreadBps: number;
  readonly sourceUrl: string;
}

export interface Grade {
  readonly ticker: string;
  readonly horizonHours: GradeHour;
  readonly markedAt: string;
  readonly sourceUrl: string;
  readonly returnBps: number;
  readonly weightedReturnBps?: number;
  readonly convergenceBps: number;
  readonly toolHits: Readonly<Record<string, boolean>>;
}

export function gradeOutcome(
  entry: MarketMark,
  mark: MarketMark,
  horizonHours: GradeHour,
  markedAt: string,
  directions: Readonly<Record<string, 'bullish' | 'bearish'>>,
): Grade {
  if (
    entry.ticker !== mark.ticker ||
    !(entry.price > 0 && mark.price > 0) ||
    ![entry.price, mark.price, entry.spreadBps, mark.spreadBps].every(
      Number.isFinite,
    )
  ) {
    throw new Error('Expected matching positive price marks');
  }
  const returnBps = Math.round(10_000 * (mark.price / entry.price - 1));
  return {
    ticker: mark.ticker,
    horizonHours,
    markedAt,
    sourceUrl: mark.sourceUrl,
    returnBps,
    convergenceBps: Math.abs(entry.spreadBps) - Math.abs(mark.spreadBps),
    toolHits: scoreToolDirections(returnBps, directions),
  };
}

export function scoreToolDirections(
  returnBps: number,
  directions: Readonly<Record<string, 'bullish' | 'bearish'>>,
): Grade['toolHits'] {
  return Object.fromEntries(
    Object.entries(directions).map(([tool, direction]) => [
      tool,
      direction === 'bullish' ? returnBps > 0 : returnBps < 0,
    ]),
  );
}

export function toolScoreboard(grades: readonly Grade[]) {
  const counts = new Map<
    string,
    { tool: string; calls: number; hits: number }
  >();
  for (const grade of grades) {
    for (const [tool, hit] of Object.entries(grade.toolHits)) {
      const count = counts.get(tool) ?? { tool, calls: 0, hits: 0 };
      count.calls++;
      count.hits += Number(hit);
      counts.set(tool, count);
    }
  }
  return [...counts.values()].map((count) => ({
    ...count,
    hitRate: count.hits / count.calls,
  }));
}
