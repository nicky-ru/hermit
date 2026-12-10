import { createHash } from 'node:crypto';
import type { StockSnapshot } from '@hermit/base-stocks';
import type {
  Network,
  PaymentPayload,
  PaymentRequired,
  SettleResponse,
} from '@x402/core/types';
import { getAddress, type Hex } from 'viem';
import { z } from 'zod';
import type { Research } from './research.js';
import { recoverSettlement } from './settlement.js';
import type {
  CheckoutIntent,
  PaymentRecord,
  Store,
  TxRecord,
} from './store.js';
import { baseNetwork, type Payments } from './x402-facilitator.js';

export const retryHeader = 'HERMIT-PAYMENT-RETRY';
export const retryKeySchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/i)
  .transform((key) => key.toLowerCase());
export const hashSchema = z.custom<Hex>(
  (hash) => typeof hash === 'string' && /^0x[\da-f]{64}$/i.test(hash),
);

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
    authorization: z.object({
      from: z
        .string()
        .regex(/^0x[\da-f]{40}$/i)
        .transform((address) => getAddress(address)),
      nonce: hashSchema,
      validBefore: z.string().regex(/^\d{1,78}$/),
    }),
  }),
});

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Service = Pick<
  Research,
  'signal' | 'brief' | 'execute' | 'proof' | 'reconcileCommit'
>;

export interface Checkout {
  readonly tier: 'signal' | 'brief';
  readonly path: string;
  readonly ticker?: string;
}

export type Purchase =
  | { status: 'paid'; payment: PaymentRecord }
  | { status: 'pending'; settlement?: SettleResponse }
  | { status: 'rejected'; error: string };

const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');

function paymentId(
  network: string,
  asset: string,
  from: string,
  nonce: string,
) {
  return digest([network, asset, from, nonce].join(':').toLowerCase());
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

function pending(
  transaction?: Hex,
  authorization?: CheckoutIntent['authorization'],
): Purchase {
  if (!transaction || !authorization) return { status: 'pending' };
  return {
    status: 'pending',
    settlement: {
      success: false,
      transaction,
      network: authorization.terms.network,
      payer: authorization.from,
      errorReason: 'settlement_pending',
    },
  };
}

export function createCheckout({
  research,
  payments,
  store,
}: {
  research: Service;
  payments: Payments;
  store: Store;
}) {
  const inFlight = new Map<string, Promise<Purchase>>();

  async function prepare(
    checkout: Checkout,
    id: string,
  ): Promise<NonNullable<CheckoutIntent['prepared']>> {
    try {
      if (checkout.ticker)
        return {
          body: await research.signal(checkout.ticker),
          commitState: 'none',
        };
      const result = await research.brief(id);
      return {
        body: result.body,
        call: result.call,
        commitState: result.commit ? 'pending' : 'none',
        ...(result.commit
          ? {
              update: {
                call: result.commit.call,
                market: JSON.stringify(result.commit.market, (_key, value) =>
                  typeof value === 'bigint' ? value.toString() : value,
                ),
              },
            }
          : {}),
      };
    } catch {
      throw new ApiError(503, 'Research temporarily unavailable');
    }
  }

  async function deliver(
    record: PaymentRecord,
    mayStartCommit: boolean,
  ): Promise<Purchase> {
    if (!record.update || record.commitState === 'recorded')
      return { status: 'paid', payment: record };
    const { call, market } = record.update;
    try {
      let txs: readonly TxRecord[] | undefined;
      if (record.commitAttemptBlock !== undefined) {
        txs = await research.reconcileCommit(
          call,
          BigInt(record.commitAttemptBlock),
        );
      } else if (mayStartCommit) {
        const base = payments.reader(baseNetwork);
        if (!base) throw new Error('Base reader is unavailable');
        const block = await base.getBlockNumber({ cacheTime: 0 });
        if (store.claimCommit(record.id, block)) {
          record = { ...record, commitAttemptBlock: block.toString() };
          txs = await research.execute({ call, market: asMarket(market) });
        }
      }
      const commitTx = txs?.find((tx) => tx.kind === 'weightsCommitted')?.hash;
      if (commitTx && txs) {
        const payment: PaymentRecord = {
          ...record,
          commitState: 'recorded',
          body: {
            ...(record.body as object),
            commitment: { status: 'committed', txHash: commitTx },
          },
        };
        store.recordCommit(payment, { ...call, commitTx }, txs);
        return { status: 'paid', payment };
      }
    } catch {
      // A failed RPC read or uncertain write leaves the paid brief available for read-only recovery.
    }
    return {
      status: 'paid',
      payment: {
        ...record,
        body: { ...(record.body as object), commitment: { status: 'pending' } },
      },
    };
  }

  function authenticated(payment: PaymentRecord, intent: CheckoutIntent) {
    return (
      payment.retryDigest === intent.retryDigest &&
      payment.resource === intent.resource
    );
  }

  function settleConfirmed(intent: CheckoutIntent, hash: Hex) {
    const { authorization, prepared } = intent;
    if (!authorization || !prepared)
      throw new Error('Missing prepared checkout');
    const payment: PaymentRecord = {
      ...prepared,
      id: authorization.id,
      retryDigest: intent.retryDigest,
      receivedAt: intent.receivedAt,
      resource: intent.resource,
      fromAddress: authorization.from,
      toAddress: getAddress(authorization.terms.payTo),
      settlement: {
        success: true,
        network: authorization.terms.network,
        transaction: hash.toLowerCase(),
        payer: authorization.from,
      },
    };
    const saved = store.savePayment(payment, intent.id);
    return authenticated(saved, intent)
      ? deliver(saved, true)
      : {
          status: 'rejected' as const,
          error: 'Payment belongs to another checkout',
        };
  }

  function reject(intent: CheckoutIntent, error: string): Purchase {
    const authorization = intent.authorization;
    if (authorization) {
      const { payload: _payload, ...metadata } = authorization;
      store.saveCheckout({
        ...intent,
        authorization: metadata,
        failure: error,
      });
    }
    return { status: 'rejected', error };
  }

  async function reconcile(
    intent: CheckoutIntent,
  ): Promise<Purchase | 'unused'> {
    const { authorization, transaction, scanFrom } = intent;
    if (!authorization || scanFrom === undefined)
      return pending(transaction, authorization);
    const reader = payments.reader(authorization.terms.network);
    if (!reader) return pending(transaction, authorization);
    const outcome = await recoverSettlement(
      reader,
      authorization,
      scanFrom,
      transaction,
    );
    switch (outcome.status) {
      case 'confirmed':
        return settleConfirmed(intent, outcome.hash);
      case 'failed':
        return reject(intent, outcome.error);
      case 'unused':
        return outcome.status;
      case 'pending':
        if (outcome.scanFrom !== undefined && outcome.scanFrom !== scanFrom) {
          store.saveCheckout({ ...intent, scanFrom: outcome.scanFrom });
        }
        return pending(transaction, authorization);
    }
  }

  async function prepareIntent(
    intent: CheckoutIntent,
    checkout: Checkout,
    payload: PaymentPayload,
    terms: NonNullable<CheckoutIntent['authorization']>['terms'],
  ): Promise<CheckoutIntent | Purchase> {
    const verified = await payments.server.verifyPayment(payload, terms);
    if (!verified.isValid) {
      return {
        status: 'rejected',
        error: verified.invalidReason ?? 'Payment verification failed',
      };
    }
    const prepared = await prepare(
      checkout,
      intent.authorization?.id ?? intent.id,
    );
    const reader = payments.reader(terms.network);
    if (!reader) throw new ApiError(503, 'Payment network unavailable');
    const block = await reader.getBlock({ blockTag: 'latest' });
    const ready = { ...intent, prepared, scanFrom: block.number.toString() };
    store.saveCheckout(ready);
    return ready;
  }

  async function advance(
    intent: CheckoutIntent,
    checkout: Checkout,
  ): Promise<Purchase> {
    const { authorization } = intent;
    if (!authorization) throw new Error('Missing checkout authorization');
    const payment = store.payment(authorization.id);
    if (payment?.settlement.success) {
      return authenticated(payment, intent)
        ? deliver(payment, true)
        : { status: 'rejected', error: 'Payment belongs to another checkout' };
    }
    if (intent.failure) return { status: 'rejected', error: intent.failure };

    if (intent.scanFrom !== undefined) {
      const recovery = await reconcile(intent);
      if (recovery !== 'unused') return recovery;
    }
    const { payload, terms } = authorization;
    if (!payload)
      return intent.scanFrom === undefined
        ? reject(intent, 'Payment authorization expired')
        : pending(intent.transaction, authorization);
    if (!intent.prepared) {
      const prepared = await prepareIntent(intent, checkout, payload, terms);
      if ('status' in prepared) return prepared;
      intent = prepared;
    }

    // The verified authorization and prepared result are durable before this call can broadcast.
    const settlement = await payments.server
      .settlePayment(payload, terms)
      .catch(() => null);
    const hash = hashSchema.safeParse(settlement?.transaction);
    if (hash.success) {
      intent = { ...intent, transaction: hash.data };
      store.saveCheckout(intent);
      const recovery = await reconcile(intent);
      return recovery === 'unused'
        ? pending(intent.transaction, authorization)
        : recovery;
    }
    return pending();
  }

  function authorizationFor(
    payload: PaymentPayload,
    challenge: PaymentRequired,
  ) {
    const decoded = exactPayload.safeParse(payload);
    if (!decoded.success) return undefined;
    const terms = payments.server.findMatchingRequirements(
      challenge.accepts,
      payload,
    );
    if (
      !terms ||
      (payload.resource?.url && payload.resource.url !== challenge.resource.url)
    )
      return undefined;
    const { from, nonce, validBefore } = decoded.data.payload.authorization;
    return {
      id: paymentId(terms.network, terms.asset, from, nonce),
      from,
      nonce,
      validBefore,
      terms,
      payload,
    };
  }

  function attachAuthorization(
    intent: CheckoutIntent,
    authorization: NonNullable<CheckoutIntent['authorization']>,
  ) {
    const signed = { ...intent, authorization };
    if (store.saveCheckout(signed, true)) return signed;
    const existing = store.checkout(intent.id);
    if (!existing?.authorization)
      throw new Error('Missing reserved authorization');
    return existing;
  }

  function reuse(
    id: string,
    fingerprint: string,
    retryDigest: string,
    resource: string,
    admit: () => void,
    run: (intent: CheckoutIntent) => Promise<Purchase>,
  ) {
    let intent = store.checkout(id);
    if (!intent) {
      admit();
      store.reserveCheckout({
        id,
        fingerprint,
        retryDigest,
        resource,
        receivedAt: new Date().toISOString(),
      });
      intent = store.checkout(id);
    }
    if (
      !intent ||
      intent.fingerprint !== fingerprint ||
      intent.retryDigest !== retryDigest
    ) {
      throw new ApiError(
        409,
        'Payment retry key is already bound to another checkout',
      );
    }
    const prior = inFlight.get(id);
    if (prior) return prior;
    const result = run(intent).finally(() => {
      inFlight.delete(id);
    });
    inFlight.set(id, result);
    return result;
  }

  return {
    async external(
      checkout: Checkout,
      challenge: PaymentRequired,
      payload: PaymentPayload,
      retryKey: string,
    ): Promise<Purchase> {
      const authorization = authorizationFor(payload, challenge);
      if (!authorization) {
        return Promise.resolve({
          status: 'rejected',
          error: 'Invalid x402 signature or payment terms',
        });
      }
      const retryDigest = digest(retryKey);
      const existing = store.checkout(authorization.id);
      const previous = store.payment(authorization.id);
      if (
        previous &&
        (previous.retryDigest !== retryDigest ||
          previous.resource !== checkout.path)
      ) {
        return { status: 'rejected', error: 'Invalid payment retry' };
      }
      if (!existing && !previous) {
        const verified = await payments.server.verifyPayment(
          payload,
          authorization.terms,
        );
        if (!verified.isValid) {
          return {
            status: 'rejected',
            error: verified.invalidReason ?? 'Payment verification failed',
          };
        }
      }
      if (
        existing &&
        (existing.fingerprint !== checkout.path ||
          existing.retryDigest !== retryDigest)
      ) {
        return Promise.resolve({
          status: 'rejected',
          error: 'Invalid payment retry',
        });
      }
      return reuse(
        authorization.id,
        checkout.path,
        retryDigest,
        checkout.path,
        () => {},
        async (intent) => {
          const prior = store.payment(authorization.id);
          if (prior && !authenticated(prior, intent))
            return { status: 'rejected', error: 'Invalid payment retry' };
          if (prior?.settlement.success)
            return deliver(prior, Boolean(intent.authorization));
          if (!intent.authorization) {
            // Legacy pending rows already have a transaction hash but no durable scan window.
            if (prior) return recoverLegacy(prior, authorization);
            intent = attachAuthorization(intent, authorization);
          }
          return advance(intent, checkout);
        },
      );
    },

    demo(
      checkout: Checkout,
      network: Network,
      retryKey: string,
      describe: () => Promise<PaymentRequired>,
      admit: () => void,
    ) {
      const retryDigest = digest(retryKey);
      return reuse(
        `demo:${retryDigest}`,
        `${network}:${checkout.path}`,
        retryDigest,
        checkout.path,
        admit,
        async (intent) => {
          if (!intent.authorization) {
            if (!payments.buyer)
              throw new ApiError(503, 'Demo buyer unavailable');
            const challenge = await describe();
            const accepts = challenge.accepts.filter(
              (terms) => terms.network === network,
            );
            const payload = await payments.buyer.createPaymentPayload({
              ...challenge,
              accepts,
            });
            const authorization = authorizationFor(payload, challenge);
            if (!authorization)
              throw new Error('Invalid demo buyer authorization');
            intent = attachAuthorization(intent, authorization);
          }
          return advance(intent, checkout);
        },
      );
    },
  };

  async function recoverLegacy(
    record: PaymentRecord,
    authorization: NonNullable<CheckoutIntent['authorization']>,
  ): Promise<Purchase> {
    const reader = payments.reader(authorization.terms.network);
    const hash = hashSchema.safeParse(record.settlement.transaction);
    if (!reader || !hash.success) return pending();
    const block = await reader.getBlockNumber().catch(() => null);
    if (block === null) return pending(hash.data, authorization);
    const outcome = await recoverSettlement(
      reader,
      authorization,
      block.toString(),
      hash.data,
    );
    if (outcome.status !== 'confirmed')
      return pending(hash.data, authorization);
    const payment = {
      ...record,
      settlement: {
        success: true,
        transaction: outcome.hash.toLowerCase(),
        network: record.settlement.network,
        payer: record.fromAddress,
      },
    };
    store.savePayment(payment);
    return deliver(payment, false);
  }
}
