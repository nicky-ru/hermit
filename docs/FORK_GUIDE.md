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

## 6. Deploying the Day 3 Desk

Run the frontend on Vercel and the Express API on a long-lived Node 24 host. The API maintains one SQLite checkout ledger and runs the chain indexer continuously. Keep one API process per ledger on a persistent volume, with the Brain and demo buyer keys in the host's secret store. Restore the existing ledger with SQLite's online backup command if carrying over receipts. Use a dedicated funded Base Sepolia demo buyer address distinct from the ERC-8004 owner.

1. On the API host, install with `pnpm install --frozen-lockfile`. Set the variables in `.env.example`, including an absolute `SQLITE_PATH` on the persistent volume and `PUBLIC_BASE_URL` equal to the public HTTPS API origin. Start `pnpm --filter @hermit/api start` under the host's process manager. The server listens on loopback. Terminate HTTPS on the same host and reverse proxy to its `PORT`. For example, in Caddy:

   ```caddyfile
   api.example.com {
     reverse_proxy 127.0.0.1:3001
   }
   ```

   Serve `/api`, `/x402`, `/discovery`, and `/.well-known` from the same API. Preserve x402 headers, `HERMIT-PAYMENT-RETRY`, and `Retry-After`. Avoid caching purchase, feedback, or proof responses. The built-in demo rate limiter uses the connection IP by default. Apply per-client limits at the ingress when serving through a reverse proxy.

2. In Vercel use the `apps/web` root, enable access to the monorepo root, and select Node 24. Set `HERMIT_API_ORIGIN` to the HTTPS API origin before the Vercel build. [`apps/web/vercel.ts`](../apps/web/vercel.ts) routes `/playground` to the app and forwards the JSON API, x402, and discovery routes. ERC-8004 metadata is served from the API hostname because Vercel reserves `/.well-known`. [Vercel rewrites](https://vercel.com/docs/routing/rewrites)

3. Probe both public web routes and `GET /api/proof`. `GET /x402/brief` should return `402` and a `PAYMENT-REQUIRED` header without submitting a payment. For local development use `pnpm --filter @hermit/web dev` with the local API, or `pnpm --filter @hermit/web dev:fixtures` for deterministic data.

### Register and verify the Base Sepolia profile

With the API public, set the same `PUBLIC_BASE_URL` in the shell or local `.env`. Keep `ERC8004_AGENT_ID` unset for initial registration. Use the Hardhat keystore signer for the profile owner.

```sh
pnpm --filter @hermit/contracts exec tsx scripts/register-erc8004.ts
pnpm --filter @hermit/contracts exec tsx scripts/register-erc8004.ts --apply
```

The first command reads metadata, the profile image, and chain ID. The second command prints the broadcast hash and waits for the `Registered` event. If waiting fails after broadcast, look up the printed transaction to recover the agent ID before running any further register command. Set `ERC8004_AGENT_ID` on the API host and restart the service. Then run the script with `--verify=<agent-id>` to check the on-chain `tokenURI` and the advertised registration. Verify the agent link in the desk opens its [Base Sepolia profile on 8004scan](https://testnet.8004scan.io/).

### Verify paid feedback and the execution record

- A read-only smoke uses the existing receipt, the receipt's chain explorer, and `GET /api/proof`. With an agent ID configured, `GET /api/feedback/payload/<chain-id>/<tx-hash>/<rating>` serves the public metadata for a confirmed receipt. Before registration it returns `503`.
- To exercise the on-chain write after deployment, make an explicitly authorized demo purchase, leave its original browser session open, and use **Rate brief on ERC-8004**. The API authenticates the original checkout key, verifies the confirmed receipt in SQLite, signs as the original demo payer, and submits the metadata URI and its Keccak-256 hash. Compare the BaseScan `NewFeedback` event, JSON `proofOfPayment`, and the 8004scan profile. The demo payer needs Base Sepolia ETH for the feedback transaction even if the purchase settled on Unichain.
- A confirmed x402 receipt proves payment. Use a source-linked on-chain event for a receipt-specific Tidepool sweep, a Base Sepolia commitment transaction for a committed thesis, and the indexed `RebalanceExecuted` event for the corresponding epoch. A pooled Base inflow alone cannot identify which Unichain receipt funded it. Use the direct Base rail to demonstrate settlement independently of Tidepool, and keep `HOLD`, pending sweeps, and unavailable PnL visible when those are the observed states.
