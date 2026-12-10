import { randomUUID } from 'node:crypto';
import {
  buildEvidence,
  investigate,
  type MarketMark,
  type StrategySpec,
  toolScoreboard,
} from '@hermit/agent-core';
import {
  type AerodromeReader,
  createStockTools,
  dislocationBps,
  fetchTokenizedStocks,
  type StockSnapshot,
  stockCollectors,
} from '@hermit/base-stocks';
import type { LanguageModel } from 'ai';
import { formatUnits } from 'viem';
import { isRegularMarketHours } from './market-hours.js';
import type { CallSnapshot, Store } from './store.js';
import { hashJson, type Treasury } from './treasury.js';

function marksForGrading(snapshot: StockSnapshot): MarketMark[] {
  return snapshot.marks.flatMap((mark) => {
    const stock = snapshot.stocks.find((item) => item.symbol === mark.ticker);
    return stock?.nav_price
      ? [
          {
            ticker: mark.ticker,
            price: mark.spot,
            spreadBps: dislocationBps(mark.spot, stock.nav_price),
            sourceUrl: mark.sourceUrl,
          },
        ]
      : [];
  });
}

export function createResearch(input: {
  spec: StrategySpec;
  model?: LanguageModel;
  aerodrome: AerodromeReader;
  store: Store;
  treasury: Treasury;
  proofUrl: string;
  stocks?: typeof fetchTokenizedStocks;
  clock?: () => Date;
  requiredTool?: string;
}) {
  const { spec, model, aerodrome, store, treasury, proofUrl } = input;
  const fetchStocks = input.stocks ?? fetchTokenizedStocks;
  const clock = input.clock ?? (() => new Date());
  let cached: { snapshot: StockSnapshot; expiresAt: number } | undefined;
  let inFlight: Promise<StockSnapshot> | undefined;

  async function collect(tickers: readonly string[], snapshot: StockSnapshot) {
    const cards = (
      await Promise.all(
        stockCollectors
          .filter((collector) => spec.enabledCollectors.includes(collector.id))
          .map((collector) => collector.collect(snapshot)),
      )
    ).flat();
    return buildEvidence({
      spec: { ...spec, basket: [...tickers] },
      cards: cards.filter((card) => tickers.includes(card.ticker)),
      observedAt: snapshot.observedAt,
      isMarketOpen: snapshot.isMarketOpen,
    });
  }

  async function snapshot(): Promise<StockSnapshot> {
    if (cached && clock().getTime() < cached.expiresAt) return cached.snapshot;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const stocks = await fetchStocks(spec.basket);
      const market = await aerodrome.read(stocks);
      const now = clock();
      const observedAt = now.toISOString();
      const marketSnapshot = {
        ...market,
        stocks,
        observedAt,
        isMarketOpen: isRegularMarketHours(now),
      };
      cached = { snapshot: marketSnapshot, expiresAt: now.getTime() + 15_000 };
      return marketSnapshot;
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = undefined;
    }
  }

  async function getSignal(ticker: string, market: StockSnapshot) {
    const { cards, stance, blockers, isMarketOpen } = await collect(
      [ticker],
      market,
    );
    const read = (metric: string) =>
      cards.find((card) => card.metric === metric);
    const nav = read('nav_price');
    const navAge = nav
      ? Date.parse(market.observedAt) - Date.parse(nav.observedAt)
      : Infinity;
    return {
      ticker,
      isMarketOpen,
      observedAt: market.observedAt,
      mainnetBlockNumber: market.blockNumber.toString(),
      nav,
      spot: read('dex_spot'),
      spread: read('dislocation_bps'),
      multiplier: read('multiplier'),
      isStaleNav: navAge < 0 || navAge > spec.staleNavMinutes * 60_000,
      stance: stance[ticker],
      blockers,
      citations: cards,
    };
  }

  return {
    snapshot,
    async grade() {
      const market = await snapshot();
      await store.grade(marksForGrading(market), market.observedAt);
    },
    async signal(ticker: string) {
      const signal = await getSignal(ticker, await snapshot());
      if (!signal.nav || !signal.spot)
        throw new Error('Live NAV or Aerodrome spot unavailable');
      return {
        ...signal,
        latestThesisHash: (await store.latestCall(true))?.thesisHash ?? null,
      };
    },
    async brief(id: string) {
      if (!model) throw new Error('Research provider is unavailable');
      const market = await snapshot();
      const evidence = await collect(spec.basket, market);
      if (!evidence.cards.some((card) => card.metric === 'dislocation_bps')) {
        throw new Error('No live dislocations available');
      }
      const tools = createStockTools({
        snapshot: market,
        aerodrome,
        lotUsdc: 0.25,
        trackRecordUrl: proofUrl,
        trackRecord: async (ticker, marketOpen) =>
          (await store.grades(ticker, marketOpen)).slice(0, 12),
      });
      const decision = await investigate(
        model,
        evidence,
        tools,
        input.requiredTool,
      );
      const thesisHash = hashJson({ id, decision });
      const call: CallSnapshot = {
        id,
        observedAt: market.observedAt,
        isMarketOpen: evidence.isMarketOpen,
        marks: marksForGrading(market),
        decision,
        thesisHash,
      };
      return {
        body: {
          ...decision,
          observedAt: market.observedAt,
          isMarketOpen: evidence.isMarketOpen,
          blockers: evidence.blockers,
          mainnetBlockNumber: market.blockNumber.toString(),
          thesisHash,
        },
        call,
        commit:
          decision.action === 'UPDATE_WEIGHTS' ? { call, market } : undefined,
      };
    },
    async execute(update: { call: CallSnapshot; market: StockSnapshot }) {
      const { call, market } = update;
      const allocations = new Map(
        call.decision.allocations.map((item) => [item.ticker, item.weightBps]),
      );
      const lease = 'treasury:commit';
      const owner = randomUUID();
      if (!(await store.claim(lease, owner, 300)))
        throw new Error('Treasury commitment already in progress');
      try {
        return await treasury.commit(
          market,
          allocations,
          call.thesisHash,
          spec.targetTtlMinutes,
        );
      } finally {
        await store.release(lease, owner);
      }
    },
    commitDeadline(call: CallSnapshot) {
      return BigInt(
        Math.floor(Date.parse(call.observedAt) / 1000) +
          60 * spec.targetTtlMinutes,
      );
    },
    reconcileCommit(call: CallSnapshot, fromBlock: bigint) {
      const expiresAt = BigInt(
        Math.floor(Date.parse(call.observedAt) / 1000) +
          60 * spec.targetTtlMinutes,
      );
      return treasury.findCommit(call.thesisHash, fromBlock, expiresAt);
    },
    async proof() {
      const market = await snapshot().catch(() => null);
      const [strip, balance] = await Promise.all([
        market
          ? Promise.all(spec.basket.map((ticker) => getSignal(ticker, market)))
          : Promise.resolve([]),
        treasury.proof(market).catch(() => null),
      ]);
      const [grades, activity, calls, latestCall, history] = await Promise.all([
        store.gradesWithCalls(),
        store.activity(),
        store.calls(),
        store.latestCall(),
        store.history(),
      ]);
      return {
        strip,
        treasury: balance,
        calls,
        toolTrace: latestCall?.decision.toolTrace ?? [],
        transactionHistory: history,
        grades,
        activity: {
          paidRequests: activity.paidRequests,
          observedSweepUsdc: formatUnits(activity.observedSweepUsdc, 6),
        },
        toolScoreboard: toolScoreboard(grades),
        strategy: spec,
        degraded: [
          ...(!market || strip.some((item) => !item.nav || !item.spot)
            ? ['Market data unavailable or incomplete']
            : []),
          ...(!balance ? ['Treasury data unavailable'] : []),
        ],
      };
    },
  };
}

export type Research = ReturnType<typeof createResearch>;
