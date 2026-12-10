import type { Grade, SignalCard } from '@hermit/agent-core';
import { tool } from 'ai';
import { parseUnits } from 'viem';
import { z } from 'zod';
import type { AerodromeReader } from '../aerodrome-reader.js';
import { type StockSnapshot, signal } from '../collectors/index.js';

export function createStockTools(input: {
  snapshot: StockSnapshot;
  aerodrome: Pick<AerodromeReader, 'quoteBuy'>;
  lotUsdc: number;
  trackRecord: (
    ticker: string,
    isMarketOpen: boolean,
  ) => readonly Grade[] | Promise<readonly Grade[]>;
  trackRecordUrl: string;
  news?: (
    ticker: string,
  ) => Promise<readonly { title: string; sourceUrl: string }[]>;
}) {
  const { snapshot, lotUsdc } = input;
  const tickerSchema = z.object({
    ticker: z
      .string()
      .refine((ticker) =>
        snapshot.stocks.some((stock) => stock.symbol === ticker),
      ),
  });
  return {
    inspectPoolDepth: tool({
      description:
        'Read Aerodrome reserves and quote the configured USDC test lot at the snapshot block.',
      inputSchema: tickerSchema,
      async execute({ ticker }) {
        const mark = snapshot.marks.find((item) => item.ticker === ticker);
        if (!mark) return { status: 'No active USDC pool', signals: [] };
        const origin = {
          sourceUrl: mark.sourceUrl,
          observedAt: mark.observedAt,
        };
        const signals: SignalCard[] = [
          signal(
            origin,
            ticker,
            'inspectPoolDepth',
            'quote_reserve',
            mark.quoteReserveUsdc,
            'USDC',
          ),
          signal(
            origin,
            ticker,
            'inspectPoolDepth',
            'quote_lot',
            lotUsdc,
            'USDC',
          ),
        ];
        try {
          const slippage = await input.aerodrome.quoteBuy(
            mark,
            parseUnits(lotUsdc.toString(), 6),
          );
          signals.push(
            signal(
              origin,
              ticker,
              'inspectPoolDepth',
              'buy_slippage_including_fee',
              slippage,
              'bps',
            ),
          );
          return { status: 'Simulated quote', signals };
        } catch {
          return { status: 'The pool could not quote the lot', signals };
        }
      },
    }),
    checkCorporateActions: tool({
      description:
        'Inspect the Coinbase multiplier and available issuer corporate-action metadata.',
      inputSchema: tickerSchema,
      execute({ ticker }) {
        const stock = snapshot.stocks.find((item) => item.symbol === ticker);
        if (!stock) return { signals: [] };
        return {
          sourceUrl: stock.sourceUrl,
          corporateActions: stock.corporate_actions ?? null,
          prospectusUrl: stock.prospectus_url ?? null,
          signals: [
            signal(
              { sourceUrl: stock.sourceUrl, observedAt: snapshot.observedAt },
              ticker,
              'checkCorporateActions',
              'multiplier',
              stock.multiplier,
              'ratio',
            ),
          ],
        };
      },
    }),
    searchCatalystNews: tool({
      description:
        'Request linked catalyst headlines from the configured news source, when available.',
      inputSchema: tickerSchema,
      async execute({ ticker }) {
        if (!input.news)
          return {
            status: 'News source is not configured',
            headlines: [],
            signals: [],
          };
        try {
          return {
            status: 'Available',
            headlines: await input.news(ticker),
            signals: [],
          };
        } catch {
          return {
            status: 'News source unavailable',
            headlines: [],
            signals: [],
          };
        }
      },
    }),
    queryTrackRecord: tool({
      description:
        'Read Hermit’s graded outcomes for this ticker and the current market-hours regime.',
      inputSchema: tickerSchema,
      async execute({ ticker }) {
        const grades = await input.trackRecord(ticker, snapshot.isMarketOpen);
        const origin = {
          observedAt: snapshot.observedAt,
          sourceUrl: input.trackRecordUrl,
        };
        return {
          signals: [
            signal(
              origin,
              ticker,
              'queryTrackRecord',
              'graded_samples',
              grades.length,
              'count',
            ),
            ...grades.map((grade) =>
              signal(
                { observedAt: grade.markedAt, sourceUrl: grade.sourceUrl },
                ticker,
                'queryTrackRecord',
                `marked_return_${grade.horizonHours}h`,
                grade.returnBps,
                'bps',
              ),
            ),
          ],
        };
      },
    }),
  };
}
