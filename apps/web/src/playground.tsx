import { useState } from 'react';
import { formatUnits } from 'viem';
import {
  ActionPill,
  CitationTable,
  HashLink,
  ObservedAt,
  SourceLink,
  StancePill,
  TraceList,
  TxLink,
  weight,
} from './evidence.js';
import type {
  CheckoutState,
  FeedbackState,
  Order,
  Proof,
  Purchase,
  Rail,
  Tx,
} from './model.js';
import { Button, DataTable, Panel, StatusPill } from './ui/index.js';

const rails: Record<Rail, string> = {
  'unichain-sepolia': 'Unichain Sepolia',
  'base-sepolia': 'Base Sepolia',
};

export function Playground({
  proof,
  order,
  checkout,
  onOrder,
  onBuy,
  onReset,
  feedback,
  onFeedback,
}: {
  proof: Proof | null;
  order: Order;
  checkout: CheckoutState;
  onOrder: (order: Order) => void;
  onBuy: () => void;
  onReset: () => void;
  feedback: FeedbackState;
  onFeedback: (value: number) => void;
}) {
  const result = checkout.status === 'paid' ? checkout.purchase : undefined;
  const evidence = pipelineEvidence(result, proof);
  const locked =
    checkout.status === 'sending' ||
    checkout.status === 'pending' ||
    checkout.status === 'paid' ||
    (checkout.status === 'error' && checkout.recoverable);
  const basket = proof?.strategy.basket ?? [];
  return (
    <>
      <div className="page-title">
        <div>
          <div className="section-label">Hermit / Testnet execution</div>
          <h1>Buy &amp; Watch</h1>
          <p>
            Buy a cited research brief and follow its payment and treasury
            evidence.
          </p>
        </div>
        <StatusPill>Testnet USDC</StatusPill>
      </div>
      <div className="purchase-grid">
        <Panel
          title={
            <>
              <span className="step-label mono">01</span> Configure purchase
            </>
          }
        >
          <div className="panel-body">
            <fieldset disabled={locked}>
              <legend>Research tier</legend>
              <label className="choice">
                <input
                  type="radio"
                  name="tier"
                  checked={order.tier === 'signal'}
                  onChange={() =>
                    onOrder({
                      chain: order.chain,
                      tier: 'signal',
                      ticker: basket[0] ?? '',
                    })
                  }
                />
                <span>Ticker signal</span>
                <span className="mono">$0.05</span>
              </label>
              <label className="choice">
                <input
                  type="radio"
                  name="tier"
                  checked={order.tier === 'brief'}
                  onChange={() =>
                    onOrder({ chain: order.chain, tier: 'brief' })
                  }
                />
                <span>Full basket brief</span>
                <span className="mono">$0.25</span>
              </label>
              {order.tier === 'signal' && (
                <label className="select-label">
                  Ticker
                  <select
                    aria-label="Ticker"
                    value={order.ticker}
                    onChange={(event) =>
                      onOrder({ ...order, ticker: event.target.value })
                    }
                  >
                    <option value="" disabled>
                      Select a ticker
                    </option>
                    {basket.map((ticker) => (
                      <option key={ticker}>{ticker}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="select-label">
                Payment rail
                <select
                  aria-label="Payment rail"
                  value={order.chain}
                  onChange={(event) =>
                    onOrder({ ...order, chain: event.target.value as Rail })
                  }
                >
                  <option value="unichain-sepolia">
                    Unichain Sepolia · via Tidepool
                  </option>
                  <option value="base-sepolia">Base Sepolia · direct</option>
                </select>
              </label>
            </fieldset>
          </div>
        </Panel>
        <Panel
          title={
            <>
              <span className="step-label mono">02</span> Authorize x402
            </>
          }
        >
          <div className="panel-body authorize">
            <div>
              <strong>Demo buyer</strong>
              <p>
                Hermit’s demo wallet signs and pays in testnet USDC. Purchases
                are rate-limited.
              </p>
            </div>
            <dl className="order-detail">
              <div>
                <dt>Total</dt>
                <dd className="mono">
                  {order.tier === 'brief' ? '$0.25' : '$0.05'} USDC
                </dd>
              </div>
              <div>
                <dt>Rail</dt>
                <dd>{rails[order.chain]}</dd>
              </div>
            </dl>
            {checkout.status === 'paid' ? (
              <Button onClick={onReset}>Start a new purchase</Button>
            ) : (
              <Button
                variant="primary"
                disabled={
                  checkout.status === 'sending' ||
                  (order.tier === 'signal' && !order.ticker)
                }
                onClick={onBuy}
              >
                {checkout.status === 'sending'
                  ? 'Checking payment…'
                  : checkout.status === 'pending' ||
                      (checkout.status === 'error' && checkout.recoverable)
                    ? 'Resume this purchase'
                    : 'Pay with demo buyer'}
              </Button>
            )}
            <div className="checkout-message" aria-live="polite">
              {checkout.status === 'pending' && (
                <p>
                  Settlement is pending.{' '}
                  {checkout.paused
                    ? 'Resume to check the same purchase.'
                    : 'Hermit is checking the same purchase.'}
                </p>
              )}
              {checkout.status === 'error' && (
                <p className="signal-neg">{checkout.message}</p>
              )}
              {checkout.status === 'paid' && (
                <p className="signal-pos">
                  Receipt confirmed. Research delivered.
                </p>
              )}
            </div>
          </div>
        </Panel>
        <Panel
          title={
            <>
              <span className="step-label mono">03</span> Watch the proof
            </>
          }
        >
          <Pipeline
            checkout={checkout}
            chain={order.chain}
            evidence={evidence}
          />
        </Panel>
      </div>
      {result ? (
        <PurchaseResult
          purchase={result}
          rebalance={evidence.rebalance}
          proof={proof}
          feedback={feedback}
          canRate={Boolean(proof?.identity.onchain)}
          onFeedback={onFeedback}
        />
      ) : (
        <Panel title="Research delivery" accent>
          <p className="empty">
            The cited research and transaction links appear after settlement is
            confirmed.
          </p>
        </Panel>
      )}
    </>
  );
}

function PurchaseResult({
  purchase: result,
  rebalance,
  proof,
  feedback,
  canRate,
  onFeedback,
}: {
  purchase: Purchase;
  rebalance: Tx | undefined;
  proof: Proof | null;
  feedback: FeedbackState;
  canRate: boolean;
  onFeedback: (value: number) => void;
}) {
  const [rating, setRating] = useState('100');
  return (
    <div className="playground-results">
      <Panel
        title={
          'action' in result.result
            ? 'Cited basket brief'
            : 'Cited ticker signal'
        }
        detail={
          'action' in result.result ? (
            <ActionPill action={result.result.action} />
          ) : (
            <StancePill stance={result.result.stance} />
          )
        }
        accent
      >
        <PurchaseResearch
          purchase={result}
          rebalance={rebalance}
          proof={proof}
        />
      </Panel>
      <div className="receipt-stack">
        <Panel
          title="Payment receipt"
          detail={<StatusPill tone="pos">Settled</StatusPill>}
        >
          <dl className="rail-facts">
            <div>
              <dt>Transaction</dt>
              <dd>
                <HashLink
                  value={result.proofOfPayment.txHash}
                  chain={result.proofOfPayment.chainId}
                />
              </dd>
            </div>
            <div>
              <dt>Buyer</dt>
              <dd>
                <HashLink
                  value={result.proofOfPayment.fromAddress}
                  chain={result.proofOfPayment.chainId}
                  type="address"
                />
              </dd>
            </div>
            <div>
              <dt>Receiver</dt>
              <dd>
                <HashLink
                  value={result.proofOfPayment.toAddress}
                  chain={result.proofOfPayment.chainId}
                  type="address"
                />
              </dd>
            </div>
          </dl>
        </Panel>
        <Panel title="Paid feedback" detail={<StatusPill>ERC-8004</StatusPill>}>
          <div className="panel-body authorize">
            <p>
              Publish a rating with the verified payment receipt on Base
              Sepolia.
            </p>
            {feedback.txHash ? (
              <>
                <StatusPill
                  tone={feedback.busy || feedback.error ? 'warn' : 'pos'}
                >
                  {feedback.busy
                    ? 'Awaiting confirmation'
                    : feedback.error
                      ? 'Submitted · check explorer'
                      : 'Feedback recorded'}
                </StatusPill>
                <HashLink value={feedback.txHash} chain={84532} />
              </>
            ) : (
              <>
                <label className="select-label">
                  Rating
                  <select
                    value={rating}
                    onChange={(event) => setRating(event.target.value)}
                  >
                    <option value="100">5 / 5</option>
                    <option value="80">4 / 5</option>
                    <option value="60">3 / 5</option>
                    <option value="40">2 / 5</option>
                    <option value="20">1 / 5</option>
                  </select>
                </label>
                <Button
                  disabled={!canRate || feedback.busy}
                  onClick={() => onFeedback(Number(rating))}
                >
                  {feedback.busy ? 'Submitting…' : 'Rate brief on ERC-8004'}
                </Button>
                {!canRate && (
                  <p className="muted">Agent registration unavailable.</p>
                )}
              </>
            )}
            {feedback.error && (
              <p className="signal-neg" role="status">
                {feedback.error}
              </p>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Pipeline({
  checkout,
  chain,
  evidence: { sweep, commitHash, rebalance, callback },
}: {
  checkout: CheckoutState;
  chain: Rail;
  evidence: ReturnType<typeof pipelineEvidence>;
}) {
  const confirmed = checkout.status === 'paid' ? checkout.purchase : undefined;
  const receipt = confirmed?.proofOfPayment;
  const brief =
    confirmed && 'action' in confirmed.result ? confirmed.result : undefined;
  return (
    <ol className="pipeline">
      <SettlementStep checkout={checkout} chain={chain} />
      <SweepStep sweep={sweep} chain={chain} settled={!!receipt} />
      <li>
        <div>
          <strong>Weights commitment</strong>
          {commitHash ? (
            <StatusPill tone="pos">Committed</StatusPill>
          ) : brief && brief.action !== 'UPDATE_WEIGHTS' ? (
            <ActionPill action={brief.action} />
          ) : (
            <StatusPill tone={brief ? 'warn' : 'neutral'}>
              {brief
                ? 'Pending'
                : receipt
                  ? 'Signal only'
                  : 'Awaiting research'}
            </StatusPill>
          )}
        </div>
        {commitHash && <HashLink value={commitHash} chain={84532} />}
      </li>
      <li>
        <div>
          <strong>Treasury rebalance</strong>
          <StatusPill tone={rebalance ? 'pos' : receipt ? 'warn' : 'neutral'}>
            {rebalance ? 'Epoch executed' : 'No execution observed'}
          </StatusPill>
        </div>
        {callback && (
          <span className="pipeline-link">
            Lasna callback <TxLink tx={callback} />
          </span>
        )}
        {rebalance && (
          <span className="pipeline-link">
            Base execution for epoch{' '}
            <span className="mono">{rebalance.epoch}</span>{' '}
            <TxLink tx={rebalance} />
            {Number(rebalance.swapsCount) > 0 && <> · Holdings updated</>}
          </span>
        )}
      </li>
    </ol>
  );
}

function SweepStep({
  sweep,
  chain,
  settled,
}: {
  sweep: Tx | undefined;
  chain: Rail;
  settled: boolean;
}) {
  const sweepLabel = sweep
    ? 'Observed'
    : chain === 'base-sepolia'
      ? 'Direct rail'
      : settled
        ? 'Pending sweep'
        : 'Awaiting settlement';
  const sweepTone = sweep
    ? 'rail-cyan'
    : settled && chain === 'unichain-sepolia'
      ? 'warn'
      : 'neutral';
  return (
    <li>
      <div>
        <strong>Tidepool sweep</strong>
        <StatusPill tone={sweepTone}>{sweepLabel}</StatusPill>
      </div>
      {sweep && <TxLink tx={sweep} />}
    </li>
  );
}

function SettlementStep({
  checkout,
  chain,
}: {
  checkout: CheckoutState;
  chain: Rail;
}) {
  const receipt =
    checkout.status === 'paid' ? checkout.purchase.proofOfPayment : undefined;
  const pending = checkout.status === 'pending';
  const [settledTone, settlementLabel] = receipt
    ? (['pos', 'Settled'] as const)
    : pending
      ? (['warn', 'Pending'] as const)
      : (['neutral', 'Awaiting receipt'] as const);
  return (
    <li>
      <div>
        <strong>x402 settlement</strong>
        <StatusPill tone={settledTone}>{settlementLabel}</StatusPill>
      </div>
      {receipt ? (
        <HashLink value={receipt.txHash} chain={receipt.chainId} />
      ) : (
        checkout.status === 'pending' &&
        checkout.txHash && (
          <HashLink
            value={checkout.txHash}
            chain={chain === 'base-sepolia' ? 84532 : 1301}
          />
        )
      )}
    </li>
  );
}

function pipelineEvidence(purchase: Purchase | undefined, proof: Proof | null) {
  const receipt = purchase?.proofOfPayment;
  const brief =
    purchase && 'action' in purchase.result ? purchase.result : undefined;
  const recorded =
    receipt &&
    brief &&
    proof?.executions?.find(
      (execution) =>
        execution.paymentTx.toLowerCase() === receipt.txHash.toLowerCase() &&
        execution.thesisHash?.toLowerCase() === brief.thesisHash.toLowerCase(),
    );
  const history = proof?.transactionHistory ?? [];
  const related = (kind: string, source?: string) =>
    source
      ? history.find(
          (tx) =>
            tx.kind === kind &&
            tx.sourceTxHash?.toLowerCase() === source.toLowerCase(),
        )
      : undefined;
  const sweep =
    receipt?.chainId === 1301
      ? related('tidepoolSweep', receipt.txHash)
      : undefined;
  const commitHash = recorded?.commitment?.hash ?? brief?.commitment?.txHash;
  const commit = commitHash
    ? history.find(
        (tx) =>
          tx.kind === 'weightsCommitted' &&
          tx.epoch &&
          tx.hash.toLowerCase() === commitHash.toLowerCase(),
      )
    : undefined;
  const rebalance =
    commit?.epoch && commit.block
      ? history.find(
          (tx) =>
            tx.kind === 'rebalance' &&
            tx.network === commit.network &&
            tx.epoch === commit.epoch &&
            tx.block &&
            (BigInt(tx.block) > BigInt(commit.block ?? 0) ||
              (tx.block === commit.block &&
                (tx.logIndex ?? -1) > (commit.logIndex ?? Infinity))),
        )
      : undefined;
  const callback =
    related('reactiveCallback', commitHash ?? undefined) ??
    related(
      'reactiveCallback',
      sweep?.hash ?? (receipt?.chainId === 84532 ? receipt.txHash : undefined),
    );
  return {
    sweep: recorded?.payout?.receipt ?? sweep,
    commitHash,
    rebalance: recorded?.rebalance ?? rebalance,
    callback: recorded?.callback ?? callback,
  };
}

function PurchaseResearch({
  purchase,
  rebalance,
  proof,
}: {
  purchase: Purchase;
  rebalance: Tx | undefined;
  proof: Proof | null;
}) {
  const { result } = purchase;
  const brief = 'action' in result ? result : undefined;
  return (
    <>
      <div className="panel-foot">
        <ObservedAt at={result.observedAt} />
        <span className="mono">
          Base Mainnet block {result.mainnetBlockNumber}
        </span>
      </div>
      {result.blockers.length > 0 && (
        <p className="panel-body signal-warn">
          Strategy gates · {result.blockers.join(' · ')}
        </p>
      )}
      {brief && (
        <>
          <div className="panel-body">
            <strong>Treasury decision</strong>
            {brief.action === 'HOLD' ? (
              <p>
                Hermit chose to keep its existing allocations. See the
                position-by-position rationale below.
              </p>
            ) : brief.action === 'PAUSE_OFF_HOURS' ? (
              <p>Hermit deferred weight changes until regular market hours.</p>
            ) : rebalance ? (
              <p>
                Rebalance recorded
                {rebalance.block && (
                  <>
                    {' '}
                    at Base Sepolia block{' '}
                    <span className="mono">{rebalance.block}</span>
                  </>
                )}
                {' · '}
                <TxLink tx={rebalance} />
              </p>
            ) : (
              <p>
                Hermit proposed new weights. The rebalance receipt is pending or
                unavailable.
              </p>
            )}
          </div>
          {brief.action === 'UPDATE_WEIGHTS' && rebalance && (
            <TreasuryFills rebalance={rebalance} proof={proof} />
          )}
          <ul className="allocations">
            {brief.allocations.map((item) => (
              <li key={item.ticker}>
                <div>
                  <strong>{item.ticker}</strong>
                  <StancePill stance={item.stance} />
                  {brief.action === 'UPDATE_WEIGHTS' && (
                    <span className="mono">{weight(item.weightBps)}</span>
                  )}
                </div>
                <p>{item.rationale}</p>
                <div className="sources">
                  {item.evidenceIds.flatMap((id) => {
                    const cite = brief.citations[id];
                    return cite ? [<SourceLink key={id} cite={cite} />] : [];
                  })}
                </div>
              </li>
            ))}
          </ul>
          <div className="panel-foot">
            <span>Invalidation · {brief.invalidation}</span>
            <HashLink value={brief.thesisHash} />
          </div>
          <TraceList trace={brief.toolTrace} />
        </>
      )}
      <CitationTable
        citations={
          'action' in result
            ? Object.values(result.citations)
            : result.citations
        }
      />
    </>
  );
}

function TreasuryFills({
  rebalance,
  proof,
}: {
  rebalance: Tx;
  proof: Proof | null;
}) {
  const rows = (proof?.transactionHistory ?? []).flatMap((entry) => {
    const trade = entry.trade;
    if (
      entry.kind !== 'trade' ||
      !trade ||
      entry.network !== rebalance.network ||
      entry.hash.toLowerCase() !== rebalance.hash.toLowerCase()
    )
      return [];

    const position = proof?.treasury?.positions.find(
      ({ address }) => address.toLowerCase() === trade.asset.toLowerCase(),
    );
    return [
      {
        key: `${entry.hash}-${entry.logIndex}`,
        cells: [
          position?.ticker ?? (
            <HashLink
              key="asset"
              value={trade.asset}
              chain={84532}
              type="address"
            />
          ),
          trade.side === 'buy' ? 'Bought' : 'Sold',
          formatUnits(BigInt(trade.rawTokens), 18),
          formatUnits(BigInt(trade.rawUsdc), 6),
        ],
      },
    ];
  });
  return (
    <DataTable
      label="Indexed fills for this rebalance"
      columns={[
        { label: 'Asset' },
        { label: 'Side' },
        { label: 'Tokens', numeric: true },
        { label: 'USDC', numeric: true },
      ]}
      rows={rows}
      empty="Trade fills are unavailable for this rebalance."
    />
  );
}
