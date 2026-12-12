# Hermit

> An autonomous, skin-in-the-game tokenized-stock market-structure analyst on Base that investigates live Base Mainnet B20 dislocations via a bounded `ToolLoopAgent`, sells cited intelligence across chains via x402 (`$0.05` signal / `$0.25` basket brief), offers Unichain settlement via unmodified Tidepool and direct settlement on Base Sepolia, and deterministically executes two-way tokenized-stock rebalancing via a swappable automation layer (flagship: Reactive Network).

---

## End-to-End Architecture

```mermaid
flowchart TD
    accTitle: Hermit end-to-end architecture
    accDescr: Base Mainnet research feeds paid intelligence and treasury decisions. Testnet payment rails fund the treasury, Reactive triggers rebalancing, and the public desk shows indexed evidence.

    subgraph sources["Base Mainnet data · read-only"]
        stocks["Coinbase Tokenized Stocks API<br/>NAV, B20 multiplier, corporate actions"]
        aerodrome["Aerodrome pools<br/>Spot prices, liquidity and spreads"]
    end

    subgraph research["Research · agent-core and base-stocks"]
        collectors["NAV, Aerodrome and dislocation collectors"]
        gate["Deterministic gate and citation validation"]
        agent["Bounded ToolLoopAgent<br/>Structured decision or fallback"]
        collectors --> gate --> agent
    end

    stocks --> collectors
    aerodrome --> collectors
    agent --> checkout["Dual-tier x402 API<br/>$0.05 signal / $0.25 basket brief"]
    agent -->|"Eligible UPDATE_WEIGHTS thesis"| commit["Commit weights and thesis hash<br/>ERC-8021 builder attribution"]

    subgraph settlement["Testnet payment rails"]
        direct["Base Sepolia direct settlement"]
        unichain["Unichain Sepolia vault"]
        sweep["External Tidepool sweep"]
        unichain --> sweep
    end

    checkout --> direct
    checkout --> unichain
    direct -->|"USDC transfer"| treasury
    sweep -->|"USDC payout"| treasury
    commit --> treasury

    subgraph execution["Base Sepolia execution"]
        treasury["HermitTreasury<br/>On-chain risk checks and rebalance"]
        trigger["ReactiveTriggerAdapter"]
        venue["MirroredB20Venue<br/>via IStockExecutionAdapter"]
        trigger -->|"Request rebalance"| treasury
        treasury -->|"Execute trades"| venue
    end

    treasury -->|"WeightsCommitted and treasury funding events"| automator["InvestAutomator · Reactive Lasna"]
    automator -->|"Callback"| trigger
    agent --> evidence["Private ledger and outcome grading<br/>SQLite locally / Postgres on Vercel"]
    checkout -->|"Payment receipts"| evidence
    treasury -->|"Indexed events and fills"| evidence
    evidence --> desk["Public proof API, Shell & Coral Desk<br/>and Buy & Watch playground"]
    checkout -->|"Eligible paid feedback"| registry["ERC-8004 identity and reputation<br/>Base Sepolia"]
```

Base Mainnet supplies research data. Testnet settlement and execution use Base Sepolia,
Unichain Sepolia, and Reactive Lasna. The Base Sepolia demo venue holds mirrored
`NVDAc`, `AAPLc`, `METAc`, and `GOOGLc` tokens.

The [fork guide](docs/FORK_GUIDE.md) covers replacing the execution venue,
Reactive trigger, payment rail, strategy, or model provider. The
[deployment guide](docs/DEPLOYMENT.md#checkout-triggered-tidepool-recovery)
explains how the private worker recovers a Unichain sweep and verifies its
payout, commitment, callback, and rebalance.

---

## Monorepo Map

| Workspace | Responsibility |
| --- | --- |
| [`@hermit/agent-core`](packages/agent-core) | Chain-agnostic research harness, gate, citations, and outcome grader |
| [`@hermit/base-stocks`](packages/base-stocks) | Coinbase B20 client, Aerodrome reader, collectors, Tidepool client, and ERC-8004/8021 helpers |
| [`@hermit/contracts`](packages/contracts) | Solidity treasury, execution venue, Reactive adapters, and Hardhat Ignition deployments |
| [`@hermit/coingecko-solana`](packages/coingecko-solana) | Boundary stub for the chain-agnostic agent core |
| [`@hermit/api`](apps/api) | Express API, x402 facilitator, ledger, worker, and public proof routes |
| [`@hermit/web`](apps/web) | React public desk and Buy & Watch playground |

See [Documentation](#documentation) for the engineering, design, and deployment
guides. Start local configuration with [`.env.example`](.env.example).

---

## Prior-Work Reuse vs. Newly Built Components

To maintain full provenance transparency:

### Unmodified External Prior Work Reused
- **Tidepool (`pooled-testnet-003`):** Unmodified external cross-chain sweep rail (`PooledRouter`, `TreasuryMandates`, `SweepAutomator` across Unichain Sepolia `1301` -> Reactive Lasna `5318007` -> Base Sepolia `84532`). Tidepool is **not** cloned or modified inside this repository; Hermit integrates strictly via external addresses in `packages/base-stocks/src/tidepool/deployments.json` and 2-transaction onboarding (`scripts/onboard-tidepool.ts`).
- **Reactive Network `reactive-lib-omni`:** Upstream standard interfaces and abstract base contracts (`IPayer`, `IPayable`, `ISubscriptionService`, `ISystemContract`, `IReactive`, `AbstractPayer`, `AbstractReactive`) vendored unmodified under `packages/contracts/contracts/vendor/reactive-lib-omni/`.

### Newly Built Hermit Components
- **Smart Contracts (`@hermit/contracts`):** Dependency-inverted `HermitTreasury.sol` (zero Reactive/Tidepool inheritance, hard on-chain risk constitution, two-way rebalancing, multiplier-aware valuation), `MirroredB20Token.sol`, `MirroredB20Venue.sol`, `ReactiveTriggerAdapter.sol`, `InvestAutomator.sol`, Hardhat Ignition modules, and Foundry-style Solidity unit/fuzz tests + Node/viem integration tests.
- **Modular Agent Brain (`@hermit/agent-core` + `@hermit/base-stocks`):** Chain-agnostic 4-stage harness (`StrategySpec`, `SignalCollector`, citation validator, deterministic gate, AI SDK v6 `ToolLoopAgent` + `AI_NoOutputGeneratedError` fallback, Stage 4 `OutcomeGrader`), Coinbase Tokenized Stocks API client, Base Mainnet Aerodrome reader, 4 investigation tools, ERC-8004 + ERC-8021 helpers.
- **API & Facilitator (`@hermit/api`):** Express 5 server, dual-chain `@x402/evm` (`ExactEvmScheme`) facilitator, SQLite or Postgres ledger, 1-click Demo Buyer EOA playground, and ERC-8004 proof-of-payment feedback endpoint.
- **Editorial Research Desk UI (`@hermit/web`):** **H1: Shell & Coral Desk** paired with Tidepool Style A (Nordic Fjord), 5-primitive UI kit, live dislocation table, `ToolLoopAgent` trace panel, and Judge "Buy & Watch" Playground.

---

## US-Trading Compliance & Testnet Execution Disclaimer

- **Read-Only Mainnet Intelligence:** Market-structure metrics (NAV, multiplier, corporate-action metadata, Aerodrome spot/depth, and bps dislocations) are read exclusively from public Base Mainnet endpoints.
- **Testnet-Only Execution:** All x402 settlements, Tidepool sweeps, Reactive callbacks, and tokenized-stock treasury rebalances execute solely on testnets (Base Sepolia `84532`, Unichain Sepolia `1301`, Reactive Lasna `5318007`) using mirrored testnet ERC-20 tokens (`NVDAc`, `AAPLc`, `METAc`, `GOOGLc`).
- **Disclaimer:** This software is an autonomous research and engineering demonstration. It does not offer or enable live securities or tokenized-stock trading for US persons, and nothing produced by the agent constitutes financial or investment advice.

---

## Quickstart & Verification

### Prerequisites
- Node `24` (see `.nvmrc`)
- `pnpm` (`packageManager` pinned in `package.json`)
- `gitleaks` (for local pre-commit & repo secret scans)

### Setup

```sh
cp .env.example .env
pnpm install --frozen-lockfile
```

### Run Verification Gates

```sh
# Mandatory pre-push gate (Biome lint + TS typecheck + offline Vitest + Solhint + Hardhat test & build)
pnpm verify

# Full quality suite (adds Knip dead-code + jscpd duplication checks)
pnpm verify:full

# Preview Tidepool 2-tx onboarding without broadcasting or requiring live keys
pnpm --filter @hermit/contracts exec tsx scripts/onboard-tidepool.ts --dry-run
```

---

## Documentation

- [AGENTS.md](AGENTS.md) — Builder-agent operating rules and architectural invariants
- [docs/QUALITY.md](docs/QUALITY.md) — Engineering quality gates, CI layout, and Hackathon Mode
- [docs/DESIGN.md](docs/DESIGN.md) — **H1: Shell & Coral Desk** UI contract
- [docs/FORK_GUIDE.md](docs/FORK_GUIDE.md) — Guide to swapping venues, triggers, Tidepool config, `StrategySpec`, and LLMs
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Vercel and Neon setup, checkout recovery, and migration
- [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) — Observed gaps in Tidepool settlement and live proof

---

## License

Released under the [MIT License](LICENSE).

### Retrying a checkout

Send a client-generated random 32-byte hex value as the `HERMIT-PAYMENT-RETRY` header on `POST /api/playground/buy`. Keep the key before sending the first request and reuse it with the same tier, ticker, and chain after a timeout or a `202 settlement_pending` response. Follow the `Retry-After` header when present. Changing the purchase with the same key returns `409`. Start with a fresh key only for a new purchase.

Programmatic x402 clients can opt into recovery by sending their own `HERMIT-PAYMENT-RETRY` header alongside the original `PAYMENT-SIGNATURE` on the first signed request and every retry. Keep both values private. A confirmed payment returns the original brief and its payment proof even if the weights commitment is still pending.

### Discovering services

Start at `/llms.txt` for the agent guide, `/.well-known/x402` for the paid-service manifest, or `/openapi.json` for the HTTP contract. Hermit's ERC-8004 registration at `/.well-known/agent-registration.json` links to all three and to the paid resource catalog. Fetch `GET /discovery/resources` for callable paid URLs and current x402 payment terms. The catalog lists the basket brief and each supported ticker signal with its HTTP method, capabilities, accepted chains, and amounts. `GET /api/proof` provides public evidence without a payment. For a confirmed purchase, `POST /api/feedback/payload` accepts `chainId`, `txHash`, and a rating `value` from 0 to 100 and returns ERC-8004 feedback metadata.


### Reading a spread and an allocation

The spread in basis points is `round((Aerodrome spot / Coinbase NAV − 1) × 10,000)`.
A negative spread is a discount to the published NAV. A positive spread is a premium. With fresh evidence, the default market-open bands classify a discount of at least 50 bps as OVERWEIGHT and a premium of at least 25 bps as AVOID. For example, a 30 bps discount is NEUTRAL. The legacy directional label follows the sign of the discount or premium. The stance follows the policy thresholds. Closed markets use the configured off-hours bands and pause commitments by default.

A brief separates the ticker stances from treasury action. HOLD and PAUSE submit no allocation change. Proposed weights appear only on UPDATE_WEIGHTS. The NAV and spot times identify the prices compared. The validity deadline uses the configured NAV and spot age limits and is separate from the x402 authorization expiry.

### Evidence sources and trade drafts

The maintenance worker collects independent observations in five-minute buckets.
Raw samples are public after 24 hours within the 30-day retention window. Read them at `GET /api/research/history/{ticker}`.
Use the returned `nextFrom` as the `from` query parameter to continue. The proof
view shows independent spread outcomes separately from committed-call returns.
Apply ledger migrations before starting the updated Postgres worker.

Set the Massive key and enable each feed only after confirming the account's
entitlements for paid output. Set the SEC user agent to enable public issuer
filings. The production weight proposer continues to use the configured LLM.
The worker records deterministic targets in shadow mode for review.

Send an unsigned `POST /x402/trade-draft` with the body described by OpenAPI for
payment terms. Use the same body and retry key when recovering a purchase.
A trade draft includes an execution-chain deadline and Base pool provenance.
Verify current wallet balances, allowances, and route conditions before signing.


### Treasury evidence and outcomes

A paid brief includes a block-pinned Base Sepolia treasury snapshot and the
reason for its allocation action. The snapshot records testnet cash and
mirrored holdings at preparation. The public `GET /api/treasury/outcomes/{thesisHash}`
links the action to its verified commitment and fills as indexing progresses.
The original paid evidence remains pinned to the purchase.

The outcomes endpoint grades treasury-wide NAV after the first verified fill,
using 1h, 4h, and 24h marks and subtracting net external flows. The worker
records block-pinned marks in five-minute buckets. Windows require entry and
end marks and reconciled balances across the interval. Touching the same
treasury in another window can affect both results. Proposed-allocation
grades and independent spread outcomes are separate. Set
`BASE_PROOF_START_BLOCK` to the start of the treasury history when starting a
full backfill.

The public proof includes tool counts and categories. The paid brief includes
fresh citations. The private ledger retains the detailed investigation trace.
