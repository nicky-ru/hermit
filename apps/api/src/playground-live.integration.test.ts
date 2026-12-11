import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { loadEnvFile } from 'node:process';
import { decodePaymentResponseHeader } from '@x402/core/http';
import { expect, it } from 'vitest';
import { parseApiEnv } from './env.js';
import { createRuntime } from './server.js';

it.skipIf(process.env.HERMIT_LIVE_TEST !== '1')(
  'settles a real Unichain Sepolia brief and exposes its receipt and investigation',
  async () => {
    loadEnvFile(new URL('../../../.env', import.meta.url));
    const env = parseApiEnv(process.env);
    if (!env.DEMO_BUYER_PRIVATE_KEY)
      throw new Error(
        'DEMO_BUYER_PRIVATE_KEY is required for the live purchase',
      );
    const runtime = await createRuntime(env);
    const server = runtime.app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Live API did not start');
      const origin = `http://127.0.0.1:${address.port}`;
      const preflight = await fetch(`${origin}/x402/brief`);
      expect(preflight.status).toBe(402);
      const response = await fetch(`${origin}/api/playground/buy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'HERMIT-PAYMENT-RETRY': randomBytes(32).toString('hex'),
        },
        body: JSON.stringify({ tier: 'brief', chain: 'unichain-sepolia' }),
        signal: AbortSignal.timeout(160_000),
      });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      const payment = decodePaymentResponseHeader(
        response.headers.get('PAYMENT-RESPONSE') ?? '',
      );
      expect(payment).toMatchObject({ success: true, network: 'eip155:1301' });
      expect(body).toMatchObject({
        result: {
          action: expect.stringMatching(
            /^(UPDATE_WEIGHTS|HOLD|PAUSE_OFF_HOURS)$/,
          ),
          toolSummary: expect.any(Array),
        },
        proofOfPayment: { chainId: 1301, txHash: payment.transaction },
      });
      const proof = await (await fetch(`${origin}/api/proof`)).json();
      expect(proof.transactionHistory).toContainEqual(
        expect.objectContaining({ hash: payment.transaction, kind: 'payment' }),
      );
      if (body.result.action === 'UPDATE_WEIGHTS') {
        expect(body.result.commitment).toMatchObject({
          status: 'committed',
          txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        });
        expect(proof.calls).toContainEqual(
          expect.objectContaining({ thesisHash: body.result.thesisHash }),
        );
      }
    } finally {
      server.close();
      await runtime.close();
    }
  },
  180_000,
);
