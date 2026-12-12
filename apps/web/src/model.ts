export type Hex = `0x${string}`;
export type Rail = 'base-sepolia' | 'unichain-sepolia';
export type Order = { chain: Rail } & (
  | { tier: 'signal'; ticker: string }
  | { tier: 'brief' }
);
export type Action = 'UPDATE_WEIGHTS' | 'HOLD' | 'PAUSE_OFF_HOURS';
export type Stance = 'OVERWEIGHT' | 'NEUTRAL' | 'AVOID';

export interface Citation {
  id: string;
  metric: string;
  ticker: string;
  value: number | string | boolean;
  sourceUrl: string;
  observedAt?: string;
}

export interface Trace {
  step: number;
  toolId: string;
  failed: boolean;
  signals: readonly Citation[];
  input: unknown;
  output: unknown;
}

export interface Assessment {
  ticker: string;
  stance: Stance;
  rationale: string;
  evidenceIds: readonly string[];
  navObservedAt: string | null;
  spotObservedAt: string | null;
  spotMinusNavMs: number | null;
  spotBlockNumber?: string;
  navBlockNumber?: string;
  comparison: 'point_in_time' | 'persistent' | 'unavailable';
  persistentSince?: string;
}

export interface Payee {
  chainId: 84532 | 1301;
  address: Hex;
}

export interface OffHours {
  message: string;
  treasuryMessage: string;
  markets: readonly {
    ticker: string;
    reference?: {
      day: string;
      price: number;
      observedAt: string;
      sourceUrl: string;
    };
    spot?: { price: number; observedAt: string; sourceUrl: string };
    gapBps?: number;
    stance?: 'wait' | 'neutral';
    poolReserveUsdc?: number;
    slippage?: readonly { buyUsdc: number; bps: number }[];
  }[];
}

export interface Signal {
  offHours?: OffHours;
  ticker: string;
  isMarketOpen: boolean;
  observedAt: string;
  mainnetBlockNumber: string;
  nav?: Citation;
  spot?: Citation;
  spread?: Citation;
  multiplier?: Citation;
  isStaleNav: boolean;
  assessment?: Assessment;
  validUntil?: string | null;
  stance?: Stance;
  blockers: readonly string[];
  citations: readonly Citation[];
}

export interface ResearchSummary {
  ticker: string;
  summary: {
    usableObservations: number;
    typicalSpreadBps: number | null;
    thresholds: { overweight: number; avoid: number };
    gaps: number;
    closures: { completed: number; meanMs: number | null };
    horizons: readonly {
      hours: number;
      samples: number;
      directionalSamples: number;
      improved: number;
    }[];
  };
}

interface EvidenceStatus<T> {
  status: 'available' | 'unavailable' | 'not_configured';
  data?: T | null;
}

export interface MarketContext {
  ticker: string;
  equity: EvidenceStatus<{ observedAt: string; sourceUrl: string }> & {
    session?: 'regular' | 'outside_regular';
    fresh?: boolean;
    midpointUsd?: number;
    tokenEquivalentUsd?: number;
    multiplierSourceUrl?: string;
  };
  earnings: EvidenceStatus<
    readonly { date: string; status: string; sourceUrl: string }[]
  >;
  filings: EvidenceStatus<
    readonly { form: string; observedAt: string; sourceUrl: string }[]
  >;
}

export interface ToolSummary {
  category: string;
  status: 'completed' | 'partial' | 'failed';
  calls: number;
  observations: number;
}

export interface TreasuryGate {
  ready: boolean;
  reason: number;
  deployableUsdc: string;
  epoch: string;
}

export interface TreasuryReserve {
  operatingFloorUsdc: string;
  minCashReserveBps: number;
  investThresholdUsdc: string;
}

export type TreasuryAtDecision =
  | {
      chainId: 84532;
      address?: Hex;
      status: 'unavailable';
    }
  | {
      chainId: 84532;
      address: Hex;
      status: 'available' | 'stale';
      blockNumber: string;
      observedAt: string;
      cashUsdc: string;
      activeThesisHash: Hex | null;
      reserve: TreasuryReserve;
      canRebalance: TreasuryGate;
      positions: readonly {
        asset: Hex;
        ticker: string;
        quantity: string;
        kind: 'mirrored';
        valuation: {
          valueUsdc: string;
          observedAt: string;
          blockNumber: string;
          sourceUrl: string;
        } | null;
      }[];
    };

export interface TreasuryOutcome {
  thesisHash: Hex;
  chainId: 84532;
  action: Action;
  status:
    | 'no_change'
    | 'awaiting_commitment'
    | 'committed'
    | 'zero_swap_rebalance'
    | 'filled'
    | 'expired'
    | 'indexing';
  sampleCount: number;
  fillCoverage?: 'complete' | 'partial';
  commitment?: { epoch: string; blockNumber: string; txHash: Hex };
  rebalance?: { txHash: Hex };
  executionGate?: { reason: number; observedAtBlock: string } | null;
  fills: readonly {
    asset: Hex;
    ticker?: string;
    side: 'buy' | 'sell';
    quantity: string;
    usdc: string;
    priceUsdc: string;
    blockNumber: string;
    txHash: Hex;
    logIndex: number;
  }[];
  windows?:
    | readonly (
        | {
            hours: number;
            status: 'pending' | 'ungraded';
            reason?: string;
          }
        | {
            hours: number;
            status: 'graded';
            entryBlockNumber: string;
            markedBlockNumber: string;
            entryNavUsdc: string;
            endingNavUsdc: string;
            netExternalFlowUsdc: string;
            pnlUsdc: string;
          }
      )[]
    | null;
}

export interface Brief {
  offHours?: OffHours;
  rationale?: string;
  action: Action;
  thesisHash: Hex;
  observedAt: string;
  isMarketOpen: boolean;
  mainnetBlockNumber: string;
  blockers: readonly string[];
  assessments?: readonly Assessment[];
  allocationChange?: 'none' | 'proposed';
  coverage?: {
    news: 'not_configured' | 'unavailable' | 'configured';
    gradedSamples: number | null;
    independentGradedSamples?: number;
  };
  validUntil?: string | null;
  researchHistory?: readonly ResearchSummary[];
  marketContext?: readonly MarketContext[];
  issuerMechanics?: {
    policy: string;
    settlementTime: string | null;
    sourceUrl: string;
  };
  allocations: readonly {
    ticker: string;
    stance: Stance;
    weightBps: number;
    rationale: string;
    evidenceIds: readonly string[];
  }[];
  invalidation: string;
  citations: Readonly<Record<string, Citation>>;
  toolTrace?: readonly Trace[];
  toolSummary?: readonly ToolSummary[];
  headlines?: readonly {
    ticker: string;
    title: string;
    sourceUrl: string;
    observedAt: string;
  }[];
  treasuryAtDecision?: TreasuryAtDecision;
  actionReason?: { code: string; message: string; blockers: readonly string[] };
  commitment?: {
    status: 'pending' | 'committed' | 'expired';
    txHash?: Hex | null;
  };
}

export interface Tx {
  network: string;
  hash: Hex;
  kind: string;
  block?: string;
  epoch?: string;
  swapsCount?: string;
  treasury?: Hex;
  thesisHash?: Hex;
  logIndex?: number;
  sourceTxHash?: Hex;
  netFundingUsdc?: string;
  trade?: {
    asset: Hex;
    side: 'buy' | 'sell';
    rawTokens: string;
    rawUsdc: string;
  };
}

export interface CheckoutExecutionEvidence {
  paymentTx: Hex;
  thesisHash?: Hex;
  payout?: { receipt: Tx };
  commitment?: Tx;
  callback?: Tx;
  rebalance?: Tx;
}

export interface Grade {
  ticker: string;
  callId?: string;
  horizonHours: 1 | 4 | 24;
  returnBps: number;
  weightedReturnBps?: number;
  convergenceBps: number;
  sourceUrl: string;
  markedAt: string;
}

export interface Proof {
  strip: readonly Signal[];
  strategy: { basket: readonly string[]; allowOffHoursRebalance: boolean };
  treasury: {
    address: Hex;
    blockNumber: string;
    historyComplete: boolean;
    accountingHistory?:
      | 'current'
      | 'start_block_missing'
      | 'index_missing'
      | 'index_lagging';
    usdcBalance: string;
    onchainNavUsdc: string;
    markedNavUsdc: number | null;
    realizedPnlUsdc: string | null;
    markedPnlUsdc: number | null;
    thesisHash: Hex | null;
    canRebalance: TreasuryGate;
    reserve?: TreasuryReserve;
    positions: readonly {
      ticker?: string;
      address: Hex;
      balance: number;
      valueUsdc: string;
      targetWeightBps?: number;
      markSourceUrl?: string;
    }[];
  } | null;
  activity?: { paidRequests: number; observedSweepUsdc: string };
  calls: readonly {
    id: string;
    observedAt: string;
    thesisHash: Hex;
    commitTx?: Hex;
    decision: Pick<Brief, 'action'>;
  }[];
  grades: readonly Grade[];
  researchHistory?: readonly ResearchSummary[];
  toolSummary?: readonly ToolSummary[];
  toolScoreboard: readonly {
    tool: string;
    hits: number;
    calls: number;
    hitRate: number;
  }[];
  transactionHistory: readonly Tx[];
  executions?: readonly CheckoutExecutionEvidence[];
  identity: {
    registrations: readonly { agentId: number }[];
    onchain: {
      tokenUri: string;
      agentWallet: Hex;
      demoBuyerFeedback?: { count: string } | null;
    } | null;
  };
  degraded: readonly string[];
}

export interface Receipt {
  chainId: 84532 | 1301;
  txHash: Hex;
  fromAddress: Hex;
  toAddress: Hex;
}

export interface Purchase {
  result: Brief | Signal;
  proofOfPayment: Receipt;
}

export type CheckoutState =
  | { status: 'idle' | 'sending' }
  | { status: 'pending'; txHash: Hex | null; paused?: boolean }
  | { status: 'error'; message: string; recoverable: boolean }
  | { status: 'paid'; purchase: Purchase };

export interface FeedbackState {
  busy: boolean;
  txHash?: Hex;
  error?: string;
}
