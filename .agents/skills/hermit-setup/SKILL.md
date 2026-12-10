---
name: hermit-setup
description: >-
  Use this skill when setting up, funding, deploying, wiring, onboarding to Tidepool,
  or verifying the Hermit multi-chain contracts on Base Sepolia, Unichain Sepolia,
  and Reactive Lasna.
---

# Hermit Setup, Deployment & Verification Runbook

## 1. Required Deployer EOA Balances

Fund a single deployer EOA before running Ignition or onboarding scripts:

| Chain | Chain ID | Native Gas | Testnet USDC | Purpose |
| :--- | :---: | :--- | :--- | :--- |
| **Base Sepolia** | `84532` | `0.05 ETH` | `5–20 USDC` (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`) | Deploy `BaseSepoliaCore`, fund `ReactiveTriggerAdapter` (`0.02 ETH`), seed `MirroredB20Venue` (`5 USDC`), plus optional `$0.35` direct treasury test |
| **Reactive Lasna** | `5318007` | `5 REACT` | — | Deploy `LasnaAutomator`, run `TreasuryMandates.setPolicy`, fund `InvestAutomator` (`2 REACT`) |
| **Unichain Sepolia** | `1301` | `0.02 ETH` | `2–5 USDC` (`0x31d0220469e10c4E71834a79b1f276d740d3768F`) | Run `PooledRouter.createMerchantVault()` and fund `uniVault` (`$0.60+` for 2-lot Tidepool sweep + Day-2 x402 tests) |

## 2. Store Deployer Key in Hardhat Keystore

Never place `DEPLOYER_PRIVATE_KEY` in plaintext `.env`. Store it in Hardhat 3's encrypted keystore:

```sh
pnpm --filter @hermit/contracts keystore:set DEPLOYER_PRIVATE_KEY
pnpm --filter @hermit/contracts keystore:list
```

Keep `.env` (copied from `.env.example`) for non-deployer runtime config and deployed addresses.

## 3. Deploy & Wire in Order

1. **Deploy Base Sepolia Core** (`NVDAc`, `AAPLc`, `METAc`, `GOOGLc`, `MirroredB20Venue`, `HermitTreasury`, `ReactiveTriggerAdapter`):

   ```sh
   pnpm --filter @hermit/contracts exec hardhat ignition deploy ignition/modules/BaseSepoliaCore.ts --network baseSepolia
   ```

2. **Deploy Reactive Lasna `InvestAutomator`** (pass `HermitTreasury` and `ReactiveTriggerAdapter` from `ignition/deployments/chain-84532/deployed_addresses.json`):

   ```sh
   pnpm --filter @hermit/contracts exec hardhat ignition deploy ignition/modules/LasnaAutomator.ts --network reactiveLasna --parameters '{"LasnaAutomator":{"hermitTreasury":"<HERMIT_TREASURY>","reactiveTriggerAdapter":"<REACTIVE_TRIGGER_ADAPTER>"}}'
   ```

3. **Run Post-Deploy Wiring, Funding & Initial Live Price/Weight Sync** (idempotent; auto-reads `chain-84532` and `chain-5318007` Ignition manifests):

   ```sh
   pnpm --filter @hermit/contracts post-deploy:wire:dry-run
   pnpm --filter @hermit/contracts post-deploy:wire
   ```

4. **Onboard Tidepool** (uses `defaultProfile` in `packages/base-stocks/src/tidepool/deployments.json`, e.g., `pooled-testnet-004`, or override via `TIDEPOOL_PROFILE`):

   ```sh
   pnpm --filter @hermit/contracts onboard:tidepool:dry-run
   HERMIT_TREASURY_ADDRESS=<HERMIT_TREASURY> pnpm --filter @hermit/contracts onboard:tidepool
   ```

## 4. End-to-End Verification & Threshold Math

- `HermitTreasury` defaults: `operatingFloor = $0.10` (`100_000`), `investThreshold = $0.20` (`200_000`), `minTradeNotional = $0.05` (`50_000`) per asset.
- Minimum USDC to trigger a full 4-asset buy from an empty treasury: **`$0.35`** (leaves `$0.10` floor, deploys `$0.25` across `25% / 25% / 20% / 20%` so all 4 swaps exceed `$0.05`).
- For Unichain -> Tidepool sweeps (`grossLot = $0.20`, `minimumNet = $0.19`), send **`$0.60`+ USDC** to `uniVault` so two swept lots exceed `$0.30` in `HermitTreasury` (or pre-seed `$0.15` Base Sepolia USDC into `HermitTreasury`).

## 5. Known Gotchas

- **Coinbase Tokenized Stocks API pagination:** `https://api.coinbase.com/v1/tokenized-stocks?limit=100` returns `{ tokens: [...], next_page_token }` across multiple pages (5 pages / ~478 tokens). Always paginate with `next_page_token` until target symbols are found.
- **Hardhat 3 network helper:** Use `hre.network.getOrCreate(...)` rather than deprecated `hre.network.connect(...)` in scripts.
- **Sandboxed Hardhat runs:** Set `HARDHAT_DISABLE_TELEMETRY=true` to avoid `EPERM` on `~/Library/Application Support/hardhat-nodejs`; live keystore access touches `~/Library/Preferences/hardhat-nodejs`.
- **Base Sepolia public RPC `eth_getLogs`:** `https://sepolia.base.org` enforces a **200-block max range** per `eth_getLogs` request.
- **Reactive Lasna transactions:** Always pass `maxPriorityFeePerGas: 1n` on `reactiveLasna` (`5318007`) transactions.
