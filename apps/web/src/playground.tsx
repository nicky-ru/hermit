import { useState } from 'react';
import {
  ActionPill,
  CitationTable,
  HashLink,
  ObservedAt,
  ResearchHistory,
  SourceLink,
  StancePill,
  ToolSummaryTable,
  TxLink,
  weight,
} from './evidence.js';
import { bps, dollars, safeUrl, time } from './format.js';
import type {
  Assessment,
  Brief,
  CheckoutState,
  FeedbackState,
  Hex,
  MarketContext,
  Order,
  Payee,
  Proof,
  Purchase,
  Rail,
  TreasuryOutcome,
  Tx,
} from './model.js';
import { TreasuryResult, TreasurySnapshot } from './treasury-evidence.js';
import { Button, Panel, StatusPill } from './ui/index.js';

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
  payee,
  onReloadPayee,
  outcome,
}: {
  proof: Proof | null;
  order: Order;
  checkout: CheckoutState;
  onOrder: (order: Order) => void;
  onBuy: () => void;
  onReset: () => void;
  feedback: FeedbackState;
  onFeedback: (value: number) => void;
  payee: Payee | null | undefined;
  onReloadPayee?: () => void;
  outcome?: TreasuryOutcome | null | undefined;
}) {
  const result = checkout.status === 'paid' ? checkout.purchase : undefined;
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
              <div>
                <dt>Payee</dt>
                <dd>
                  {payee ? (
                    <HashLink
                      value={payee.address}
                      chain={payee.chainId}
                      type="address"
                    />
                  ) : payee === null ? (
                    <Button onClick={onReloadPayee}>Retry payment terms</Button>
                  ) : (
                    'Loading payment terms…'
                  )}
                </dd>
              </div>
            </dl>
            {order.chain === 'unichain-sepolia' && (
              <p className="panel-foot">
                The Unichain payee receives testnet USDC. Tidepool routes
                proceeds to Hermit’s Base Sepolia treasury.
              </p>
            )}
            {checkout.status === 'paid' ? (
              <Button onClick={onReset}>Start a new purchase</Button>
            ) : (
              <Button
                variant="primary"
                disabled={
                  checkout.status === 'sending' ||
                  (!locked && !payee) ||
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
            proof={proof}
            outcome={outcome}
          />
        </Panel>
      </div>
      {result ? (
        <PurchaseResult
          purchase={result}
          outcome={outcome}
          prior={proof?.executions?.find(
            (entry) => entry.rebalance && entry.thesisHash,
          )}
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
  outcome,
  feedback,
  canRate,
  prior,
  onFeedback,
}: {
  purchase: Purchase;
  outcome?: TreasuryOutcome | null | undefined;
  feedback: FeedbackState;
  canRate: boolean;
  prior?: NonNullable<Proof['executions']>[number] | undefined;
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
        <PurchaseResearch purchase={result} outcome={outcome} prior={prior} />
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

function CommitmentStatus({
  hash,
  brief,
  hasReceipt,
  expired,
}: {
  hash: Hex | null | undefined;
  brief: Brief | undefined;
  hasReceipt: boolean;
  expired: boolean;
}) {
  if (hash) return <StatusPill tone="pos">Committed</StatusPill>;
  if (!brief)
    return (
      <StatusPill>
        {hasReceipt ? 'Signal only' : 'Awaiting research'}
      </StatusPill>
    );
  if (brief.action !== 'UPDATE_WEIGHTS')
    return <ActionPill action={brief.action} />;
  return (
    <StatusPill tone="warn">
      {expired || brief.commitment?.status === 'expired'
        ? 'Expired'
        : 'Awaiting commitment'}
    </StatusPill>
  );
}

function Pipeline({
  checkout,
  chain,
  proof,
  outcome,
}: {
  checkout: CheckoutState;
  chain: Rail;
  proof: Proof | null;
  outcome?: TreasuryOutcome | null | undefined;
}) {
  const confirmed = checkout.status === 'paid' ? checkout.purchase : undefined;
  const receipt = confirmed?.proofOfPayment;
  const brief =
    confirmed && 'action' in confirmed.result ? confirmed.result : undefined;
  const { sweep, callback, commitHash } = pipelineEvidence(
    confirmed,
    proof,
    outcome,
  );
  const fillTx = outcome?.fills[0]?.txHash ?? outcome?.rebalance?.txHash;
  const rebalanceLabel = outcome?.fills.length
    ? 'Verified fills'
    : outcome?.status === 'zero_swap_rebalance'
      ? 'Zero swaps'
      : outcome?.status === 'expired'
        ? 'Expired'
        : outcome?.status === 'indexing'
          ? 'Indexing'
          : brief?.action === 'UPDATE_WEIGHTS'
            ? 'Awaiting verified fills'
            : 'No execution observed';
  return (
    <ol className="pipeline">
      <SettlementStep checkout={checkout} chain={chain} />
      <SweepStep sweep={sweep} chain={chain} settled={!!receipt} />
      <li>
        <div>
          <strong>Weights commitment</strong>
          <CommitmentStatus
            hash={commitHash}
            brief={brief}
            hasReceipt={!!receipt}
            expired={outcome?.status === 'expired'}
          />
        </div>
        {commitHash && <HashLink value={commitHash} chain={84532} />}
      </li>
      <li>
        <div>
          <strong>Treasury rebalance</strong>
          <StatusPill
            tone={outcome?.fills.length ? 'pos' : receipt ? 'warn' : 'neutral'}
          >
            {rebalanceLabel}
          </StatusPill>
        </div>
        {callback && (
          <span className="pipeline-link">
            Lasna callback <TxLink tx={callback} />
          </span>
        )}
        {fillTx && (
          <span className="pipeline-link">
            Base execution <HashLink value={fillTx} chain={84532} />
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
        ? 'Awaiting sweep'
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

function pipelineEvidence(
  purchase: Purchase | undefined,
  proof: Proof | null,
  outcome: TreasuryOutcome | null | undefined,
) {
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
  const related = (kind: string, source?: string) =>
    source
      ? proof?.transactionHistory.find(
          (tx) =>
            tx.kind === kind &&
            tx.sourceTxHash?.toLowerCase() === source.toLowerCase(),
        )
      : undefined;
  const sweep =
    receipt?.chainId === 1301
      ? (recorded?.payout?.receipt ?? related('tidepoolSweep', receipt.txHash))
      : undefined;
  const commitHash =
    outcome?.commitment?.txHash ??
    recorded?.commitment?.hash ??
    brief?.commitment?.txHash;
  return {
    sweep,
    commitHash,
    callback:
      recorded?.callback ??
      related('reactiveCallback', commitHash ?? undefined) ??
      related(
        'reactiveCallback',
        sweep?.hash ??
          (receipt?.chainId === 84532 ? receipt.txHash : undefined),
      ),
  };
}

function Observation({ assessment }: { assessment: Assessment }) {
  const { navObservedAt, spotObservedAt, spotMinusNavMs, spotBlockNumber } =
    assessment;
  const difference =
    spotMinusNavMs === null ? null : Math.abs(spotMinusNavMs) / 60_000;
  const older = (spotMinusNavMs ?? 0) > 0 ? 'NAV' : 'Spot';
  return (
    <>
      {assessment.comparison === 'point_in_time' && (
        <p>Point-in-time comparison</p>
      )}
      {assessment.comparison === 'persistent' &&
        assessment.persistentSince &&
        spotObservedAt && (
          <p>
            Persistent across samples from{' '}
            <span className="mono">
              {time(assessment.persistentSince)} to {time(spotObservedAt)}
            </span>
          </p>
        )}
      <p className="mono">
        {navObservedAt && (
          <span>
            Coinbase NAV {time(navObservedAt)}
            {assessment.navBlockNumber &&
              ` · Block ${assessment.navBlockNumber}`}{' '}
            ·{' '}
          </span>
        )}
        {spotObservedAt && (
          <span>
            Aerodrome spot {time(spotObservedAt)}
            {spotBlockNumber && ` · Base block ${spotBlockNumber}`}
          </span>
        )}
      </p>
      {difference !== null && (
        <p className={difference >= 20 ? 'mono signal-warn' : 'mono'}>
          {difference > 0
            ? `${older} ${Number(difference.toFixed(1))} min older`
            : 'Observation times match'}
        </p>
      )}
    </>
  );
}

function SupplementalEvidence({ rows }: { rows: readonly MarketContext[] }) {
  return (
    <ul className="allocations">
      {rows.map(({ ticker, equity, earnings, filings }) => (
        <li key={ticker}>
          <strong>{ticker}</strong>
          {equity.data &&
          equity.midpointUsd !== undefined &&
          equity.tokenEquivalentUsd !== undefined ? (
            <p className="mono">
              <a href={safeUrl(equity.data.sourceUrl)}>
                Underlying midpoint {dollars(equity.midpointUsd)} ↗
              </a>
              {' · '}
              <a href={safeUrl(equity.multiplierSourceUrl ?? '')}>
                Multiplier-adjusted {dollars(equity.tokenEquivalentUsd)} ↗
              </a>
              {' · '}
              {time(equity.data.observedAt)} ·{' '}
              {equity.session === 'regular'
                ? 'Regular session'
                : 'Outside regular session'}
              {!equity.fresh && ' · Stale'}
            </p>
          ) : equity.status !== 'not_configured' ? (
            <p>Underlying equity quote unavailable</p>
          ) : null}
          {earnings.data?.map(({ date, status, sourceUrl }) => (
            <p key={date}>
              Earnings ·{' '}
              <a className="mono" href={safeUrl(sourceUrl)}>
                {date} · {status} ↗
              </a>
            </p>
          ))}
          {earnings.status === 'unavailable' && (
            <p>Earnings source unavailable</p>
          )}
          {filings.data?.map(({ form, observedAt, sourceUrl }) => (
            <p key={sourceUrl}>
              Issuer filing ·{' '}
              <a href={safeUrl(sourceUrl)}>
                {form} · <span className="mono">{time(observedAt)}</span> ↗
              </a>
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

function BriefCoverage({
  coverage,
  outcome,
}: {
  coverage: NonNullable<Brief['coverage']>;
  outcome: TreasuryOutcome | null | undefined;
}) {
  return (
    <div className="panel-foot">
      <span>
        {coverage.news === 'not_configured'
          ? 'Coverage · Coinbase NAV and Aerodrome spot. News source not configured'
          : coverage.news === 'unavailable'
            ? 'News source unavailable'
            : 'News source configured'}
      </span>
      <span>
        {coverage.independentGradedSamples
          ? `${coverage.independentGradedSamples} independent graded observations`
          : coverage.gradedSamples === null
            ? 'Graded history unavailable'
            : coverage.gradedSamples === 0
              ? outcome?.sampleCount
                ? 'No prior research grades'
                : 'No graded history yet'
              : `${coverage.gradedSamples} graded samples`}
      </span>
    </div>
  );
}

function PurchaseResearch({
  purchase,
  outcome,
  prior,
}: {
  prior?: NonNullable<Proof['executions']>[number] | undefined;
  purchase: Purchase;
  outcome?: TreasuryOutcome | null | undefined;
}) {
  const { result } = purchase;
  const brief = 'action' in result ? result : undefined;
  const proposed = brief?.action === 'UPDATE_WEIGHTS';
  const priorFill = proposed ? undefined : prior;
  const rows = brief?.assessments ?? (proposed ? brief?.allocations : []);
  return (
    <>
      <div className="panel-foot">
        <ObservedAt at={result.observedAt} />
        {result.validUntil && (
          <span className="mono">
            Evidence valid until {time(result.validUntil)}
          </span>
        )}
      </div>
      {result.offHours && (
        <div className="panel-body">
          <p>{result.offHours.message}</p>
          {result.offHours.markets.map(
            ({
              ticker,
              reference,
              spot,
              gapBps,
              stance,
              poolReserveUsdc,
              slippage,
            }) => (
              <div key={ticker}>
                <strong>{ticker}</strong>
                {reference && (
                  <p>
                    Using {reference.day}’s Coinbase NAV as the close reference
                    at{' '}
                    <a className="mono" href={safeUrl(reference.sourceUrl)}>
                      {dollars(reference.price)}
                    </a>{' '}
                    per token, observed at{' '}
                    <ObservedAt at={reference.observedAt} />.
                  </p>
                )}
                {spot && (
                  <p>
                    Aerodrome spot{' '}
                    <a className="mono" href={safeUrl(spot.sourceUrl)}>
                      {dollars(spot.price)}
                    </a>{' '}
                    {gapBps !== undefined && (
                      <span className="mono">
                        ({bps(gapBps)} vs. reference)
                      </span>
                    )}
                  </p>
                )}
                {spot && poolReserveUsdc !== undefined && (
                  <p>
                    Pool reserve{' '}
                    <a className="mono" href={safeUrl(spot.sourceUrl)}>
                      {dollars(poolReserveUsdc)}
                    </a>
                  </p>
                )}
                {spot &&
                  slippage?.map((quote) => (
                    <p key={quote.buyUsdc}>
                      <a className="mono" href={safeUrl(spot.sourceUrl)}>
                        {quote.buyUsdc} USDC buy · {bps(quote.bps)} slippage
                      </a>
                    </p>
                  ))}
                {stance && (
                  <p>
                    {stance === 'wait'
                      ? 'Wait. The token is trading at a premium above the off-hours band.'
                      : 'Neutral.'}
                  </p>
                )}
              </div>
            ),
          )}
          <p>{result.offHours.treasuryMessage}</p>
        </div>
      )}
      {!result.offHours && result.blockers.length > 0 && (
        <p className="panel-body signal-warn">
          Strategy gates · {result.blockers.join(' · ')}
        </p>
      )}
      {!result.offHours && 'assessment' in result && result.assessment && (
        <div className="panel-body">
          <p>
            <StancePill stance={result.assessment.stance} />{' '}
            {result.assessment.rationale}
          </p>
          <Observation assessment={result.assessment} />
        </div>
      )}
      {brief && (
        <>
          <div className="panel-foot">
            <strong>
              {proposed
                ? 'Proposed target weights'
                : 'No allocation change submitted'}
            </strong>
            <HashLink value={brief.thesisHash} />
          </div>
          {!brief.offHours && brief.actionReason && (
            <p className="panel-body">{brief.actionReason.message}</p>
          )}
          {brief.rationale && <p className="panel-body">{brief.rationale}</p>}
          {brief.treasuryAtDecision && (
            <TreasurySnapshot snapshot={brief.treasuryAtDecision} />
          )}
          <TreasuryResult
            outcome={outcome}
            thesisHash={brief.thesisHash}
            settledWithoutUpdate={!proposed}
          />
          {priorFill?.thesisHash && priorFill.rebalance && (
            <p className="panel-foot">
              <a href={`/api/treasury/outcomes/${priorFill.thesisHash}`}>
                Prior treasury fills ↗
              </a>
              <TxLink tx={priorFill.rebalance} />
            </p>
          )}
          {brief.coverage && (
            <BriefCoverage coverage={brief.coverage} outcome={outcome} />
          )}
          {!brief.offHours && rows && rows.length > 0 && (
            <ul className="allocations">
              {rows.map((item) => {
                const target = proposed
                  ? brief.allocations.find(
                      ({ ticker }) => ticker === item.ticker,
                    )
                  : undefined;
                return (
                  <li key={item.ticker}>
                    <div>
                      <strong>{item.ticker}</strong>
                      <StancePill stance={item.stance} />
                      {target && (
                        <span className="mono">
                          {weight(target.weightBps)}
                          {item.stance === 'NEUTRAL' && ' · Existing target'}
                        </span>
                      )}
                    </div>
                    <p className="mono">{item.rationale}</p>
                    {'comparison' in item && <Observation assessment={item} />}
                    <div className="sources">
                      {item.evidenceIds.flatMap((id) => {
                        const cite = brief.citations[id];
                        return cite
                          ? [<SourceLink key={id} cite={cite} />]
                          : [];
                      })}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {brief.assessments && (
            <div className="panel-foot">
              <span>Invalidation · {brief.invalidation}</span>
            </div>
          )}
          {!!brief.researchHistory?.length && (
            <ResearchHistory entries={brief.researchHistory} />
          )}
          {!!brief.marketContext?.length && (
            <details className="panel-body">
              <summary>Underlying equity and issuer evidence</summary>
              <SupplementalEvidence rows={brief.marketContext} />
              {brief.issuerMechanics && (
                <p>
                  <a href={safeUrl(brief.issuerMechanics.sourceUrl)}>
                    {brief.issuerMechanics.policy} ↗
                  </a>
                  {brief.issuerMechanics.settlementTime === null &&
                    ' Settlement timing is unavailable.'}
                </p>
              )}
            </details>
          )}
          {!!brief.headlines?.length && (
            <ul className="allocations">
              {brief.headlines.map(
                ({ ticker, title, sourceUrl, observedAt }) => (
                  <li key={`${ticker}-${sourceUrl}`}>
                    <a href={safeUrl(sourceUrl)}>
                      {ticker} · {title} ↗
                    </a>{' '}
                    <ObservedAt at={observedAt} />
                  </li>
                ),
              )}
            </ul>
          )}
          <ToolSummaryTable rows={brief.toolSummary} />
        </>
      )}
      <CitationTable
        citations={
          'action' in result
            ? Object.entries(result.citations).map(([id, cite]) => ({
                ...cite,
                id,
              }))
            : result.citations
        }
      />
    </>
  );
}
