import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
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
  CallSnapshot,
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
> &
  Partial<Pick<Research, 'commitDeadline'>>;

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
  onConfirmed,
}: {
  research: Service;
  payments: Payments;
  store: Store;
  onConfirmed?: (payment: PaymentRecord) => void | Promise<void>;
}) {
  const inFlight = new Map<
    string,
    { fingerprint: string; retryDigest: string; result: Promise<Purchase> }
  >();

  const leaseSeconds = 45;
  const activeClaim = new AsyncLocalStorage<() => Promise<boolean>>();

  async function assertClaim() {
    if (!(await activeClaim.getStore()?.()))
      throw new ApiError(
        503,
        'Checkout lease expired. Retry with the same key',
      );
  }

  async function saveIntent(
    intent: CheckoutIntent,
    previouslyUnsigned = false,
  ) {
    await assertClaim();
    return store.saveCheckout(intent, previouslyUnsigned);
  }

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
    if (record.commitExpired) return pendingCommit(record, 'expired');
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
        if (!txs && (await isCommitExpired(call))) {
          await store.expireCommit(record.id);
          return pendingCommit(record, 'expired');
        }
        if (!txs && mayStartCommit && record.durableCommit)
          txs = await research.execute({ call, market: asMarket(market) });
      } else if (mayStartCommit) {
        const base = payments.reader(baseNetwork);
        if (!base) throw new Error('Base reader is unavailable');
        const block = await base.getBlockNumber({ cacheTime: 0 });
        if (await store.claimCommit(record.id, block)) {
          record = {
            ...record,
            durableCommit: true,
            commitAttemptBlock: block.toString(),
          };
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
        await store.recordCommit(payment, { ...call, commitTx }, txs);
        return { status: 'paid', payment };
      }
    } catch {
      // A failed RPC read or uncertain write leaves the paid brief available for read-only recovery.
    }
    return pendingCommit(record, 'pending');
  }

  async function isCommitExpired(call: CallSnapshot) {
    const deadline = research.commitDeadline?.(call);
    if (deadline === undefined) return false;
    const head = await payments
      .reader(baseNetwork)
      ?.getBlock({ blockTag: 'latest' });
    return head !== undefined && head.timestamp > deadline + 120n;
  }

  function pendingCommit(
    record: PaymentRecord,
    status: 'pending' | 'expired',
  ): Purchase {
    return {
      status: 'paid',
      payment: {
        ...record,
        body: { ...(record.body as object), commitment: { status } },
      },
    };
  }

  function authenticated(payment: PaymentRecord, intent: CheckoutIntent) {
    return (
      payment.retryDigest === intent.retryDigest &&
      payment.resource === intent.resource
    );
  }

  async function settleConfirmed(intent: CheckoutIntent, hash: Hex) {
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
    const saved = await saveConfirmed(payment, intent.id);
    return authenticated(saved, intent)
      ? deliver(saved, true)
      : {
          status: 'rejected' as const,
          error: 'Payment belongs to another checkout',
        };
  }

  async function saveConfirmed(payment: PaymentRecord, checkoutId?: string) {
    const saved = await store.savePayment(payment, checkoutId);
    if (saved.written) {
      try {
        await onConfirmed?.(saved.payment);
      } catch {
        console.warn('Checkout follow-up failed', { paymentId: payment.id });
      }
    }
    return saved.payment;
  }

  async function reject(
    intent: CheckoutIntent,
    error: string,
  ): Promise<Purchase> {
    const authorization = intent.authorization;
    if (authorization) {
      const { payload: _payload, ...metadata } = authorization;
      await saveIntent({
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
          await saveIntent({ ...intent, scanFrom: outcome.scanFrom });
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
    await saveIntent(ready);
    return ready;
  }

  async function advance(
    intent: CheckoutIntent,
    checkout: Checkout,
  ): Promise<Purchase> {
    const { authorization } = intent;
    if (!authorization) throw new Error('Missing checkout authorization');
    const payment = await store.payment(authorization.id);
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
    await assertClaim();
    const settlement = await (payments.settle
      ? payments.settle(payload, terms, authorization.id)
      : payments.server.settlePayment(payload, terms)
    ).catch(() => null);
    const hash = hashSchema.safeParse(settlement?.transaction);
    if (hash.success) {
      intent = { ...intent, transaction: hash.data };
      await saveIntent(intent);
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

  async function attachAuthorization(
    intent: CheckoutIntent,
    authorization: NonNullable<CheckoutIntent['authorization']>,
  ) {
    const signed = { ...intent, authorization };
    if (await saveIntent(signed, true)) return signed;
    const existing = await store.checkout(intent.id);
    if (!existing?.authorization)
      throw new Error('Missing reserved authorization');
    return existing;
  }

  function reuse(
    id: string,
    fingerprint: string,
    retryDigest: string,
    resource: string,
    admit: () => void | Promise<void>,
    run: (intent: CheckoutIntent) => Promise<Purchase>,
  ) {
    const prior = inFlight.get(id);
    if (
      prior &&
      prior.fingerprint === fingerprint &&
      prior.retryDigest === retryDigest
    )
      return prior.result;
    const result = exclusive(id, async () => {
      let intent = await store.checkout(id);
      if (!intent) {
        const sameKey = await store.checkoutForRetry(retryDigest);
        if (sameKey && sameKey.id !== id)
          throw new ApiError(
            409,
            'Payment retry key is already bound to another checkout',
          );
        await admit();
        await assertClaim();
        await store.reserveCheckout({
          id,
          fingerprint,
          retryDigest,
          resource,
          receivedAt: new Date().toISOString(),
        });
        intent = await store.checkout(id);
      }
      if (
        !intent ||
        intent.fingerprint !== fingerprint ||
        intent.retryDigest !== retryDigest
      )
        throw new ApiError(
          409,
          'Payment retry key is already bound to another checkout',
        );
      return run(intent);
    }).finally(() => {
      if (inFlight.get(id)?.result === result) inFlight.delete(id);
    });
    if (!prior) inFlight.set(id, { fingerprint, retryDigest, result });
    return result;
  }

  async function exclusive(id: string, run: () => Promise<Purchase>) {
    const name = `checkout:${id}`;
    const owner = randomUUID();
    if (!(await store.claim(name, owner, leaseSeconds))) return pending();
    const renew = () => Promise.resolve(store.renew(name, owner, leaseSeconds));
    const heartbeat = setInterval(() => {
      void renew().catch(() => false);
    }, 15_000).unref();
    try {
      return await activeClaim.run(renew, run);
    } finally {
      clearInterval(heartbeat);
      await store.release(name, owner);
    }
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
      const existing = await store.checkout(authorization.id);
      const previous = await store.payment(authorization.id);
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
          const prior = await store.payment(authorization.id);
          if (prior && !authenticated(prior, intent))
            return { status: 'rejected', error: 'Invalid payment retry' };
          if (prior?.settlement.success)
            return deliver(prior, Boolean(intent.authorization));
          if (!intent.authorization) {
            // Legacy pending rows already have a transaction hash but no durable scan window.
            if (prior) return recoverLegacy(prior, authorization);
            intent = await attachAuthorization(intent, authorization);
          }
          return advance(intent, checkout);
        },
      );
    },

    async retry(
      checkout: Checkout,
      retryKey: string,
    ): Promise<Purchase | undefined> {
      const intent = await store.checkoutForRetry(digest(retryKey));
      if (
        !intent ||
        intent.resource !== checkout.path ||
        intent.id.startsWith('demo:')
      )
        return undefined;
      if (intent.authorization)
        return exclusive(intent.id, async () => {
          const current = await store.checkout(intent.id);
          return current?.authorization
            ? advance(current, checkout)
            : pending();
        });
      const payment = await store.payment(intent.id);
      if (payment?.settlement.success && authenticated(payment, intent))
        return deliver(payment, false);
      return pending();
    },
    async maintain() {
      for (const intent of await store.pendingCheckouts()) {
        await exclusive(intent.id, async () => {
          const current = await store.checkout(intent.id);
          if (!current?.prepared || current.failure) return pending();
          const ticker = current.resource.startsWith('/x402/signal/')
            ? current.resource.slice('/x402/signal/'.length)
            : undefined;
          return advance(current, {
            path: current.resource,
            ...(ticker ? { tier: 'signal', ticker } : { tier: 'brief' }),
          });
        });
      }
      for (const payment of await store.pendingCommits())
        await deliver(payment, true);
    },
    demo(
      checkout: Checkout,
      network: Network,
      retryKey: string,
      describe: () => Promise<PaymentRequired>,
      admit: () => void | Promise<void>,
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
            intent = await attachAuthorization(intent, authorization);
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
    return deliver(await saveConfirmed(payment), false);
  }
}
