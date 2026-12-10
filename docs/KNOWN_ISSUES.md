# Known Issues

## 1. Unichain-Side Tidepool `pooled-testnet-004` Sweep Stall

- **Status:** Deferred (non-blocking for Day 2; Hermit's own Base Sepolia <-> Reactive Lasna auto-invest loop is verified live end-to-end in ~2s).
- **Observed Window:** `2026-12-09` (~21:00–21:15 UTC+7).

### Deployed Hermit Contracts

- **Base Sepolia (`84532`):**
  - `HermitTreasury`: `0xE1F20fa481D24cA3d822268d5a4A80CC294d432F`
  - `ReactiveTriggerAdapter`: `0xae1763A1B562dd9C3cE90607146215413Ba64922`
  - `MirroredB20Venue`: `0x93eB067932eB00e988B5835FF3f769170B0BC2dD`
  - `NVDAc`: `0x59a979b61FA74F1Eaa1CD1983FadC716bbce9FDa`
  - `AAPLc`: `0xDd775c8570941Ca5F8FbfaE3c0a1c1BdBd7CCDb2`
  - `METAc`: `0x4e53251ab8c37e2D3f0A826F5C23da352eD95891`
  - `GOOGLc`: `0xAdC75b117B3c9a15Ed043B951882e25BA474465b`
- **Reactive Lasna (`5318007`):**
  - `InvestAutomator`: `0xDd775c8570941Ca5F8FbfaE3c0a1c1BdBd7CCDb2`

### Tidepool `pooled-testnet-004` Forensic Evidence

- `uniVault` (Unichain Sepolia `1301`): `0x85Cd1F81b905223486685Ef4b63000eED1b641e6` (`hasCode: true`), holds `0.6 USDC` (`0x31d0220469e10c4E71834a79b1f276d740d3768F`).
- Unichain Sepolia USDC deposit tx: `0xe074e42cd44a6eefc3e791e924e962581c70be180c9fd9e330c0f08aab3ae604` (block `69972619`, from `0x674a1652788744509a2BD84AAfc4CF88d45ff14f`, `0.6 USDC`). `transfersOut: []`.
- Lasna `TreasuryMandates` (`0x6ecB7EEa969E7F63aA5Bc8e838F8a13155a7cA89`) `setPolicy` tx: `0xf390d8f4d8354e5b5326196fdd263b01820cd352689792f3f6bc617382bfc132` (block `10335761`, revision `1`).
- Lasna `SweepAutomator` (`0xaA61f3508aa04F1dDFfefdCC5EB57CBa2F8cbE26`): `0` recent logs, `0 REACT` contract balance, `0` system debt.
- Lasna `Coordinator` (`0xb86c4579ED55d69008d5Fda30DA3dec1442eA470`): `0` recent logs, `0 REACT` contract balance, `0` system debt.
- Base Sepolia `poolVault` (`0xd980C406Db59eCda7b51C2a4b367b269bF5d7216`): `10 USDC` available.
- Unichain `PooledRouter` (`0x793772AA22092EA4e66c93839a0EE308Da0e9bF2`) & Base `PooledRouter` (`0x1A0332642601307C7Ae4f843AF2c7eaa6435ea97`): `0 ETH` contract balance.

### Hypotheses to Investigate Later

1. Per-vault subscription registration on `SweepAutomator` (whether `004` requires an operator/API registration call for newly created `sourceVault`s rather than wildcard `USDC.Transfer`).
2. Gas reserve funding (`REACT` on Lasna `SweepAutomator`/`Coordinator` or callback proxy ETH deposits on Unichain/Base routers).

### Control Proof (Hermit Base Sepolia <-> Lasna Loop Passed)

- Direct `$0.35` Base Sepolia USDC transfer to `HermitTreasury` triggered Lasna `InvestAutomator` (`lastCallbackAt: 1796825522`) -> Base Sepolia `ReactiveTriggerAdapter` -> `HermitTreasury.rebalance()` (`lastRebalanceAt: 1796825524`, ~2s latency), preserving `$0.100002` `operatingFloor` and acquiring:
  - `NVDAc`: `0.000523918568854203`
  - `AAPLc`: `0.000196590981455614`
  - `METAc`: `0.000084522378961407`
  - `GOOGLc`: `0.00019459262928258`

### Day 3 Read-Only Receipt Smoke

- The existing [Unichain Sepolia payment](https://sepolia.uniscan.xyz/tx/0x0d3c8d11d29371da45fdd7c7b2bc14f0e943bd680d08450d810baf72054d6846) succeeded and transferred 0.25 USDC to the configured merchant vault. The saved brief returned `HOLD` without a weights commitment. Read-only RPC and a copy of the local SQLite ledger were used for this check.
- The vault held 0.85 USDC at the time of the check. The copied ledger contained one confirmed payment, zero indexed Tidepool inflows, and no Base sweep linked to this receipt. A merchant-level Base inflow can be observed separately from a receipt-specific sweep. The pooled route currently provides no receipt-to-sweep linkage to Hermit's indexer. The Playground shows `Pending sweep` until it has that evidence.
- No rebalance was attributed to this receipt. The Base-to-Lasna execution control above remains a separate observation. Older ledger events without indexed epoch metadata can appear in transaction history. They provide too little evidence for the Playground to associate an execution with a committed epoch. Treasury proof lacked complete indexed accounting, so realized and marked PnL were both unavailable.
- The API served the discovery document, registration metadata, profile image, and unpaid x402 challenge. The registration advertised no agent ID, and the read-only feedback URI returned `503` pending registration. Both registry contracts have bytecode on Base Sepolia. Public deployment and profile registration remain dependent on the HTTPS API origin. The configured demo buyer reported zero Base Sepolia ETH, so a live feedback write also needs gas. The existing receipt was used only for reads.
