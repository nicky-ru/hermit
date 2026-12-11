import { loadTidepoolConfig } from '@hermit/base-stocks';
import { numberToHex, zeroHash } from 'viem';
import { expect, it, vi } from 'vitest';
import { createTreasury, realizedPnl } from './treasury.js';
import { createPaymentWallets } from './x402-facilitator.js';

it('grades a partial sale against weighted-average cost using integer USDC', () => {
  const buy = { asset: 'test', side: 'buy' as const };
  const sell = {
    asset: 'test',
    side: 'sell' as const,
    rawTokens: '2',
    rawUsdc: '450',
  };
  expect(
    realizedPnl([
      { ...buy, rawTokens: '2', rawUsdc: '200' },
      { ...buy, rawTokens: '2', rawUsdc: '400' },
      sell,
    ]),
  ).toBe(150n);
  expect(realizedPnl([sell])).toBeNull();
});

function proofFixture(cursor: bigint) {
  const wallets = createPaymentWallets({
    key: numberToHex(1, { size: 32 }),
    baseRpc: 'https://example.com',
    unichainRpc: 'https://example.com',
  });
  vi.spyOn(wallets.basePublic, 'getBlockNumber').mockResolvedValue(2000n);
  const reads = vi
    .spyOn(wallets.basePublic, 'multicall')
    .mockResolvedValueOnce([
      [3_000_000n, 3_000_000n, [], [], [], []],
      [true, 1, 500_000n, 4n],
      { weightsBps: [], thesisHash: zeroHash },
      100_000n,
      1000,
      15_000n,
    ])
    .mockResolvedValueOnce([]);
  const indexedRead = vi
    .spyOn(wallets.basePublic, 'readContract')
    .mockResolvedValue([2_750_000n, 2_750_000n, [], [], [], []]);
  const fundingUsdc = vi.fn(() => 2_500_000n);
  const treasury = createTreasury({
    wallets,
    treasury: '0x0000000000000000000000000000000000000001',
    venue: '0x0000000000000000000000000000000000000002',
    builderCode: 'bc_test',
    tidepool: loadTidepoolConfig(),
    proofStartBlock: 100n,
    store: {
      cursor: () => cursor,
      saveHistory: vi.fn(),
      fundingUsdc,
      trades: () => [],
      epochRebalances: () => [],
      treasuryEvents: () => [],
      saveTreasuryValuation: vi.fn(),
      treasuryValuations: () => [],
    },
  });
  return { treasury, reads, indexedRead, fundingUsdc };
}

it('reports current holdings and rebalance readiness during ledger backfill', async () => {
  const { treasury, reads, indexedRead, fundingUsdc } = proofFixture(150n);
  expect(await treasury.proof(null)).toMatchObject({
    blockNumber: '2000',
    usdcBalance: '3',
    canRebalance: { ready: true, epoch: '4' },
    historyComplete: false,
    markedPnlUsdc: null,
    accountingBlockNumber: null,
  });
  expect(reads.mock.calls.map(([request]) => request.blockNumber)).toEqual([
    2000n,
    2000n,
  ]);
  expect(indexedRead).not.toHaveBeenCalled();
  expect(fundingUsdc).not.toHaveBeenCalled();
});

it('uses the indexed holdings for PnL alongside current holdings', async () => {
  const { treasury, indexedRead } = proofFixture(1996n);
  expect(
    await treasury.proof({
      stocks: [],
      marks: [],
      blockNumber: 1000n,
      observedAt: new Date(0).toISOString(),
      isMarketOpen: true,
    }),
  ).toMatchObject({
    blockNumber: '2000',
    accountingBlockNumber: '1995',
    usdcBalance: '3',
    markedPnlUsdc: 0.25,
    historyComplete: true,
  });
  expect(indexedRead).toHaveBeenCalledWith(
    expect.objectContaining({ blockNumber: 1995n }),
  );
});
