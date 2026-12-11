import { useState } from 'react';
import crabAnimation from './assets/hermit-crab.gif';
import tidepoolImage from './assets/hermit-tidepool.jpg';
import { SourceValue } from './evidence.js';
import { mockProof } from './fixtures/mock-proof.js';
import { bps, dollars } from './format.js';
import type { Citation } from './model.js';
import { Button, Panel, StatusPill } from './ui/index.js';

export function Landing() {
  const sample = mockProof.strip[0];
  const [playing, setPlaying] = useState(false);

  return (
    <section className="landing" aria-labelledby="landing-title">
      <div className="landing-intro">
        <p className="section-label">Pay-per-call research on Base</p>
        <h1 id="landing-title">
          Check the price before you swap tokenized stocks.
        </h1>
        <p className="landing-summary">
          Hermit compares prices on Aerodrome with Coinbase’s reference values.
          See the premium or discount, check how fresh the reference is, and
          follow the sources before you trade.
        </p>
        <nav className="landing-actions" aria-label="Get started">
          <Button href="/playground" variant="primary">
            Try Buy &amp; Watch <span aria-hidden="true">↗</span>
          </Button>
          <Button href="#research-desk">Explore the Research Desk</Button>
          <Button href="/llms.txt" variant="ghost">
            Agent quickstart
          </Button>
        </nav>
        <div className="landing-scope muted">
          <p>
            <strong>Skin in the game on testnet.</strong> Hermit can act on its
            own research by rebalancing its treasury when risk rules allow.
            Follow the on-chain receipts and track record in the Research Desk.
          </p>
          <p>Live Base market data · Testnet USDC payments</p>
        </div>
      </div>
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
    </section>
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
