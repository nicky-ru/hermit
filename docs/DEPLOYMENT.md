# Deploy Hermit with Vercel Services and Neon

## Project and preview

1. Confirm the Vercel team, project, and billing plans before provisioning Neon. Set the project root to the repository root, enable [Vercel Services](https://vercel.com/docs/services), select Node 24, and keep the pnpm version declared in the manifests. Check the linked project with `vercel project inspect --json` and the release with the installed CLI. Use `vercel deploy --environment preview` to create a preview. When the CLI requires the first deployment to target Production, coordinate that read-only bootstrap before deploying.
2. Provision Neon through the [Vercel Marketplace](https://vercel.com/marketplace/neon/neon). Use independent databases and credentials for production and preview. Set `DATABASE_URL` to the corresponding TLS-enabled pooled Postgres URL and `HERMIT_DB_SCOPE` to `preview` or `production`. The migration labels the database and the API checks the label on startup. Keep signer keys and RPC credentials in the matching Vercel environment. Use distinct preview and production signer addresses and dedicated wallets for both. Retain exclusive control of each signer nonce space, including during CLI operations.
3. Set the remaining API environment variables from [the example](../.env.example). Production requires `PUBLIC_BASE_URL` to be the stable public HTTPS ingress. Preview can use an isolated HTTPS alias or let the API derive the origin from `VERCEL_URL`. Leave `HERMIT_WRITES_ENABLED=0` through preview verification and production setup. Set `HERMIT_MAINTENANCE_ENABLED=0` on an empty production bootstrap until the import has reconciled. Before enabling writes, configure the authorized production signers separately from read-only preview. Set the variables for the API and worker. The metadata build uses only public origin and registration settings. Browser calls use the same-origin service routes.
4. Migrate the empty preview database and deploy. Use deterministic tests with local Postgres for writes and use the preview for unpaid and read-only probes. Set `CRON_SECRET` (random string of at least 16 characters) in Vercel environment variables so the hourly `schedules.indexer` Vercel Schedule (`0 * * * *` with `5` minutes of jitter) can invoke `POST /api/internal/maintain` on production deployments (requests without a matching `Bearer` token fail closed with `401`). Exercise the same worker locally or against an isolated preview database from a private runner with `pnpm --filter @hermit/api worker --once`. Manage and inspect the static schedule from the linked project with `vercel schedules list`, `vercel schedules invoke indexer`, and `vercel schedules disable indexer`. [Vercel Schedules](https://vercel.com/docs/schedules)

The root [Vercel configuration](../vercel.json) exposes only the listed paths. The Vite service ships a static browser client, which calls the API on the same public origin. The scheduled worker and API each connect directly to Postgres and chain RPCs. There are no server-to-server Service calls and no bindings to configure. Run `vercel dev --local` from the repository root to exercise public routing locally. The standalone `pnpm --filter @hermit/web dev` uses a development proxy to the local Express process. `HERMIT_API_ORIGIN` overrides that standalone development target.

From an external client, check `/`, `/playground`, referenced `/assets/` files, `/api/proof`, and `/discovery/resources`. Check `GET /x402/brief` and a known `GET /x402/signal/<ticker>` for `402`, `PAYMENT-REQUIRED`, canonical public URLs and `Cache-Control: no-store`. A malformed or missing key on preview should produce a client error or the deployment's disabled response. Exercise `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`, and `Retry-After` through the service proxy only with deterministic tests or a separately authorized paid smoke. Request `/internal/maintenance`, `/api/admin`, and `/api/worker` and verify the public ingress does not route them. When protection is enabled, repeat the public route checks through the authorized preview bypass and check the eventual stable ingress as an anonymous visitor.

The web service negotiates `GET /` and `HEAD /` by the `Accept` header. Verify `text/html` and `text/markdown` in both request orders, with `Vary: Accept` on both responses. Check `*/*` for HTML and `text/markdown;q=0, text/html` for HTML. The Markdown body should match `GET /llms.txt`. Follow the catalog link to an unsigned payment challenge before testing any signed calls.

## Checkout-triggered Tidepool recovery

Set the server-only `TIDEPOOL_SWEEP_PRIVATE_KEY` for each write-enabled environment that should run the fallback. Fund this dedicated wallet with native Lasna REACT, keep its nonce space exclusive to the API, and use a different wallet for preview, production, and manual recovery.

A newly confirmed Unichain x402 transfer to `UNI_VAULT_ADDRESS` creates a checkout execution record. The API returns the paid brief while the private worker resumes the execution. The worker resolves the automator from the Tidepool coordinator and uses the signer journal to recover the same two drain operations across restarts.

The worker verifies the match opened by the checkout's own drain and the matching Base router evidence and USDC transfer to the treasury. It commits a fresh saved `UPDATE_WEIGHTS` thesis after that payout, when the treasury has sufficient deployable cash and the treasury and Reactive cooldowns have cleared. Set `INVEST_AUTOMATOR_ADDRESS` to enable commitment readiness checks and callback verification. `/api/proof` groups the payment, sweep, commitment, callback, and matching epoch's rebalance receipts under `executions`. The match links the helper to a merchant-level payout from pooled funds.

Use Tidepool's separate permissionless `drainQueue()` recovery for direct vault transfers or queued work after both checkout operations are exhausted. A timed-out or failed sweep leaves the confirmed brief available. A `HOLD` brief can still fund a sweep and leaves the current weights in place.

## Migration

Set the target's `DATABASE_URL` and `HERMIT_DB_SCOPE` in the shell from the selected environment's secret store. The database operator needs DDL rights for migrations. Do not use production credentials for the integration suite.

```sh
pnpm --filter @hermit/api db migrate
```

Before an approved cutover, stop intake and the source worker. Wait for active HTTP requests and any chain writers to finish or record their last known state. Take an immutable, private SQLite online backup, which includes committed WAL contents. Keep the source available read-only. The following commands assume the SQLite paths are absolute.

```sh
umask 077
sqlite3 -readonly "$SQLITE_PATH" ".backup '$HERMIT_SQLITE_BACKUP'"
chmod 400 "$HERMIT_SQLITE_BACKUP"
pnpm --filter @hermit/api db import "$HERMIT_SQLITE_BACKUP"
pnpm --filter @hermit/api db reconcile "$HERMIT_SQLITE_BACKUP"
```

Rerun the import with the same snapshot while target writes are disabled. Reconciliation compares row counts, keys, and values in an isolated target ledger and aborts on divergence. Captured JSON text preserves auth payloads, saved research, exact decimal amounts, block heights, and epochs. Legacy feedback bytes are reconstructed only when they match the hash in the saved signed transaction. A mismatch stops the migration. Keep imported private ledger records and backups out of previews, deployment artifacts, and logs.

Confirm the [known Unichain Sepolia receipt](https://sepolia.uniscan.xyz/tx/0x0d3c8d11d29371da45fdd7c7b2bc14f0e943bd680d08450d810baf72054d6846) independently with a read-only RPC. Compare the successful 0.25 USDC Transfer, the saved HOLD brief, and the absence of a receipt-linked Tidepool sweep. Preserve the pending sweep status and unavailable PnL until the index establishes complete accounting. A Base commitment requires the matching `WeightsCommitted` event. Rebalance confirmation requires separate matching epoch and execution evidence.

Before enabling production writes, approve cutover separately, confirm the old writers are stopped, check the stable ingress and worker, and retain the backup. The first paid smoke, funding, and registry writes each require separate authorization.

## Rollback

Before enabling Postgres writes, turn off the new ingress and worker and resume the previous release on the original SQLite volume. After enabling Postgres writes, first stop intake and workers, take a Neon snapshot or branch, and reconcile pending authorizations, signed transactions, payments, feedback and checkpoints. Prefer rolling back to a compatible Vercel deployment against the same Postgres ledger. Returning to SQLite after new writes requires a verified reverse transfer of the Postgres changes and a chain reconciliation before restarting a signer. Preserve all retry keys, pending or broadcast transactions, and on-chain feedback URLs. Resuming the old snapshot alone can lose paid orders and leave competing nonce writers. Keep database schema changes compatible across deployments that can still receive traffic.

For a transaction whose broadcast response was ambiguous, query its saved hash and signer nonce, then let the worker retry the signed bytes. Check the corresponding authorization and transfer events for a payment. Investigate a replaced or externally consumed signer nonce before resuming that signer.

## ERC-8004 metadata

The frontend build places the registration JSON and SVG in `dist/.well-known/` as static files. The Services rules select the frontend only for those exact metadata paths. Check them from outside the project on the stable HTTPS origin with direct `GET` requests, no redirects, and JSON and image content types. If Vercel cannot serve those paths, publish the same static files on a stable HTTPS metadata origin, set `ERC8004_METADATA_ORIGIN`, and verify both responses there first. The registration script then checks that origin. [Vercel rewrites](https://vercel.com/docs/routing/rewrites) · [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004)

```sh
pnpm --filter @hermit/contracts exec node --import tsx scripts/register-erc8004.ts
```

This preflight reads metadata, its image, and the Base Sepolia chain ID. After separately authorized registration, capture the agent ID from the transaction, set `ERC8004_AGENT_ID`, rebuild metadata, and run the script with `--verify=<agent-id>` against the same origin.

Use a durable public domain for feedback URIs. If configured, `ERC8004_FEEDBACK_ORIGIN` must serve the API's `GET /api/feedback/payload/:chainId/:txHash/:value` path. Keep each historical domain and path serving the stored bytes even after changing either origin. The payload uses the byte sequence hashed before signing, including the original embedded endpoint. For authorized live feedback, verify the Keccak-256 of the downloaded bytes against the Base Sepolia registry event. The demo payer needs Base Sepolia ETH even if its original purchase settled on Unichain.

## Verification commands

```sh
pnpm verify
pnpm build
HERMIT_LIVE_TEST=0 pnpm --filter @hermit/api test:integration
```

Set `HERMIT_TEST_DATABASE_URL` to a disposable local Postgres database with permission to create test schemas to include the two-instance checkout, restart, and frozen feedback tests. Those tests fake chain and model responses. The live paid test is opt-in and excluded from these commands.

## Prior rollout verification

- A read-only production deployment and a protected preview built together with Vercel CLI 68.9.0, Node 24, and separate Neon resources. The validation project has since been removed. Repeat the external checks for the replacement project.
- Anonymous production requests returned `200` for both web routes, a built JavaScript asset, proof, discovery, the registration JSON, and the SVG. Both x402 endpoints returned `402` with `PAYMENT-REQUIRED`, `no-store`, and the production URLs. The worker and admin paths returned `404`. The protected preview returned corresponding results through authenticated Vercel curl with its own canonical origin.
- The private worker ran once against preview Neon using read-only chain calls. In the current setup, the hourly `schedules.indexer` schedule (`0 * * * *`) triggers `POST /api/internal/maintain` with `CRON_SECRET` bearer authentication; use `vercel schedules list`, `vercel schedules disable indexer`, and `vercel schedules invoke indexer` from the linked project to inspect, pause during bootstrap, or manually trigger maintenance after the approved migration and environment update.
- The production metadata preflight verified the direct HTTPS JSON and SVG and checked the Base Sepolia chain ID. The registry remains awaiting registration.
- `pnpm verify` and `pnpm build` passed. The deterministic API suite passed nine tests with one live paid test skipped. The Postgres cases exercised two HTTP instances sharing a retry key, recovery after an ambiguous send, a restart between index pages, and unchanged feedback bytes after a change of origin.
- A read-only SQLite backup reconciled on two consecutive imports into isolated local Postgres. It contained one payment, one call, seven history records, two cursors, and zero rows in the other ledgers. The known Unichain transfer was independently confirmed for 0.25 USDC. The saved result was HOLD, the receipt-linked sweep remained pending, and both deployed PnL fields were null.
