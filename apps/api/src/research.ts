import { randomUUID } from 'node:crypto';
import {
  buildEvidence,
  type ComparisonSnapshot,
  type InvestigationMetrics,
  investigate,
  type MarketMark,
  type StrategySpec,
  shadowTarget,
  targetPolicyReason,
  toolScoreboard,
} from '@hermit/agent-core';
import {
  type AerodromeReader,
  type CatalystHeadline,
  type createExternalEvidence,
  createStockTools,
  dislocationBps,
  type ExecutionQuotes,
  fetchTokenizedStocks,
  issuerMechanics,
  type StockSnapshot,
  stockCollectors,
} from '@hermit/base-stocks';
import type { LanguageModel } from 'ai';
import { formatUnits } from 'viem';
import { allocationRationale } from './agent-quickstart.js';
import {
  boundedRead,
  citedObservation,
  paidHeadlines,
  summarizeTools,
} from './evidence-response.js';
import { isRegularMarketHours } from './market-hours.js';
import { offHours, offHoursDraftReason } from './off-hours.js';
import {
  observationBucketMs,
  type ResearchObservation,
  researchWindowMs,
  summarizeHistory,
} from './research-history.js';
import type { CallSnapshot, PaymentRecord, Store } from './store.js';
import { makeTradeDraft, type TradeDraftInput } from './trade-draft.js';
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
  executionQuotes?: ExecutionQuotes;
  store: Store;
  treasury: Pick<
    Treasury,
    'commit' | 'findCommit' | 'proof' | 'currentTargets'
  > &
    Partial<
      Pick<
        Treasury,
        'decisionSnapshot' | 'identity' | 'outcome' | 'recordValuation'
      >
    >;
  proofUrl: string;
  stocks?: typeof fetchTokenizedStocks;
  clock?: () => Date;
  requiredTool?: string;
  news?: (ticker: string) => Promise<readonly CatalystHeadline[]>;
  externalEvidence?: ReturnType<typeof createExternalEvidence>;
  timing?: (event: Record<string, unknown>) => void;
}) {
  const { spec, model, aerodrome, store, treasury, proofUrl } = input;
  const fetchStocks = input.stocks ?? fetchTokenizedStocks;
  const clock = input.clock ?? (() => new Date());
  let cached: { snapshot: StockSnapshot; expiresAt: number } | undefined;
  let inFlight: Promise<StockSnapshot> | undefined;
  let decisionRead: ReturnType<Treasury['decisionSnapshot']> | undefined;
  async function treasuryAtDecision(market: StockSnapshot) {
    const read = treasury.decisionSnapshot;
    if (read && !decisionRead) {
      decisionRead = read(
        market,
        (spec.staleSpotMinutes ?? spec.targetTtlMinutes) * 60_000,
        clock,
      ).finally(() => {
        decisionRead = undefined;
      });
    }
    const pending = decisionRead;
    const result = pending ? await boundedRead(() => pending, 900) : null;
    return (
      result ?? {
        ...treasury.identity,
        chainId: 84532 as const,
        status: 'unavailable' as const,
      }
    );
  }
  let lastSummaryBucket: number | undefined;

  async function collect(
    tickers: readonly string[],
    snapshot: StockSnapshot,
    history: readonly ComparisonSnapshot[] = [],
  ) {
    const cards = (
      await Promise.all(
        stockCollectors
          .filter((collector) => spec.enabledCollectors.includes(collector.id))
          .map((collector) => collector.collect(snapshot)),
      )
    ).flat();
    return buildEvidence({
      history,
      spec: { ...spec, basket: [...tickers] },
      cards: cards.filter((card) => tickers.includes(card.ticker)),
      observedAt: snapshot.observedAt,
      isMarketOpen: snapshot.isMarketOpen,
    });
  }

  function commitDeadline(call: CallSnapshot) {
    return BigInt(
      Math.floor(
        (call.validUntil
          ? Date.parse(call.validUntil)
          : Date.parse(call.observedAt) + spec.targetTtlMinutes * 60_000) /
          1000,
      ),
    );
  }

  function mayStartCommit(call: CallSnapshot) {
    const now = clock();
    if (
      BigInt(Math.floor(now.getTime() / 1000)) >= commitDeadline(call) ||
      isRegularMarketHours(now) !== call.isMarketOpen
    )
      return false;

    const cards = Object.entries(call.decision.citations)
      .filter(([id]) => /^e\d+$/.test(id))
      .map(([, card]) => card);
    return buildEvidence({
      spec,
      cards,
      observedAt: now.toISOString(),
      isMarketOpen: call.isMarketOpen,
    }).canUpdate;
  }

  async function snapshot(
    onAccess?: (status: 'cached' | 'joined' | 'fetched') => void,
  ): Promise<StockSnapshot> {
    if (
      cached &&
      clock().getTime() < cached.expiresAt &&
      cached.snapshot.isMarketOpen === isRegularMarketHours(clock())
    ) {
      onAccess?.('cached');
      return cached.snapshot;
    }
    if (inFlight) {
      onAccess?.('joined');
      return inFlight;
    }
    onAccess?.('fetched');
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

  const closed = (market: StockSnapshot) =>
    !spec.allowOffHoursRebalance && !market.isMarketOpen;
  const closedResearch = (market: StockSnapshot, tickers: readonly string[]) =>
    offHours(
      market,
      tickers,
      aerodrome,
      spec.bands.offHours.exitBps,
      (spec.staleSpotMinutes ?? spec.targetTtlMinutes) * 60_000,
    );

  async function getSignal(ticker: string, market: StockSnapshot) {
    const { cards, stance, blockers, isMarketOpen, assessments, validUntil } =
      await collect([ticker], market);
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
      isStaleNav: navAge < 0 || navAge >= spec.staleNavMinutes * 60_000,
      assessment: assessments[0],
      validUntil,
      spotBlockNumber: market.marks
        .find((mark) => mark.ticker === ticker)
        ?.blockNumber.toString(),
      stance: stance[ticker],
      blockers,
      citations: cards.map((card, index) => ({ ...card, id: `e${index}` })),
    };
  }

  async function collectContext(market: StockSnapshot, onRead: () => void) {
    const source = input.externalEvidence;
    const read = async <T>(load: (() => Promise<T>) | undefined) => {
      if (!load) return { status: 'not_configured' as const };
      onRead();
      try {
        return { status: 'available' as const, data: await load() };
      } catch {
        return { status: 'unavailable' as const };
      }
    };
    return Promise.all(
      market.stocks.map(async ({ symbol, multiplier, sourceUrl }) => {
        const [quote, earnings, filings] = await Promise.all([
          read(
            source?.quote &&
              (() => source.quote?.(symbol) ?? Promise.resolve(null)),
          ),
          read(
            source?.earnings &&
              (() =>
                source.earnings?.(symbol, new Date(market.observedAt)) ??
                Promise.resolve([])),
          ),
          read(
            source?.filings &&
              (() => source.filings?.(symbol) ?? Promise.resolve([])),
          ),
        ]);
        const price = quote.data;
        const marketOpen =
          price && isRegularMarketHours(new Date(price.observedAt));
        const age = price
          ? Date.parse(market.observedAt) - Date.parse(price.observedAt)
          : Infinity;
        return {
          ticker: symbol,
          equity: {
            ...quote,
            ...(price
              ? {
                  session: marketOpen ? 'regular' : 'outside_regular',
                  fresh:
                    age >= 0 &&
                    age <
                      (spec.staleSpotMinutes ?? spec.targetTtlMinutes) * 60_000,
                  midpointUsd: (price.bidUsd + price.askUsd) / 2,
                  tokenEquivalentUsd:
                    ((price.bidUsd + price.askUsd) / 2) * multiplier,
                  multiplierSourceUrl: sourceUrl,
                }
              : {}),
          },
          earnings,
          filings,
        };
      }),
    );
  }

  async function recordHistory(market: StockSnapshot) {
    const now = Date.parse(market.observedAt);
    const bucket = Math.floor(now / observationBucketMs);
    if (bucket === lastSummaryBucket) return;
    const evidence = await collect(spec.basket, market);
    const marks = marksForGrading(market);
    const samples: ResearchObservation[] = evidence.assessments.map(
      (assessment) => {
        const { ticker, stance, reason } = assessment;
        const spotBlockNumber =
          market.marks
            .find((mark) => mark.ticker === ticker)
            ?.blockNumber.toString() ?? null;
        const usable =
          reason === 'inside_band' ||
          reason === 'entry_threshold' ||
          reason === 'avoid_threshold';
        const observedAt = assessment.spotObservedAt ?? market.observedAt;
        return {
          ticker,
          stance,
          spotBlockNumber,
          observedAt,
          collectedAt: market.observedAt,
          bucket: Math.floor(Date.parse(observedAt) / observationBucketMs),
          isMarketOpen: market.isMarketOpen,
          cards: evidence.cards.filter((card) => card.ticker === ticker),
          mark: usable
            ? (marks.find((mark) => mark.ticker === ticker) ?? null)
            : null,
        };
      },
    );
    const cutoff = new Date(now - researchWindowMs).toISOString();
    await store.observe(samples, cutoff);
    const archive = await store.observations(cutoff);
    await store.saveResearchSummaries(
      bucket,
      spec.basket.map((ticker) => ({
        ticker,
        observedAt: market.observedAt,
        summary: summarizeHistory(
          archive.filter((item) => item.ticker === ticker),
        ),
      })),
    );
    lastSummaryBucket = bucket;
    if (evidence.canUpdate && input.timing) {
      const prior = await treasury.currentTargets().catch(() => undefined);
      input.timing({
        stage: 'allocation_shadow',
        observedAt: market.observedAt,
        targets: shadowTarget(evidence, prior) ?? null,
      });
    }
  }

  return {
    snapshot,
    async grade() {
      const market = await snapshot();
      await store.grade(marksForGrading(market), market.observedAt);
      await Promise.all([
        recordHistory(market),
        treasury.recordValuation?.(market),
      ]);
    },
    async signal(ticker: string) {
      const market = await snapshot();
      const signal = await getSignal(ticker, market);
      if (!closed(market) && (!signal.nav || !signal.spot))
        throw new Error('Live NAV or Aerodrome spot unavailable');
      return {
        ...signal,
        ...(closed(market) && {
          offHours: await closedResearch(market, [ticker]),
        }),
        latestThesisHash: (await store.latestCall(true))?.thesisHash ?? null,
      };
    },
    async tradeDraft(order: TradeDraftInput) {
      if (!input.executionQuotes)
        throw new Error('Execution quote reader unavailable');
      const market = await snapshot();
      if (
        !spec.allowOffHoursRebalance &&
        (closed(market) || !isRegularMarketHours(clock()))
      ) {
        const weekend = await closedResearch(market, [order.ticker]);
        return {
          ticker: order.ticker,
          side: order.side,
          chainId: 8453,
          blockNumber: market.blockNumber.toString(),
          horizonHours: order.horizonHours,
          status: 'no_trade' as const,
          reason: offHoursDraftReason(weekend),
          offHours: weekend,
        };
      }
      const [evidence, summaries] = await Promise.all([
        collect([order.ticker], market),
        Promise.resolve()
          .then(() => store.researchSummaries())
          .catch(() => []),
      ]);
      return makeTradeDraft({
        order,
        market,
        quotes: input.executionQuotes,
        assessment: evidence.assessments[0],
        marketEligible:
          evidence.canUpdate &&
          isRegularMarketHours(clock()) === evidence.isMarketOpen,
        history: summaries.find(({ ticker }) => ticker === order.ticker),
        now: clock,
      });
    },
    async brief(id: string) {
      if (!model) throw new Error('Research provider is unavailable');
      const started = performance.now();
      let snapshotAccess: 'cached' | 'joined' | 'fetched' | undefined;
      let backendReads = 0;
      const market = await snapshot((status) => {
        snapshotAccess = status;
        if (status === 'fetched') backendReads += 2; // Coinbase and the block-pinned reader
      });
      const historyFrom = new Date(
        Date.parse(market.observedAt) - 4 * observationBucketMs,
      ).toISOString();
      const treasuryRead = treasuryAtDecision(market);
      const [history, grades, researchHistory, marketContext] =
        await Promise.all([
          Promise.resolve()
            .then(() => store.observations(historyFrom))
            .catch(() => []),
          Promise.resolve()
            .then(() => store.grades(null, market.isMarketOpen))
            .catch(() => null),
          Promise.resolve()
            .then(() => store.researchSummaries())
            .catch(() => []),
          collectContext(market, () => {
            backendReads++;
          }),
        ]);
      // Historical samples use the spot time for bucket identity. Use their collection
      // time for gate validation when available, so a newer NAV is represented correctly.
      const evidence = await collect(
        spec.basket,
        market,
        history.map((item) => ({
          ...item,
          observedAt: item.collectedAt ?? item.observedAt,
        })),
      );
      backendReads += 3;
      if (
        !closed(market) &&
        !evidence.cards.some((card) => card.metric === 'dislocation_bps')
      ) {
        throw new Error('No live dislocations available');
      }
      const evidenceMs = performance.now() - started;
      const tools = createStockTools({
        snapshot: market,
        aerodrome,
        lotUsdc: 0.25,
        trackRecordUrl: proofUrl,
        trackRecord: (ticker) =>
          grades?.filter((grade) => grade.ticker === ticker) ?? null,
        ...(input.news ? { news: input.news } : {}),
        onRead: () => {
          backendReads++;
        },
      });
      const prior =
        evidence.canUpdate &&
        Object.values(evidence.stance).includes('OVERWEIGHT')
          ? await treasury.currentTargets().catch(() => undefined)
          : undefined;
      const modelStarted = performance.now();
      let metrics: InvestigationMetrics | undefined;
      const proposed = await investigate(
        model,
        evidence,
        tools,
        input.requiredTool,
        (result) => {
          metrics = result;
        },
        undefined,
        prior,
      ).finally(() =>
        input.timing?.({
          stage: 'brief_research',
          id,
          evidenceMs,
          modelAndToolMs: performance.now() - modelStarted,
          snapshotAccess,
          backendReads,
          modelTurns: metrics?.modelTurns,
          toolCalls: metrics?.toolCalls,
        }),
      );
      const policyReason = evidence.canUpdate
        ? targetPolicyReason(
            spec.basket,
            evidence.stance,
            prior,
            new Map(
              proposed.allocations.map(({ ticker, weightBps }) => [
                ticker,
                weightBps,
              ]),
            ),
          )
        : undefined;
      const blocked =
        policyReason &&
        (proposed.action === 'UPDATE_WEIGHTS' ||
          policyReason !== 'target_policy_rejected');
      const decision = blocked
        ? {
            ...proposed,
            action: 'HOLD' as const,
            allocations: [],
            allocationChange: 'none' as const,
            decisionReason: 'proposal_rejected' as const,
          }
        : proposed;
      const newsFailed = decision.toolTrace.some(
        ({ toolId, failed, output }) =>
          toolId === 'searchCatalystNews' &&
          (failed ||
            (typeof output === 'object' &&
              output !== null &&
              'status' in output &&
              output.status === 'News source unavailable')),
      );
      const coverage = {
        news:
          !input.news || !spec.enabledTools.includes('searchCatalystNews')
            ? ('not_configured' as const)
            : newsFailed
              ? ('unavailable' as const)
              : ('configured' as const),
        gradedSamples: grades?.length ?? null,
        independentGradedSamples: researchHistory.reduce(
          (total, row) =>
            total +
            row.summary.horizons.reduce(
              (count, horizon) => count + horizon.samples,
              0,
            ),
          0,
        ),
      };
      const assessments = decision.assessments.map((assessment) => ({
        ...assessment,
        spotBlockNumber: market.marks
          .find((mark) => mark.ticker === assessment.ticker)
          ?.blockNumber.toString(),
      }));
      const thesisHash = hashJson({ id, decision });
      const call: CallSnapshot = {
        id,
        observedAt: market.observedAt,
        isMarketOpen: evidence.isMarketOpen,
        marks: marksForGrading(market),
        decision,
        thesisHash,
        ...(evidence.validUntil ? { validUntil: evidence.validUntil } : {}),
      };
      const treasuryAtDecisionSnapshot = await treasuryRead;
      const { toolTrace, decisionReason, citations, ...publishedDecision } =
        decision;
      const reason = blocked ? policyReason : decisionReason;
      const reasonMessages = {
        no_eligible_entry:
          'No ticker met the entry threshold. Existing holdings are unchanged by this brief.',
        target_baseline_unavailable:
          'Current treasury targets were unavailable.',
        target_policy_rejected:
          'The proposal changed a NEUTRAL target or did not increase an OVERWEIGHT target.',
        off_hours:
          'The strategy pauses allocation changes outside regular market hours.',
        evidence_blocked: 'The evidence gate blocked an allocation change.',
        proposal_unavailable: 'The proposer did not produce a valid decision.',
        proposal_rejected: 'The weight proposal failed validation.',
        no_change_proposed: 'The proposer submitted no weight change.',
        allocation_proposed:
          'The proposer submitted weights that passed the evidence gate.',
      };
      return {
        body: {
          ...publishedDecision,
          rationale: allocationRationale,
          ...(closed(market) && {
            offHours: await closedResearch(market, spec.basket),
          }),
          citations: Object.fromEntries(
            Object.entries(citations).map(([key, card]) => [
              key,
              citedObservation(card),
            ]),
          ),
          toolSummary: summarizeTools(toolTrace),
          headlines: paidHeadlines(toolTrace),
          actionReason: {
            code: reason,
            message: reasonMessages[reason],
            blockers: evidence.blockers,
          },
          treasuryAtDecision: treasuryAtDecisionSnapshot,
          assessments,
          coverage,
          researchHistory,
          ...(marketContext.some(({ equity, earnings, filings }) =>
            [equity, earnings, filings].some(
              ({ status }) => status !== 'not_configured',
            ),
          )
            ? { marketContext }
            : {}),
          issuerMechanics,
          validUntil: evidence.validUntil,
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
        if (!mayStartCommit(call))
          throw new Error(
            'Execution evidence expired or market regime changed',
          );
        const stance = Object.fromEntries(
          (call.decision.assessments ?? call.decision.allocations).map(
            ({ ticker, stance }) => [ticker, stance],
          ),
        );
        const reason = targetPolicyReason(
          spec.basket,
          stance,
          await treasury.currentTargets().catch(() => undefined),
          allocations,
        );
        if (reason) throw new Error(reason);
        return await treasury.commit(
          market,
          allocations,
          call.thesisHash,
          commitDeadline(call),
          () => mayStartCommit(call),
        );
      } finally {
        await store.release(lease, owner);
      }
    },
    commitDeadline,
    mayStartCommit,
    reconcileCommit(call: CallSnapshot, fromBlock: bigint) {
      return treasury.findCommit(
        call.thesisHash,
        fromBlock,
        commitDeadline(call),
      );
    },
    async treasuryOutcome(payment: PaymentRecord) {
      if (!payment.call || !treasury.outcome) return null;
      const deadline = commitDeadline(payment.call);
      return boundedRead(
        () => treasury.outcome?.(payment, deadline) ?? Promise.resolve(null),
        4500,
      );
    },
    async proof() {
      const market = await snapshot().catch(() => null);
      const [strip, balance] = await Promise.all([
        market
          ? Promise.all(spec.basket.map((ticker) => getSignal(ticker, market)))
          : Promise.resolve([]),
        treasury.proof(market).catch(() => null),
      ]);
      const [grades, activity, calls, latestCall, history, researchHistory] =
        await Promise.all([
          store.gradesWithCalls(),
          store.activity(),
          store.calls(),
          store.latestCall(),
          store.history(),
          Promise.resolve()
            .then(() => store.researchSummaries())
            .catch(() => []),
        ]);
      return {
        strip,
        treasury: balance,
        calls,
        toolTrace: latestCall?.decision.toolTrace ?? [],
        transactionHistory: history,
        grades,
        researchHistory,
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
