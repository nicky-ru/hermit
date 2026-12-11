# Hermit UI Design Contract — **H1: Shell & Coral Desk**

**Locked Aesthetic:** **H1: Shell & Coral Desk** (Hermit) paired with **Tidepool Style A: Nordic Fjord**.
Grounded in `VoltAgent/awesome-design-md` (`claude/DESIGN.md` warm editorial restraint × `coinbase/DESIGN.md` Base financial clarity): Tidepool is the cool coastal water rail, and Hermit is the warm shell & coral crab living inside it.

Every UI change in `apps/web` must conform to all 9 sections of this contract.

---

## 1. Visual Theme & Atmosphere

- **Tone:** Calm, institutional RWA market-structure research desk paired with a clean coastal cross-chain settlement rail.
- **Forbidden Visual Patterns:**
  - Zero glowing radial gradients or ambient blur orbs.
  - Zero neon blobs, glassmorphism, or dark-mode cyber themes.
  - Zero SaaS hero marketing banners, feature-card grids, or decorative illustrations competing with live financial telemetry.

---

## 2. Semantic Tokens (`apps/web/src/styles/tokens.css`) & 60-30-10 Color Discipline

All colors are consumed exclusively through CSS custom properties in `apps/web/src/styles/tokens.css`. Never hardcode Tailwind `zinc`, `slate`, `gray`, or raw hex values inside React components.

| Proportion / Role | Token | Hex | Strict Usage |
| :--- | :--- | :--- | :--- |
| **60%** Canvas | `--bg-canvas` | `#F9F7F3` | Shell Limestone — primary page background |
| **30%** Panel Surface | `--bg-panel` | `#FFFFFF` | Cards, data tables, drawers, modal surfaces |
| **30%** Strip Surface | `--bg-strip` | `#F1EDE4` | Wet Sand — table headers, KPI strips, telemetry sub-bars, banners |
| Hairline Border | `--border-hairline` | `#DFD9CC` | Shell Hairline — `1px` borders separating panels, rows, and cells |
| Primary Ink | `--ink-primary` | `#141923` | Deep Maritime Ink — headings, figures, primary copy |
| Muted Ink | `--ink-muted` | `#5E605B` | Labels, metadata, secondary captions, timestamps |
| **10%** Hermit Accent | `--accent-hermit` | `#D94E1F` | Hermit Coral — primary CTA, active tab indicator, trace badge, top-rule accents only |
| Hermit Accent Hover | `--accent-hermit-hover` | `#B93E14` | Hover state for primary Coral CTA |
| Hermit Soft Wash | `--accent-hermit-soft` | `#FDF1EC` | Subtle background wash for active trace tags / selected coral pills |
| Base Rail Blue | `--accent-rail-blue` | `#0052FF` | Strictly for Base network badges and Base settlement links |
| Tidepool Rail Cyan | `--accent-rail-cyan` | `#0891B2` | Strictly for Tidepool cross-chain rail badges and ~5s sweep chips |
| Positive Signal | `--signal-pos` | `#047857` | Positive PnL, favorable spread, ready/settled states |
| Negative Signal | `--signal-neg` | `#B91C1C` | Negative PnL, `AVOID` stance, revert/error states |
| Warning Signal | `--signal-warn` | `#B45309` | Stale-NAV off-hours banner, cooldown, caution states |

```css
:root {
  --bg-canvas: #F9F7F3;
  --bg-panel: #FFFFFF;
  --bg-strip: #F1EDE4;
  --border-hairline: #DFD9CC;
  --ink-primary: #141923;
  --ink-muted: #5E605B;
  --accent-hermit: #D94E1F;
  --accent-hermit-hover: #B93E14;
  --accent-hermit-soft: #FDF1EC;
  --accent-rail-blue: #0052FF;
  --accent-rail-cyan: #0891B2;
  --signal-pos: #047857;
  --signal-neg: #B91C1C;
  --signal-warn: #B45309;
}
```

---

## 3. Modest-Weight Typography

- **Font Families:**
  - **UI & Editorial Headings:** `Geist` (`'Geist', -apple-system, BlinkMacSystemFont, sans-serif`)
  - **Numeric & On-Chain Data:** `Geist Mono` (`'Geist Mono', ui-monospace, SFMono-Regular, monospace`)
- **Mandatory `tabular-nums`:** `font-variant-numeric: tabular-nums;` is required on every price, spread, bps figure, allocation weight, PnL figure, block number, timestamp, and truncated address/hash.
- **Weight Discipline:** Display and section headings use modest weights **`400`–`500`** (optional `600` strictly on compact table headers or button labels). **Never** use bombastic `700`/`800` display hype titles.

---

## 4. Asymmetric Layout Rhythm & 2 Tight Views

The application consists of exactly **2 tight views** with zero marketing bloat:

### View 1: Public Track-Record & Research Desk (`/`)
1. **48px Telemetry Bar:**
   - Hermit wordmark and coral hermit crab emblem.
   - Clickable ERC-8004 `agentId` pill linking directly to `8004scan.io`.
   - Live market-hours status pill (`NYSE Open` vs. `Stale-NAV / Off-Hours`).
   - Primary Coral CTA button: `"Buy & Watch Playground"`.
   - Below the bar, lead with Hermit’s ability to act on its research. Show the Base Sepolia treasury and its linked address, available holdings, P&L and rebalance evidence beside the introduction. Follow with the research tiers and a labeled sample signal. Use the tidepool photo by default, play the crab animation only on request, and respect reduced-motion settings for the signal reveal.
2. **4-Cell KPI Strip:**
   - Four equal `KpiCell` compartments separated by `1px` `--border-hairline` dividers (e.g., Treasury NAV, Realized / Marked PnL, Active Epoch & Rebalance Status, x402 Paid Requests / Sweep Volume).
3. **7 / 5 Asymmetric Main Grid:**
   - **Left (7 columns):** Live Base Mainnet B20 Dislocation Table (`DataTable`) showing ticker (`NVDAc`, `AAPLc`, `METAc`, `GOOGLc`), Coinbase NAV, Aerodrome spot, spread (bps), staleness/multiplier state, Hermit stance, and clickable `sourceUrl` citations.
   - **Right (5 columns):** `HermitTreasury` Target vs. Live Holdings allocation comparison + `canRebalance()` reason status + latest `ToolLoopAgent` multi-step investigation trace (`AgentTracePanel`) + Tidepool cross-chain rail chip (`--accent-rail-cyan`).
4. **Bottom Tabbed Audit & Blueprint Panel:**
   - **Graded Track Record:** Stage 4 committed call history graded at 1h / 4h / 24h horizons.
   - **Tool Attribution Scoreboard:** Per-tool directional hit rate and attribution (`ToolScoreboard`).
   - **StrategySpec & Fork Guide:** Read-only inspectable JSON `StrategySpec` + quick fork drawer (`BlueprintDrawer`).

### View 2: Judge "Buy & Watch" Playground (`/playground` or full-height drawer)
3-step horizontal execution rail:
1. **Configure Purchase:** Select tier (`$0.05` Ticker Signal or `$0.25` Full Basket Brief) and payment rail (`Unichain Sepolia` via Tidepool or `Base Sepolia` direct).
2. **Authorize x402 Payment:** **1-Click Demo Buyer EOA Sign** (server-funded, IP rate-limited) *or* optional standard EOA wallet connect.
3. **Live Settlement & Proof:**
   - Real-time Pipeline Tracker: `x402 Settled` -> `Tidepool ~5s Sweep` -> `Reactive Rebalance` -> `Holdings Updated`, with clickable UnichainScan, BaseScan, and Reactive Lasna transaction links.
   - Rendered cited intelligence brief + `toolTrace[]`.
   - **1-Click "Rate Brief on ERC-8004"** button submitting verified `proofOfPayment` metadata to `ReputationRegistry`.

---

## 5. 5-Primitive Cap (`apps/web/src/ui/`)

Every screen and component in `apps/web` must compose strictly from these **5 local UI primitives**:

1. `Panel` — surface container (`--bg-panel`, `1px solid var(--border-hairline)`, optional `--bg-strip` header slot and optional `2px` `--accent-hermit` top rule).
2. `KpiCell` — single metric compartment with muted label, `Geist Mono` `tabular-nums` primary value, and semantic delta/sub-label.
3. `DataTable` — hairline-bordered table with `--bg-strip` header row, `tabular-nums` numeric alignment, and responsive horizontal scroll without wrapping hashes.
4. `StatusPill` — compact `1px`-bordered pill supporting semantic variants (`neutral`, `coral`, `rail-blue`, `rail-cyan`, `pos`, `neg`, `warn`).
5. `Button` — flat `6px`-radius button (`primary` using `--accent-hermit` / `--accent-hermit-hover`, `secondary` using `--bg-panel` + `--border-hairline`, `ghost`).

No one-off inline card wrappers or extra primitive components are permitted.

---

## 6. Flat Depth

- **Depth Mechanism:** Contrast comes strictly from `1px` hairline borders (`--border-hairline`) and tonal surface steps (`#FFFFFF` over `#F9F7F3`, `#F1EDE4` for headers/strips).
- **Corner Radius:** Maximum **`6px`** (`rounded-md`).
- **Shadows:** **Zero drop shadows** (`box-shadow: none` everywhere, including drawers, tooltips, and buttons).

---

## 7. State Completeness & Truncation

Every data-driven view and table must explicitly implement all four UI states plus deterministic truncation:
1. **Loading Skeletons:** Structural hairline placeholders matching final cell heights (`--bg-strip` pulse-free or subtle opacity step) while `/api/proof` loads.
2. **Zero-Call Empty State:** Clean factual state when zero briefs or rebalances have occurred yet (no broken charts or `NaN` cells).
3. **Stale-NAV Off-Hours Banner:** Visible `--signal-warn` banner when US equity markets are closed and Coinbase NAV is held stale, clearly explaining `allowOffHoursRebalance` / `PAUSE_OFF_HOURS` behavior.
4. **Error / Degraded State:** Clear retry action and error reason if an API or RPC call fails.
5. **Address & Hash Truncation:** Format every EVM address, tx hash, and `thesisHash` as `0x1234...abcd` in `Geist Mono` with click-to-copy or explorer link. Raw 42-char or 66-char hex strings must never overflow mobile viewports.

---

## 8. Factual Financial Microcopy & Banned List

- **Voice:** Concise, verifiable, source-cited market-structure phrasing.
  - Good pattern: `"NYSE Closed · NAV held"`, `"NVDAc -80 bps vs. Coinbase NAV"`, `"Epoch committed · tx 0x12ab...89ef"`.
- **Strictly Banned:**
  - **Emojis as UI chrome** (use `1.5px` stroke Lucide icons only).
  - **Hype / marketing copy:** *"Supercharge your alpha!"*, *"Next-gen AI trading"*, *"Unlock 10x returns"*, *"Revolutionary"*, *"To the moon"*, or any ungrounded superlative.
  - **Uncited figures:** Every market number displayed in intelligence briefs must trace to a clickable `sourceUrl`.

---

## 9. Agent Build Workflow & Token-Saving Visual Audit

1. **Contract & Primitives First:** Lock `docs/DESIGN.md`, `apps/web/src/styles/tokens.css`, and the 5 primitives in `apps/web/src/ui/` before building pages.
2. **Fixture-First Construction:** Build both `/` and `/playground` completely against deterministic `apps/web/src/fixtures/mock-proof.ts` before wiring live `/api/proof`, `/api/playground/buy`, or `viem`.
3. **Single Batched Playwright Visual Audit:** Capture desktop (`1440x900`) and mobile (`390x844`) screenshots across key states in one batched Playwright run, inspect alignment, contrast, flat depth, and hash truncation, and resolve all findings in one focused pass.
