import { createHash, randomBytes } from 'node:crypto';
import { agentRegistration, ERC8004_REPUTATION } from '@hermit/base-stocks';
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
  createCheckout,
  hashSchema,
  type Purchase,
  retryHeader,
  retryKeySchema,
  type Service,
} from './checkout.js';
import type { makeFeedbackSender } from './feedback.js';
import type { PaymentRecord, Store } from './store.js';
import { networks, type Payments } from './x402-facilitator.js';

const prices = { signal: '50000', brief: '250000' } as const;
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

function purchaseLimit() {
  const windowMs = 60_000;
  let minute = -1;
  let total = 0;
  const buyers = new Map<string, number>();
  return (ip: string) => {
    const window = Math.floor(Date.now() / windowMs);
    if (minute !== window) {
      buyers.clear();
      total = 0;
      minute = window;
    }
    const count = buyers.get(ip) ?? 0;
    if (count >= 3 || total >= 15) return false;
    buyers.set(ip, count + 1);
    total++;
    return true;
  };
}

export async function createApp(deps: {
  publicUrl: string;
  agentId?: string;
  basket: readonly string[];
  research: Service;
  payments: Payments;
  store: Store;
  readIdentity?: () => Promise<unknown>;
  submitFeedback?: ReturnType<typeof makeFeedbackSender>;
}) {
  const { research, payments, store, publicUrl, basket, agentId } = deps;
  const order = createCheckout(deps);
  const allowPurchase = purchaseLimit();
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8kb' }));
  app.use(['/x402', '/api/playground', '/api/feedback'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const [signalTerms, briefTerms] = await Promise.all([
    payments.requirements(prices.signal),
    payments.requirements(prices.brief),
  ]);

  const describe = (checkout: Checkout) =>
    payments.server.createPaymentRequiredResponse(
      checkout.tier === 'brief' ? briefTerms : signalTerms,
      {
        url: new URL(checkout.path, publicUrl).href,
        description:
          checkout.tier === 'brief'
            ? 'Cited basket brief'
            : 'Cited market signal',
        mimeType: 'application/json',
      },
    );
  const signalPath = (input: unknown): Checkout => {
    const ticker = basket.find(
      (item) =>
        typeof input === 'string' && item.toLowerCase() === input.toLowerCase(),
    );
    if (!ticker) throw new ApiError(404, 'Ticker is outside the active basket');
    return { tier: 'signal', ticker, path: `/x402/signal/${ticker}` };
  };
  const brief: Checkout = { tier: 'brief', path: '/x402/brief' };

  async function paid(req: Request, res: Response, checkout: Checkout) {
    if (req.method !== 'GET')
      throw new ApiError(405, 'Use GET for paid research');
    const challenge = await describe(checkout);
    const header = req.get('PAYMENT-SIGNATURE');
    if (header) {
      let payload: PaymentPayload | undefined;
      try {
        payload = decodePaymentSignatureHeader(header);
      } catch {
        // Malformed protocol headers receive the same challenge.
      }
      if (payload) {
        const parsedRetryKey = retryKeySchema.safeParse(req.get(retryHeader));
        const retryKey = parsedRetryKey.success
          ? parsedRetryKey.data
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

  app.post('/api/playground/buy', async (req, res) => {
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
      () => {
        if (!payments.buyer) throw new ApiError(503, 'Demo buyer unavailable');
        if (!allowPurchase(req.ip ?? 'local'))
          throw new ApiError(429, 'Demo purchase limit reached');
      },
    );
    if (result.status === 'rejected') throw new ApiError(402, result.error);
    return responseWithPayment(res, result);
  });

  const feedbackPath = '/api/feedback/payload';
  const feedback = (id: unknown, hash: unknown, rating: unknown) => {
    const { chainId, txHash, value } = feedbackSchema.parse({
      chainId: Number(id),
      txHash: hash,
      value: rating,
    });
    if (agentId === undefined)
      throw new ApiError(503, 'Agent registration is pending');
    const purchase = store.paymentForProof(`eip155:${chainId}`, txHash);
    if (!purchase?.settlement.success)
      throw new ApiError(404, 'Confirmed payment not found');
    return {
      purchase,
      payload: {
        agentRegistry:
          agentRegistration(publicUrl, agentId).registrations[0]
            ?.agentRegistry ?? null,
        agentId: Number(agentId),
        clientAddress: `eip155:84532:${purchase.fromAddress}`,
        createdAt: purchase.receivedAt,
        value,
        valueDecimals: 0,
        tag1: 'starred',
        endpoint: new URL(purchase.resource, publicUrl).href,
        proofOfPayment: { ...paymentProof(purchase), chainId: String(chainId) },
      },
      uri: new URL(
        `${feedbackPath}/${chainId}/${txHash.toLowerCase()}/${value}`,
        publicUrl,
      ).href,
    };
  };
  app.post(feedbackPath, (req, res) => {
    const { payload, uri } = feedback(
      req.body?.chainId,
      req.body?.txHash,
      req.body?.value,
    );
    return res.json({ payload, uri });
  });
  app.get(`${feedbackPath}/:chainId/:txHash/:value`, (req, res) =>
    res
      .type('json')
      .send(
        JSON.stringify(
          feedback(req.params.chainId, req.params.txHash, req.params.value)
            .payload,
        ),
      ),
  );
  app.post('/api/feedback/submit', async (req, res) => {
    if (!deps.submitFeedback || new URL(publicUrl).protocol !== 'https:')
      throw new ApiError(
        503,
        'Paid feedback requires the public HTTPS deployment',
      );
    const retry = retryKeySchema.safeParse(req.get(retryHeader));
    if (!retry.success)
      throw new ApiError(403, 'The original checkout key is required');
    const { purchase, payload, uri } = feedback(
      req.body?.chainId,
      req.body?.txHash,
      req.body?.value,
    );
    const digest = createHash('sha256').update(retry.data).digest('hex');
    if (purchase.retryDigest !== digest)
      throw new ApiError(403, 'The original checkout key is required');
    const txHash = await deps.submitFeedback({
      paymentId: purchase.id,
      payer: purchase.fromAddress,
      agentId: BigInt(payload.agentId),
      value: payload.value,
      endpoint: payload.endpoint,
      uri,
      registrationUri: new URL(
        '/.well-known/agent-registration.json',
        publicUrl,
      ).href,
      json: JSON.stringify(payload),
    });
    return res.json({ txHash });
  });
  app.get('/.well-known/hermit.svg', (_req, res) =>
    res
      .type('image/svg+xml')
      .send(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="3" fill="#f9f7f3"/><path d="M6 12c0-3 2.5-5 6-5s6 2 6 5v3c0 2-2.7 3-6 3s-6-1-6-3v-3Zm0 2-4-2V8m16 6 4-2V8M2 8V6m0 2 2-2m18 2V6m0 2-2-2M8 17l-3 3m11-3 3 3M10 10h.01M14 10h.01" fill="none" stroke="#a83c17" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      ),
  );
  app.get('/.well-known/agent-registration.json', (_req, res) =>
    res.json(agentRegistration(publicUrl, agentId)),
  );
  app.get('/discovery/resources', async (_req, res) => {
    const challenges = await Promise.all(
      [brief, ...basket.map(signalPath)].map(describe),
    );
    res.json({
      x402Version: 2,
      items: challenges.map(({ resource, accepts }) => ({
        resource: resource.url,
        description: resource.description,
        type: 'http',
        x402Version: 2,
        accepts,
        metadata: { method: 'GET', mimeType: 'application/json' },
      })),
    });
  });
  app.get('/api/proof', async (_req, res) => {
    const [proof, registry] = await Promise.all([
      research.proof(),
      deps.readIdentity?.().catch(() => null),
    ]);
    res.set('Cache-Control', 'no-store').json({
      ...proof,
      calls: proof.calls.map((call) => ({
        id: call.id,
        observedAt: call.observedAt,
        thesisHash: call.thesisHash,
        commitTx: call.commitTx,
        decision: { action: call.decision.action },
      })),
      identity: {
        ...agentRegistration(publicUrl, agentId),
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
