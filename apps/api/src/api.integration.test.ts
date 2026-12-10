import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strategySpecSchema } from '@hermit/agent-core';
import type { StockSnapshot } from '@hermit/base-stocks';
import { x402Client } from '@x402/core/client';
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http';
import { x402ResourceServer } from '@x402/core/server';
import type { Network } from '@x402/core/types';
import { ExactEvmScheme as ClientExact } from '@x402/evm/exact/client';
import { ExactEvmScheme as ServerExact } from '@x402/evm/exact/server';
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  type Hex,
  numberToHex,
  parseAbiItem,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import type { SettlementReader } from './settlement.js';
import { type CallSnapshot, openStore, type Store } from './store.js';
import { baseNetwork, unichainNetwork } from './x402-facilitator.js';

const usdc = '0x0000000000000000000000000000000000000001';
const recipient = '0x0000000000000000000000000000000000000002';
const buyer = privateKeyToAccount(numberToHex(1, { size: 32 }));
const hash = numberToHex(45, { size: 32 });

const authorizationUsed = parseAbiItem(
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
);
const transfer = erc20Abi.find(
  (item) => item.type === 'event' && item.name === 'Transfer',
);
const checkoutHeaders = (key: string) => ({
  'Content-Type': 'application/json',
  'HERMIT-PAYMENT-RETRY': key,
});

async function fixture() {
  let settlements = 0;
  let settleMode: 'success' | 'pending' | 'unknown' | 'dropped' = 'success';
  const sent = new Map<Hex, Hex>();
  const settlementNonces: Hex[] = [];
  let receiveOnChain = () => {};
  const authorizationReceipts = new Map<
    Hex,
    { transactionHash: Hex; status: string; logs: unknown[] }
  >();
  const authorizationEvents = new Map<Hex, Hex>();
  const reader = {
    getBlockNumber: async () => 1000n,
    getBlock: async () => ({
      number: 1000n,
      timestamp: BigInt(Math.floor(Date.now() / 1000)),
    }),
    readContract: async ({ args }: { args: [Hex, Hex] }) =>
      authorizationEvents.has(args[1]),
    getLogs: async ({ args }: { args: { nonce: Hex } }) => {
      const transactionHash = authorizationEvents.get(args.nonce);
      return transactionHash ? [{ transactionHash }] : [];
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const receipt = authorizationReceipts.get(hash);
      if (!receipt) throw new Error('Transaction not mined yet');
      return receipt;
    },
  } as unknown as SettlementReader;
  const rails = [baseNetwork, unichainNetwork] as const;
  const protocol = new x402ResourceServer({
    getSupported: async () => ({
      kinds: rails.map((network) => ({
        scheme: 'exact',
        x402Version: 2,
        network,
      })),
      signers: {},
      extensions: [],
    }),
    verify: async () => ({ isValid: true, payer: buyer.address }),
    settle: async (payload, terms) => {
      const { nonce } = payload.payload.authorization as { nonce: Hex };
      settlementNonces.push(nonce);
      if (settleMode === 'dropped')
        throw new Error('No transaction hash returned');
      let transaction = sent.get(nonce);
      if (!transaction) {
        settlements++;
        transaction = numberToHex(44 + settlements, { size: 32 });
        sent.set(nonce, transaction);
      }
      const minedHash = transaction;
      receiveOnChain = () => {
        authorizationEvents.set(nonce, minedHash);
        authorizationReceipts.set(minedHash, {
          transactionHash: minedHash,
          status: 'success',
          logs: [
            {
              address: usdc,
              topics: encodeEventTopics({
                abi: [authorizationUsed],
                eventName: 'AuthorizationUsed',
                args: { authorizer: buyer.address, nonce },
              }),
              data: '0x',
            },
            {
              address: usdc,
              topics: encodeEventTopics({
                abi: [transfer],
                eventName: 'Transfer',
                args: { from: buyer.address, to: recipient },
              }),
              data: encodeAbiParameters(
                [{ type: 'uint256' }],
                [BigInt(terms.amount)],
              ),
            },
          ],
        });
      };
      if (settleMode !== 'pending') receiveOnChain();
      if (settleMode === 'unknown')
        throw new Error('Lost settlement RPC response');
      return {
        success: settleMode === 'success',
        transaction,
        network: terms.network,
        payer: buyer.address,
        ...(settleMode === 'pending'
          ? { errorReason: 'settlement_pending' }
          : {}),
      };
    },
  });
  for (const rail of rails) protocol.register(rail, new ServerExact());
  await protocol.initialize();
  const client = x402Client.fromConfig({
    schemes: rails.map((network) => ({
      network,
      client: new ClientExact(buyer),
    })),
    spendControls: {
      allowedAssets: rails.map((network) => ({
        network,
        asset: usdc,
        maxAmountPerPayment: '250000',
      })),
    },
  });
  const signal = vi.fn(async (ticker: string) => ({
    ticker,
    isMarketOpen: false,
    observedAt: new Date(0).toISOString(),
    mainnetBlockNumber: '1',
    nav: undefined,
    spot: undefined,
    spread: undefined,
    multiplier: undefined,
    isStaleNav: false,
    stance: 'NEUTRAL' as const,
    blockers: [],
    citations: [],
    latestThesisHash: null,
  }));
  const thesisHash = numberToHex(47, { size: 32 });
  const commitHash = numberToHex(48, { size: 32 });
  const market: StockSnapshot = {
    stocks: [],
    marks: [],
    observedAt: new Date(0).toISOString(),
    isMarketOpen: true,
    blockNumber: 1n,
  };
  const entry = {
    ticker: 'TEST',
    price: 100,
    spreadBps: -80,
    sourceUrl: 'https://example.com/pool',
  };
  const brief = vi.fn(async (id: string) => {
    const call: CallSnapshot = {
      id,
      thesisHash,
      marks: [entry],
      observedAt: market.observedAt,
      isMarketOpen: true,
      decision: {
        action: 'UPDATE_WEIGHTS',
        allocations: [],
        citations: {},
        toolTrace: [],
        invalidation: 'Review when the spread closes.',
      },
    };
    return {
      body: {
        ...call.decision,
        observedAt: market.observedAt,
        isMarketOpen: true,
        blockers: [],
        mainnetBlockNumber: market.blockNumber.toString(),
        thesisHash,
      },
      call,
      commit: { call, market },
    };
  });
  const execute = vi.fn(async () => {
    return [
      {
        network: baseNetwork,
        kind: 'weightsCommitted' as const,
        hash: commitHash,
      },
    ];
  });
  const band = { entryBps: 50, exitBps: 25, maxBps: 100 };
  const reconcileCommit = vi
    .fn<import('./checkout.js').Service['reconcileCommit']>()
    .mockResolvedValue(undefined);
  const submitFeedback = vi.fn(async () => numberToHex(49, { size: 32 }));
  async function listen(store: Store) {
    const app = await createApp({
      publicUrl: 'https://example.com',
      agentId: '3',
      submitFeedback,
      basket: ['TEST', 'OTHER'],
      store,
      research: {
        signal,
        brief,
        execute,
        reconcileCommit,
        proof: async () => ({
          strip: [],
          treasury: null,
          calls: store.calls(),
          toolTrace: [],
          transactionHistory: store.history(),
          grades: store.gradesWithCalls(),
          activity: {
            paidRequests: store.activity().paidRequests,
            observedSweepUsdc: '0',
          },
          toolScoreboard: [],
          strategy: strategySpecSchema.parse({
            name: 'Test',
            basket: ['TEST'],
            bands: { marketOpen: band, offHours: band },
            maxAssetWeightBps: 2000,
            minCashReserveBps: 1000,
            staleNavMinutes: 60,
            targetTtlMinutes: 30,
            allowOffHoursRebalance: false,
            enabledCollectors: [],
            enabledTools: [],
          }),
          degraded: [],
        }),
      },
      payments: {
        server: protocol,
        buyer: client,
        reader: () => reader,
        requirements: (amount) =>
          protocol.buildPaymentRequirementsFromOptions(
            rails.map((network: Network) => ({
              scheme: 'exact',
              network,
              payTo: recipient,
              price: {
                amount,
                asset: usdc,
                extra: {
                  name: 'USDC',
                  version: '2',
                  assetTransferMethod: 'eip3009',
                },
              },
            })),
            undefined,
          ),
      },
    });
    const listener = app.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string')
      throw new Error('Test HTTP server did not start');
    return {
      origin: `http://127.0.0.1:${address.port}`,
      close: () =>
        new Promise<void>((resolve) => {
          listener.close(() => {
            store.close();
            resolve();
          });
        }),
    };
  }
  return {
    listen,
    client,
    signal,
    brief,
    execute,
    reconcileCommit,
    entry,
    thesisHash,
    commitHash,
    settlements: () => settlements,
    settlementNonces,
    transferCount: () => authorizationReceipts.size,
    receive: () => receiveOnChain(),
    setSettleMode: (mode: typeof settleMode) => {
      settleMode = mode;
    },
  };
}

it('challenges on both rails, validates retry ownership, and hosts confirmed payment proof', async () => {
  const store = openStore(':memory:');
  const live = await fixture();
  const { origin, close } = await live.listen(store);
  const { client, signal, execute, entry, thesisHash, commitHash } = live;
  try {
    const path = '/x402/signal/TEST';
    const challengeResponse = await fetch(origin + path);
    expect(challengeResponse.status).toBe(402);
    const challenge = decodePaymentRequiredHeader(
      challengeResponse.headers.get('PAYMENT-REQUIRED') ?? '',
    );
    expect(
      challenge.accepts.map((terms) => [terms.network, terms.amount]),
    ).toEqual([
      [baseNetwork, '50000'],
      [unichainNetwork, '50000'],
    ]);
    const payload = await client.createPaymentPayload(challenge);
    const payment = encodePaymentSignatureHeader(payload);
    const retry = 'ab'.repeat(32);
    const headers = {
      'PAYMENT-SIGNATURE': payment,
      'HERMIT-PAYMENT-RETRY': retry,
    };
    const paid = await fetch(origin + path, { headers });
    expect(paid.status, await paid.clone().text()).toBe(200);
    expect(
      decodePaymentResponseHeader(paid.headers.get('PAYMENT-RESPONSE') ?? '')
        .transaction,
    ).toBe(hash);
    expect(await paid.json()).toMatchObject({
      result: { ticker: 'TEST' },
      proofOfPayment: { txHash: hash },
    });
    expect((await fetch(origin + path, { headers })).status).toBe(200);
    expect(
      (
        await fetch(origin + path, {
          headers: { 'PAYMENT-SIGNATURE': payment },
        })
      ).status,
    ).toBe(402);
    expect(
      (await fetch(`${origin}/x402/signal/OTHER`, { headers })).status,
    ).toBe(402);
    expect(live.settlements()).toBe(1);
    expect(signal).toHaveBeenCalledTimes(1);

    const feedback = await fetch(`${origin}/api/feedback/payload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: 84532, txHash: hash, value: 80 }),
    });
    expect(await feedback.json()).toMatchObject({
      payload: {
        agentId: 3,
        value: 80,
        proofOfPayment: { txHash: hash, fromAddress: buyer.address },
      },
    });
    const feedbackBody = { chainId: 84532, txHash: hash, value: 80 };
    const feedbackRequest = (key: string) =>
      fetch(`${origin}/api/feedback/submit`, {
        method: 'POST',
        headers: checkoutHeaders(key),
        body: JSON.stringify(feedbackBody),
      });
    expect((await feedbackRequest('ee'.repeat(32))).status).toBe(403);
    const feedbackTx = await feedbackRequest(retry);
    expect(feedbackTx.status).toBe(200);
    expect(await feedbackTx.json()).toEqual({
      txHash: numberToHex(49, { size: 32 }),
    });
    const feedbackFile = await fetch(
      `${origin}/api/feedback/payload/84532/${hash}/80`,
    );
    expect(await feedbackFile.text()).toBe(
      JSON.stringify({
        agentRegistry:
          'eip155:84532:0x8004A818BFB912233c491871b3d84c89A494BD9e',
        agentId: 3,
        clientAddress: `eip155:84532:${buyer.address}`,
        createdAt: store.paymentForProof(baseNetwork, hash)?.receivedAt,
        value: 80,
        valueDecimals: 0,
        tag1: 'starred',
        endpoint: 'https://example.com/x402/signal/TEST',
        proofOfPayment: {
          chainId: '84532',
          txHash: hash,
          fromAddress: buyer.address,
          toAddress: store.paymentForProof(baseNetwork, hash)?.toAddress,
        },
      }),
    );
    const playground = await fetch(`${origin}/api/playground/buy`, {
      method: 'POST',
      headers: checkoutHeaders('24'.repeat(32)),
      body: JSON.stringify({
        tier: 'signal',
        chain: 'unichain-sepolia',
        ticker: 'TEST',
      }),
    });
    expect(playground.status, await playground.clone().text()).toBe(200);
    expect(await playground.json()).toMatchObject({
      proofOfPayment: { chainId: 1301 },
    });
    expect(store.history()).toHaveLength(2);
    const purchasedBrief = await fetch(`${origin}/api/playground/buy`, {
      method: 'POST',
      headers: checkoutHeaders('25'.repeat(32)),
      body: JSON.stringify({ tier: 'brief', chain: 'unichain-sepolia' }),
    });
    expect(purchasedBrief.status, await purchasedBrief.clone().text()).toBe(
      200,
    );
    expect(await purchasedBrief.json()).toMatchObject({
      result: {
        thesisHash,
        invalidation: 'Review when the spread closes.',
        commitment: { status: 'committed', txHash: commitHash },
      },
    });
    expect(execute).toHaveBeenCalledOnce();
    store.grade(
      [{ ...entry, price: 101, spreadBps: -20 }],
      new Date(3_600_000).toISOString(),
    );
    const proof = await fetch(`${origin}/api/proof`);
    const proofBody = await proof.json();
    expect(proofBody.calls).toEqual([
      {
        id: expect.any(String),
        observedAt: new Date(0).toISOString(),
        thesisHash,
        commitTx: commitHash,
        decision: { action: 'UPDATE_WEIGHTS' },
      },
    ]);
    expect(proofBody).toMatchObject({
      grades: [
        expect.objectContaining({
          horizonHours: 1,
          returnBps: 100,
          convergenceBps: 60,
        }),
      ],
    });
  } finally {
    await close();
  }
});

const buyBrief = (origin: string, key: string, chain = 'unichain-sepolia') =>
  fetch(`${origin}/api/playground/buy`, {
    method: 'POST',
    headers: checkoutHeaders(key),
    body: JSON.stringify({ tier: 'brief', chain }),
  });

it('recovers a mined payment without a known hash after restarting the API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermit-checkout-'));
  const path = join(dir, 'checkout.sqlite');
  const live = await fixture();
  live.setSettleMode('unknown');
  const retry = '31'.repeat(32);
  const oldHash = numberToHex(99, { size: 32 });
  const firstStore = openStore(path);
  firstStore.savePayment({
    id: 'legacy-payment',
    resource: '/x402/signal/TEST',
    retryDigest: 'legacy',
    receivedAt: new Date(0).toISOString(),
    fromAddress: buyer.address,
    toAddress: recipient,
    body: { ticker: 'TEST' },
    commitState: 'none',
    settlement: { success: true, transaction: oldHash, network: baseNetwork },
  });
  let listener = await live.listen(firstStore);
  try {
    const first = await buyBrief(listener.origin, retry);
    expect(first.status, await first.clone().text()).toBe(202);
    expect(await first.json()).toMatchObject({
      status: 'settlement_pending',
      transaction: null,
    });
    expect(live.transferCount()).toBe(1);
    expect(firstStore.history()).toHaveLength(1);
    await listener.close();
    const restarted = openStore(path);
    listener = await live.listen(restarted);
    const response = await buyBrief(listener.origin, retry);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { thesisHash: live.thesisHash },
      proofOfPayment: { chainId: 1301, txHash: hash },
    });
    expect(live.settlements()).toBe(1);
    expect(live.brief).toHaveBeenCalledOnce();
    expect(live.execute).toHaveBeenCalledOnce();
    expect(restarted.paymentForProof(baseNetwork, oldHash)?.body).toEqual({
      ticker: 'TEST',
    });
    expect(
      restarted.history().filter((entry) => entry.kind === 'payment'),
    ).toHaveLength(2);
    const intent = restarted.checkout(
      `demo:${createHash('sha256').update(retry).digest('hex')}`,
    );
    expect(intent?.authorization?.nonce).toBeDefined();
    expect(intent?.authorization?.payload).toBeUndefined();
  } finally {
    await listener.close();
    rmSync(dir, { recursive: true });
  }
});

it('joins concurrent playground requests, waits for a pending receipt and rejects a changed purchase', async () => {
  const store = openStore(':memory:');
  const live = await fixture();
  live.setSettleMode('pending');
  const { origin, close } = await live.listen(store);
  const key = '32'.repeat(32);
  try {
    const missing = await fetch(`${origin}/api/playground/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'brief', chain: 'unichain-sepolia' }),
    });
    expect(missing.status).toBe(400);
    const concurrent = await Promise.all([
      buyBrief(origin, key),
      buyBrief(origin, key),
    ]);
    for (const response of concurrent) {
      expect(response.status, await response.clone().text()).toBe(202);
      expect(await response.json()).toMatchObject({ transaction: hash });
      expect(
        decodePaymentResponseHeader(
          response.headers.get('PAYMENT-RESPONSE') ?? '',
        ),
      ).toMatchObject({
        success: false,
        transaction: hash,
        network: unichainNetwork,
        errorReason: 'settlement_pending',
      });
    }
    expect((await buyBrief(origin, key, 'base-sepolia')).status).toBe(409);
    expect(live.settlements()).toBe(1);
    expect(store.history()).toEqual([]);
    live.receive();
    expect((await buyBrief(origin, key)).status).toBe(200);
    expect(live.transferCount()).toBe(1);
    expect(live.settlements()).toBe(1);
    expect(
      store
        .history()
        .some((item) => item.kind === 'payment' && item.hash === hash),
    ).toBe(true);
  } finally {
    await close();
  }
});

it('rebuilds stored tool hits and excludes neutral and conflicting signals at grading time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermit-grade-'));
  const path = join(dir, 'grades.sqlite');
  const old = openStore(path);
  old.close();
  const db = new DatabaseSync(path);
  const at = new Date(0).toISOString();
  const gradeAt = new Date(3_600_000).toISOString();
  const mark = {
    ticker: 'TEST',
    price: 100,
    spreadBps: -80,
    sourceUrl: 'https://example.com/pool',
  };
  const makeCard = (
    toolId: string,
    direction: 'bullish' | 'bearish' | 'neutral',
  ) => ({
    toolId,
    direction,
    ticker: 'TEST',
    observedAt: at,
    sourceUrl: mark.sourceUrl,
    metric: 'test_signal',
    value: 1,
    unit: 'count',
    confidence: 1,
  });
  const citations = {
    a: makeCard('neutral', 'neutral'),
    b: makeCard('up', 'bullish'),
    c: makeCard('down', 'bearish'),
    d: makeCard('mixed', 'bullish'),
    e: makeCard('mixed', 'bearish'),
  };
  const call: CallSnapshot = {
    id: 'committed-call',
    observedAt: at,
    isMarketOpen: true,
    marks: [mark],
    thesisHash: numberToHex(42, { size: 32 }),
    commitTx: numberToHex(43, { size: 32 }),
    decision: {
      action: 'UPDATE_WEIGHTS',
      allocations: [
        {
          ticker: 'TEST',
          stance: 'OVERWEIGHT',
          weightBps: 2000,
          rationale: 'fixture',
          evidenceIds: Object.keys(citations),
        },
      ],
      citations,
      toolTrace: [],
      invalidation: 'fixture',
    },
  };
  const savedGrade = {
    ticker: 'TEST',
    horizonHours: 1,
    markedAt: gradeAt,
    sourceUrl: mark.sourceUrl,
    returnBps: 100,
    weightedReturnBps: 20,
    convergenceBps: 60,
    toolHits: { neutral: true, up: true, down: false, mixed: true },
  };
  db.prepare('INSERT INTO calls VALUES (?, ?, ?, ?)').run(
    call.id,
    at,
    1,
    JSON.stringify(call),
  );
  db.prepare('INSERT INTO grades VALUES (?, ?, ?, ?)').run(
    call.id,
    mark.ticker,
    1,
    JSON.stringify(savedGrade),
  );
  db.exec('PRAGMA user_version = 0');
  db.close();

  const store = openStore(path);
  try {
    expect(store.grades()).toEqual([
      { ...savedGrade, toolHits: { up: true, down: false } },
    ]);
    store.grade(
      [{ ...mark, price: 101, spreadBps: -20 }],
      new Date(4 * 3_600_000).toISOString(),
    );
    expect(store.grades()[1]).toMatchObject({
      horizonHours: 4,
      toolHits: { up: true, down: false },
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});

it('resubmits the same unused authorization after an unknown broadcast outcome', async () => {
  const live = await fixture();
  const { origin, close } = await live.listen(openStore(':memory:'));
  const key = '33'.repeat(32);
  try {
    live.setSettleMode('dropped');
    expect((await buyBrief(origin, key)).status).toBe(202);
    live.setSettleMode('success');
    expect((await buyBrief(origin, key)).status).toBe(200);
    expect(live.settlementNonces).toHaveLength(2);
    expect(new Set(live.settlementNonces).size).toBe(1);
    expect(live.transferCount()).toBe(1);
    expect(live.brief).toHaveBeenCalledOnce();
  } finally {
    await close();
  }
});

it('serves the paid brief during an uncertain commitment and only reconciles on retry', async () => {
  const live = await fixture();
  live.execute.mockRejectedValueOnce(new Error('Commitment receipt timed out'));
  const { origin, close } = await live.listen(openStore(':memory:'));
  const key = '34'.repeat(32);
  try {
    const paid = await buyBrief(origin, key);
    expect(paid.status).toBe(200);
    expect(await paid.json()).toMatchObject({
      result: { commitment: { status: 'pending' } },
    });
    live.reconcileCommit.mockResolvedValueOnce([
      { network: baseNetwork, kind: 'weightsCommitted', hash: live.commitHash },
    ]);
    const retry = await buyBrief(origin, key);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      result: { commitment: { status: 'committed', txHash: live.commitHash } },
    });
    expect(live.reconcileCommit).toHaveBeenCalledWith(
      expect.objectContaining({ thesisHash: live.thesisHash }),
      1000n,
    );
    expect(live.execute).toHaveBeenCalledOnce();
    expect(live.settlements()).toBe(1);
  } finally {
    await close();
  }
});
