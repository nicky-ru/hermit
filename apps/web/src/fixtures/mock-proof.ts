import type {
  Brief,
  Citation,
  Hex,
  Proof,
  Purchase,
  Signal,
  Trace,
} from '../model.js';

const at = '2000-01-03T22:00:00.000Z';
const mockHex = (character: string, length = 64): Hex =>
  `0x${character.repeat(length)}`;
const symbols = ['NVDAc', 'AAPLc', 'METAc', 'GOOGLc'];
const strip: Signal[] = symbols.map((ticker, index) => {
  const price = [120, 200, 540, 175][index] ?? 100;
  const deviation = [-80, 12, -118, 38][index] ?? 0;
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
    stance: index === 2 ? 'AVOID' : 'NEUTRAL',
    blockers: ['PAUSE_OFF_HOURS'],
    citations: [nav, spot, spread, multiplier],
  };
});

const toolTrace: Trace[] = [
  {
    step: 1,
    toolId: 'inspectPoolDepth',
    failed: false,
    input: { ticker: 'NVDAc' },
    output: { result: 'Depth sampled' },
    signals: strip[0]?.citations.slice(1, 2) ?? [],
  },
  {
    step: 2,
    toolId: 'checkCorporateActions',
    failed: false,
    input: { ticker: 'AAPLc' },
    output: { result: 'Multiplier observed' },
    signals: strip[1]?.citations.slice(3) ?? [],
  },
  {
    step: 3,
    toolId: 'queryTrackRecord',
    failed: false,
    input: { ticker: 'METAc' },
    output: { result: 'Prior marks checked' },
    signals: [],
  },
];
const brief: Brief = {
  action: 'HOLD',
  thesisHash: mockHex('a'),
  observedAt: at,
  mainnetBlockNumber: '100',
  isMarketOpen: false,
  blockers: ['PAUSE_OFF_HOURS'],
  allocations: strip.map(({ ticker, stance, citations }) => ({
    ticker,
    stance: stance ?? 'NEUTRAL',
    weightBps: ticker === 'METAc' ? 0 : 2500,
    rationale:
      'Keep the current allocation while the desk waits for a fresh NAV.',
    evidenceIds: citations.map(({ id }) => id),
  })),
  invalidation: 'Review when the next Coinbase NAV is published.',
  citations: Object.fromEntries(
    strip.flatMap(({ citations }) => citations.map((cite) => [cite.id, cite])),
  ),
  toolTrace,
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

export const mockProof: Proof = {
  strip,
  strategy: {
    basket: symbols,
    allowOffHoursRebalance: false,
    ...{
      name: 'Hermit B20 dislocation',
      staleNavMinutes: 1440,
      targetTtlMinutes: 90,
    },
  },
  treasury: {
    address: mockHex('e', 40),
    blockNumber: '100',
    historyComplete: false,
    usdcBalance: '0.1',
    onchainNavUsdc: '0.58',
    markedNavUsdc: 0.5812,
    realizedPnlUsdc: null,
    markedPnlUsdc: null,
    thesisHash: mockHex('f'),
    canRebalance: { ready: false, reason: 14, deployableUsdc: '0', epoch: '3' },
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
  ],
  toolTrace,
  toolScoreboard: [{ tool: 'inspectPoolDepth', hits: 1, calls: 1, hitRate: 1 }],
  transactionHistory: [
    {
      network: 'eip155:1301',
      hash: mockPurchase.proofOfPayment.txHash,
      kind: 'payment',
    },
  ],
  identity: { registrations: [], onchain: null },
  degraded: [],
};
