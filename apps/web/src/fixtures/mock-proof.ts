import type {
  Brief,
  Citation,
  Hex,
  Proof,
  Purchase,
  Signal,
  ToolSummary,
  TreasuryOutcome,
} from '../model.js';

const at = '2000-01-03T15:00:00.000Z';
const navAt = '2000-01-03T14:40:00.000Z';
const mockHex = (character: string, length = 64): Hex =>
  `0x${character.repeat(length)}`;
const symbols = ['NVDAc', 'AAPLc', 'METAc', 'GOOGLc'];
const strip: Signal[] = symbols.map((ticker, index) => {
  const price = [120, 200, 540, 175][index] ?? 100;
  const deviation = [38, -55, 27, -30][index] ?? 0;
  const cite = (
    metric: string,
    value: number,
    sourceUrl: string,
  ): Citation => ({
    id: `${ticker}-${metric}`,
    ticker,
    metric,
    value,
    sourceUrl,
  });
  const nav = cite(
    'nav_price',
    price,
    'https://api.coinbase.com/v1/tokenized-stocks',
  );
  const spot = cite(
    'dex_spot',
    price * (1 + deviation / 10_000),
    'https://aerodrome.finance/',
  );
  const spread = cite('dislocation_bps', deviation, spot.sourceUrl);
  const multiplier = cite('multiplier', 1, nav.sourceUrl);
  return {
    ticker,
    isMarketOpen: false,
    observedAt: at,
    mainnetBlockNumber: '100',
    isStaleNav: true,
    nav,
    spot,
    spread,
    multiplier,
    stance:
      index === 0 || index === 2
        ? 'AVOID'
        : index === 1
          ? 'OVERWEIGHT'
          : 'NEUTRAL',
    blockers: ['PAUSE_OFF_HOURS'],
    citations: [nav, spot, spread, multiplier],
  };
});

const toolSummary: ToolSummary[] = [
  { category: 'liquidity', status: 'completed', calls: 1, observations: 2 },
  { category: 'issuer', status: 'completed', calls: 1, observations: 1 },
];
const reserve = {
  operatingFloorUsdc: '0.1',
  minCashReserveBps: 1000,
  investThresholdUsdc: '0.05',
};
export const mockFilledOutcome: TreasuryOutcome = {
  thesisHash: mockHex('f'),
  chainId: 84532,
  action: 'UPDATE_WEIGHTS',
  status: 'filled',
  sampleCount: 1,
  commitment: { epoch: '4', blockNumber: '101', txHash: mockHex('1') },
  fills: [
    {
      asset: mockHex('2', 40),
      ticker: 'AAPLc',
      side: 'buy',
      quantity: '0.0024',
      usdc: '0.48',
      priceUsdc: '200',
      blockNumber: '102',
      txHash: mockHex('2'),
      logIndex: 3,
    },
  ],
  windows: [
    {
      hours: 1,
      status: 'graded',
      entryNavUsdc: '0.6',
      endingNavUsdc: '0.81',
      netExternalFlowUsdc: '0.2',
      pnlUsdc: '0.01',
      entryBlockNumber: '102',
      markedBlockNumber: '110',
    },
    { hours: 4, status: 'pending' },
    { hours: 24, status: 'pending' },
  ],
};

const brief: Brief = {
  action: 'HOLD',
  thesisHash: mockHex('a'),
  observedAt: at,
  mainnetBlockNumber: '100',
  isMarketOpen: true,
  blockers: [],
  allocations: [],
  allocationChange: 'none',
  coverage: { news: 'not_configured', gradedSamples: 0 },
  actionReason: {
    code: 'no_change_proposed',
    message: 'The proposer submitted no weight change.',
    blockers: [],
  },
  treasuryAtDecision: {
    status: 'available',
    chainId: 84532,
    address: mockHex('e', 40),
    blockNumber: '100',
    observedAt: at,
    cashUsdc: '0.1',
    activeThesisHash: mockHex('9'),
    reserve,
    canRebalance: { ready: false, reason: 15, deployableUsdc: '0', epoch: '3' },
    positions: [
      {
        ticker: 'NVDAc',
        asset: mockHex('1', 40),
        kind: 'mirrored',
        quantity: '0.004',
        valuation: {
          valueUsdc: '0.48',
          observedAt: at,
          blockNumber: '100',
          sourceUrl: 'https://aerodrome.finance/',
        },
      },
    ],
  },
  validUntil: '2000-01-03T15:03:00.000Z',
  assessments: strip.map(({ ticker, stance, citations }) => ({
    ticker,
    stance: stance ?? 'NEUTRAL',
    rationale:
      stance === 'AVOID'
        ? 'The premium meets the market-open avoid threshold of +25 bps.'
        : stance === 'OVERWEIGHT'
          ? 'The discount meets the market-open entry threshold of −50 bps.'
          : 'The spread is within the market-open neutral band.',
    evidenceIds: citations.map(({ id }) => id),
    comparison: 'point_in_time',
    navObservedAt: navAt,
    spotObservedAt: at,
    spotBlockNumber: '100',
    spotMinusNavMs: 1_200_000,
  })),
  invalidation: 'Review when the next Coinbase NAV is published.',
  citations: Object.fromEntries(
    strip.flatMap(({ citations }) => citations.map((cite) => [cite.id, cite])),
  ),
  toolSummary,
};

export const mockPurchase: Purchase = {
  result: brief,
  proofOfPayment: {
    chainId: 1301,
    txHash: mockHex('b'),
    fromAddress: mockHex('c', 40),
    toAddress: mockHex('d', 40),
  },
};

export const mockUpdate: Purchase = {
  ...mockPurchase,
  proofOfPayment: {
    ...mockPurchase.proofOfPayment,
    chainId: 84532,
    toAddress: mockHex('e', 40),
  },
  result: {
    ...brief,
    action: 'UPDATE_WEIGHTS',
    thesisHash: mockFilledOutcome.thesisHash,
    actionReason: {
      code: 'allocation_proposed',
      message: 'The proposer submitted weights that passed the evidence gate.',
      blockers: [],
    },
    allocationChange: 'proposed',
    allocations:
      brief.assessments?.map(({ ticker, stance, rationale, evidenceIds }) => ({
        ticker,
        stance,
        rationale,
        evidenceIds,
        weightBps: stance === 'AVOID' ? 0 : 2500,
      })) ?? [],
  },
};

export const mockPayees = {
  'unichain-sepolia': { chainId: 1301, address: mockHex('d', 40) },
  'base-sepolia': { chainId: 84532, address: mockHex('e', 40) },
} as const;

export const mockProof: Proof = {
  strip,
  strategy: {
    basket: symbols,
    allowOffHoursRebalance: false,
    ...{
      name: 'Hermit B20 dislocation',
      staleNavMinutes: 60,
      targetTtlMinutes: 90,
    },
  },
  treasury: {
    address: mockHex('e', 40),
    blockNumber: '100',
    historyComplete: false,
    usdcBalance: '0.1',
    reserve,
    onchainNavUsdc: '0.58',
    markedNavUsdc: 0.5812,
    realizedPnlUsdc: null,
    markedPnlUsdc: null,
    thesisHash: mockHex('f'),
    canRebalance: { ready: false, reason: 12, deployableUsdc: '0', epoch: '3' },
    positions: strip.map(({ ticker }, index) => ({
      ticker,
      address: mockHex(String(index + 1), 40),
      balance: 0.0002,
      valueUsdc: '0.12',
      targetWeightBps: 2250,
    })),
  },
  activity: { paidRequests: 1, observedSweepUsdc: '0' },
  calls: [
    {
      id: 'hold',
      observedAt: at,
      thesisHash: brief.thesisHash,
      decision: brief,
    },
    {
      id: 'committed',
      observedAt: at,
      thesisHash: mockHex('f'),
      commitTx: mockHex('1'),
      decision: { action: 'UPDATE_WEIGHTS' },
    },
    {
      id: 'older-commit',
      observedAt: at,
      thesisHash: mockHex('b'),
      commitTx: mockHex('2'),
      decision: { action: 'UPDATE_WEIGHTS' },
    },
  ],
  grades: [
    {
      callId: 'committed',
      ticker: 'NVDAc',
      horizonHours: 1,
      returnBps: 24,
      convergenceBps: 19,
      sourceUrl: 'https://aerodrome.finance/',
      markedAt: at,
    },
    {
      callId: 'committed',
      ticker: 'AAPLc',
      horizonHours: 1,
      returnBps: -35,
      weightedReturnBps: -7.875,
      convergenceBps: -12,
      sourceUrl: 'https://aerodrome.finance/',
      markedAt: at,
    },
    {
      callId: 'older-commit',
      ticker: 'METAc',
      horizonHours: 4,
      returnBps: 14,
      convergenceBps: 6,
      sourceUrl: 'https://aerodrome.finance/',
      markedAt: at,
    },
  ],
  toolSummary,
  toolScoreboard: [{ tool: 'liquidity', hits: 1, calls: 1, hitRate: 1 }],
  transactionHistory: [
    {
      network: 'eip155:84532',
      kind: 'weightsCommitted',
      treasury: mockHex('e', 40),
      hash: mockHex('3'),
      epoch: '3',
      block: '99',
      thesisHash: mockHex('9'),
    },
    {
      network: 'eip155:84532',
      kind: 'rebalance',
      treasury: mockHex('e', 40),
      hash: mockHex('2'),
      epoch: '2',
      block: '98',
      swapsCount: '3',
    },
    {
      network: 'eip155:84532',
      kind: 'weightsCommitted',
      treasury: mockHex('e', 40),
      hash: mockHex('1'),
      epoch: '2',
      block: '97',
      thesisHash: mockFilledOutcome.thesisHash,
    },
    {
      network: 'eip155:1301',
      hash: mockPurchase.proofOfPayment.txHash,
      kind: 'payment',
    },
  ],
  executions: [
    {
      paymentTx: mockHex('8'),
      thesisHash: mockFilledOutcome.thesisHash,
      rebalance: {
        network: 'eip155:84532',
        hash: mockHex('2'),
        kind: 'rebalance',
      },
    },
  ],
  identity: { registrations: [], onchain: null },
  degraded: [],
};
