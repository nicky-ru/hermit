import { createHash, randomBytes } from 'node:crypto';
import {
  discoveryPaths,
  ERC8004_REPUTATION,
  paidResearch,
} from '@hermit/base-stocks/erc8004';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import type { PaymentPayload } from '@x402/core/types';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { z } from 'zod';
import {
  ApiError,
  type Checkout,
  completedToolCalls,
  createCheckout,
  hashSchema,
  type Purchase,
  retryHeader,
  retryKeySchema,
  type Service,
} from './checkout.js';
import {
  discoveryDocuments,
  discoveryLinkHeader,
} from './discovery-documents.js';
import {
  publicHistory,
  publicTx,
  summarizeTools,
  toolCategory,
} from './evidence-response.js';
import type { makeFeedbackSender } from './feedback.js';
import {
  feedbackDocument,
  profileImage,
  registrationDocument,
} from './registration.js';
import { observationBucketMs, researchWindowMs } from './research-history.js';
import type { PaymentRecord, Store } from './store.js';
import { tradeDraftInput, tradePath } from './trade-draft.js';
import { networks, type Payments } from './x402-facilitator.js';

const chains = z.enum(['base-sepolia', 'unichain-sepolia']);
const buySchema = z.discriminatedUnion('tier', [
  z.object({
    tier: z.literal('signal'),
    chain: chains,
    ticker: z.string().min(1).max(24),
  }),
  z.object({ tier: z.literal('brief'), chain: chains }),
]);
const feedbackSchema = z.object({
  chainId: z.union([z.literal(84532), z.literal(1301)]),
  txHash: hashSchema,
  value: z.coerce.number().int().min(0).max(100),
});
function groupToolScores(
  rows: readonly { tool: string; hits: number; calls: number }[],
) {
  const totals = new Map<
    string,
    { tool: string; hits: number; calls: number }
  >();
  for (const row of rows) {
    const tool = toolCategory(row.tool);
    const total = totals.get(tool) ?? { tool, hits: 0, calls: 0 };
    total.hits += row.hits;
    total.calls += row.calls;
    totals.set(tool, total);
  }
  return [...totals.values()].map((total) => ({
    ...total,
    hitRate: total.calls ? total.hits / total.calls : 0,
  }));
}

function paymentProof(payment: PaymentRecord) {
  return {
    chainId: Number(payment.settlement.network.split(':')[1]),
    txHash: payment.settlement.transaction,
    fromAddress: payment.fromAddress,
    toAddress: payment.toAddress,
  };
}

function responseWithPayment(
  res: Response,
  purchase: Exclude<Purchase, { status: 'rejected' }>,
) {
  if (purchase.status === 'pending') {
    if (purchase.settlement) {
      res.set(
        'PAYMENT-RESPONSE',
        encodePaymentResponseHeader(purchase.settlement),
      );
    }
    return res
      .set('Retry-After', '2')
      .status(202)
      .json({
        status: 'settlement_pending',
        transaction: purchase.settlement?.transaction ?? null,
      });
  }
  const { payment } = purchase;
  res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(payment.settlement));
  return res.json({
    result: payment.body,
    proofOfPayment: paymentProof(payment),
  });
}

export async function createApp(deps: {
  publicUrl: string;
  metadataUrl?: string;
  feedbackUrl?: string;
  checkout?: ReturnType<typeof createCheckout>;
  onConfirmed?: NonNullable<
    Parameters<typeof createCheckout>[0]['onConfirmed']
  >;
  vercelIngress?: boolean;
  writesEnabled?: boolean;
  agentId?: string;
  basket: readonly string[];
  research: Service;
  payments: Payments;
  store: Store;
  readIdentity?: () => Promise<unknown>;
  timing?: (event: Record<string, unknown>) => void;
  submitFeedback?: ReturnType<typeof makeFeedbackSender>;
}) {
  const { research, payments, store, publicUrl, basket, agentId } = deps;
  const order = deps.checkout ?? createCheckout(deps);
  const metadataUrl = deps.metadataUrl ?? publicUrl;
  const feedbackUrl = deps.feedbackUrl ?? publicUrl;
  const app = express();
  app.disable('x-powered-by');
  app.use(['/x402', '/api/playground', '/api/feedback'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(['/x402', '/api/playground/buy'], (req, res, next) => {
    const started = performance.now();
    const resource = req.baseUrl === '/x402' ? req.path : '/playground';
    res.once('finish', () =>
      deps.timing?.({
        stage: 'checkout_http',
        tier: resource.startsWith('/signal/')
          ? 'signal'
          : resource === '/brief'
            ? 'brief'
            : 'playground',
        status: res.statusCode,
        elapsedMs: performance.now() - started,
      }),
    );
    next();
  });
  app.use(express.json({ limit: '8kb' }));
  const [signalTerms, briefTerms] = await Promise.all([
    payments.requirements(paidResearch.signal.amount),
    payments.requirements(paidResearch.brief.amount),
  ]);

  const discoveryOptions = { includeTradeDraft: Boolean(research.tradeDraft) };

  const describe = (checkout: Checkout) =>
    payments.server.createPaymentRequiredResponse(
      checkout.tier === 'signal' ? signalTerms : briefTerms,
      {
        url: new URL(checkout.path, publicUrl).href,
        description:
          checkout.tier === 'trade'
            ? paidResearch.tradeDraft.description
            : checkout.ticker === undefined
              ? paidResearch.brief.description
              : paidResearch.signal.description(checkout.ticker),
        mimeType: 'application/json',
      },
    );
  const signalPath = (input: unknown): Checkout => {
    const ticker = basket.find(
      (item) =>
        typeof input === 'string' && item.toLowerCase() === input.toLowerCase(),
    );
    if (!ticker) throw new ApiError(404, 'Ticker is outside the active basket');
    return { tier: 'signal', ticker, path: paidResearch.signal.path(ticker) };
  };
  const brief: Checkout = { tier: 'brief', path: paidResearch.brief.path };

  async function paid(req: Request, res: Response, checkout: Checkout) {
    if (req.method !== (checkout.tier === 'trade' ? 'POST' : 'GET'))
      throw new ApiError(405, 'Unsupported paid research method');
    const retry = retryKeySchema.safeParse(req.get(retryHeader));
    const challenge = await describe(checkout);
    res.set('Link', discoveryLinkHeader);
    const header = req.get('PAYMENT-SIGNATURE');
    if (checkout.tier === 'trade' && header && !retry.success)
      throw new ApiError(
        400,
        'Trade drafts require a 32-byte HERMIT-PAYMENT-RETRY key',
      );
    if (header && deps.writesEnabled !== false) {
      let payload: PaymentPayload | undefined;
      try {
        payload = decodePaymentSignatureHeader(header);
      } catch {
        // Malformed protocol headers receive the same challenge.
      }
      if (payload) {
        const retryKey = retry.success
          ? retry.data
          : randomBytes(32).toString('hex');
        const result = await order.external(
          checkout,
          challenge,
          payload,
          retryKey,
        );
        if (result.status !== 'rejected') {
          res.set(retryHeader, retryKey);
          return responseWithPayment(res, result);
        }
        challenge.error = result.error;
      }
    } else if (retry.success && deps.writesEnabled !== false) {
      const result = await order.retry(checkout, retry.data);
      if (result && result.status !== 'rejected') {
        res.set(retryHeader, retry.data);
        return responseWithPayment(res, result);
      }
    }
    return res
      .set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(challenge))
      .status(402)
      .json(challenge);
  }

  app.get(brief.path, (req, res) => paid(req, res, brief));
  app.get('/x402/signal/:ticker', (req, res) =>
    paid(req, res, signalPath(req.params.ticker)),
  );

  app.post(tradePath, async (req, res) => {
    if (!research.tradeDraft)
      throw new ApiError(503, 'Trade draft service unavailable');
    const request = tradeDraftInput.parse(req.body);
    const ticker = signalPath(request.ticker).ticker;
    if (!ticker) throw new ApiError(404, 'Ticker is outside the active basket');
    const trade = { ...request, ticker };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(trade))
      .digest('hex');
    return paid(req, res, {
      tier: 'trade',
      path: `${tradePath}?request=${fingerprint}`,
      trade,
    });
  });

  app.post('/api/playground/buy', async (req, res) => {
    if (deps.writesEnabled === false)
      throw new ApiError(503, 'Purchases are disabled on this deployment');
    const buy = buySchema.parse(req.body);
    const checkout = buy.tier === 'brief' ? brief : signalPath(buy.ticker);
    const retry = retryKeySchema.safeParse(req.get(retryHeader));
    if (!retry.success)
      throw new ApiError(
        400,
        'HERMIT-PAYMENT-RETRY must contain a 32-byte hex key',
      );
    const result = await order.demo(
      checkout,
      networks[buy.chain],
      retry.data,
      () => describe(checkout),
      async () => {
        if (!payments.buyer) throw new ApiError(503, 'Demo buyer unavailable');
        const ip = deps.vercelIngress
          ? req.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
          : req.ip;
        if (!(await store.admitPurchase(ip || 'unknown')))
          throw new ApiError(429, 'Demo purchase limit reached');
      },
    );
    if (result.status === 'rejected') throw new ApiError(402, result.error);
    return responseWithPayment(res, result);
  });

  const feedbackPath = '/api/feedback/payload';
  const feedback = async (id: unknown, hash: unknown, rating: unknown) => {
    const { chainId, txHash, value } = feedbackSchema.parse({
      chainId: Number(id),
      txHash: hash,
      value: rating,
    });
    const purchase = await store.paymentForProof(`eip155:${chainId}`, txHash);
    if (!purchase?.settlement.success)
      throw new ApiError(404, 'Confirmed payment not found');
    const saved = await store.feedbackMetadata(purchase.id, value);
    if (saved) return { purchase, value, ...saved };
    if (agentId === undefined)
      throw new ApiError(503, 'Agent registration is pending');
    const payload = feedbackDocument(
      purchase,
      agentId,
      value,
      new URL(purchase.resource, publicUrl).href,
    );
    return {
      purchase,
      value,
      json: JSON.stringify(payload),
      uri: new URL(
        `${feedbackPath}/${chainId}/${txHash.toLowerCase()}/${value}`,
        feedbackUrl,
      ).href,
    };
  };
  app.post(feedbackPath, async (req, res) => {
    const { json, uri } = await feedback(
      req.body?.chainId,
      req.body?.txHash,
      req.body?.value,
    );
    return res.json({ payload: JSON.parse(json), uri });
  });
  app.get(`${feedbackPath}/:chainId/:txHash/:value`, async (req, res) => {
    const { json } = await feedback(
      req.params.chainId,
      req.params.txHash,
      req.params.value,
    );
    return res.type('json').send(json);
  });
  app.post('/api/feedback/submit', async (req, res) => {
    if (!deps.submitFeedback || new URL(publicUrl).protocol !== 'https:')
      throw new ApiError(
        503,
        'Paid feedback requires the public HTTPS deployment',
      );
    const retry = retryKeySchema.safeParse(req.get(retryHeader));
    if (!retry.success)
      throw new ApiError(403, 'The original checkout key is required');
    const { purchase, value, json, uri } = await feedback(
      req.body?.chainId,
      req.body?.txHash,
      req.body?.value,
    );
    const digest = createHash('sha256').update(retry.data).digest('hex');
    if (purchase.retryDigest !== digest)
      throw new ApiError(403, 'The original checkout key is required');
    await store.saveFeedbackMetadata(purchase.id, value, { json, uri });
    const pinned = await store.feedbackMetadata(purchase.id, value);
    if (!pinned)
      throw new ApiError(409, 'Feedback already uses a different rating');
    const payload = z
      .object({ agentId: z.number().int().safe(), endpoint: z.string().url() })
      .parse(JSON.parse(pinned.json));
    const txHash = await deps.submitFeedback({
      paymentId: purchase.id,
      payer: purchase.fromAddress,
      agentId: BigInt(payload.agentId),
      value,
      endpoint: payload.endpoint,
      uri: pinned.uri,
      registrationUri: new URL(
        '/.well-known/agent-registration.json',
        metadataUrl,
      ).href,
      json: pinned.json,
    });
    return res.json({ txHash });
  });
  app.get('/.well-known/hermit.svg', (_req, res) =>
    res.type('image/svg+xml').send(profileImage),
  );
  app.get(discoveryPaths.agentRegistration, (_req, res) =>
    res.json(
      registrationDocument(
        publicUrl,
        metadataUrl,
        agentId,
        basket,
        discoveryOptions,
      ),
    ),
  );
  const documents = discoveryDocuments(publicUrl, basket, discoveryOptions);
  for (const document of documents) {
    app.get(document.path, (_req, res) =>
      res.type(document.type).send(document.body),
    );
  }
  const quickstart = documents.find(({ path }) => path === discoveryPaths.llms);
  if (quickstart) {
    app.get(discoveryPaths.skill, (_req, res) =>
      res.type(quickstart.type).send(quickstart.body),
    );
  }
  app.get(discoveryPaths.resources, async (_req, res) => {
    const items = await Promise.all(
      [brief, ...basket.map(signalPath)].map(async (checkout) => {
        const { resource, accepts } = await describe(checkout);
        return {
          resource: resource.url,
          description: resource.description,
          type: 'http',
          x402Version: 2,
          accepts,
          metadata: {
            method: 'GET',
            mimeType: 'application/json',
            tier: checkout.tier,
            ...(checkout.ticker ? { ticker: checkout.ticker } : {}),
            capabilities: paidResearch[
              checkout.tier === 'signal' ? 'signal' : 'brief'
            ].capabilities as readonly string[],
          },
        };
      }),
    );
    if (research.tradeDraft)
      items.push({
        resource: new URL(tradePath, publicUrl).href,
        description: paidResearch.tradeDraft.description,
        type: 'http',
        x402Version: 2,
        accepts: briefTerms,
        metadata: {
          method: 'POST',
          mimeType: 'application/json',
          tier: 'trade',
          capabilities: paidResearch.tradeDraft
            .capabilities as readonly string[],
        },
      });
    res.set('Link', discoveryLinkHeader).json({ x402Version: 2, items });
  });
  app.get('/api/research/history/:ticker', async (req, res) => {
    const { ticker } = signalPath(req.params.ticker);
    if (!ticker) throw new ApiError(404, 'Ticker is outside the active basket');
    const query = z
      .object({
        from: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(300).default(60),
      })
      .parse(req.query);
    const now = Date.now();
    const cutoff = now - 24 * 3_600_000;
    const availableThrough = new Date(cutoff).toISOString();
    const from = Math.max(
      now - researchWindowMs,
      query.from ? Date.parse(query.from) : cutoff - 3_600_000,
    );
    const observations = await store.observations(
      new Date(from).toISOString(),
      ticker,
      query.limit + 1,
      availableThrough,
    );
    const samples = observations
      .slice(0, query.limit)
      .map((sample) => publicHistory(sample, availableThrough));
    const last = samples.at(-1);
    return res.json({
      ticker,
      bucketMinutes: observationBucketMs / 60_000,
      availableThrough,
      samples,
      nextFrom:
        last && observations.length > query.limit
          ? new Date(Date.parse(last.observedAt) + 1).toISOString()
          : null,
    });
  });
  app.get('/api/treasury/outcomes/:thesisHash', async (req, res) => {
    const thesisHash = hashSchema.parse(req.params.thesisHash);
    const payment = await store.paymentForThesis(thesisHash);
    if (!payment?.call) throw new ApiError(404, 'Paid thesis unavailable');
    const result = await research.treasuryOutcome?.(payment);
    return res.set('Cache-Control', 'no-store').json(
      result ?? {
        thesisHash: payment.call.thesisHash,
        chainId: 84532,
        action: payment.call.decision.action,
        status:
          payment.call.decision.action === 'UPDATE_WEIGHTS'
            ? 'indexing'
            : 'no_change',
        fills: [],
        sampleCount: 0,
      },
    );
  });
  app.get('/api/proof', async (_req, res) => {
    const [proof, registry, executions] = await Promise.all([
      research.proof(),
      deps.readIdentity?.().catch(() => null),
      store.executions(),
    ]);
    res.set('Cache-Control', 'no-store').json({
      strip: proof.strip,
      treasury: proof.treasury,
      toolSummary: summarizeTools(proof.toolTrace),
      transactionHistory: proof.transactionHistory.map(publicTx),
      grades: proof.grades.map(({ toolHits: _toolHits, ...grade }) => grade),
      researchHistory: proof.researchHistory,
      activity: proof.activity,
      toolScoreboard: groupToolScores(proof.toolScoreboard),
      strategy: {
        name: proof.strategy.name,
        basket: proof.strategy.basket,
        bands: proof.strategy.bands,
        maxAssetWeightBps: proof.strategy.maxAssetWeightBps,
        minCashReserveBps: proof.strategy.minCashReserveBps,
        staleNavMinutes: proof.strategy.staleNavMinutes,
        staleSpotMinutes: proof.strategy.staleSpotMinutes,
        targetTtlMinutes: proof.strategy.targetTtlMinutes,
        allowOffHoursRebalance: proof.strategy.allowOffHoursRebalance,
      },
      degraded: proof.degraded,
      calls: proof.calls.map((call) => ({
        id: call.id,
        observedAt: call.observedAt,
        thesisHash: call.thesisHash,
        commitTx: call.commitTx,
        decision: { action: call.decision.action },
      })),
      executions: executions.map(
        ({ settlement, call, execution, commitExpired }) => ({
          paymentTx: settlement.transaction,
          thesisHash: call?.thesisHash,
          action: call?.decision.action,
          completedToolCalls: completedToolCalls(call),
          payout: execution?.payout && {
            matchId: execution.payout.matchId,
            drainTx: execution.payout.drainTx,
            finalizationTx: execution.payout.finalizationTx,
            finalizationBlock: execution.payout.finalizationBlock,
            receipt: publicTx(execution.payout.receipt),
          },
          commitment: execution?.commitment && publicTx(execution.commitment),
          callback: execution?.callback && publicTx(execution.callback),
          rebalance: execution?.rebalance && publicTx(execution.rebalance),
          commitmentExpired: commitExpired,
          rebalanceExpired: execution?.rebalanceExpired,
        }),
      ),
      identity: {
        ...registrationDocument(publicUrl, metadataUrl, agentId, basket),
        reputationRegistry: ERC8004_REPUTATION,
        onchain: registry ?? null,
      },
    });
  });

  app.use(
    (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (error instanceof ApiError)
        return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return res.status(400).json({ error: 'Invalid request' });
      if (
        typeof error === 'object' &&
        error &&
        'status' in error &&
        error.status === 413
      ) {
        return res
          .status(413)
          .json({ error: 'Request body exceeds the limit' });
      }
      return res.status(503).json({ error: 'Service temporarily unavailable' });
    },
  );
  return app;
}
