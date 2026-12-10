# Engineering Quality Gates (`QUALITY.md`)

This document defines the TypeScript-first and Solidity engineering quality contract for **Hermit**. It serves as the repository's enforcement checklist for local development, git hooks, and CI.

Maturity labels used in this contract:
- **(proven):** Battle-tested in production repositories.
- **(added):** Standard adopted across new repositories.
- **(contracts, not yet production-proven):** Solidity practices carried over from Tidepool; use for contracts, do not treat as a hardened audit substitute.

---

## 1. Required Gates

| Gate | Command | Source / Status |
| :--- | :--- | :--- |
| Lint + format | `pnpm lint` (`biome check .`, fix with `pnpm lint:fix`) | proven |
| Types | `pnpm typecheck` (`pnpm -r --if-present typecheck`, `strict: true`) | proven |
| Unit tests | `pnpm test:ci` (`vitest run`, offline, in-memory fakes, no live keys) | proven |
| Dead code | `pnpm lint:knip` (`knip`, default fail) | proven script, added to CI |
| Duplication | `pnpm lint:jscpd` (`jscpd`, threshold `5`, `minLines: 5`, `minTokens: 50`, ignoring tests/generated/artifacts/vendor/lockfiles) | proven config, added to CI |
| Secrets | `gitleaks protect --staged --redact` on commit, `gitleaks git --redact` in CI | added |
| SAST | Semgrep on PRs (Semgrep Cloud GitHub App or `semgrep ci`) | proven |
| Contract lint | `pnpm --filter @hermit/contracts lint` (`solhint "contracts/**/*.sol"` extending `solhint:recommended`, pinned compiler `0.8.29`) | contracts, not yet production-proven |
| Contract tests + build | `pnpm --filter @hermit/contracts test` (`hardhat test`) and `pnpm --filter @hermit/contracts build` (`hardhat build`) | contracts, not yet production-proven |

### Biome Configuration (`biome.json`)
- Recommended rules + React domain.
- Organize imports enabled.
- 2-space indentation.
- `noUnusedImports`: `"error"`, `noUnusedVariables`: `"error"`, `useConst`: `"error"`, `useImportType`: `"error"`.
- `noExcessiveCognitiveComplexity`: `"error"` with `maxAllowedComplexity: 32`.
- **Zero ESLint and zero Prettier** configs or packages anywhere in the repo.

### TypeScript Configuration (`tsconfig.base.json`)
- `strict: true`
- `noUncheckedIndexedAccess: true`
- `exactOptionalPropertyTypes: true`
- `isolatedModules: true`, `verbatimModuleSyntax: true`, `target: "ES2023"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`

---

## 2. Root `verify` & `verify:full` Scripts

A single root `verify` script chains every mandatory gate in order; CI runs this exact command:

```json
{
  "scripts": {
    "contracts:verify": "pnpm --filter @hermit/contracts lint && pnpm --filter @hermit/contracts test && pnpm --filter @hermit/contracts build",
    "verify": "pnpm lint && pnpm typecheck && pnpm test:ci && pnpm contracts:verify",
    "verify:full": "pnpm verify && pnpm lint:knip && pnpm lint:jscpd"
  }
}
```

Run `pnpm verify` locally before every push; **never push red**.

---

## 3. CI Layout (`.github/workflows/ci.yml`)

- **Triggers:** `push` to `main` and `pull_request` (`opened`, `synchronize`).
- **Workflow Hygiene:** Third-party GitHub Actions pinned by commit SHA, `concurrency` cancels in-progress runs per ref, Node (`24`) and `pnpm` (`packageManager`) versions pinned.
- **Jobs:**
  1. **`verify`:** Fetch full history, run `pnpm install --frozen-lockfile`, scan the checked-out history including root commits and merge diffs with `gitleaks git --redact`, then run `pnpm verify`. Cache Hardhat artifacts keyed on contracts config (`packages/contracts/**`).
  2. **`build`:** Same setup, `pnpm build`.
  3. **`e2e` (active when UI/browser demo suite is present):** Playwright, Chromium, `forbidOnly: true`, `retries: 2` on CI.

---

## 4. Supply Chain & Dependency Hygiene

- `pnpm install --frozen-lockfile` everywhere in CI and reproducible builds; `packageManager` pinned in root `package.json`.
- Dependency install scripts blocked by default: `pnpm-workspace.yaml` maintains a minimal `onlyBuiltDependencies` allowlist for packages that genuinely require native build steps.
- Dependabot: weekly npm version PRs (minor/patch grouped, majors solo), daily grouped lockfile-only security updates, and weekly SHA-pinned GitHub Actions updates.
- Security advisory floors in root `pnpm.overrides` must use semver ranges (`^x.y.z`), never exact pins, so Dependabot security updates can resolve cleanly.

---

## 5. Merging & Branch Rules

- Never commit directly to `main` once branch protection is enabled; every change goes through a PR (opened as a draft until ready).
- Configure a branch ruleset on `main` requiring a PR, required status checks (`verify`, `build`, and `e2e` when active), and blocking force-pushes.
- Merge only on green CI for the exact head SHA, one merge at a time, keeping `main` green before the next merge.
- Do not commit QA reports or screenshots into the repository; attach them in the PR description.

---

## 6. Git Hooks (`.husky/pre-commit`)

- Root Husky `pre-commit` runs `pnpm exec lint-staged`, covering every package and app in the monorepo.
- `lint-staged` executes:
  - `biome check --write --no-errors-on-unmatched` on staged `*.{js,ts,tsx,jsx,json,css}` files.
  - `gitleaks protect --staged --redact` on staged changes.
- **Never** run `git commit --no-verify`, `HUSKY=0`, or any hook bypass. Always fix the root cause.

---

## 7. Secret & Runtime Hygiene

- Gitignore `.env` and `.env.*`; commit only `.env.example`.
- Zero API keys, private keys, tokenized RPC URLs, or JWTs in source code, fixtures, tests, or docs. Gitleaks scans all files.
- **Never** place secrets behind client-exposed env prefixes (`VITE_`, `NEXT_PUBLIC_`).
- Validate all required environment variables fail-closed at startup (e.g., `apps/api/src/env.ts` with Zod); never fall back to default secrets.
- Strip EXIF and GPS metadata from any user-uploaded media if uploads are introduced.
- **Never** hard-code volatile facts (live token prices, live block counts, mutable dates) in code or documentation.

---

## 8. Testing Split

- **Unit Tests (`pnpm test:ci`):** Colocated `*.test.ts` files run with Vitest. Must be 100% deterministic and offline using in-memory fakes (including Vercel AI SDK `MockLanguageModel` from `ai/test` for `ToolLoopAgent` and model-provider logic).
- **Integration / Live Tests (`*.integration.test.ts`):** Any test requiring an RPC node, external database, or live API lives outside `test:ci` (e.g., Hardhat Ignition/viem tests under `packages/contracts/test/*.integration.test.ts`).
- **Agent Coverage Focus:** Unit-test every collector, `ToolLoopAgent` tool and `AI_NoOutputGeneratedError` fallback path, citation validator (`sourceUrl` enforcement), and portfolio/constitution math.
- **Coverage & Slither:** Coverage thresholds and Slither are added as CI jobs once the test suite stabilizes; coverage threshold numbers are intentionally left unset here rather than invented.

---

## 9. Hackathon Mode (Mandatory vs. Deferrable)

### Never Waived (Even Under Deadline)
- Biome (`pnpm lint`)
- TypeScript (`pnpm typecheck` / `tsc --noEmit`)
- Offline Vitest unit suite (`pnpm test:ci`)
- Smart contract lint, tests, and build (`pnpm contracts:verify`) whenever contracts exist/change
- `.env*` gitignored + `.env.example` committed
- Gitleaks secret scanning (`protect --staged` + `git`)
- Zero secrets behind client-exposed prefixes (`VITE_`)
- Husky hooks intact (never `--no-verify` or `HUSKY=0`)
- Public repository with MIT `LICENSE`

### May Be Deferred Until Post-Submission (Still Run, Fix Blockers, Leave Nits)
- `knip` dead-code cleanups and `jscpd` duplication refactors
- Broad Playwright E2E test matrix (beyond the 1-pass visual audit)
- Formal Vitest coverage threshold enforcement
- Dependabot configuration
- Semgrep and Slither as non-blocking reports
- Gas optimization reports

---

## 10. Smart Contracts Quality Bar

These rules apply whenever the repository contains Solidity contracts (carried from Tidepool; not yet production-proven):
- **Lint:** `solhint "contracts/**/*.sol"` extending `solhint:recommended`, enforcing pinned compiler `0.8.29`. `.solhintignore` excludes Foundry-style `test/**/*.t.sol` (so `testFuzz_*` naming remains clean) and vendored upstream files if needed.
- **Compile & Test:** `hardhat test` (Foundry-style Solidity unit + fuzz tests + `node:test`/`viem` integration tests) and `hardhat build` with optimizer enabled (`runs: 200`, `evmVersion: "paris"`). Appended to root `pnpm verify` via `pnpm contracts:verify`.
- **State-Changing Coverage:** Every state-changing contract path must have a Hardhat test (plus fuzz invariants on bounds/floor/slippage).
- **Deployment Discipline:** Deploy via Hardhat Ignition modules (`ignition/modules/`), not ad-hoc deploy scripts.
- **CI Caching:** Cache Hardhat artifacts keyed on `packages/contracts` config files.
- **Static Analysis:** Add Slither as a CI job once the contract suite is stable.
