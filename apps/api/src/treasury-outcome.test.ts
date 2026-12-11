import { loadTidepoolConfig } from '@hermit/base-stocks';
import {
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  numberToHex,
  parseAbiParameters,
} from 'viem';
import { expect, it, vi } from 'vitest';
import type { PaymentRecord, TxRecord } from './store.js';
import { createTreasury } from './treasury.js';
import {
  committed,
  gradeTreasuryWindows,
  purchased,
  rebalanced,
  type TreasuryValuation,
  verifyCommitment,
  verifyRebalance,
} from './treasury-outcome.js';
import { baseNetwork, createPaymentWallets } from './x402-facilitator.js';

const treasuryAddress = numberToHex(1, { size: 20 });
const venue = numberToHex(2, { size: 20 });
const asset = numberToHex(3, { size: 20 });
const other = numberToHex(4, { size: 20 });
const thesisHash = numberToHex(32, { size: 32 });
const commitHash = numberToHex(33, { size: 32 });
const fillHash = numberToHex(34, { size: 32 });
const unrelatedHash = numberToHex(35, { size: 32 });
const epoch = 2n;
const at = '2000-01-03T15:00:00.000Z';
const hour = '2000-01-03T16:00:00.000Z';
const sourceUrl = 'https://example.test/price';
const buyLog = {
  address: venue,
  logIndex: 1,
  topics: encodeEventTopics({
    abi: [purchased],
    eventName: 'StockPurchased',
    args: { buyer: treasuryAddress, recipient: treasuryAddress, asset },
  }),
  data: encodeAbiParameters(
    parseAbiParameters('uint256,uint256,uint256,uint256'),
    [40_000_000n, 400_000_000_000_000_000n, 100_000_000n, 10n ** 18n],
  ),
};
function rebalanceLog(swaps: bigint, targetEpoch = epoch) {
  return {
    address: treasuryAddress,
    logIndex: 3,
    topics: encodeEventTopics({
      abi: [rebalanced],
      eventName: 'RebalanceExecuted',
      args: { epoch: targetEpoch },
    }),
    data: encodeAbiParameters(parseAbiParameters('uint256,uint256'), [
      50_000_000n,
      swaps,
    ]),
  };
}
type BaseReceipt = Awaited<
  ReturnType<
    ReturnType<
      typeof createPaymentWallets
    >['basePublic']['getTransactionReceipt']
  >
>;
function receipt(
  hash: Hex,
  blockNumber: bigint,
  logs: readonly unknown[],
  status = 'success',
) {
  return {
    status,
    logs,
    blockNumber,
    transactionHash: hash,
  } as BaseReceipt;
}
const commitReceipt = receipt(commitHash, 20n, [
  {
    address: treasuryAddress,
    logIndex: 1,
    topics: encodeEventTopics({
      abi: [committed],
      eventName: 'WeightsCommitted',
      args: { epoch, thesisHash },
    }),
    data: encodeAbiParameters(parseAbiParameters('bytes32,uint64,bool'), [
      thesisHash,
      25n,
      true,
    ]),
  },
]);

it('verifies the exact treasury commitment and counts only its receipt fills', () => {
  expect(
    verifyCommitment(commitReceipt, treasuryAddress, thesisHash)?.args.epoch,
  ).toBe(epoch);
  expect(verifyCommitment(commitReceipt, other, thesisHash)).toBeUndefined();
  const fillReceipt = receipt(fillHash, 21n, [
    buyLog,
    { ...buyLog, logIndex: 2, address: other },
    rebalanceLog(1n),
  ]);
  expect(
    verifyRebalance(fillReceipt, treasuryAddress, venue, epoch, 3),
  ).toMatchObject({
    complete: true,
    fills: [
      {
        quantity: '0.4',
        priceUsdc: '100',
        usdc: '40',
        txHash: fillHash,
        blockNumber: '21',
      },
    ],
  });
  expect(
    verifyRebalance(fillReceipt, treasuryAddress, venue, epoch + 1n, 3),
  ).toBeUndefined();
  expect(
    verifyRebalance(
      receipt(unrelatedHash, 21n, [buyLog]),
      treasuryAddress,
      venue,
      epoch,
      3,
    ),
  ).toBeUndefined();
  expect(
    verifyRebalance(
      receipt(fillHash, 21n, [rebalanceLog(0n)]),
      treasuryAddress,
      venue,
      epoch,
      3,
    ),
  ).toEqual({ complete: true, fills: [], swapsCount: '0' });
  expect(
    verifyRebalance(
      receipt(fillHash, 21n, [rebalanceLog(1n)]),
      treasuryAddress,
      venue,
      epoch,
      3,
    ),
  ).toEqual({ complete: false, fills: [], swapsCount: '1' });
});

it('keeps pending, zero-swap, filled and expired outcomes distinct as the index advances', async () => {
  const wallets = createPaymentWallets({
    key: numberToHex(1, { size: 32 }),
    baseRpc: 'https://example.test',
    unichainRpc: 'https://example.test',
  });
  let cursor = 21n;
  let swaps = 0n;
  let visible = true;
  let time = BigInt(Date.parse(at) / 1000);
  const indexedEvents = vi.fn((): TxRecord[] =>
    visible
      ? [
          {
            network: baseNetwork,
            hash: fillHash,
            kind: 'rebalance',
            block: '21',
            epoch: '2',
            logIndex: 3,
          },
        ]
      : [],
  );
  const getReceipt = vi
    .spyOn(wallets.basePublic, 'getTransactionReceipt')
    .mockImplementation(async ({ hash }) => {
      if (hash === commitHash) return commitReceipt;
      if (hash === fillHash)
        return receipt(
          fillHash,
          21n,
          swaps ? [buyLog, rebalanceLog(swaps)] : [rebalanceLog(0n)],
        );
      throw new Error('Read an unrelated receipt');
    });
  vi.spyOn(wallets.basePublic, 'getBlock').mockImplementation(
    async (args) =>
      ({ number: args?.blockNumber ?? 21n, timestamp: time }) as Awaited<
        ReturnType<typeof wallets.basePublic.getBlock>
      >,
  );
  vi.spyOn(wallets.basePublic, 'multicall').mockResolvedValue(['TEST']);
  vi.spyOn(wallets.basePublic, 'readContract').mockResolvedValue([
    false,
    15,
    0n,
    epoch,
  ]);
  const service = createTreasury({
    wallets,
    treasury: treasuryAddress,
    venue,
    tidepool: loadTidepoolConfig(),
    proofStartBlock: 1n,
    builderCode: 'bc_test',
    store: {
      cursor: () => cursor,
      saveHistory: vi.fn(),
      fundingUsdc: () => 0n,
      trades: () => [],
      epochRebalances: indexedEvents,
      treasuryEvents: () => [],
      treasuryValuations: () => [],
      saveTreasuryValuation: vi.fn(),
    },
  });
  const payment = {
    call: { thesisHash, decision: { action: 'UPDATE_WEIGHTS' } },
    body: { commitment: { txHash: commitHash } },
  } as PaymentRecord;
  expect(await service.outcome(payment, time + 100n)).toMatchObject({
    status: 'indexing',
    fills: [],
  });
  cursor = 22n;
  expect(await service.outcome(payment, time + 100n)).toMatchObject({
    status: 'zero_swap_rebalance',
    fills: [],
  });
  swaps = 1n;
  expect(await service.outcome(payment, time + 100n)).toMatchObject({
    status: 'filled',
    fills: [{ ticker: 'TEST', quantity: '0.4', txHash: fillHash }],
    sampleCount: 0,
  });
  expect(getReceipt).not.toHaveBeenCalledWith({ hash: unrelatedHash });
  visible = false;
  expect(await service.outcome(payment, time + 100n)).toMatchObject({
    status: 'committed',
    executionGate: { reason: 15 },
  });
  const deadline = time + 100n;
  time = deadline;
  expect(await service.outcome(payment, deadline)).toMatchObject({
    status: 'expired',
    fills: [],
  });
});

it('subtracts a sweep from marked NAV growth and leaves unreconciled windows ungraded', async () => {
  const sample = (
    observedAt: string,
    blockNumber: string,
    cashMicrousdc: string,
  ): TreasuryValuation => ({
    observedAt,
    blockNumber,
    cashMicrousdc,
    holdings: [{ asset, ticker: 'TEST', rawTokens: '400000000000000000' }],
    marks: [
      {
        ticker: 'TEST',
        priceMicrousdc: '100000000',
        observedAt,
        blockNumber: '100',
        sourceUrl,
      },
    ],
  });
  const entry = sample(at, '21', '10000000');
  const end = sample(hour, '30', '15000000');
  const sweep: TxRecord = {
    kind: 'tidepoolSweep',
    network: baseNetwork,
    hash: unrelatedHash,
    block: '25',
    logIndex: 2,
    treasury: treasuryAddress,
    netFundingUsdc: '5000000',
  };
  const events = vi.fn(async () => [
    sweep,
    { ...sweep, kind: 'funding' as const },
  ]);
  const windows = await gradeTreasuryWindows({
    entry,
    at,
    now: hour,
    samples: [end],
    events,
  });
  expect(windows).toMatchObject([
    {
      hours: 1,
      status: 'graded',
      entryNavUsdc: '50',
      endingNavUsdc: '55',
      netExternalFlowUsdc: '5',
      pnlUsdc: '0',
    },
    { hours: 4, status: 'pending' },
    { hours: 24, status: 'pending' },
  ]);
  expect(events).toHaveBeenCalledWith('21', '30');
  expect(
    await gradeTreasuryWindows({
      entry,
      at,
      now: hour,
      samples: [end],
      events: async () => [],
    }),
  ).toMatchObject([
    { hours: 1, status: 'ungraded' },
    { hours: 4 },
    { hours: 24 },
  ]);
});
