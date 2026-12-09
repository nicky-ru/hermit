import { once } from 'node:events';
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
import { numberToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { type CallSnapshot, openStore } from './store.js';
import { baseNetwork, unichainNetwork } from './x402-facilitator.js';

const usdc = '0x0000000000000000000000000000000000000001';
const recipient = '0x0000000000000000000000000000000000000002';
const buyer = privateKeyToAccount(numberToHex(1, { size: 32 }));
const hash = numberToHex(45, { size: 32 });

it('challenges on both rails, validates retry ownership, and hosts confirmed payment proof', async () => {
  const store = openStore(':memory:');
  let settlements = 0;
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
    settle: async (_payload, terms) => {
      settlements++;
      return {
        success: true,
        transaction: numberToHex(44 + settlements, { size: 32 }),
        network: terms.network,
        payer: buyer.address,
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
    expect(settlements).toBe(3);
    return [
      {
        network: baseNetwork,
        kind: 'weightsCommitted' as const,
        hash: commitHash,
      },
    ];
  });
  const band = { entryBps: 50, exitBps: 25, maxBps: 100 };
  const app = await createApp({
    publicUrl: 'https://example.com',
    agentId: '3',
    basket: ['TEST', 'OTHER'],
    store,
    research: {
      signal,
      brief,
      execute,
      proof: async () => ({
        strip: [],
        treasury: null,
        calls: store.calls(),
        toolTrace: [],
        transactionHistory: store.history(),
        grades: store.grades(),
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
      reader: () => undefined,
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
  try {
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string')
      throw new Error('Test HTTP server did not start');
    const origin = `http://127.0.0.1:${address.port}`;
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
    expect(settlements).toBe(1);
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
    const playground = await fetch(`${origin}/api/playground/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'brief', chain: 'unichain-sepolia' }),
    });
    expect(purchasedBrief.status, await purchasedBrief.clone().text()).toBe(
      200,
    );
    expect(await purchasedBrief.json()).toMatchObject({
      result: {
        thesisHash,
        commitment: { status: 'committed', txHash: commitHash },
      },
    });
    expect(execute).toHaveBeenCalledOnce();
    store.grade(
      [{ ...entry, price: 101, spreadBps: -20 }],
      new Date(3_600_000).toISOString(),
    );
    const proof = await fetch(`${origin}/api/proof`);
    expect(await proof.json()).toMatchObject({
      calls: [expect.objectContaining({ thesisHash, commitTx: commitHash })],
      grades: [
        expect.objectContaining({
          horizonHours: 1,
          returnBps: 100,
          convergenceBps: 60,
        }),
      ],
    });
  } finally {
    listener.close();
    store.close();
  }
});
