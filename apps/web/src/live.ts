import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CheckoutState,
  FeedbackState,
  Hex,
  Order,
  Payee,
  Proof,
  Purchase,
  TreasuryOutcome,
} from './model.js';

const storageKey = 'hermit-playground-checkout-v1';
const retryHeader = 'HERMIT-PAYMENT-RETRY';
const defaultOrder: Order = { tier: 'brief', chain: 'unichain-sepolia' };
type Intent = {
  order: Order;
  retry: string;
  purchase?: Purchase;
  feedbackTx?: Hex;
};

function intentFromSession(): Intent | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Intent;
    return /^[a-f0-9]{64}$/.test(saved.retry) ? saved : null;
  } catch {
    return null;
  }
}

export function useProof() {
  const [proof, setProof] = useState<Proof | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A retry restarts the read and cancels the old request.
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch('/api/proof', {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(15_000),
          ]),
          cache: 'no-store',
        });
        if (!response.ok)
          throw new Error(`Proof API returned HTTP ${response.status}`);
        const next = (await response.json()) as Proof;
        if (
          !Array.isArray(next.strip) ||
          !Array.isArray(next.degraded) ||
          !next.identity ||
          !next.strategy
        )
          throw new Error('Proof API returned an invalid response');
        if (!controller.signal.aborted) {
          setProof(next);
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : 'Unable to read public proof',
          );
      }
    }
    void read();
    const timer = window.setInterval(() => void read(), 20_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [refresh]);
  return {
    proof,
    error,
    reload: useCallback(() => {
      setError('');
      setRefresh((count) => count + 1);
    }, []),
  };
}

export function useTreasuryOutcome(hash: Hex | undefined) {
  const [state, setState] = useState<{
    hash: Hex;
    outcome: TreasuryOutcome | null;
  }>();
  useEffect(() => {
    if (!hash) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(`/api/treasury/outcomes/${hash}`, {
          cache: 'no-store',
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(6000),
          ]),
        });
        if (!response.ok) throw new Error('Treasury outcome unavailable');
        const outcome = (await response.json()) as TreasuryOutcome;
        if (
          !controller.signal.aborted &&
          hash &&
          outcome.thesisHash.toLowerCase() === hash.toLowerCase()
        )
          setState({ hash, outcome });
      } catch {
        if (!controller.signal.aborted && hash)
          setState({ hash, outcome: null });
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 20_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [hash]);
  return state?.hash === hash ? state?.outcome : undefined;
}

export function usePayee(order: Order) {
  const [items, setItems] = useState<
    | readonly {
        resource: string;
        accepts: readonly { network: string; payTo: string }[];
      }[]
    | null
  >();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh the catalogue on retry.
  useEffect(() => {
    const controller = new AbortController();
    setItems(undefined);
    void fetch('/discovery/resources', {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Payment terms unavailable');
        const { items } = await response.json();
        if (!Array.isArray(items)) throw new Error('Invalid payment terms');
        if (!controller.signal.aborted) setItems(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setItems(null);
      });
    return () => controller.abort();
  }, [attempt]);
  const path =
    order.tier === 'brief'
      ? '/x402/brief'
      : `/x402/signal/${encodeURIComponent(order.ticker)}`;
  const chainId = order.chain === 'base-sepolia' ? 84532 : 1301;
  const terms = items
    ?.find((item) => {
      try {
        return (
          new URL(item.resource).pathname === path &&
          Array.isArray(item.accepts)
        );
      } catch {
        return false;
      }
    })
    ?.accepts.find((option) => option?.network === `eip155:${chainId}`);
  const address = terms?.payTo;
  const payee: Payee | null | undefined =
    items === undefined
      ? undefined
      : typeof address === 'string' && /^0x[0-9a-f]{40}$/i.test(address)
        ? { chainId, address: address as Hex }
        : null;
  return { payee, refresh: () => setAttempt((previous) => previous + 1) };
}

function isHash(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[\da-f]{64}$/i.test(value);
}

function retryDelay(header: string | null) {
  if (!header) return 2_000;
  const requested = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Number.isFinite(requested)
    ? Math.min(60_000, Math.max(requested, 1_000))
    : 2_000;
}

async function postPurchase(current: Intent, signal?: AbortSignal) {
  const response = await fetch('/api/playground/buy', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [retryHeader]: current.retry,
    },
    body: JSON.stringify(current.order),
    signal: AbortSignal.any([
      ...(signal ? [signal] : []),
      AbortSignal.timeout(90_000),
    ]),
  });
  const body = await response.json();
  if (response.status === 202)
    return {
      status: 'pending' as const,
      txHash: isHash(body.transaction ?? '') ? (body.transaction as Hex) : null,
      delay: retryDelay(response.headers.get('retry-after')),
    };
  if (!response.ok)
    return {
      status: 'error' as const,
      message:
        typeof body.error === 'string'
          ? body.error
          : `Checkout returned HTTP ${response.status}`,
      recoverable: ![400, 402, 404].includes(response.status),
    };
  const purchase = body as Purchase;
  const expectedChain = current.order.chain === 'base-sepolia' ? 84532 : 1301;
  if (
    purchase.proofOfPayment?.chainId !== expectedChain ||
    !isHash(purchase.proofOfPayment.txHash) ||
    !purchase.result
  )
    throw new Error('Invalid checkout response');
  return { status: 'paid' as const, purchase };
}

const awaitingCommit = ({ result }: Purchase) =>
  'action' in result && result.commitment?.status === 'pending';
const committed = ({ result }: Purchase) =>
  'action' in result && !!result.commitment?.txHash;

function cacheIntent(next: Intent) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // The original checkout key was persisted before checkout could start.
  }
}

export function useCheckout(reload: () => void) {
  const [initial] = useState(intentFromSession);
  const intent = useRef(initial);
  const [order, setOrder] = useState<Order>(initial?.order ?? defaultOrder);
  const [checkout, setCheckout] = useState<CheckoutState>(
    initial?.purchase
      ? { status: 'paid', purchase: initial.purchase }
      : initial
        ? { status: 'pending', txHash: null }
        : { status: 'idle' },
  );
  const [feedback, setFeedback] = useState<FeedbackState>({
    busy: !!initial?.feedbackTx,
    ...(initial?.feedbackTx ? { txHash: initial.feedbackTx } : {}),
  });
  const busy = useRef(false);
  const rating = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const lifecycle = useRef<AbortController | null>(null);

  function save(next: Intent) {
    sessionStorage.setItem(storageKey, JSON.stringify(next));
    intent.current = next;
  }

  const request = useCallback(
    async function buy(current: Intent, retryCount = 0, background = false) {
      const signal = lifecycle.current?.signal;
      if (busy.current || signal?.aborted) return;
      window.clearTimeout(timer.current);
      busy.current = true;
      if (!background && retryCount === 0) setCheckout({ status: 'sending' });
      const schedule = (
        delay: number,
        next = current,
        reconcile = background,
      ) => {
        timer.current = window.setTimeout(
          () => void buy(next, retryCount + 1, reconcile),
          delay,
        );
      };
      function apply(outcome: Awaited<ReturnType<typeof postPurchase>>) {
        if (signal?.aborted || intent.current?.retry !== current.retry) return;
        if (outcome.status === 'pending') {
          if (!background)
            setCheckout({
              status: 'pending',
              txHash: outcome.txHash,
              paused: retryCount >= 12,
            });
          if (retryCount < 12) schedule(outcome.delay);
          return;
        }
        if (outcome.status === 'error') {
          if (!background) reject(outcome);
          return;
        }
        const next = { ...intent.current, purchase: outcome.purchase };
        intent.current = next;
        cacheIntent(next);
        setCheckout(outcome);
        if (!background || committed(outcome.purchase)) reload();
        if (awaitingCommit(outcome.purchase) && retryCount < 12)
          schedule(15_000, next, true);
      }
      function reject(outcome: Extract<CheckoutState, { status: 'error' }>) {
        if (!outcome.recoverable) {
          sessionStorage.removeItem(storageKey);
          intent.current = null;
        }
        setCheckout(outcome);
      }
      function recover() {
        if (signal?.aborted || background) return;
        if (retryCount < 3) {
          setCheckout((previous) => ({
            status: 'pending',
            txHash: previous.status === 'pending' ? previous.txHash : null,
          }));
          schedule(3_000);
        } else {
          setCheckout({
            status: 'error',
            message:
              'Checkout could not be confirmed. Resume to check the same purchase.',
            recoverable: true,
          });
        }
      }
      try {
        apply(await postPurchase(current, signal));
      } catch {
        recover();
      } finally {
        busy.current = false;
      }
    },
    [reload],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    if (initial && (!initial.purchase || awaitingCommit(initial.purchase)))
      void request(initial, 0, !!initial.purchase);
    if (initial?.feedbackTx)
      void confirmFeedback(
        initial.feedbackTx,
        setFeedback,
        reload,
        controller.signal,
      );
    return () => {
      controller.abort();
      window.clearTimeout(timer.current);
    };
  }, [initial, request, reload]);

  function submit() {
    if (busy.current) return;
    if (intent.current) {
      void request(intent.current);
      return;
    }
    try {
      const retry = Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      const current = { order, retry };
      save(current);
      void request(current);
    } catch {
      setCheckout({
        status: 'error',
        message:
          'Checkout storage is unavailable. Enable session storage to start a purchase.',
        recoverable: false,
      });
    }
  }

  function reset() {
    if (rating.current || busy.current) return;
    window.clearTimeout(timer.current);
    sessionStorage.removeItem(storageKey);
    intent.current = null;
    setCheckout({ status: 'idle' });
    setFeedback({ busy: false });
  }

  async function rate(value: number) {
    const current = intent.current;
    const receipt = current?.purchase?.proofOfPayment;
    if (rating.current || !current || !receipt) return;
    rating.current = true;
    setFeedback({ busy: true });
    try {
      const response = await fetch('/api/feedback/submit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [retryHeader]: current.retry,
        },
        body: JSON.stringify({
          chainId: receipt.chainId,
          txHash: receipt.txHash,
          value,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      const body = await response.json();
      if (!response.ok || !isHash(body.txHash ?? ''))
        throw new Error(
          body.error ?? 'Feedback submission could not be confirmed',
        );
      const txHash = body.txHash as Hex;
      try {
        const next = { ...current, ...intent.current, feedbackTx: txHash };
        intent.current = next;
        cacheIntent(next);
      } catch {
        /* The server keeps the same feedback transaction. */
      }
      await confirmFeedback(
        txHash,
        setFeedback,
        reload,
        lifecycle.current?.signal,
      );
    } catch (cause) {
      setFeedback({
        busy: false,
        error:
          cause instanceof Error
            ? cause.message
            : 'Feedback unavailable. Try again.',
      });
    } finally {
      rating.current = false;
    }
  }

  return {
    order,
    checkout,
    onOrder: setOrder,
    onBuy: submit,
    onReset: reset,
    feedback,
    onFeedback: (value: number) => void rate(value),
  };
}

async function confirmFeedback(
  txHash: Hex,
  update: (state: FeedbackState) => void,
  reload: () => void,
  signal?: AbortSignal,
) {
  update({ busy: true, txHash });
  try {
    const { waitForFeedback } = await import('./viem-feedback.js');
    const receipt = await waitForFeedback(txHash);
    if (signal?.aborted) return;
    if (receipt.transactionHash !== txHash)
      throw new Error('The feedback transaction was replaced.');
    if (receipt.status !== 'success')
      throw new Error('The feedback transaction reverted.');
    update({ busy: false, txHash });
    reload();
  } catch (cause) {
    if (!signal?.aborted)
      update({
        busy: false,
        txHash,
        error:
          cause instanceof Error && /reverted|replaced/.test(cause.message)
            ? cause.message
            : 'Base Sepolia confirmation is unavailable. Check the transaction on BaseScan.',
      });
  }
}
