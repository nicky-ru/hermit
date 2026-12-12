import { useState } from 'react';
import crabAnimation from './assets/hermit-crab.gif';
import tidepoolImage from './assets/hermit-tidepool.jpg';
import { HashLink, SourceValue, TxLink } from './evidence.js';
import { lastExecutedCommitment } from './executed-commitment.js';
import { mockProof } from './fixtures/mock-proof.js';
import { bps, dollars, explorer } from './format.js';
import type { Citation, Proof } from './model.js';
import { Button, DataTable, KpiCell, Panel, StatusPill } from './ui/index.js';

export function Landing({
  proof,
  loading = false,
}: {
  proof: Proof | null;
  loading?: boolean;
}) {
  const sample = mockProof.strip[0];
  const [playing, setPlaying] = useState(false);

  return (
    <section className="landing" aria-labelledby="landing-title">
      <div className="landing-intro">
        <p className="section-label">Skin in the game on testnet</p>
        <h1 id="landing-title">
          A research agent that invests in its own signals.
        </h1>
        <p className="landing-summary">
          Hermit researches tokenized stocks on Base, sells cited signals per
          request, and can act on its own calls through a public Base Sepolia
          treasury. Follow the holdings, P&amp;L, and rebalance receipts.
        </p>
        <nav className="landing-actions" aria-label="Get started">
          <Button
            href={
              proof?.treasury
                ? (explorer(84532, proof.treasury.address, 'address') ??
                  '#treasury')
                : '#treasury'
            }
            variant="primary"
          >
            Check the wallet
          </Button>
          <Button href="/playground">
            Try Buy &amp; Watch <span aria-hidden="true">↗</span>
          </Button>
          <Button href="#research-desk" variant="ghost">
            Research Desk
          </Button>
          <Button href="/llms.txt" variant="ghost">
            Agent quickstart
          </Button>
        </nav>
        <p className="landing-scope muted">
          Live Base market data · Testnet USDC payments and execution
        </p>
      </div>
      <TreasurySnapshot proof={proof} loading={loading} />
      <section className="landing-products" aria-label="Research products">
        <div>
          <h2>
            Ticker signal <span className="mono">$0.05</span>
          </h2>
          <p>
            Check a token’s price gap and reference freshness before a swap.
          </p>
        </div>
        <div>
          <h2>
            Basket brief <span className="mono">$0.25</span>
          </h2>
          <p>
            See proposed weights, cited rationales, and the agent’s tool trace.
          </p>
        </div>
        <div>
          <h2>For agents</h2>
          <p>Pay per request in USDC via x402. No account or API key.</p>
          <a href="/discovery/resources">
            Discover endpoints <span aria-hidden="true">↗</span>
          </a>
        </div>
      </section>
      {sample && (
        <Panel accent className="landing-sample">
          <div className="landing-art">
            <img src={tidepoolImage} alt="" width="1280" height="853" />
            {playing && (
              <img
                className="landing-art-motion"
                src={crabAnimation}
                alt=""
                width="640"
                height="360"
                onError={() => setPlaying(false)}
              />
            )}
            <Button onClick={() => setPlaying(!playing)}>
              {playing ? 'Stop animation' : 'Play crab animation'}
            </Button>
          </div>
          <div className="landing-sample-body">
            <div className="landing-sample-heading">
              <h2>Am I paying a premium for NVIDIA on Base?</h2>
              <StatusPill>Sample signal</StatusPill>
            </div>
            <dl className="landing-reads">
              <SamplePrice label="Coinbase reference" value={sample.nav} />
              <SamplePrice label="Aerodrome price" value={sample.spot} />
            </dl>
            <div className="landing-verdict">
              <div>
                <span className="mono">
                  <SourceValue cite={sample.spread} format={bps} />
                </span>
                <span className="muted"> vs. reference</span>
              </div>
              <StatusPill tone="warn">Stale reference</StatusPill>
            </div>
            <p className="muted">
              Wait for a fresh reference before using this discount as a trade
              signal.
            </p>
          </div>
        </Panel>
      )}
    </section>
  );
}

function TreasurySnapshot({
  proof,
  loading,
}: {
  proof: Proof | null;
  loading: boolean;
}) {
  const treasury = proof?.treasury;
  const executed = lastExecutedCommitment(proof);
  return (
    <div id="treasury" aria-busy={loading}>
      <Panel
        accent
        title="Hermit’s treasury"
        detail={<StatusPill tone="rail-blue">Base Sepolia</StatusPill>}
      >
        {executed && (
          <div className="panel-foot">
            <strong>Last executed commitment</strong>
            <span>
              Commitment <TxLink tx={executed.commitment} />
            </span>
            <span>
              Swap <TxLink tx={executed.swap} />
            </span>
            <a href={`/api/treasury/outcomes/${executed.thesisHash}`}>
              Thesis outcome ↗
            </a>
          </div>
        )}
        {treasury ? (
          <>
            <div className="panel-foot">
              <span>Demo-sized testnet treasury</span>
              <HashLink value={treasury.address} chain={84532} type="address" />
            </div>
            <dl className="landing-treasury-metrics">
              <KpiCell
                label="On-chain NAV"
                value={dollars(treasury.onchainNavUsdc)}
                detail="Venue valuation"
              />
              {treasury.realizedPnlUsdc != null && (
                <KpiCell
                  label="Realized P&L"
                  value={dollars(treasury.realizedPnlUsdc)}
                  detail="Indexed cost basis"
                />
              )}
              {treasury.markedPnlUsdc != null && (
                <KpiCell
                  label="Marked P&L"
                  value={dollars(treasury.markedPnlUsdc)}
                  detail="Base Mainnet marks"
                />
              )}
            </dl>
            <DataTable
              label="Current treasury holdings"
              columns={[{ label: 'Asset' }, { label: 'Value', numeric: true }]}
              rows={[
                ...treasury.positions
                  .filter(({ balance }) => balance > 0)
                  .map((position) => ({
                    key: position.address,
                    cells: [
                      <a
                        key="asset"
                        href={explorer(84532, position.address, 'address')}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {position.ticker ?? 'Token'} ↗
                      </a>,
                      dollars(position.valueUsdc),
                    ],
                  })),
                { key: 'cash', cells: ['USDC', dollars(treasury.usdcBalance)] },
              ]}
              empty="No holdings observed."
            />
            <div className="panel-foot">
              <span className="mono">Block {treasury.blockNumber}</span>
            </div>
          </>
        ) : loading ? (
          <dl className="landing-treasury-metrics">
            <KpiCell
              label="On-chain NAV"
              value="Loading…"
              detail="Venue valuation"
            />
            <KpiCell
              label="Realized P&L"
              value="Loading…"
              detail="Indexed cost basis"
            />
            <KpiCell
              label="Marked P&L"
              value="Loading…"
              detail="Base Mainnet marks"
            />
          </dl>
        ) : null}
      </Panel>
    </div>
  );
}

function SamplePrice({
  label,
  value,
}: {
  label: string;
  value: Citation | undefined;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="mono">
        <SourceValue cite={value} format={dollars} />
      </dd>
    </div>
  );
}
