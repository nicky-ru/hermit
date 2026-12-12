import '@fontsource/geist/latin-400.css';
import '@fontsource/geist/latin-500.css';
import '@fontsource/geist/latin-600.css';
import '@fontsource/geist-mono/latin-400.css';
import './styles/tokens.css';
import './styles/desk.css';
import './styles/landing.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Desk, DeskLoading } from './desk.js';
import {
  mockFilledOutcome,
  mockPayees,
  mockProof,
  mockPurchase,
  mockUpdate,
} from './fixtures/mock-proof.js';
import { Landing } from './landing.js';
import { useCheckout, usePayee, useProof, useTreasuryOutcome } from './live.js';
import type { CheckoutState, Order, Proof } from './model.js';
import { Playground } from './playground.js';
import { Button, Panel, StatusPill } from './ui/index.js';

function App() {
  const playground = location.pathname === '/playground';
  const { proof, error, reload } = useProof();
  return (
    <>
      <Telemetry
        proof={proof}
        loading={!proof && !error}
        playground={playground}
      />
      <main className="shell">
        {!playground && <Landing proof={proof} loading={!proof && !error} />}
        <div id={playground ? undefined : 'research-desk'}>
          {error || proof?.degraded.length ? (
            <div className="notice live-notice" role="status">
              <span>
                {[error, ...(proof?.degraded ?? [])]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <Button onClick={reload}>Retry proof</Button>
            </div>
          ) : null}
          {playground ? (
            <LivePlayground proof={proof} reload={reload} />
          ) : proof ? (
            <Desk proof={proof} />
          ) : error ? (
            <Panel title="Research Desk">
              <p className="empty">Public proof is unavailable.</p>
            </Panel>
          ) : (
            <DeskLoading />
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}

function LivePlayground({
  proof,
  reload,
}: {
  proof: Proof | null;
  reload: () => void;
}) {
  const checkout = useCheckout(reload);
  const { payee, refresh } = usePayee(checkout.order);
  const result =
    checkout.checkout.status === 'paid'
      ? checkout.checkout.purchase.result
      : undefined;
  const outcome = useTreasuryOutcome(
    result && 'action' in result && result.action === 'UPDATE_WEIGHTS'
      ? result.thesisHash
      : undefined,
  );
  return (
    <Playground
      proof={proof}
      {...checkout}
      payee={payee}
      onReloadPayee={refresh}
      outcome={outcome}
    />
  );
}

function FixtureApp() {
  const playground = location.pathname === '/playground';
  const fixtureState = new URLSearchParams(location.search).get('state');
  const update = fixtureState === 'update' || fixtureState === 'awaiting';
  const [order, setOrder] = useState<Order>({
    tier: 'brief',
    chain: update ? 'base-sepolia' : 'unichain-sepolia',
  });
  const [checkout, setCheckout] = useState<CheckoutState>(
    fixtureState === 'paid' || update
      ? {
          status: 'paid',
          purchase: update ? mockUpdate : mockPurchase,
        }
      : { status: 'idle' },
  );
  const proof =
    fixtureState === 'empty'
      ? {
          ...mockProof,
          calls: [],
          grades: [],
          toolScoreboard: [],
          toolSummary: [],
          transactionHistory: [],
        }
      : mockProof;
  return (
    <>
      <Telemetry proof={proof} playground={playground} />
      <main className="shell">
        {playground ? (
          <Playground
            proof={proof}
            order={order}
            payee={mockPayees[order.chain]}
            outcome={fixtureState === 'update' ? mockFilledOutcome : undefined}
            checkout={checkout}
            onOrder={setOrder}
            onBuy={() =>
              setCheckout({ status: 'paid', purchase: mockPurchase })
            }
            onReset={() => setCheckout({ status: 'idle' })}
            feedback={{ busy: false }}
            onFeedback={() => undefined}
          />
        ) : (
          <>
            <Landing proof={proof} />
            <div id="research-desk">
              <Desk proof={proof} fixtureOutcome={mockFilledOutcome} />
            </div>
          </>
        )}
      </main>
      <Footer />
    </>
  );
}

function Footer() {
  return (
    <footer className="shell footer">
      <span>Hermit · Public research and testnet execution</span>
      <div className="sources">
        <a href="/discovery/resources">Agent API ↗</a>
        <a href="/api/proof">Proof JSON ↗</a>
      </div>
    </footer>
  );
}

function Telemetry({
  proof,
  loading = false,
  playground,
}: {
  proof: Proof | null;
  loading?: boolean;
  playground: boolean;
}) {
  const agent = proof?.identity.registrations[0];
  const market = proof?.strip[0]?.isMarketOpen;
  return (
    <header className="telemetry">
      <div className="shell telemetry-inner">
        <a href="/" className="brand" aria-label="Hermit Research Desk">
          <img src="/.well-known/hermit.svg" alt="" width="28" height="28" />
          <span>Hermit</span>
        </a>
        <div className="telemetry-status">
          {agent && proof?.identity.onchain ? (
            <a
              href={`https://testnet.8004scan.io/agents/base-sepolia/${agent.agentId}`}
              target="_blank"
              rel="noreferrer"
            >
              <StatusPill tone="coral">
                ERC-8004 <span className="mono">#{agent.agentId}</span> ↗
              </StatusPill>
            </a>
          ) : (
            <StatusPill>
              ERC-8004 ·{' '}
              {loading
                ? 'Loading…'
                : agent
                  ? 'Check unavailable'
                  : 'Unavailable'}
            </StatusPill>
          )}
          <StatusPill
            tone={market === undefined ? 'neutral' : market ? 'pos' : 'warn'}
          >
            {market === undefined
              ? loading
                ? 'Loading market status…'
                : 'Market status unavailable'
              : market
                ? 'NYSE Open'
                : 'Stale-NAV / Off-Hours'}
          </StatusPill>
        </div>
        <Button
          href={playground ? '/#research-desk' : '/playground'}
          variant={playground ? 'secondary' : 'primary'}
        >
          {playground ? '← Research Desk' : 'Buy & Watch Playground ↗'}
        </Button>
      </div>
    </header>
  );
}

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    import.meta.env.MODE === 'fixtures' ? <FixtureApp /> : <App />,
  );
