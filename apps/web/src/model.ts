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
}

export interface Trace {
  step: number;
  toolId: string;
  failed: boolean;
  signals: readonly Citation[];
  input: unknown;
  output: unknown;
}

export interface Signal {
  ticker: string;
  isMarketOpen: boolean;
  observedAt: string;
  mainnetBlockNumber: string;
  nav?: Citation;
  spot?: Citation;
  spread?: Citation;
  multiplier?: Citation;
  isStaleNav: boolean;
  stance?: Stance;
  blockers: readonly string[];
  citations: readonly Citation[];
}

export interface Brief {
  action: Action;
  thesisHash: Hex;
  observedAt: string;
  isMarketOpen: boolean;
  mainnetBlockNumber: string;
  blockers: readonly string[];
  allocations: readonly {
    ticker: string;
    stance: Stance;
    weightBps: number;
    rationale: string;
    evidenceIds: readonly string[];
  }[];
  invalidation: string;
  citations: Readonly<Record<string, Citation>>;
  toolTrace: readonly Trace[];
  commitment?: { status: 'pending' | 'committed'; txHash?: Hex | null };
}

export interface Tx {
  network: string;
  hash: Hex;
  kind: string;
  block?: string;
  epoch?: string;
  swapsCount?: string;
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
    usdcBalance: string;
    onchainNavUsdc: string;
    markedNavUsdc: number | null;
    realizedPnlUsdc: string | null;
    markedPnlUsdc: number | null;
    thesisHash: Hex | null;
    canRebalance: {
      ready: boolean;
      reason: number;
      deployableUsdc: string;
      epoch: string;
    };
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
  toolTrace: readonly Trace[];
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
