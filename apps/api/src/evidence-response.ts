import type { SignalCard, ToolTrace } from '@hermit/agent-core';
import type { ResearchObservation } from './research-history.js';
import type { TxRecord } from './store.js';

const categories = new Map([
  ['inspectPoolDepth', 'liquidity'],
  ['checkCorporateActions', 'issuer'],
  ['searchCatalystNews', 'catalysts'],
  ['queryTrackRecord', 'track_record'],
]);

export function toolCategory(toolId: string) {
  return categories.get(toolId) ?? 'research';
}

export function summarizeTools(trace: readonly ToolTrace[]) {
  const summary = new Map<
    string,
    { category: string; calls: number; failed: number; observations: number }
  >();
  for (const step of trace) {
    const category = toolCategory(step.toolId);
    const row = summary.get(category) ?? {
      category,
      calls: 0,
      failed: 0,
      observations: 0,
    };
    row.calls++;
    if (step.failed) row.failed++;
    row.observations += step.signals?.length ?? 0;
    summary.set(category, row);
  }
  return [...summary.values()].map(
    ({ category, calls, failed, observations }) => ({
      category,
      calls,
      observations,
      status:
        failed === 0
          ? ('completed' as const)
          : failed === calls
            ? ('failed' as const)
            : ('partial' as const),
    }),
  );
}

export function citedObservation(card: SignalCard) {
  return {
    ticker: card.ticker,
    toolId: card.toolId,
    metric: card.metric,
    value: card.value,
    unit: card.unit,
    observedAt: card.observedAt,
    direction: card.direction,
    confidence: card.confidence,
    sourceUrl: card.sourceUrl,
    ...(card.relatedSourceUrls
      ? { relatedSourceUrls: card.relatedSourceUrls }
      : {}),
  };
}

export function paidHeadlines(trace: readonly ToolTrace[]) {
  return trace.flatMap(({ toolId, input, output }) => {
    if (
      toolId !== 'searchCatalystNews' ||
      !input ||
      typeof input !== 'object' ||
      !('ticker' in input) ||
      typeof input.ticker !== 'string' ||
      !output ||
      typeof output !== 'object' ||
      !('headlines' in output) ||
      !Array.isArray(output.headlines)
    )
      return [];
    const ticker = input.ticker;
    return output.headlines.flatMap((item: unknown) => {
      if (
        !item ||
        typeof item !== 'object' ||
        !('title' in item) ||
        typeof item.title !== 'string' ||
        !('observedAt' in item) ||
        typeof item.observedAt !== 'string' ||
        !Number.isFinite(Date.parse(item.observedAt)) ||
        !('sourceUrl' in item) ||
        typeof item.sourceUrl !== 'string'
      )
        return [];
      const { title, observedAt, sourceUrl } = item;
      try {
        const url = new URL(sourceUrl);
        return url.protocol === 'https:' && !url.username && !url.password
          ? [{ ticker, title, observedAt, sourceUrl }]
          : [];
      } catch {
        return [];
      }
    });
  });
}

export function publicHistory(
  sample: ResearchObservation,
  availableThrough: string,
) {
  const {
    ticker,
    bucket,
    observedAt,
    collectedAt,
    spotBlockNumber,
    stance,
    isMarketOpen,
    cards,
    mark,
  } = sample;
  return {
    ticker,
    bucket,
    observedAt,
    collectedAt,
    spotBlockNumber,
    stance,
    isMarketOpen,
    cards: cards
      .filter(
        (card) => Date.parse(card.observedAt) <= Date.parse(availableThrough),
      )
      .map(citedObservation),
    mark:
      mark &&
      cards.every(
        (card) => Date.parse(card.observedAt) <= Date.parse(availableThrough),
      )
        ? {
            ticker: mark.ticker,
            price: mark.price,
            spreadBps: mark.spreadBps,
            sourceUrl: mark.sourceUrl,
          }
        : null,
  };
}

export function publicTx(tx: TxRecord) {
  return {
    network: tx.network,
    hash: tx.hash,
    kind: tx.kind,
    block: tx.block,
    epoch: tx.epoch,
    swapsCount: tx.swapsCount,
    logIndex: tx.logIndex,
    treasury: tx.treasury,
    netFundingUsdc: tx.netFundingUsdc,
    sourceTxHash: tx.sourceTxHash,
    thesisHash: tx.thesisHash,
    trade: tx.trade && {
      asset: tx.trade.asset,
      side: tx.trade.side,
      rawTokens: tx.trade.rawTokens,
      rawUsdc: tx.trade.rawUsdc,
    },
  };
}

export async function boundedRead<T>(
  load: () => Promise<T>,
  timeoutMs: number,
): Promise<T | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load(),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), timeoutMs).unref();
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
