import { createHash, randomBytes } from 'node:crypto';
import {
  agentRegistration,
  ERC8004_REPUTATION,
  type StockSnapshot,
} from '@hermit/base-stocks';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import type {
  Network,
  PaymentPayload,
  PaymentRequired,
  SettleResponse,
} from '@x402/core/types';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { erc20Abi, getAddress, parseAbiItem, parseEventLogs } from 'viem';
import { z } from 'zod';
import type { Research } from './research.js';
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
const hashSchema = z.custom<`0x${string}`>(
  (hash) => typeof hash === 'string' && /^0x[\da-f]{64}$/i.test(hash),
);
const addrSchema = z
  .string()
  .regex(/^0x[\da-f]{40}$/i)
  .transform((value) => getAddress(value));
const authorizationUsed = parseAbiItem(
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
);
const retryHeader = 'HERMIT-PAYMENT-RETRY';
const retryKeySchema = z.string().regex(/^[0-9a-f]{64}$/);

const exactPayload = z.object({
  x402Version: z.literal(2),
  accepted: z.object({
    scheme: z.literal('exact'),
    network: z.string(),
    asset: z.string(),
    amount: z.string(),
    payTo: z.string(),
  }),
  payload: z.object({
    signature: z.string().regex(/^0x[\da-f]+$/i),
    authorization: z.object({ from: addrSchema, nonce: hashSchema }),
  }),
});
const feedbackSchema = z.object({
  chainId: z.union([z.literal(84532), z.literal(1301)]),
  txHash: hashSchema,
  value: z.coerce.number().int().min(0).max(100),
});
const serializer = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value;
const marketReader = (market: StockSnapshot) =>
  JSON.stringify(market, serializer);

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function paymentProof(payment: PaymentRecord) {
  return {
    chainId: Number(payment.settlement.network.split(':')[1]),
    txHash: payment.settlement.transaction,
    fromAddress: payment.fromAddress,
    toAddress: payment.toAddress,
  };
}

function paymentId(
  network: Network,
  asset: string,
  from: string,
  nonce: string,
) {
  return createHash('sha256')
    .update([network, asset, from, nonce].join(':').toLowerCase())
    .digest('hex');
}

function asMarket(json: string): StockSnapshot {
  const parsed: Omit<StockSnapshot, 'blockNumber' | 'marks'> & {
    blockNumber: string;
    marks: Array<
      Omit<StockSnapshot['marks'][number], 'blockNumber'> & {
        blockNumber: string;
      }
    >;
  } = JSON.parse(json);
  return {
    ...parsed,
    blockNumber: BigInt(parsed.blockNumber),
    marks: parsed.marks.map((mark) => ({
      ...mark,
      blockNumber: BigInt(mark.blockNumber),
    })),
  };
}

type Service = Pick<Research, 'signal' | 'brief' | 'execute' | 'proof'>;

interface Checkout {
  readonly tier: keyof typeof prices;
  readonly path: string;
  readonly ticker?: string;
}
interface Purchase {
  readonly payment?: PaymentRecord;
  readonly error?: string;
}

function createCheckout(deps: {
  research: Service;
  payments: Payments;
  store: Store;
}) {
  const { research, payments, store } = deps;
  const inFlight = new Map<
    string,
    { retryDigest: string; result: Promise<Purchase> }
  >();

  async function deliver(record: PaymentRecord): Promise<Purchase> {
    if (
      !record.settlement.success ||
      !record.update ||
      record.commitState === 'recorded'
    )
      return { payment: record };
    try {
      const { call, market } = record.update;
      const txs = await research.execute({ call, market: asMarket(market) });
      const commitTx = txs.find((tx) => tx.kind === 'weightsCommitted')?.hash;
      const payment: PaymentRecord = {
        ...record,
        commitState: 'recorded',
        body: {
          ...(record.body as object),
          commitment: { status: 'committed', txHash: commitTx ?? null },
        },
      };
      store.recordCommit(
        payment,
        { ...call, ...(commitTx ? { commitTx } : {}) },
        txs,
      );
      return { payment };
    } catch {
      return {
        payment: {
          ...record,
          body: {
            ...(record.body as object),
            commitment: { status: 'pending' },
          },
        },
      };
    }
  }

  async function insureSettlement(
    prior: PaymentRecord,
    asset: string,
    nonce: `0x${string}`,
    amount: string,
  ): Promise<Purchase> {
    if (prior.settlement.success) return deliver(prior);
    const tx = hashSchema.safeParse(prior.settlement.transaction);
    const reader = payments.reader(prior.settlement.network);
    if (!tx.success || !reader)
      return { error: 'Settlement could not be confirmed' };
    const receipt = await reader
      .getTransactionReceipt({ hash: tx.data })
      .catch(() => null);
    if (!receipt) return { payment: prior };
    if (receipt.status === 'reverted') return { error: 'Settlement reverted' };
    const logs = receipt.logs.filter(
      (log) => log.address.toLowerCase() === asset.toLowerCase(),
    );
    const used = parseEventLogs({ abi: [authorizationUsed], logs }).some(
      ({ args }) =>
        args.authorizer === prior.fromAddress &&
        args.nonce.toLowerCase() === nonce.toLowerCase(),
    );
    const transferred = parseEventLogs({
      abi: erc20Abi,
      eventName: 'Transfer',
      logs,
    }).some(
      ({ args }) =>
        args.from === prior.fromAddress &&
        args.to === prior.toAddress &&
        args.value === BigInt(amount),
    );
    if (!used || !transferred)
      return { error: 'Settlement receipt did not show the expected transfer' };
    const paid = {
      ...prior,
      settlement: { ...prior.settlement, success: true },
    };
    delete paid.settlement.errorReason;
    store.savePayment(paid);
    return deliver(paid);
  }

  async function prepare(checkout: Checkout, id: string) {
    try {
      return checkout.ticker
        ? {
            body: await research.signal(checkout.ticker),
            call: undefined,
            commit: undefined,
          }
        : await research.brief(id);
    } catch {
      throw new ApiError(503, 'Research temporarily unavailable');
    }
  }

  return async function purchase(
    checkout: Checkout,
    challenge: PaymentRequired,
    payload: PaymentPayload,
    retryKey: string,
  ): Promise<Purchase> {
    const decoded = exactPayload.safeParse(payload);
    if (!decoded.success) return { error: 'Invalid x402 signature payload' };
    const terms = payments.server.findMatchingRequirements(
      challenge.accepts,
      payload,
    );
    if (
      !terms ||
      (payload.resource?.url && payload.resource.url !== challenge.resource.url)
    ) {
      return { error: 'Payment terms do not match this resource' };
    }
    const { from, nonce } = decoded.data.payload.authorization;
    const id = paymentId(terms.network, terms.asset, from, nonce);
    const retryDigest = createHash('sha256').update(retryKey).digest('hex');
    const existing = inFlight.get(id);
    if (existing) {
      if (retryDigest !== existing.retryDigest)
        return { error: 'Invalid payment retry' };
      const result = await existing.result;
      return result.payment?.resource === checkout.path
        ? result
        : { error: 'Payment is already in use' };
    }

    const run = async (): Promise<Purchase> => {
      const prior = store.payment(id);
      if (prior) {
        if (prior.retryDigest !== retryDigest)
          return { error: 'Invalid payment retry' };
        if (prior.resource !== checkout.path)
          return { error: 'Payment belongs to another resource' };
        return insureSettlement(prior, terms.asset, nonce, terms.amount);
      }
      const verified = await payments.server.verifyPayment(payload, terms);
      if (!verified.isValid)
        return {
          error: verified.invalidReason ?? 'Payment verification failed',
        };
      const result = await prepare(checkout, id);
      const settlement = await payments.server.settlePayment(payload, terms);
      if (
        !settlement.success &&
        settlement.errorReason !== 'settlement_pending'
      ) {
        return { error: settlement.errorReason ?? 'Settlement failed' };
      }
      const record: PaymentRecord = {
        id,
        retryDigest,
        receivedAt: new Date().toISOString(),
        resource: checkout.path,
        fromAddress: from,
        toAddress: getAddress(terms.payTo),
        body: result.body,
        settlement: {
          ...settlement,
          transaction: settlement.transaction.toLowerCase(),
        },
        commitState: result.commit ? 'pending' : 'none',
        ...(result.call && !result.commit ? { call: result.call } : {}),
        ...(result.commit
          ? {
              update: {
                call: result.commit.call,
                market: marketReader(result.commit.market),
              },
            }
          : {}),
      };
      store.savePayment(record);
      return deliver(record);
    };

    const done = run();
    inFlight.set(id, { retryDigest, result: done });
    try {
      return await done;
    } finally {
      inFlight.delete(id);
    }
  };
}

function responseWithPayment(res: Response, payment: PaymentRecord) {
  const receipt: SettleResponse = payment.settlement;
  res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(receipt));
  if (!receipt.success) {
    return res
      .status(202)
      .json({ status: 'settlement_pending', transaction: receipt.transaction });
  }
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
        const result = await order(checkout, challenge, payload, retryKey);
        if (result.payment) {
          res.set(retryHeader, retryKey);
          return responseWithPayment(res, result.payment);
        }
        challenge.error = result.error ?? 'Payment rejected';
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
    if (!payments.buyer) throw new ApiError(503, 'Demo buyer unavailable');
    if (!allowPurchase(req.ip ?? 'local'))
      throw new ApiError(429, 'Demo purchase limit reached');
    const challenge = await describe(checkout);
    const accepts = challenge.accepts.filter(
      (terms) => terms.network === networks[buy.chain],
    );
    const payload = await payments.buyer.createPaymentPayload({
      ...challenge,
      accepts,
    });
    const result = await order(
      checkout,
      challenge,
      payload,
      randomBytes(32).toString('hex'),
    );
    if (!result.payment)
      throw new ApiError(402, result.error ?? 'Payment rejected');
    return responseWithPayment(res, result.payment);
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
  app.post(feedbackPath, (req, res) =>
    res.json(feedback(req.body?.chainId, req.body?.txHash, req.body?.value)),
  );
  app.get(`${feedbackPath}/:chainId/:txHash/:value`, (req, res) =>
    res.json(
      feedback(req.params.chainId, req.params.txHash, req.params.value).payload,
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
