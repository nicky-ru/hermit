# Hermit Fork Guide (`FORK_GUIDE.md`)

Hermit is structured as a **dependency-inverted autonomous treasury blueprint**. Every volatile or environment-specific boundary—execution venue, automation trigger, inbound cross-chain cash rail, strategy parameters, domain collectors, and LLM provider—can be swapped without modifying `HermitTreasury.sol` or `@hermit/agent-core`.

---

## 1. Swapping `IStockExecutionAdapter` (`MirroredB20Venue` -> Aerodrome Mainnet or Other DEX)

On Base Sepolia, `HermitTreasury` settles swaps against `MirroredB20Venue.sol` (`NVDAc`, `AAPLc`, `METAc`, `GOOGLc`), which mirrors live Base Mainnet prices via `syncPrices()`.

To execute against live **Aerodrome** pools on Base Mainnet (for non-US deployments) or any other on-chain DEX:

1. **Implement `IStockExecutionAdapter`** (`packages/contracts/contracts/interfaces/IStockExecutionAdapter.sol`):
   - `swapUsdcForStock(address asset, uint256 usdcIn, uint256 minTokenOut, address recipient) external returns (uint256 tokenOut)`
   - `swapStockForUsdc(address asset, uint256 tokenIn, uint256 minUsdcOut, address recipient) external returns (uint256 usdcOut)`
   - `quotePrice(address asset) external view returns (uint256 price6Dec)`
2. **Preserve On-Chain Slippage Safety:** `HermitTreasury` computes `minTokenOut` and `minUsdcOut` on-chain from `target.referencePrices` and `maxSlippageBps`, and accounts for any B20 corporate-action `multiplier()` (falling back to `1e18` via `try/catch` for standard ERC-20s). Your adapter only needs to enforce those `minOut` parameters against the underlying router.
3. **Wire with One Call:** As `HermitTreasury` owner, call:
   ```ts
   await treasury.write.setSwapVenue([aerodromeAdapterAddress]);
   ```
   `HermitTreasury.sol` itself requires zero edits or redeployment.

---

## 2. Swapping Automation via `HermitTreasury.setExecutor()`

`HermitTreasury.sol` contains **zero** imports or inheritance from Reactive Network (`AbstractPayer`, `AbstractReactive`, `ISystemContract`) or Tidepool. It exposes a neutral trigger surface:

- `canRebalance() external view returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch)`
- `rebalance() external` (restricted to `executor`, or overdue permissionless callers when `fallbackDelay > 0`)

### Flagship (Reactive Network)
- `ReactiveTriggerAdapter.sol` on Base Sepolia (`84532`) wraps `AbstractPayer` and calls `treasury.rebalance()`.
- `InvestAutomator.sol` on Reactive Lasna (`5318007`) subscribes to Base Sepolia `USDC.Transfer(to=HermitTreasury)` and `HermitTreasury.WeightsCommitted(...)` and requests callbacks automatically.

### Alternative 1: Chainlink Automation
1. Deploy a minimal adapter implementing `AutomationCompatibleInterface`:
   - `checkUpkeep(bytes calldata)` calls `(bool ready, , , ) = treasury.canRebalance(); return (ready, "");`
   - `performUpkeep(bytes calldata)` calls `treasury.rebalance();`
2. Register the adapter as an Upkeep and call `treasury.setExecutor(upkeepAdapterAddress)`.

### Alternative 2: Gelato Automate / Web3 Functions
1. Configure a Gelato task polling `treasury.canRebalance()` and executing `treasury.rebalance()`.
2. Set `treasury.setExecutor(gelatoDedicatedMsgSender)`.

### Alternative 3: Off-Chain Cron / Worker (or Permissionless Fallback)
- **Dedicated EOA Worker:** Run a scheduled worker that polls `canRebalance()` over RPC and submits `rebalance()` from a dedicated EOA set via `treasury.setExecutor(workerAddress)`.
- **Permissionless Escape Hatch:** Optionally set `treasury.setFallbackDelay(seconds)` (`> 0`) so any external keeper can call `rebalance()` if the primary executor misses a window.

---

## 3. Swapping Inbound Cash Rails & Tidepool Config

`HermitTreasury` accepts standard ERC-20 `USDC` from any source.

### Swapping Tidepool `pooled-testnet-003` -> `pooled-testnet-004` (or Custom Deployment)
All Tidepool addresses live in a single manifest: `packages/base-stocks/src/tidepool/deployments.json` (validated fail-closed by `packages/base-stocks/src/tidepool/config.ts`).

1. Add or update the profile entry (e.g., `"pooled-testnet-004"`) in `packages/base-stocks/src/tidepool/deployments.json` with:
   - Base Sepolia (`84532`): `usdc`, `callbackProxy`
   - Unichain Sepolia (`1301`): `usdc`, `pooledRouter`
   - Reactive Lasna (`5318007`): `system`, `treasuryMandates`, `sweepAutomator`
2. Set `TIDEPOOL_PROFILE=pooled-testnet-004` in `.env`.
3. Preview and execute the 2-transaction direct onboarding (`PooledRouter.createMerchantVault()` -> `TreasuryMandates.setPolicy(...)`):
   ```sh
   pnpm --filter @hermit/contracts exec tsx scripts/onboard-tidepool.ts --dry-run
   pnpm --filter @hermit/contracts exec tsx scripts/onboard-tidepool.ts
   ```
   *(Supports `--via-api` if your target Tidepool deployment exposes a merchant onboarding endpoint.)*

### Skipping Tidepool (Direct Base x402 / Single-Chain)
1. Configure the embedded `@x402/evm` facilitator (`apps/api/src/x402-facilitator.ts`) to accept Base only (`eip155:84532` testnet or `eip155:8453` mainnet) with `payTo = HERMIT_TREASURY_ADDRESS`.
2. Direct EIP-3009 USDC settlements land straight in `HermitTreasury`. When `usdc.balanceOf(treasury) >= operatingFloor + investThreshold`, your configured `executor` triggers `rebalance()` with zero contract changes.

---

## 4. Swapping `StrategySpec`, Collectors, Domain Plugin & `HERMIT_LLM_PROVIDER`

### Tuning `StrategySpec`
Edit `packages/base-stocks/src/strategy.default.json` (validated at startup against `@hermit/agent-core`'s Zod `StrategySpec` schema) to customize:
- Tracked basket tickers and token addresses
- Market-open vs. off-hours dislocation entry/exit thresholds (bps)
- Maximum single-asset allocation weight & stale-NAV threshold minutes
- Enabled Stage 1 `SignalCollector` plugins (`NavCollector`, `AerodromeCollector`, `DislocationCollector`)
- Enabled Stage 3 `ToolLoopAgent` tools (`inspectPoolDepth`, `checkCorporateActions`, `searchCatalystNews`, `queryTrackRecord`)

### Swapping the LLM Provider
`packages/agent-core/src/model-provider.ts` routes models from environment variables without code edits:
- Set `HERMIT_LLM_PROVIDER` to `google`, `openrouter`, `openai`, or `anthropic`.
- Set `HERMIT_LLM_MODEL` to any model supported by that provider and supply the corresponding API key in `.env`.

### Swapping the Entire Asset Domain
`@hermit/agent-core` is **100% chain-agnostic** (verified alongside the `packages/coingecko-solana` stub). To fork Hermit for another asset class (e.g., Solana long-tail tokens):
1. Create a new domain package implementing `SignalCollector` and domain tools.
2. Reuse `@hermit/agent-core`'s `StrategySpec`, citation validator (`sourceUrl` enforcement), deterministic gate, `ToolLoopAgent` + `AI_NoOutputGeneratedError` fallback guard, and Stage 4 `OutcomeGrader` unmodified.

---

## 5. Documented V2 Roadmap

1. **Closed-Loop Self-Learning Brain:** Online multiplicative-weights auto-reweighting and auto-pruning of low-alpha signal collectors, reflective Calibration Memory built from Stage 4 graded misses, and bounded autonomous tuning of `StrategySpec` corridors.
2. **Reference Trigger Adapters:** Ship `ChainlinkUpkeepAdapter` and off-chain worker packages alongside `ReactiveTriggerAdapter`.
3. **ERC-8004 `ValidationRegistry` (`0x8004Cb1BF31DAf7788923b405b754f57acEB4272`):** Independent zkTLS/TEE attestation of Base Mainnet API/DEX snapshots plus an automated outcome-grading oracle posting `0–100` calibration scores on-chain.
4. **Non-US Base Mainnet Launch & Ecosystem Distribution:** Swap `IStockExecutionAdapter` to live Aerodrome B20 pools, mirror ERC-8004 identity on Base Mainnet (`0x8004A1...`), list on x402 Bazaar, publish a `@coinbase/agentkit` ActionProvider for buyer agents, and evaluate a revenue-subsidized co-investment vault.

## 6. Deploying the Desk

Use the [deployment runbook](DEPLOYMENT.md) for Vercel Services, Neon, the private worker, and migration and rollback. For the SQLite reference, set `SQLITE_PATH` to a writable local volume and run these commands from the repository root in separate processes.

```sh
pnpm --filter @hermit/api start
pnpm --filter @hermit/api worker
pnpm --filter @hermit/web dev
```

The Vite dev proxy forwards same-origin browser requests to the local API. Run `pnpm --filter @hermit/web dev:fixtures` to use deterministic fixtures.
