import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strategySpecSchema } from '@hermit/agent-core';
import { loadTidepoolConfig, type StockSnapshot } from '@hermit/base-stocks';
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
import { sql } from 'drizzle-orm';
import {
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  type Hex,
  keccak256,
  numberToHex,
  parseAbiItem,
  parseTransaction,
  stringToHex,
  toFunctionSelector,
  zeroHash,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import {
  createCheckout,
  type Service,
  type UnichainExecution,
} from './checkout.js';
import { connectPostgres, openPostgres } from './postgres.js';
import type { SettlementReader } from './settlement.js';
import { type CallSnapshot, openStore, type Store } from './store.js';
import { createTidepoolSweep } from './tidepool-sweep.js';
import { transactionJournal } from './transactions.js';
import { createTreasury } from './treasury.js';
import {
  baseNetwork,
  type createPaymentWallets,
  unichainNetwork,
} from './x402-facilitator.js';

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

async function fixture(
  options: Pick<Service, 'tradeDraft' | 'mayStartCommit'> = {},
) {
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
    assessment: undefined,
    validUntil: null,
    spotBlockNumber: undefined,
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
  const brief = vi.fn<Service['brief']>(async (id: string) => {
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
        rationale: 'Fixture allocation.',
        allocations: call.decision.allocations,
        toolSummary: [],
        headlines: [],
        actionReason: {
          code: 'allocation_proposed' as const,
          message: 'Fixture allocation.',
          blockers: [],
        },
        treasuryAtDecision: {
          status: 'unavailable' as const,
          chainId: 84532 as const,
        },
        allocationChange: 'proposed' as const,
        assessments: [],
        coverage: {
          news: 'not_configured' as const,
          gradedSamples: 0,
          independentGradedSamples: 0,
        },
        researchHistory: [],
        marketContext: [],
        issuerMechanics: {
          policy: 'Synthetic test',
          settlementTime: null,
          sourceUrl: 'https://example.com',
        },
        validUntil: null,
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
        block: '12',
        epoch: '2',
      },
    ];
  });
  const band = { entryBps: 50, exitBps: 25, maxBps: 100 };
  const reconcileCommit = vi
    .fn<import('./checkout.js').Service['reconcileCommit']>()
    .mockResolvedValue(undefined);
  const submitFeedback = vi.fn(
    async (
      _input: Parameters<
        NonNullable<Parameters<typeof createApp>[0]['submitFeedback']>
      >[0],
    ) => numberToHex(49, { size: 32 }),
  );
  async function listen(
    store: Store,
    publicUrl = 'https://example.com',
    advertiseAgent = true,
    onConfirmed?: Parameters<typeof createApp>[0]['onConfirmed'],
    executionOptions?: {
      unichainExecution: UnichainExecution;
      requireUnichainUpdate?: boolean;
      requireUnichainToolCall?: boolean;
    },
  ) {
    const deps: Parameters<typeof createApp>[0] = {
      publicUrl,
      ...(advertiseAgent ? { agentId: '3' } : {}),
      submitFeedback,
      basket: ['TEST', 'OTHER'],
      store,
      ...(onConfirmed ? { onConfirmed } : {}),
      research: {
        ...options,
        signal,
        brief,
        execute,
        reconcileCommit,
        proof: async () => ({
          strip: [],
          treasury: null,
          calls: await store.calls(),
          toolTrace: (await store.latestCall())?.decision.toolTrace ?? [],
          transactionHistory: await store.history(),
          grades: await store.gradesWithCalls(),
          researchHistory: [],
          activity: {
            paidRequests: (await store.activity()).paidRequests,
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
    };
    const checkout = createCheckout({ ...deps, ...executionOptions });
    const app = await createApp({ ...deps, checkout });
    const listener = app.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string')
      throw new Error('Test HTTP server did not start');
    return {
      origin: `http://127.0.0.1:${address.port}`,
      maintain: checkout.maintain,
      prepareUnichainDemo: checkout.prepareUnichainDemo,
      close: () =>
        new Promise<void>((resolve, reject) => {
          listener.close(() => {
            Promise.resolve(store.close()).then(resolve, reject);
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
    submitFeedback,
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
    expect(challengeResponse.headers.get('Link')).toContain(
      '</discovery/resources>',
    );
    for (const route of ['/.well-known/x402', '/openapi.json', '/llms.txt']) {
      expect((await fetch(origin + route)).status).toBe(200);
    }

    const challenge = decodePaymentRequiredHeader(
      challengeResponse.headers.get('PAYMENT-REQUIRED') ?? '',
    );
    expect(
      challenge.accepts.map((terms) => [terms.network, terms.amount]),
    ).toEqual([
      [baseNetwork, '50000'],
      [unichainNetwork, '50000'],
    ]);
    const [registration, discovery] = await Promise.all([
      fetch(`${origin}/.well-known/agent-registration.json`).then((res) =>
        res.json(),
      ),
      fetch(`${origin}/discovery/resources`).then((res) => res.json()),
    ]);
    expect(discovery.items).toContainEqual(
      expect.objectContaining({
        resource: challenge.resource.url,
        description: challenge.resource.description,
        accepts: challenge.accepts,
        metadata: expect.objectContaining({
          method: 'GET',
          tier: 'signal',
          ticker: 'TEST',
        }),
      }),
    );
    const paidServices = registration.services.filter(
      (service: { x402Support: boolean }) => service.x402Support,
    );
    expect(
      paidServices.map((service: { endpoint: string }) => service.endpoint),
    ).toEqual(
      discovery.items.map((item: { resource: string }) => item.resource),
    );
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

it('sells and replays a HOLD without starting a treasury commitment', async () => {
  const live = await fixture();
  const prepare = live.brief.getMockImplementation();
  if (!prepare) throw new Error('Missing fixture research');
  live.brief.mockImplementationOnce(async (id) => {
    const { body, call } = await prepare(id);
    const decision = {
      ...call.decision,
      action: 'HOLD' as const,
      allocationChange: 'none' as const,
      allocations: [],
    };
    return {
      body: { ...body, ...decision, assessments: [] },
      call: { ...call, decision },
      commit: undefined,
    };
  });
  const { origin, close } = await live.listen(openStore(':memory:'));
  try {
    const key = '82'.repeat(32);
    const paid = await buyBrief(origin, key);
    expect(paid.status).toBe(200);
    const original = await paid.json();
    expect(original.result).toMatchObject({
      action: 'HOLD',
      allocationChange: 'none',
      allocations: [],
    });
    expect(await (await buyBrief(origin, key)).json()).toEqual(original);
    expect(live.brief).toHaveBeenCalledOnce();
    expect(live.execute).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it('serves public treasury outcomes and redacts private trace payloads', async () => {
  const live = await fixture();
  const original = live.brief.getMockImplementation();
  if (!original) throw new Error('Missing fixture research');
  live.brief.mockImplementationOnce(async (id) => {
    const { body, call } = await original(id);
    const decision = {
      ...call.decision,
      action: 'HOLD' as const,
      toolTrace: [
        {
          step: 1,
          toolId: 'inspectPoolDepth',
          signals: [],
          failed: false,
          input: { hidden: 'private-argument' },
          output: { hidden: 'private-output' },
        },
      ],
    };
    return {
      body: { ...body, action: decision.action },
      call: { ...call, decision },
      commit: undefined,
    };
  });
  const { origin, close } = await live.listen(openStore(':memory:'));
  try {
    const key = '16'.repeat(32);
    const paid = await buyBrief(origin, key);
    const original = await paid.json();
    const outcome = await fetch(
      `${origin}/api/treasury/outcomes/${live.thesisHash}`,
    );
    expect(outcome.status).toBe(200);
    expect(await outcome.json()).toMatchObject({
      status: 'no_change',
      action: 'HOLD',
      fills: [],
      sampleCount: 0,
    });
    const raw = await (await fetch(`${origin}/api/proof`)).text();
    expect(raw).not.toMatch(/toolTrace|private-argument|private-output/);
    expect(JSON.parse(raw).toolSummary).toEqual([
      { category: 'liquidity', calls: 1, observations: 0, status: 'completed' },
    ]);
    expect(await (await buyBrief(origin, key)).json()).toEqual(original);
    expect(live.brief).toHaveBeenCalledOnce();
    expect(live.execute).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it('releases raw history only after collection and source observations cross the cutoff', async () => {
  const live = await fixture();
  const store = openStore(':memory:');
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  const [eligible, recentlyCollected, recent] = [ago(28), ago(26), ago(23)];
  const observation = (observedAt: string, collectedAt?: string) => ({
    ticker: 'TEST',
    observedAt,
    ...(collectedAt ? { collectedAt } : {}),
    isMarketOpen: true,
    bucket: Math.floor(Date.parse(observedAt) / 300_000),
    spotBlockNumber: '1',
    stance: 'NEUTRAL' as const,
    cards: [],
    mark: null,
  });
  await store.observe(
    [
      observation(eligible),
      observation(recentlyCollected, recent),
      observation(recent),
    ],
    ago(29),
  );
  const { origin, close } = await live.listen(store);
  try {
    const first = await (
      await fetch(
        `${origin}/api/research/history/TEST?from=${encodeURIComponent(ago(29))}&limit=1`,
      )
    ).json();
    expect(
      first.samples.map(({ observedAt }: { observedAt: string }) => observedAt),
    ).toEqual([eligible]);
    expect(first.nextFrom).toBeNull();
  } finally {
    await close();
  }
});

it('leaves the paid brief available when evidence expires before commitment', async () => {
  const live = await fixture({ mayStartCommit: () => false });
  const { origin, close } = await live.listen(openStore(':memory:'));
  try {
    const key = '83'.repeat(32);
    const response = await buyBrief(origin, key);
    expect(response.status).toBe(200);
    const original = await response.json();
    expect(original.result).toMatchObject({
      commitment: { status: 'expired' },
    });
    expect(await (await buyBrief(origin, key)).json()).toEqual(original);
    expect(live.execute).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it('binds a paid trade draft to its normalized body and returns the original result on retry', async () => {
  const tradeDraft = vi.fn<NonNullable<Service['tradeDraft']>>(
    async (order) => ({
      status: 'no_trade',
      ticker: order.ticker,
      side: order.side,
      chainId: 8453,
      blockNumber: '100',
      horizonHours: order.horizonHours,
      history: null,
      reason: 'Synthetic liquidity limit',
    }),
  );
  const live = await fixture({ tradeDraft });
  const { origin, close } = await live.listen(openStore(':memory:'));
  try {
    const [
      registrationRes,
      manifestRes,
      discoveryRes,
      openApiRes,
      llmsRes,
      skillRes,
    ] = await Promise.all([
      fetch(`${origin}/.well-known/agent-registration.json`),
      fetch(`${origin}/.well-known/x402`),
      fetch(`${origin}/discovery/resources`),
      fetch(`${origin}/openapi.json`),
      fetch(`${origin}/llms.txt`),
      fetch(`${origin}/SKILL.md`),
    ]);
    for (const res of [
      registrationRes,
      manifestRes,
      discoveryRes,
      openApiRes,
      llmsRes,
      skillRes,
    ]) {
      expect(res.status).toBe(200);
    }
    const [registration, manifest, discovery, openApi, llmsText, skillText] =
      await Promise.all([
        registrationRes.json(),
        manifestRes.json(),
        discoveryRes.json(),
        openApiRes.json(),
        llmsRes.text(),
        skillRes.text(),
      ]);
    const expectedOrigin = 'https://example.com';
    const expectedPaidUrls = discovery.items.map(
      (item: { resource: string }) => item.resource,
    );
    expect(expectedPaidUrls).toContain(`${expectedOrigin}/x402/trade-draft`);
    expect(
      registration.services
        .filter((service: { x402Support: boolean }) => service.x402Support)
        .map((service: { endpoint: string }) => service.endpoint),
    ).toEqual(expectedPaidUrls);
    expect(manifest.agentRegistration).toBe(
      `${expectedOrigin}/.well-known/agent-registration.json`,
    );
    expect(
      manifest.resources.map((resource: { url: string }) => resource.url),
    ).toEqual(expectedPaidUrls);
    expect(manifest.resources).toContainEqual(
      expect.objectContaining({
        url: `${expectedOrigin}/x402/trade-draft`,
        method: 'POST',
      }),
    );
    expect(openApi.paths['/x402/trade-draft']).toHaveProperty('post');
    expect(skillText).toBe(llmsText);

    const url = `${origin}/x402/trade-draft`;
    const order = {
      ticker: 'TEST',
      side: 'buy',
      wallet: recipient,
      budgetUsdc: '100000000',
      position: '0',
      positionCap: '10000000000',
      maxSlippageBps: 50,
      maxPriceImpactBps: 30,
      horizonHours: 4,
    };
    const post = (body: typeof order, headers: Record<string, string> = {}) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    const unsigned = await post(order);
    expect(unsigned.status).toBe(402);
    const challenge = decodePaymentRequiredHeader(
      unsigned.headers.get('PAYMENT-REQUIRED') ?? '',
    );
    expect(new URL(challenge.resource.url).searchParams.get('request')).toMatch(
      /^[a-f0-9]{64}$/,
    );
    const signature = encodePaymentSignatureHeader(
      await live.client.createPaymentPayload(challenge),
    );
    const headers = {
      'PAYMENT-SIGNATURE': signature,
      'HERMIT-PAYMENT-RETRY': '86'.repeat(32),
    };
    const paid = await post(order, headers);
    expect(paid.status, await paid.clone().text()).toBe(200);
    const original = await paid.json();
    expect(original.result).toMatchObject({
      status: 'no_trade',
      horizonHours: 4,
    });
    expect(
      await (await post({ ...order, ticker: 'test' }, headers)).json(),
    ).toEqual(original);
    expect(
      (await post({ ...order, budgetUsdc: '200000000' }, headers)).status,
    ).toBe(402);
    expect(tradeDraft).toHaveBeenCalledOnce();
    expect(live.execute).not.toHaveBeenCalled();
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

const postgresTestUrl = process.env.HERMIT_TEST_DATABASE_URL;

async function checkPayoutGatedCheckout(open: () => Store | Promise<Store>) {
  const live = await fixture();
  const key = 'a4'.repeat(32);
  const matchId = numberToHex(180, { size: 32 });
  const payoutTx = numberToHex(181, { size: 32 });
  const callbackTx = numberToHex(182, { size: 32 });
  const rebalanceTx = numberToHex(183, { size: 32 });
  let payoutMined = false;
  let ready = false;
  const payout = vi.fn<UnichainExecution['payout']>(async () =>
    payoutMined
      ? {
          matchId,
          drainTx: numberToHex(184, { size: 32 }),
          finalizationTx: numberToHex(185, { size: 32 }),
          finalizationBlock: '10',
          receipt: {
            network: baseNetwork,
            kind: 'tidepoolSweep',
            hash: payoutTx,
            block: '11',
            netFundingUsdc: '199400',
          },
        }
      : undefined,
  );
  const worker: UnichainExecution = {
    vault: recipient,
    payout,
    ready: async () => ready,
    rebalance: async (execution) =>
      execution.commitment?.hash === live.commitHash
        ? {
            callback: {
              network: 'eip155:5318007',
              kind: 'reactiveCallback',
              hash: callbackTx,
              sourceTxHash: live.commitHash,
            },
            rebalance: {
              network: baseNetwork,
              kind: 'rebalance',
              hash: rebalanceTx,
              epoch: '2',
              swapsCount: '1',
            },
          }
        : undefined,
  };
  const listen = async () =>
    live.listen(await open(), undefined, true, undefined, {
      unichainExecution: worker,
      requireUnichainUpdate: true,
      requireUnichainToolCall: true,
    });
  const first = await listen();
  try {
    expect(await first.prepareUnichainDemo(key)).toEqual({
      status: 'rejected',
      error: 'Prepared research has no completed tool call',
    });
    expect(live.settlements()).toBe(0);
    const prepare = live.brief.getMockImplementation();
    if (!prepare) throw new Error('Missing fixture research');
    live.brief.mockImplementationOnce(async (id) => {
      const prepared = await prepare(id);
      if (!prepared.commit) throw new Error('Missing fixture commitment');
      const toolTrace = [
        {
          step: 1,
          toolId: 'inspectPoolDepth',
          input: { ticker: 'TEST' },
          output: { available: true },
          signals: [],
          failed: false,
        },
      ];
      const call = {
        ...prepared.call,
        decision: { ...prepared.call.decision, toolTrace },
      };
      return {
        ...prepared,
        call,
        body: { ...prepared.body, toolTrace },
        commit: { ...prepared.commit, call },
      };
    });
    expect((await first.prepareUnichainDemo(key)).status).toBe('pending');
    expect(live.settlements()).toBe(0);
    const response = await buyBrief(first.origin, key);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      proofOfPayment: { txHash: hash },
      result: { commitment: { status: 'pending' } },
    });
    await first.maintain();
    expect(live.execute).not.toHaveBeenCalled();
    payoutMined = true;
    await first.maintain();
    expect(live.execute).not.toHaveBeenCalled();
  } finally {
    await first.close();
  }
  const restarted = await listen();
  try {
    ready = true;
    const retries = await Promise.all([
      buyBrief(restarted.origin, key),
      buyBrief(restarted.origin, key),
    ]);
    expect(retries.map((response) => response.status)).toEqual([200, 200]);
    expect(live.execute).not.toHaveBeenCalled();
    await restarted.maintain();
    await restarted.maintain();
    await restarted.maintain();
    expect(payout).toHaveBeenCalledTimes(2);
    expect(live.execute).toHaveBeenCalledOnce();
    expect(live.brief).toHaveBeenCalledTimes(2);
    expect(live.transferCount()).toBe(1);
    const proof = await (await fetch(`${restarted.origin}/api/proof`)).json();
    expect(proof.executions).toEqual([
      expect.objectContaining({
        paymentTx: hash,
        thesisHash: live.thesisHash,
        completedToolCalls: 1,
        payout: expect.objectContaining({
          matchId,
          receipt: expect.objectContaining({ hash: payoutTx }),
        }),
        commitment: expect.objectContaining({
          hash: live.commitHash,
          epoch: '2',
        }),
        callback: expect.objectContaining({
          hash: callbackTx,
          sourceTxHash: live.commitHash,
        }),
        rebalance: expect.objectContaining({
          hash: rebalanceTx,
          epoch: '2',
          swapsCount: '1',
        }),
      }),
    ]);
    expect(
      proof.transactionHistory.filter(
        (row: { hash: Hex }) => row.hash === payoutTx,
      ),
    ).toHaveLength(1);
  } finally {
    await restarted.close();
  }
}

it('recovers the same Unichain checkout after payout and exposes its matching epoch in SQLite proof', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermit-payout-gate-'));
  try {
    await checkPayoutGatedCheckout(() =>
      openStore(join(dir, 'checkout.sqlite')),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('leaves a supervised HOLD brief unpaid', async () => {
  const live = await fixture();
  const prepare = live.brief.getMockImplementation();
  if (!prepare) throw new Error('Missing fixture research');
  live.brief.mockImplementationOnce(async (id) => {
    const { body, call } = await prepare(id);
    return {
      body: { ...body, action: 'HOLD' },
      call: { ...call, decision: { ...call.decision, action: 'HOLD' } },
      commit: undefined,
    };
  });
  const payout = vi.fn(async () => undefined);
  const api = await live.listen(
    openStore(':memory:'),
    undefined,
    true,
    undefined,
    {
      requireUnichainUpdate: true,
      unichainExecution: {
        vault: recipient,
        payout,
        ready: async () => true,
        rebalance: async () => undefined,
      },
    },
  );
  try {
    const retry = 'a5'.repeat(32);
    expect((await buyBrief(api.origin, retry)).status).toBe(402);
    expect((await buyBrief(api.origin, retry)).status).toBe(402);
    await api.maintain();
    expect(live.brief).toHaveBeenCalledOnce();
    expect(live.settlements()).toBe(0);
    expect(payout).not.toHaveBeenCalled();
  } finally {
    await api.close();
  }
});

async function withPostgres(run: (url: string) => Promise<void>) {
  if (!postgresTestUrl) throw new Error('HERMIT_TEST_DATABASE_URL is required');
  const schema = `hermit_test_${randomUUID().replaceAll('-', '')}`;
  const root = connectPostgres(postgresTestUrl);
  try {
    await root.execute(sql`CREATE SCHEMA ${sql.identifier(schema)}`);
    const url = new URL(postgresTestUrl);
    url.searchParams.set('options', `-c search_path=${schema}`);
    const setup = connectPostgres(url.href);
    try {
      for (const name of [
        '0001_ledger.sql',
        '0002_research_observations.sql',
        '0003_treasury_outcomes.sql',
      ]) {
        const migration = readFileSync(
          new URL(`../migrations/${name}`, import.meta.url),
          'utf8',
        );
        await setup.execute(sql.raw(migration));
      }
      await setup.execute(
        sql`INSERT INTO deployment_scope (scope) VALUES ('development')`,
      );
    } finally {
      await setup.$client.end();
    }
    await run(url.href);
  } finally {
    await root.execute(
      sql`DROP SCHEMA IF EXISTS ${sql.identifier(schema)} CASCADE`,
    );
    await root.$client.end();
  }
}

it.skipIf(!postgresTestUrl)(
  'enforces history cutoff and reads indexed treasury samples in Postgres',
  async () => {
    await withPostgres(async (url) => {
      const store = await openPostgres(url, 'development');
      const observedAt = new Date(300_000).toISOString();
      const sample = {
        ticker: 'TEST',
        bucket: 1,
        observedAt,
        spotBlockNumber: '1',
        stance: 'NEUTRAL' as const,
        isMarketOpen: true,
        cards: [],
        mark: null,
      };
      try {
        await store.observe([sample], observedAt);
        await store.observe([sample], observedAt);
        expect(await store.observations(observedAt, 'TEST')).toEqual([sample]);
        expect(
          await store.observations(
            observedAt,
            'TEST',
            1,
            new Date(299_000).toISOString(),
          ),
        ).toEqual([]);
        const valuation = {
          blockNumber: '2',
          cashMicrousdc: '20000',
          observedAt,
          holdings: [],
          marks: [],
        };
        await store.saveTreasuryValuation(recipient, 1, valuation);
        await store.saveTreasuryValuation(recipient, 1, valuation);
        expect(
          await store.treasuryValuations(recipient, observedAt, observedAt),
        ).toEqual([valuation]);
        const funding = {
          kind: 'tidepoolSweep' as const,
          block: '2',
          network: baseNetwork,
          hash: numberToHex(6, { size: 32 }),
          logIndex: 1,
          netFundingUsdc: '20000',
          treasury: recipient,
        };
        const rebalance = {
          kind: 'rebalance' as const,
          block: '3',
          network: baseNetwork,
          hash: numberToHex(7, { size: 32 }),
          logIndex: 2,
          epoch: '1',
          treasury: recipient,
          swapsCount: '0',
        };
        await store.saveHistory('synthetic-index', 4n, [funding, rebalance]);
        expect(
          await store.treasuryEvents(recipient, baseNetwork, '1', '3'),
        ).toEqual([funding]);
        expect(
          await store.epochRebalances(recipient, baseNetwork, '1'),
        ).toEqual([rebalance]);
      } finally {
        await store.close();
      }
    });
  },
);

it.skipIf(!postgresTestUrl)(
  'recovers the payout-gated Unichain checkout in Postgres',
  async () => {
    await withPostgres((url) =>
      checkPayoutGatedCheckout(() => openPostgres(url, 'development')),
    );
  },
);

it.skipIf(!postgresTestUrl)(
  'recovers one purchase across two Postgres-backed HTTP instances and preserves feedback bytes across an origin change',
  async () => {
    await withPostgres(async (url) => {
      const live = await fixture();
      live.setSettleMode('unknown');
      const key = '73'.repeat(32);
      const first = await live.listen(await openPostgres(url, 'development'));
      const peer = await live.listen(await openPostgres(url, 'development'));
      try {
        const responses = await Promise.all([
          buyBrief(first.origin, key),
          buyBrief(peer.origin, key),
        ]);
        for (const response of responses) {
          expect(response.status, await response.clone().text()).toBe(202);
          expect(response.headers.get('Retry-After')).toBe('2');
        }
        expect(live.settlements()).toBe(1);
        expect(live.transferCount()).toBe(1);
      } finally {
        await Promise.all([first.close(), peer.close()]);
      }

      const restarted = await live.listen(
        await openPostgres(url, 'development'),
      );
      const path = `/api/feedback/payload/1301/${hash}/80`;
      let originalBody: string;
      try {
        const paid = await buyBrief(restarted.origin, key);
        expect(paid.status, await paid.clone().text()).toBe(200);
        expect((await paid.json()).proofOfPayment.txHash).toBe(hash);
        expect(live.settlements()).toBe(1);
        expect(live.brief).toHaveBeenCalledOnce();

        const submitted = await fetch(
          `${restarted.origin}/api/feedback/submit`,
          {
            method: 'POST',
            headers: checkoutHeaders(key),
            body: JSON.stringify({ chainId: 1301, txHash: hash, value: 80 }),
          },
        );
        expect(submitted.status, await submitted.clone().text()).toBe(200);
        originalBody = await (await fetch(`${restarted.origin}${path}`)).text();
        expect(live.submitFeedback).toHaveBeenCalledWith(
          expect.objectContaining({
            uri: `https://example.com${path}`,
            json: originalBody,
          }),
        );
      } finally {
        await restarted.close();
      }

      const moved = await live.listen(
        await openPostgres(url, 'development'),
        'https://moved.example',
        false,
      );
      try {
        const result = await fetch(`${moved.origin}${path}`);
        expect(result.status).toBe(200);
        const body = await result.text();
        expect(body).toBe(originalBody);
        expect(keccak256(stringToHex(body))).toBe(
          keccak256(stringToHex(originalBody)),
        );
      } finally {
        await moved.close();
      }
    });
  },
);

it.skipIf(!postgresTestUrl)(
  'resumes indexing from the committed page after interruption and rejects a stale cursor',
  async () => {
    await withPostgres(async (url) => {
      const first = await openPostgres(url, 'development');
      const startBlock = 9_007_199_254_741_000n;
      const treasuryAddress = '0x0000000000000000000000000000000000000004';
      const cursor = `base:${treasuryAddress}:${startBlock}`;
      const writes: bigint[] = [];
      function treasury(store: Store, stopOnSecondPage: boolean) {
        const wallets = {
          base: {},
          basePublic: {
            getBlockNumber: async () => startBlock + 250n,
            getLogs: async ({ fromBlock }: { fromBlock: bigint }) => {
              writes.push(fromBlock);
              if (stopOnSecondPage && fromBlock === startBlock + 200n)
                throw new Error('Interrupted RPC');
              return [];
            },
          },
        } as unknown as ReturnType<typeof createPaymentWallets>;
        return createTreasury({
          wallets,
          store,
          treasury: treasuryAddress,
          venue: recipient,
          tidepool: loadTidepoolConfig('pooled-testnet-004'),
          builderCode: 'bc_test',
          proofStartBlock: startBlock,
        });
      }
      try {
        await expect(treasury(first, true).indexHistory()).rejects.toThrow(
          'Interrupted RPC',
        );
        expect(await first.cursor(cursor)).toBe(startBlock + 200n);
      } finally {
        await first.close();
      }
      const restarted = await openPostgres(url, 'development');
      try {
        writes.length = 0;
        await treasury(restarted, false).indexHistory();
        expect(writes.length).toBeGreaterThan(0);
        expect(
          writes.every((fromBlock) => fromBlock === startBlock + 200n),
        ).toBe(true);
        await restarted.saveHistory(cursor, startBlock + 150n, []);
        expect(await restarted.cursor(cursor)).toBe(startBlock + 246n);
      } finally {
        await restarted.close();
      }
    });
  },
);

it.skipIf(!postgresTestUrl)(
  'journals signed bytes before an ambiguous send and assigns one nonce per signer and chain',
  async () => {
    await withPostgres(async (url) => {
      type Wallets = ReturnType<typeof createPaymentWallets>;
      const sent: Hex[] = [];
      let ambiguous = true;
      const wallet = {
        chain: { id: 84532 },
        account: {
          address: buyer.address,
          signTransaction: async ({ nonce }: { nonce: number }) =>
            numberToHex(nonce + 10, { size: 32 }),
        },
        prepareTransactionRequest: async () => ({
          gas: 21_000n,
          maxFeePerGas: 1n,
          maxPriorityFeePerGas: 1n,
        }),
        sendRawTransaction: async ({
          serializedTransaction,
        }: {
          serializedTransaction: Hex;
        }) => {
          sent.push(serializedTransaction);
          if (ambiguous) throw new Error('Connection closed after send');
          return keccak256(serializedTransaction);
        },
      } as unknown as Wallets['base'];
      const reader = {
        getChainId: async () => 84532,
        getTransactionCount: async () => 5,
        getTransactionReceipt: async () => {
          throw new Error('No receipt yet');
        },
        getTransaction: async () => {
          throw new Error('Transaction visibility delayed');
        },
      } as unknown as Wallets['basePublic'];
      const args = { to: recipient, data: '0x' } as const;
      const first = await openPostgres(url, 'development');
      try {
        await expect(
          transactionJournal(first, wallet, reader).send('payment:one', args),
        ).rejects.toThrow('awaiting broadcast');
        const signed = await first.signedTransaction('payment:one');
        expect(signed?.serialized).toBe(sent[0]);
        expect(signed?.nonce).toBe(5);
      } finally {
        await first.close();
      }
      ambiguous = false;
      const restarted = await openPostgres(url, 'development');
      const peer = await openPostgres(url, 'development');
      try {
        const resumed = transactionJournal(restarted, wallet, reader);
        const parallel = transactionJournal(peer, wallet, reader);
        expect(await resumed.send('payment:one', args)).toBe(
          keccak256(numberToHex(15, { size: 32 })),
        );
        expect(sent[1]).toBe(sent[0]);
        await Promise.all([
          resumed.send('commit:two', args),
          parallel.send('feedback:three', args),
        ]);
        const rows = await restarted.pendingTransactions(
          84532,
          buyer.address.toLowerCase(),
        );
        expect(rows.map(({ nonce }) => nonce)).toEqual([5, 6, 7]);
      } finally {
        await Promise.all([restarted.close(), peer.close()]);
      }
    });
  },
);

it('falls back from a confirmed Unichain checkout through Base payout with no Lasna self-callback', async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'hermit-sweep-'));
  const ledger = join(fixtureDir, 'checkout.sqlite');
  const stores = [openStore(ledger), openStore(ledger)] as const;
  const live = await fixture();
  const profile = loadTidepoolConfig();
  const { coordinator } = profile.reactiveLasna;
  const automator = '0x0000000000000000000000000000000000000010';
  const register = '0x0000000000000000000000000000000000000020';
  const matchId = numberToHex(60, { size: 32 });
  const opened = parseAbiItem(
    'event AutoSweepOpened(bytes32 indexed matchId, bytes32 indexed merchantId, uint256 indexed sourceChainId, address sourceVault, uint256 grossDebit, uint256 netCredit, uint256 totalBps)',
  );
  const closed = parseAbiItem(
    'event MatchFinalized(bytes32 indexed matchId, uint8 decision)',
  );
  const snapshot = parseAbiItem(
    'event VaultSnapshot(uint256 indexed chainId, address indexed vault, uint256 cash, uint256 free, uint256 generation, uint256 blockNumber, uint256 logIndex)',
  );
  const broadcast: Hex[] = [];
  const receipts = new Map<Hex, object>();
  let queueTail = 0n;
  let snapshotDelivered = false;
  let finalized = false;
  let basePayout = 0n;
  let block = 1;
  const functions = new Map<Hex, () => Hex>([
    [
      toFunctionSelector('automator()'),
      () => encodeAbiParameters([{ type: 'address' }], [automator]),
    ],
    [
      toFunctionSelector('coordinator()'),
      () => encodeAbiParameters([{ type: 'address' }], [coordinator]),
    ],
    [
      toFunctionSelector('shareRegister()'),
      () => encodeAbiParameters([{ type: 'address' }], [register]),
    ],
    [toFunctionSelector('poolId()'), () => profile.poolId],
    [
      toFunctionSelector('activeMatch(bytes32)'),
      () => (broadcast.length === 2 && !finalized ? matchId : zeroHash),
    ],
    [toFunctionSelector('paused(bytes32)'), () => zeroHash],
    [toFunctionSelector('gated()'), () => zeroHash],
    [toFunctionSelector('queueHead()'), () => zeroHash],
    [
      toFunctionSelector('queueTail()'),
      () => numberToHex(queueTail, { size: 32 }),
    ],
    [toFunctionSelector('drainQueue()'), () => '0x'],
    [
      toFunctionSelector('observation(uint256,address)'),
      () =>
        encodeAbiParameters(
          [
            { type: 'bool' },
            ...Array.from({ length: 5 }, () => ({ type: 'uint256' as const })),
          ],
          [snapshotDelivered, 0n, 0n, 0n, 0n, 0n],
        ),
    ],
  ]);
  const transport = custom(
    {
      async request({ method, params }) {
        const [arg, blockTag] = (params ?? []) as readonly [
          Hex | { data: Hex; topics?: Hex[] },
          string?,
        ];
        switch (method) {
          case 'eth_chainId':
            return numberToHex(profile.reactiveLasna.chainId);
          case 'eth_blockNumber':
            return numberToHex(block);
          case 'eth_call': {
            const call = functions.get(
              (arg as { data: Hex }).data.slice(0, 10) as Hex,
            );
            if (!call) throw new Error('Unexpected Tidepool call');
            return call();
          }
          case 'eth_getBlockByNumber':
            return { number: numberToHex(block), baseFeePerGas: '0x10' };
          case 'eth_maxPriorityFeePerGas':
            return '0x1';
          case 'eth_getBalance':
            return numberToHex(10n ** 18n);
          case 'eth_getTransactionCount':
            return numberToHex(
              blockTag === 'pending' ? broadcast.length : receipts.size,
            );
          case 'eth_getTransactionReceipt':
            return receipts.get(arg as Hex) ?? null;
          case 'eth_sendRawTransaction': {
            const serialized = arg as Hex;
            expect(parseTransaction(serialized)).toMatchObject({
              to: automator,
              chainId: profile.reactiveLasna.chainId,
              nonce: broadcast.length,
              data: toFunctionSelector('drainQueue()'),
              maxPriorityFeePerGas: 1n,
            });
            const hash = keccak256(serialized);
            broadcast.push(hash);
            return hash;
          }
          case 'eth_getLogs': {
            const topics = (arg as { topics: Hex[] }).topics;
            if (topics[0] === encodeEventTopics({ abi: [closed] })[0]) {
              return finalized
                ? [
                    {
                      address: coordinator,
                      topics: encodeEventTopics({
                        abi: [closed],
                        args: { matchId },
                      }),
                      data: encodeAbiParameters([{ type: 'uint8' }], [1]),
                      blockNumber: numberToHex(block),
                      transactionHash: numberToHex(61, { size: 32 }),
                    },
                  ]
                : [];
            }
            return snapshotDelivered
              ? [
                  {
                    address: coordinator,
                    topics: encodeEventTopics({
                      abi: [snapshot],
                      args: { chainId: 1301n, vault: recipient },
                    }),
                    data: encodeAbiParameters(
                      Array.from({ length: 5 }, () => ({
                        type: 'uint256' as const,
                      })),
                      [250_000n, 250_000n, 1n, 1n, 0n],
                    ),
                    blockNumber: numberToHex(block),
                    transactionIndex: '0x0',
                  },
                ]
              : [];
          }
          default:
            throw new Error(`Unexpected Lasna RPC call ${method}`);
        }
      },
    },
    { retryCount: 0 },
  );
  const followups: Promise<void>[] = [];
  const sweepKey = generatePrivateKey();
  const sweepSigner = privateKeyToAccount(sweepKey);
  const calls = vi.spyOn(console, 'info').mockImplementation(() => {});
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const servers = await Promise.all(
    stores.map((store) => {
      const sweep = createTidepoolSweep({
        store,
        profile,
        vault: recipient,
        key: sweepKey,
        rpc: 'http://localhost',
        transport,
        timeoutMs: 3_000,
        pollMs: 5,
      });
      return live.listen(store, undefined, true, (payment) => {
        expect(store.payment(payment.id)?.settlement.success).toBe(true);
        followups.push(sweep(payment));
      });
    }),
  );
  const [first, second] = servers;
  if (!first || !second) throw new Error('Expected two API instances');
  const buy = (
    server: typeof first,
    nonce: string,
    chain = 'unichain-sepolia',
  ) =>
    fetch(`${server.origin}/api/playground/buy`, {
      method: 'POST',
      headers: checkoutHeaders(nonce.repeat(32)),
      body: JSON.stringify({ tier: 'signal', ticker: 'TEST', chain }),
    });
  try {
    expect((await buy(first, '90', 'base-sepolia')).status).toBe(200);
    await Promise.all(followups.splice(0));
    expect(broadcast).toHaveLength(0);

    const checkout = await buy(first, '91');
    expect(checkout.status).toBe(200);
    expect(await checkout.json()).toMatchObject({
      proofOfPayment: { chainId: 1301 },
    });
    expect(broadcast).toHaveLength(0);
    queueTail = 1n;
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));

    const parallel = await Promise.all([buy(second, '91'), buy(second, '92')]);
    expect(parallel.map((response) => response.status)).toEqual([200, 200]);
    expect(followups).toHaveLength(2);
    expect(broadcast).toHaveLength(1);

    // The first drain only requests snapshots. Neither HTTP response waits for it.
    const [firstDrain] = broadcast;
    if (!firstDrain) throw new Error('Missing first drain');
    receipts.set(firstDrain, {
      transactionHash: firstDrain,
      status: '0x1',
      blockNumber: numberToHex(++block),
      logs: [],
    });
    await vi.waitFor(() =>
      expect(calls).toHaveBeenCalledWith(
        'Tidepool checkout drain receipt',
        expect.objectContaining({ status: 'no-match-event' }),
      ),
    );
    expect(basePayout).toBe(0n);

    // Only cross-chain snapshots are delivered. The Lasna continuation is withheld.
    snapshotDelivered = true;
    block++;
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    const [, secondDrain] = broadcast;
    if (!secondDrain) throw new Error('Missing second drain');
    receipts.set(secondDrain, {
      transactionHash: secondDrain,
      status: '0x1',
      blockNumber: numberToHex(++block),
      logs: [
        {
          address: automator,
          topics: encodeEventTopics({
            abi: [opened],
            args: { matchId, merchantId: matchId, sourceChainId: 1301n },
          }),
          data: encodeAbiParameters(
            [
              { type: 'address' },
              { type: 'uint256' },
              { type: 'uint256' },
              { type: 'uint256' },
            ],
            [recipient, 200_000n, 199_400n, 30n],
          ),
        },
      ],
    });
    await vi.waitFor(() =>
      expect(calls).toHaveBeenCalledWith(
        'Tidepool checkout drain receipt',
        expect.objectContaining({ status: 'sweep-opened', matchId }),
      ),
    );
    expect(basePayout).toBe(0n);
    block++;
    basePayout = 199_400n;
    finalized = true;
    await Promise.all(followups);
    expect(basePayout).toBe(199_400n);
    expect(calls).toHaveBeenCalledWith(
      'Tidepool checkout match finalized',
      expect.objectContaining({ matchId, decision: 1 }),
    );
    expect(live.settlements()).toBe(3);
    expect(broadcast).toHaveLength(2);

    const path = '/x402/signal/TEST';
    const unpaid = await fetch(first.origin + path);
    const challenge = decodePaymentRequiredHeader(
      unpaid.headers.get('PAYMENT-REQUIRED') ?? '',
    );
    const payload = await live.client.createPaymentPayload({
      ...challenge,
      accepts: challenge.accepts.filter(
        (terms) => terms.network === unichainNetwork,
      ),
    });
    const retryKey = '93'.repeat(32);
    const timedOutCheckout = await fetch(first.origin + path, {
      headers: {
        'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(payload),
        'HERMIT-PAYMENT-RETRY': retryKey,
      },
    });
    expect(timedOutCheckout.status).toBe(200);
    const { proofOfPayment } = await timedOutCheckout.json();
    await vi.waitFor(() => expect(broadcast).toHaveLength(3));
    await Promise.all(followups);
    expect(warnings).toHaveBeenCalledWith(
      'Tidepool checkout follow-up ended',
      expect.objectContaining({ status: 'timed-out' }),
    );
    const pending = stores[0].pendingTransactions(
      profile.reactiveLasna.chainId,
      sweepSigner.address.toLowerCase(),
    );
    expect(pending).toMatchObject([{ hash: broadcast[2] }]);
    expect(
      stores[0].paymentForProof(unichainNetwork, proofOfPayment.txHash)
        ?.settlement.success,
    ).toBe(true);
    const retry = await fetch(second.origin + path, {
      headers: { 'HERMIT-PAYMENT-RETRY': retryKey },
    });
    expect(retry.status).toBe(200);
    expect(followups).toHaveLength(3);
    expect(broadcast).toHaveLength(3);
  } finally {
    await Promise.allSettled(followups);
    calls.mockRestore();
    warnings.mockRestore();
    await Promise.all(servers.map((server) => server.close()));
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}, 10_000);
