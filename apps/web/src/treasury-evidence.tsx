import { HashLink, ObservedAt, weight } from './evidence.js';
import { dollars, safeUrl, unavailable } from './format.js';
import type { TreasuryAtDecision, TreasuryOutcome } from './model.js';
import { DataTable, StatusPill } from './ui/index.js';

export const rebalanceReasons: Readonly<Record<number, string>> = {
  1: 'Cash available',
  2: 'Weight drift',
  10: 'Paused',
  11: 'No target',
  12: 'Target expired',
  13: 'Cooldown',
  14: 'Market closed',
  15: 'Below threshold',
};

export function TreasurySnapshot({
  snapshot,
}: {
  snapshot: TreasuryAtDecision;
}) {
  return (
    <>
      <div className="panel-foot">
        <strong>Treasury at decision</strong>
        <StatusPill
          tone={snapshot.status === 'available' ? 'rail-blue' : 'warn'}
        >
          {snapshot.status === 'unavailable'
            ? 'Snapshot unavailable'
            : snapshot.status === 'stale'
              ? 'Stale · Base Sepolia'
              : 'Base Sepolia'}
        </StatusPill>
        {snapshot.address && (
          <HashLink
            value={snapshot.address}
            chain={snapshot.chainId}
            type="address"
          />
        )}
      </div>
      {snapshot.status !== 'unavailable' && (
        <>
          <div className="panel-foot">
            <span>
              Testnet cash{' '}
              <span className="mono">{snapshot.cashUsdc} USDC</span>
            </span>
            <span>
              Deployable{' '}
              <span className="mono">
                {snapshot.canRebalance.deployableUsdc} USDC
              </span>
            </span>
            <span className="mono">Block {snapshot.blockNumber}</span>
            <ObservedAt at={snapshot.observedAt} />
          </div>
          <div className="panel-foot">
            <span>
              Cash reserve{' '}
              <span className="mono">
                {weight(snapshot.reserve.minCashReserveBps)} · floor{' '}
                {snapshot.reserve.operatingFloorUsdc} USDC
              </span>
            </span>
            <span>
              {rebalanceReasons[snapshot.canRebalance.reason] ??
                'Rebalance status unavailable'}
            </span>
            {snapshot.activeThesisHash && (
              <span>
                Active thesis <HashLink value={snapshot.activeThesisHash} />
              </span>
            )}
          </div>
          <DataTable
            label="Mirrored positions at decision"
            columns={[
              { label: 'Mirrored asset' },
              { label: 'Units', numeric: true },
              { label: 'Marked value', numeric: true },
            ]}
            rows={snapshot.positions.map(
              ({ asset, ticker, quantity, valuation }) => ({
                key: asset,
                cells: [
                  <a
                    key="ticker"
                    href={`https://sepolia.basescan.org/address/${asset}`}
                  >
                    {ticker} ↗
                  </a>,
                  quantity,
                  valuation ? (
                    <a
                      key="mark"
                      href={safeUrl(valuation.sourceUrl)}
                      title={valuation.observedAt}
                    >
                      {dollars(valuation.valueUsdc)} ↗
                    </a>
                  ) : (
                    unavailable
                  ),
                ],
              }),
            )}
            empty="No mirrored token positions at this block."
          />
        </>
      )}
    </>
  );
}

const outcomeLabels: Record<TreasuryOutcome['status'], string> = {
  no_change: 'No fills from this brief',
  awaiting_commitment: 'Awaiting commitment',
  committed: 'Weights committed',
  zero_swap_rebalance: 'Rebalance recorded with zero swaps',
  filled: 'Verified treasury fills',
  expired: 'Execution expired',
  indexing: 'Treasury indexing in progress',
};

export function TreasuryResult({
  outcome,
  thesisHash,
  settledWithoutUpdate = false,
  publicDesk = false,
}: {
  outcome: TreasuryOutcome | null | undefined;
  thesisHash: string;
  settledWithoutUpdate?: boolean;
  publicDesk?: boolean;
}) {
  if (
    publicDesk &&
    outcome?.status !== 'filled' &&
    outcome?.status !== 'zero_swap_rebalance'
  )
    return null;
  const windows = (outcome?.windows ?? []).filter(
    (row) => !publicDesk || row.status === 'graded',
  );
  return (
    <>
      <div className="panel-foot">
        <strong>Treasury outcome</strong>
        <StatusPill tone={outcome?.status === 'filled' ? 'pos' : 'neutral'}>
          {outcome
            ? outcomeLabels[outcome.status]
            : settledWithoutUpdate
              ? outcomeLabels.no_change
              : outcome === null
                ? 'Outcome unavailable'
                : 'Checking outcome…'}
        </StatusPill>
        <a href={`/api/treasury/outcomes/${thesisHash}`}>Outcome JSON ↗</a>
      </div>
      {outcome?.commitment && (
        <div className="panel-foot">
          <span className="mono">Epoch {outcome.commitment.epoch}</span>
          <HashLink value={outcome.commitment.txHash} chain={outcome.chainId} />
          {outcome.rebalance && (
            <HashLink
              value={outcome.rebalance.txHash}
              chain={outcome.chainId}
            />
          )}
          {outcome.executionGate && (
            <span>
              {rebalanceReasons[outcome.executionGate.reason] ??
                'Execution gated'}{' '}
              ·{' '}
              <span className="mono">
                block {outcome.executionGate.observedAtBlock}
              </span>
            </span>
          )}
        </div>
      )}
      {!!outcome?.fills.length && (
        <>
          <DataTable
            label="Verified treasury fills"
            columns={[
              { label: 'Mirrored asset' },
              { label: 'Side' },
              { label: 'Units', numeric: true },
              { label: 'Testnet USDC', numeric: true },
              { label: 'Per token', numeric: true },
              { label: 'Entry block' },
            ]}
            empty="No fills indexed."
            rows={outcome.fills.map((fill) => ({
              key: `${fill.txHash}-${fill.logIndex}`,
              cells: [
                fill.ticker ? (
                  <a
                    key="asset"
                    href={`https://sepolia.basescan.org/address/${fill.asset}`}
                  >
                    {fill.ticker} ↗
                  </a>
                ) : (
                  <HashLink
                    key="asset"
                    value={fill.asset}
                    chain={outcome.chainId}
                    type="address"
                  />
                ),
                fill.side,
                fill.quantity,
                fill.usdc,
                fill.priceUsdc,
                <a
                  key="block"
                  className="mono"
                  href={`https://sepolia.basescan.org/tx/${fill.txHash}`}
                >
                  {fill.blockNumber} ↗
                </a>,
              ],
            }))}
          />
          <div className="panel-foot">
            {outcome.fillCoverage === 'partial'
              ? 'Fill history incomplete · '
              : ''}
            After-fill treasury performance ·{' '}
            <span className="mono">{outcome.sampleCount} graded windows</span>
          </div>
          {(!publicDesk || windows.length > 0) && (
            <DataTable
              label="After-fill treasury performance"
              columns={[
                { label: 'Horizon' },
                { label: 'Entry NAV', numeric: true },
                { label: 'Ending NAV', numeric: true },
                { label: 'External flows', numeric: true },
                { label: 'Adjusted P&L', numeric: true },
                { label: 'Evidence' },
              ]}
              rows={windows.map((row) => ({
                key: String(row.hours),
                cells:
                  row.status === 'graded'
                    ? [
                        `${row.hours}h`,
                        dollars(row.entryNavUsdc),
                        dollars(row.endingNavUsdc),
                        dollars(row.netExternalFlowUsdc),
                        dollars(row.pnlUsdc),
                        <a
                          key="mark"
                          className="mono"
                          href={`https://sepolia.basescan.org/block/${row.markedBlockNumber}`}
                        >
                          {row.markedBlockNumber} ↗
                        </a>,
                      ]
                    : [
                        `${row.hours}h`,
                        unavailable,
                        unavailable,
                        unavailable,
                        unavailable,
                        row.reason ?? 'Pending',
                      ],
              }))}
              empty="Treasury grades are unavailable."
            />
          )}
        </>
      )}
    </>
  );
}
