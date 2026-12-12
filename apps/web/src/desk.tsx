import { useState } from 'react';
import {
  ActionPill,
  auditJson,
  HashLink,
  ObservedAt,
  ResearchHistory,
  SourceValue,
  StancePill,
  ToolSummaryTable,
  TxLink,
  weight,
} from './evidence.js';
import { lastExecutedCommitment } from './executed-commitment.js';
import { bps, dollars, percent, safeUrl, shortHex, time } from './format.js';
import { useTreasuryOutcome } from './live.js';
import type { Proof, TreasuryOutcome } from './model.js';
import { TreasuryResult } from './treasury-evidence.js';
import { Button, DataTable, KpiCell, Panel, StatusPill } from './ui/index.js';

const reasons: Readonly<Record<number, string>> = {
  1: 'Ready · cash threshold',
  2: 'Ready · allocation drift',
  10: 'Treasury paused',
  11: 'No active target',
  13: 'Cooldown',
  14: 'Market closed',
  15: 'Below threshold',
};

export function Desk({
  proof,
  fixtureOutcome,
}: {
  proof: Proof;
  fixtureOutcome?: TreasuryOutcome;
}) {
  const treasury = proof.treasury;
  const status = treasury?.canRebalance;
  const latest = proof.strip[0];
  const latestCall = proof.calls[0];
  const sweep = proof.transactionHistory.find(
    ({ kind }) => kind === 'tidepoolSweep',
  );
  return (
    <>
      <div className="page-title">
        <div>
          <div className="section-label">Hermit / Market structure</div>
          <h2>Research Desk</h2>
          <p>Tokenized equity dislocations and public treasury proof.</p>
        </div>
        {latest && (
          <div className="snapshot">
            <span>Market snapshot</span>
            <ObservedAt at={latest.observedAt} />
          </div>
        )}
      </div>
      {latest?.isMarketOpen === false && (
        <div className="notice notice-warn">
          <strong>Stale-NAV / Off-Hours</strong>
          <span>
            NYSE closed. Coinbase NAV is held at its last observation.{' '}
            {proof.strategy.allowOffHoursRebalance
              ? 'This strategy allows off-hours rebalancing.'
              : 'StrategySpec pauses off-hours rebalancing (PAUSE_OFF_HOURS).'}
          </span>
        </div>
      )}
      <Panel className="kpi-panel">
        <dl className="kpi-strip">
          <KpiCell
            label="Treasury NAV"
            value={
              treasury &&
              dollars(treasury.markedNavUsdc ?? treasury.onchainNavUsdc)
            }
            detail={
              treasury?.markedNavUsdc != null
                ? 'Aerodrome marked · Base Sepolia'
                : treasury
                  ? 'On-chain venue valuation · Base Sepolia'
                  : 'Base Sepolia valuation'
            }
          />
          {treasury &&
            (treasury.realizedPnlUsdc != null ||
              treasury.markedPnlUsdc != null) && (
              <KpiCell
                label={
                  treasury.realizedPnlUsdc == null
                    ? 'Marked P&L'
                    : treasury.markedPnlUsdc == null
                      ? 'Realized P&L'
                      : 'Realized / marked P&L'
                }
                value={[treasury.realizedPnlUsdc, treasury.markedPnlUsdc]
                  .filter((value) => value != null)
                  .map(dollars)
                  .join(' / ')}
                detail={null}
              />
            )}
          <KpiCell
            label="Active epoch"
            value={status ? `#${status.epoch}` : null}
            detail={status && reasons[status.reason]}
          />
          <KpiCell
            label="Paid requests / sweep volume"
            value={
              proof.activity ? (
                <>
                  {proof.activity.paidRequests} <span className="muted">/</span>{' '}
                  {dollars(proof.activity.observedSweepUsdc)}
                </>
              ) : null
            }
            detail="Confirmed x402 / observed Tidepool inflow"
          />
        </dl>
      </Panel>
      <div className="desk-grid">
        <div className="desk-evidence">
          <Panel
            title="B20 dislocations"
            detail={<StatusPill tone="rail-blue">Base Mainnet</StatusPill>}
          >
            <DataTable
              label="B20 dislocations"
              columns={[
                { label: 'Ticker' },
                { label: 'Coinbase NAV', numeric: true },
                { label: 'Aero spot', numeric: true },
                { label: 'Spread', numeric: true },
                { label: 'NAV / mult.' },
                { label: 'Stance' },
              ]}
              rows={proof.strip.map((item) => ({
                key: item.ticker,
                cells: [
                  <strong key="ticker">{item.ticker}</strong>,
                  item.nav && (
                    <SourceValue key="nav" cite={item.nav} format={dollars} />
                  ),
                  item.spot && (
                    <SourceValue key="spot" cite={item.spot} format={dollars} />
                  ),
                  <span
                    key="spread"
                    className={
                      Number(item.spread?.value) < 0 ? 'signal-pos' : undefined
                    }
                  >
                    {item.spread && (
                      <SourceValue cite={item.spread} format={bps} />
                    )}
                  </span>,
                  <span key="staleness" className="stack">
                    <span
                      className={item.isStaleNav ? 'signal-warn' : undefined}
                    >
                      {item.nav ? (item.isStaleNav ? 'Stale' : 'Fresh') : null}
                    </span>
                    <span className="mono small">
                      {item.multiplier && (
                        <SourceValue
                          cite={item.multiplier}
                          format={(value) => `${value}×`}
                        />
                      )}
                    </span>
                  </span>,
                  item.stance && (
                    <StancePill key="stance" stance={item.stance} />
                  ),
                ],
              }))}
              empty="No market observations recorded."
            />
            <div className="panel-foot">
              <span>Prices link to their source. Spread is spot vs. NAV.</span>
              {latest && (
                <span className="mono">Block {latest.mainnetBlockNumber}</span>
              )}
            </div>
          </Panel>
          <RecentTransactions proof={proof} />
        </div>
        <div className="desk-evidence">
          <Panel
            title="Treasury allocations"
            detail={<StatusPill tone="rail-blue">Base Sepolia</StatusPill>}
          >
            <DataTable
              label="Target and live holdings"
              columns={[
                { label: 'Asset' },
                { label: 'Target', numeric: true },
                { label: 'Live', numeric: true },
                { label: 'Value', numeric: true },
              ]}
              rows={
                treasury
                  ? [
                      ...treasury.positions.map((position) => ({
                        key: position.address,
                        cells: [
                          <a
                            key="asset"
                            href={`https://sepolia.basescan.org/address/${position.address}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {position.ticker ?? 'Token'} ↗
                          </a>,
                          weight(position.targetWeightBps),
                          liveWeight(
                            position.valueUsdc,
                            treasury.onchainNavUsdc,
                          ),
                          dollars(position.valueUsdc),
                        ],
                      })),
                      {
                        key: 'cash',
                        cells: [
                          'USDC',
                          cashTarget(treasury.positions),
                          liveWeight(
                            treasury.usdcBalance,
                            treasury.onchainNavUsdc,
                          ),
                          dollars(treasury.usdcBalance),
                        ],
                      },
                    ]
                  : []
              }
              empty="No holdings observed."
            />
            <div className="panel-foot">
              <span>
                {status && reasons[status.reason] && (
                  <StatusPill tone={status.ready ? 'pos' : 'warn'}>
                    {reasons[status.reason]}
                  </StatusPill>
                )}
              </span>
              {status && status.reason !== 12 && (
                <span className="mono">
                  Deployable {status.deployableUsdc} testnet USDC
                </span>
              )}
              {treasury?.reserve && (
                <span className="mono">
                  Reserve {weight(treasury.reserve.minCashReserveBps)} · floor{' '}
                  {treasury.reserve.operatingFloorUsdc} USDC
                </span>
              )}
              {treasury && (
                <HashLink
                  value={treasury.address}
                  chain={84532}
                  type="address"
                />
              )}
            </div>
          </Panel>
          <Panel
            title="Latest investigation"
            detail={
              latestCall && <ActionPill action={latestCall.decision.action} />
            }
          >
            <ToolSummaryTable rows={proof.toolSummary} />
            {latestCall && (
              <div className="panel-foot">
                <span>
                  Thesis <HashLink value={latestCall.thesisHash} />
                </span>
                <ObservedAt at={latestCall.observedAt} />
              </div>
            )}
          </Panel>
          <Panel
            title="Settlement rail"
            detail={<StatusPill tone="rail-cyan">Tidepool</StatusPill>}
          >
            <dl className="rail-facts">
              <div>
                <dt>Unichain Sepolia → Base Sepolia</dt>
                <dd>
                  {sweep ? (
                    <TxLink tx={sweep} />
                  ) : (
                    <StatusPill tone="warn">No sweep observed</StatusPill>
                  )}
                </dd>
              </div>
              <div>
                <dt>Latest Base rebalance</dt>
                <dd>{latestTransaction(proof, 'rebalance')}</dd>
              </div>
              <div>
                <dt>Latest Reactive Lasna callback</dt>
                <dd>{latestTransaction(proof, 'reactiveCallback')}</dd>
              </div>
            </dl>
          </Panel>
        </div>
      </div>
      <Audit proof={proof} fixtureOutcome={fixtureOutcome} />
    </>
  );
}

const eventLabels: Readonly<Record<string, string>> = {
  payment: 'x402 settled',
  tidepoolSweep: 'Tidepool inflow',
  weightsCommitted: 'Weights committed',
  reactiveCallback: 'Reactive callback',
  rebalance: 'Rebalance executed',
};

const networks: Readonly<Record<string, string>> = {
  'eip155:84532': 'Base Sepolia',
  'eip155:1301': 'Unichain Sepolia',
  'eip155:5318007': 'Reactive Lasna',
};

function RecentTransactions({ proof }: { proof: Proof }) {
  const rows = proof.transactionHistory
    .filter((tx) => eventLabels[tx.kind])
    .filter(
      (tx, index, all) =>
        all.findIndex(
          (entry) =>
            entry.network === tx.network &&
            entry.hash === tx.hash &&
            entry.kind === tx.kind,
        ) === index,
    )
    .slice(0, 5)
    .map((tx) => ({
      key: `${tx.network}-${tx.kind}-${tx.hash}`,
      cells: [
        eventLabels[tx.kind],
        networks[tx.network] ?? tx.network,
        <TxLink key="receipt" tx={tx} />,
      ],
    }));
  return (
    <Panel
      title="Recent transactions"
      detail={<StatusPill>Indexed evidence</StatusPill>}
    >
      <DataTable
        label="Recent on-chain evidence"
        columns={[
          { label: 'Event' },
          { label: 'Network' },
          { label: 'Transaction' },
        ]}
        rows={rows}
        empty="No settlement or execution events recorded."
      />
    </Panel>
  );
}

function liveWeight(value: string, total: string) {
  return Number(total) > 0 ? percent(Number(value) / Number(total)) : null;
}

function cashTarget(positions: NonNullable<Proof['treasury']>['positions']) {
  return positions.length &&
    positions.every((position) => position.targetWeightBps !== undefined)
    ? weight(
        10_000 -
          positions.reduce(
            (sum, position) => sum + (position.targetWeightBps ?? 0),
            0,
          ),
      )
    : null;
}

function latestTransaction(proof: Proof, kind: string) {
  const tx = proof.transactionHistory.find((entry) => entry.kind === kind);
  return tx ? <TxLink tx={tx} /> : 'No event observed';
}

const tabs = [
  'Graded Track Record',
  'Tool Attribution Scoreboard',
  'StrategySpec & Fork Guide',
] as const;

function Audit({
  proof,
  fixtureOutcome,
}: {
  proof: Proof;
  fixtureOutcome?: TreasuryOutcome | undefined;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs[0]);
  return (
    <Panel title="Audit & blueprint" className="audit-panel" accent>
      <nav className="audit-tabs" aria-label="Audit views">
        {tabs.map((name) => (
          <Button
            key={name}
            variant="ghost"
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name}
          </Button>
        ))}
      </nav>
      {tab === tabs[0] && (
        <>
          <ResearchHistory entries={proof.researchHistory ?? []} />
          <TrackRecord proof={proof} fixtureOutcome={fixtureOutcome} />
        </>
      )}
      {tab === tabs[1] && (
        <DataTable
          label="Tool attribution scoreboard"
          columns={[
            { label: 'Tool' },
            { label: 'Directional hits', numeric: true },
            { label: 'Attributions', numeric: true },
            { label: 'Hit rate', numeric: true },
          ]}
          rows={proof.toolScoreboard.map(({ tool, hits, calls, hitRate }) => ({
            key: tool,
            cells: [tool, hits, calls, percent(hitRate)],
          }))}
          empty="No directional tool outcomes have been graded."
        />
      )}
      {tab === tabs[2] && (
        <div className="blueprint">
          <details open>
            <summary>Inspect StrategySpec</summary>
            <pre>{auditJson(proof.strategy)}</pre>
          </details>
          <details>
            <summary>Fork guide</summary>
            <ol>
              <li>
                Copy the StrategySpec and choose your own basket and collectors.
              </li>
              <li>
                Swap the execution adapter or trigger without changing the
                treasury interface.
              </li>
              <li>
                Use Base direct settlement or wire your own Tidepool profile.
              </li>
            </ol>
            <a
              href="https://github.com/nicky-ru/hermit/blob/main/docs/FORK_GUIDE.md"
              target="_blank"
              rel="noreferrer"
            >
              Read the full fork guide ↗
            </a>
          </details>
        </div>
      )}
    </Panel>
  );
}

function TrackRecord({
  proof,
  fixtureOutcome,
}: {
  proof: Proof;
  fixtureOutcome?: TreasuryOutcome | undefined;
}) {
  const committed = proof.calls.filter((call) => call.commitTx);
  const grades = proof.grades;
  const [selected, setSelected] = useState('');
  const executed = lastExecutedCommitment(proof);
  const thesis =
    committed.find(({ thesisHash }) => thesisHash === selected)?.thesisHash ??
    executed?.thesisHash ??
    committed[0]?.thesisHash;
  const liveOutcome = useTreasuryOutcome(fixtureOutcome ? undefined : thesis);
  const outcome = fixtureOutcome ?? liveOutcome;
  return (
    <>
      <p className="panel-foot">
        Call grades use Base Mainnet price marks. Treasury P&amp;L above uses
        indexed trades and accounting history.
      </p>
      <DataTable
        label="Committed call history"
        columns={[
          { label: 'Observed' },
          { label: 'Thesis' },
          { label: 'Commitment' },
          { label: 'Graded horizons' },
        ]}
        rows={committed.map((call) => ({
          key: call.id,
          cells: [
            <ObservedAt key="observation" at={call.observedAt} />,
            <HashLink key="thesis" value={call.thesisHash} />,
            call.commitTx && (
              <HashLink key="commit" value={call.commitTx} chain={84532} />
            ),
            <span key="horizons" className="mono">
              {[1, 4, 24]
                .map(
                  (horizon) =>
                    `${horizon}h ${grades.some((grade) => grade.callId === call.id && grade.horizonHours === horizon) ? '✓' : ''}`,
                )
                .join(' · ')}
            </span>,
          ],
        }))}
        empty="No committed calls recorded."
      />
      {thesis && (
        <>
          <div className="panel-foot">
            <label>
              Treasury performance{' '}
              <select
                value={thesis}
                onChange={(event) => setSelected(event.target.value)}
              >
                {executed &&
                  !committed.some(
                    (call) => call.thesisHash === executed.thesisHash,
                  ) && (
                    <option value={executed.thesisHash}>
                      {shortHex(executed.thesisHash)}
                    </option>
                  )}
                {committed.map(({ id, thesisHash, observedAt }) => (
                  <option key={id} value={thesisHash}>
                    {time(observedAt)} · {shortHex(thesisHash)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <TreasuryResult publicDesk outcome={outcome} thesisHash={thesis} />
        </>
      )}
      <DataTable
        label="Proposed-allocation grades"
        columns={[
          { label: 'Ticker' },
          { label: 'Horizon', numeric: true },
          { label: 'Return', numeric: true },
          { label: 'Weighted', numeric: true },
          { label: 'Convergence', numeric: true },
          { label: 'Mark' },
        ]}
        rows={grades.map((grade, index) => ({
          key: `${grade.ticker}-${grade.horizonHours}-${grade.markedAt}-${index}`,
          cells: [
            grade.ticker,
            `${grade.horizonHours}h`,
            bps(grade.returnBps),
            grade.weightedReturnBps === undefined
              ? null
              : bps(grade.weightedReturnBps),
            bps(grade.convergenceBps),
            <a
              key="mark"
              href={safeUrl(grade.sourceUrl)}
              target="_blank"
              rel="noreferrer"
            >
              <ObservedAt at={grade.markedAt} /> ↗
            </a>,
          ],
        }))}
        empty="No 1h, 4h, or 24h outcomes have matured."
      />
    </>
  );
}

export function DeskLoading() {
  return (
    <section aria-busy="true" aria-label="Loading research proof">
      <div className="page-title">
        <div>
          <div className="section-label">Hermit / Market structure</div>
          <h2>Research Desk</h2>
        </div>
      </div>
      <Panel>
        <div className="kpi-strip">
          {[
            'Treasury NAV',
            'Realized / marked PnL',
            'Active epoch',
            'Paid requests / sweep volume',
          ].map((label) => (
            <div className="kpi" key={label}>
              <span>{label}</span>
              <div className="skeleton" />
            </div>
          ))}
        </div>
      </Panel>
      <div className="desk-grid">
        {['B20 dislocations', 'Treasury allocations'].map((label) => (
          <Panel title={label} key={label}>
            <div className="skeleton-rows">
              {[0, 1, 2, 3].map((row) => (
                <div className="skeleton" key={row} />
              ))}
            </div>
          </Panel>
        ))}
      </div>
    </section>
  );
}
