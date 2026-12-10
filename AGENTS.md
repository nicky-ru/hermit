# AGENTS.md — Hermit Builder-Agent Operating Rules

This repository is the **Hermit** monorepo (`pnpm` workspaces, Node `24`, `"type": "module"`). Every coding agent and human contributor must follow these rules without exception.

---

## 1. Monorepo Boundaries (Non-Negotiable)

| Workspace | Responsibility | Hard Boundary |
| :--- | :--- | :--- |
| `packages/agent-core` (`@hermit/agent-core`) | Declarative `StrategySpec`, `SignalCollector` interface, citation validator, deterministic gate, Vercel AI SDK v6 `ToolLoopAgent` + fallback guard, provider router, Stage 4 `OutcomeGrader` | **100% chain-agnostic.** Zero Base, EVM, `viem`, or chain-specific imports or dependencies. Shared cleanly across projects. |
| `packages/base-stocks` (`@hermit/base-stocks`) | Base Tokenized Stocks API client, Base Mainnet Aerodrome reader, signal collectors, `ToolLoopAgent` tools, `strategy.default.json`, swappable `tidepool/` client (`deployments.json`), ERC-8004 & ERC-8021 helpers | Unmodified Tidepool external rail only. **Never** clone or vendor Tidepool contracts/apps into Hermit. |
| `packages/coingecko-solana` (`@hermit/coingecko-solana`) | Boundary stub validating `@hermit/agent-core` chain independence | Keep free of Base-specific dependencies. |
| `packages/contracts` (`@hermit/contracts`) | Hardhat 3 + Ignition + Solidity `0.8.29` contracts, Foundry-style `*.t.sol` unit/fuzz tests, Node/viem integration tests, onboarding & registration scripts | `HermitTreasury.sol` must have **ZERO** imports or references to Reactive (`AbstractPayer`, `AbstractReactive`, `ISystemContract`) or Tidepool. `IStockExecutionAdapter` and `setExecutor()` keep venues and triggers swappable. |
| `apps/api` (`@hermit/api`) | Express 5 server, embedded `@x402/core` + `@x402/evm` (`ExactEvmScheme`) dual-chain facilitator, Drizzle with transactional Neon Postgres on Vercel, `node:sqlite` as a local reference, `/x402/*`, `/api/*`, `/.well-known/agent-registration.json` | Fail-closed Zod env validation in `src/env.ts`. Keep credentials server-side, preview and production ledgers and signers isolated, and workers outside HTTP. |
| `apps/web` (`@hermit/web`) | React 19 + Vite 8 + raw `viem` + `src/styles/tokens.css` | Strictly bound by [docs/DESIGN.md](docs/DESIGN.md) (**H1: Shell & Coral Desk**): 5 primitives only (`Panel`, `KpiCell`, `DataTable`, `StatusPill`, `Button`), zero drop shadows, `tabular-nums` monospace on financial figures. |

---

## 2. Toolchain & Code Quality Rules

- **Lint & Format — Biome ONLY:** Run `pnpm lint` (`biome check .`) and `pnpm lint:fix` (`biome check --write .`). **Zero ESLint and zero Prettier** configs or dependencies anywhere in the repository.
  - Enforced Biome rules: recommended + React domain, organize imports, 2-space indent, unused imports/variables as `error`, `useConst: error`, `useImportType: error`, and `noExcessiveCognitiveComplexity` max **32** as `error`.
- **Strict TypeScript:** `tsconfig.base.json` requires `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `isolatedModules: true`, `verbatimModuleSyntax: true`, `target: "ES2023"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`. Run `pnpm typecheck`.
- **Unit Tests (Offline & Deterministic):** `pnpm test:ci` runs Vitest on colocated `packages/*/src/**/*.test.ts` and `apps/*/src/**/*.test.ts`.
  - Use in-memory fakes only; **zero live API keys or RPC calls** in `test:ci`.
  - Test `ToolLoopAgent` step/fallback behavior using Vercel AI SDK `MockLanguageModel` from `ai/test`.
  - Put chain, database, or live-API tests in `*.integration.test.ts` outside `test:ci`.
- **Smart Contracts (Hardhat 3 + Solhint):**
  - Solidity `0.8.29` (`evmVersion: "paris"`, optimizer `runs: 200`), OpenZeppelin `5.2`, vendored `reactive-lib-omni` under `packages/contracts/contracts/vendor/reactive-lib-omni/`.
  - `solhint "contracts/**/*.sol"` extends `solhint:recommended` and enforces compiler `0.8.29`; `.solhintignore` excludes `test/**/*.t.sol` (and vendored upstream files if needed).
  - Write Foundry-style `test/**/*.t.sol` unit + fuzz tests (`fuzz: { runs: 256 }`, `invariant: { runs: 128, depth: 15 }`) and Hardhat Ignition deployment tests (`test/**/*.test.ts`). Deploy via Ignition modules (`ignition/modules/`), not ad-hoc deploy scripts.
  - Check `.nvmrc` (Node `24`); if native Hardhat tooling hits an incompatibility on a newer local Node version, run with Node 24 on `PATH`.

---

## 3. Security, Hooks & Repo Hygiene (Never Waived)

- **Git Hooks:** Root `.husky/pre-commit` runs `pnpm exec lint-staged` (`biome check --write` on staged JS/TS/JSON/CSS + `gitleaks protect --staged --redact`).
  - **NEVER** run `git commit --no-verify`, `HUSKY=0`, or any hook bypass. Fix the underlying failure.
- **Secrets & Environment Variables:**
  - `.env*` files are gitignored; commit only `.env.example`.
  - Validate environment variables fail-closed with Zod; never fall back to hard-coded default secrets.
  - **NEVER** expose secrets behind `VITE_` or `NEXT_PUBLIC_` prefixes.
  - Zero API keys, private keys, tokenized RPC URLs, or JWTs in code, fixtures, tests, or documentation.
- **No Volatile Facts:** **NEVER** hard-code volatile facts (live token prices, live block counts, or mutable calendar dates) in code, fixtures, or documentation.
- **Supply Chain:** Keep `pnpm-workspace.yaml` `onlyBuiltDependencies` minimal, use `pnpm install --frozen-lockfile` in CI, and express `pnpm.overrides` as semver ranges (`^x.y.z`), never exact pins.

---

## 4. UI Implementation Workflow (`apps/web`)

1. Read [docs/DESIGN.md](docs/DESIGN.md) before touching UI code.
2. Maintain `apps/web/src/styles/tokens.css` and the 5 UI primitives (`Panel`, `KpiCell`, `DataTable`, `StatusPill`, `Button`) in `apps/web/src/ui/`. Do not introduce one-off card styles or raw Tailwind `zinc`/`slate` color classes.
3. Build both views (`/` Public Desk and `/playground` Buy & Watch) completely against deterministic `apps/web/src/fixtures/mock-proof.ts` before wiring live API or `viem` calls.
4. Run **1 batched Playwright visual audit** (`1440x900` desktop + `390x844` mobile) and fix alignment, contrast, and hash-truncation issues in one pass.

---

## 5. Verification Before Push

Run the full verification gate locally before every push — **never push red**:

```sh
pnpm verify
```

`pnpm verify` executes:

```sh
pnpm lint && pnpm typecheck && pnpm test:ci && pnpm contracts:verify
```

For full dead-code and duplication checks as well:

```sh
pnpm verify:full
```

---

## 6. Reference Documentation

- [docs/QUALITY.md](docs/QUALITY.md) — Complete engineering quality gates, CI layout, and Hackathon Mode rules
- [docs/DESIGN.md](docs/DESIGN.md) — Locked **H1: Shell & Coral Desk** anti-slop UI contract
- [docs/FORK_GUIDE.md](docs/FORK_GUIDE.md) — Blueprint guide for swapping venues, automation triggers, Tidepool config, `StrategySpec`, and LLM providers
- [README.md](README.md) — Architecture overview, prior-work disclosure, compliance disclaimer, and quickstart
