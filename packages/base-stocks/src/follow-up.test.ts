import {
  decodeAbiParameters,
  parseAbiParameters,
  toFunctionSelector,
} from 'viem';
import { expect, it, vi } from 'vitest';
import {
  baseUsdc,
  type ExecutionQuote,
  unsignedSwap,
} from './execution-quotes.js';
import { createExternalEvidence } from './external-evidence.js';

const at = '2000-01-03T15:00:00.000Z';
const wallet = '0x0000000000000000000000000000000000000001';
const pool = '0x0000000000000000000000000000000000000002';
const router = '0x0000000000000000000000000000000000000003';
const token = '0x0000000000000000000000000000000000000004';

it('encodes a bounded buy with a venue-enforced deadline', () => {
  const quote: ExecutionQuote = {
    venue: 'Aerodrome',
    pool,
    router,
    parameter: 100,
    spot: 10,
    tokenIn: baseUsdc,
    tokenOut: token,
    amountIn: 1000n,
    amountOut: 100_000n,
    impactBps: 3,
  };
  const expires = 946_911_660n;
  const aerodrome = unsignedSwap(quote, wallet, expires, 50);
  expect(aerodrome.amountOutMinimum).toBe(99_500n);
  expect(aerodrome.data.slice(0, 10)).toBe(
    toFunctionSelector(
      'exactOutputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))',
    ),
  );
  const [, , , recipient, deadline, amountOut, maximumIn] = decodeAbiParameters(
    parseAbiParameters(
      'address,address,int24,address,uint256,uint256,uint256,uint160',
    ),
    `0x${aerodrome.data.slice(10)}`,
  );
  expect({ recipient, deadline, amountOut, maximumIn }).toEqual({
    recipient: wallet,
    deadline: expires,
    amountOut: 99_500n,
    maximumIn: 1000n,
  });
  const uniswap = unsignedSwap(
    { ...quote, venue: 'Uniswap v3' },
    wallet,
    expires,
    50,
  );
  const [outerDeadline, inner] = decodeAbiParameters(
    parseAbiParameters('uint256,bytes[]'),
    `0x${uniswap.data.slice(10)}`,
  );
  expect(uniswap.data.slice(0, 10)).toBe(
    toFunctionSelector('multicall(uint256,bytes[])'),
  );
  expect(outerDeadline).toBe(expires);
  expect(inner[0]?.slice(0, 10)).toBe(
    toFunctionSelector(
      'exactOutputSingle((address,address,uint24,address,uint256,uint256,uint160))',
    ),
  );
});

it('enables market data sources independently and preserves source evidence', async () => {
  const request = vi.fn<typeof fetch>(async (input) => {
    const target = new URL(input.toString());
    if (target.pathname.includes('/snapshot/'))
      return Response.json({
        status: 'OK',
        ticker: {
          ticker: 'NVDA',
          lastQuote: { p: 100, P: 102, t: Date.parse(at) * 1_000_000 },
        },
      });
    if (target.pathname.includes('/news'))
      return Response.json({
        status: 'OK',
        results: [
          {
            title: 'Synthetic headline',
            url: 'https://example.com/news',
            published: at,
            tickers: ['NVDA'],
          },
        ],
      });
    return new Response(null, { status: 503 });
  });
  const providers = createExternalEvidence(
    { massiveApiKey: 'synthetic', quotes: true, news: true },
    request,
  );
  expect(providers.earnings).toBeUndefined();
  expect(await providers.quote?.('NVDAc')).toMatchObject({
    observedAt: at,
    bidUsd: 100,
    askUsd: 102,
  });
  expect(await providers.news?.('NVDAc')).toEqual([
    {
      observedAt: at,
      title: 'Synthetic headline',
      sourceUrl: 'https://example.com/news',
    },
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(
    request.mock.calls.every(([url]) => !url.toString().includes('synthetic')),
  ).toBe(true);
});
