import type { Grade, MarketMark } from '@hermit/agent-core';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Hex } from 'viem';
import type {
  ResearchObservation,
  ResearchSummary,
} from './research-history.js';
import {
  type CallSnapshot,
  type CheckoutExecution,
  type CheckoutIntent,
  type FeedbackMetadata,
  gradesForCall,
  type PaymentRecord,
  type SignedFeedback,
  type Store,
  type TxRecord,
} from './store.js';
import type { TreasuryValuation } from './treasury-outcome.js';

export function connectPostgres(connectionString: string) {
  return drizzle(
    new Pool({ connectionString, max: 4, connectionTimeoutMillis: 8000 }),
  );
}

type Database = ReturnType<typeof connectPostgres>;
type Executor = Pick<Database, 'execute'>;
const read = async <T extends Record<string, unknown>>(
  db: Executor,
  query: SQL,
) => (await db.execute<T>(query)).rows;
const payload = <T>(row: { data: string }) => JSON.parse(row.data) as T;
const many = async <T>(db: Executor, query: SQL) =>
  (await read<{ data: string }>(db, query)).map(payload<T>);
const one = async <T>(db: Executor, query: SQL) =>
  (await many<T>(db, query))[0];
const insertTx = (db: Executor, tx: TxRecord) =>
  db.execute(sql`
  INSERT INTO tx_history (network, hash, kind, log_index, data)
  VALUES (${tx.network}, ${tx.hash}, ${tx.kind}, ${tx.logIndex ?? -1}, ${JSON.stringify(tx)})
  ON CONFLICT (network, hash, kind, log_index) DO NOTHING`);
const insertCall = (db: Executor, call: CallSnapshot) =>
  db.execute(sql`
  INSERT INTO calls (id, observed_at, market_open, data)
  VALUES (${call.id}, ${call.observedAt}, ${Number(call.isMarketOpen)}, ${JSON.stringify(call)})
  ON CONFLICT (id) DO UPDATE SET data = excluded.data`);

function gradeRows(db: Database, ticker: string | null, market: number | null) {
  return read<{ data: string; call_id: string }>(
    db,
    sql`
    SELECT g.data, g.call_id FROM grades g JOIN calls c ON c.id = g.call_id
    WHERE (${ticker}::text IS NULL OR g.ticker = ${ticker})
      AND (${market}::integer IS NULL OR c.market_open = ${market})
    ORDER BY c.observed_at DESC, g.horizon, g.ticker`,
  );
}

function signedRow(row: {
  hash: Hex;
  serialized: Hex;
  nonce: string;
}): SignedFeedback {
  const nonce = Number(row.nonce);
  if (!Number.isSafeInteger(nonce))
    throw new Error('Signer nonce exceeds safe integer range');
  return { ...row, nonce };
}

export async function openPostgres(
  connectionString: string,
  scope: string,
): Promise<Store> {
  const db = connectPostgres(connectionString);
  try {
    const [row] = await read<{ scope: string }>(
      db,
      sql`SELECT scope FROM deployment_scope`,
    );
    if (row?.scope !== scope)
      throw new Error('Postgres ledger scope does not match this deployment');
  } catch (error) {
    await db.$client.end();
    throw error;
  }
  return {
    close: () => db.$client.end(),
    async claim(name, owner, seconds) {
      const result =
        await db.execute(sql`INSERT INTO leases VALUES (${name}, ${owner}, now() + ${seconds} * interval '1 second')
        ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
        WHERE leases.expires_at <= now()`);
      return result.rowCount === 1;
    },
    async renew(name, owner, seconds) {
      const result =
        await db.execute(sql`UPDATE leases SET expires_at = now() + ${seconds} * interval '1 second'
        WHERE name = ${name} AND owner = ${owner} AND expires_at > now()`);
      return result.rowCount === 1;
    },
    async release(name, owner) {
      await db.execute(
        sql`DELETE FROM leases WHERE name = ${name} AND owner = ${owner}`,
      );
    },
    admitPurchase(buyer) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('hermit.purchase_limits'))`,
        );
        const minute = sql`floor(extract(epoch FROM clock_timestamp()) / 60)::bigint`;
        await tx.execute(
          sql`DELETE FROM purchase_limits WHERE minute < ${minute} - 1`,
        );
        const [counts] = await read<{ total: string; own: string }>(
          tx,
          sql`
          SELECT coalesce(sum(count), 0) AS total,
            coalesce(sum(count) FILTER (WHERE buyer = ${buyer}), 0) AS own
          FROM purchase_limits WHERE minute = ${minute}`,
        );
        if (Number(counts?.total) >= 15 || Number(counts?.own) >= 3)
          return false;
        await tx.execute(sql`INSERT INTO purchase_limits VALUES (${minute}, ${buyer}, 1)
          ON CONFLICT (minute, buyer) DO UPDATE SET count = purchase_limits.count + 1`);
        return true;
      });
    },
    checkout: (id) =>
      one<CheckoutIntent>(
        db,
        sql`SELECT data FROM checkout_intents WHERE id = ${id}`,
      ),
    checkoutForRetry: (digest) =>
      one<CheckoutIntent>(
        db,
        sql`SELECT data FROM checkout_intents
      WHERE data::jsonb ->> 'retryDigest' = ${digest} ORDER BY data::jsonb ->> 'receivedAt', id LIMIT 1`,
      ),
    async reserveCheckout(intent) {
      await db.transaction(async (tx) => {
        const binding =
          await tx.execute(sql`INSERT INTO checkout_retry_keys VALUES (${intent.retryDigest}, ${intent.id})
          ON CONFLICT (digest) DO NOTHING`);
        if (!binding.rowCount) return;
        const inserted =
          await tx.execute(sql`INSERT INTO checkout_intents (id, data) VALUES (${intent.id}, ${JSON.stringify(intent)})
          ON CONFLICT (id) DO NOTHING`);
        if (!inserted.rowCount)
          await tx.execute(
            sql`DELETE FROM checkout_retry_keys WHERE digest = ${intent.retryDigest}`,
          );
      });
    },
    async saveCheckout(intent, previouslyUnsigned = false) {
      const auth = intent.authorization;
      const data = JSON.stringify(intent);
      const result =
        await db.execute(sql`UPDATE checkout_intents SET authorization_id = ${auth?.id ?? null},
        valid_before = ${auth?.validBefore ?? null}, data = CASE
        WHEN ${auth?.validBefore ?? null}::numeric <= extract(epoch FROM now())
          OR EXISTS (SELECT 1 FROM payments WHERE id = ${auth?.id ?? null} AND data::jsonb #>> '{settlement,success}' = 'true')
        THEN (${data}::jsonb #- '{authorization,payload}')::text ELSE ${data} END
        WHERE id = ${intent.id} AND (NOT ${previouslyUnsigned}::boolean OR authorization_id IS NULL)`);
      return result.rowCount === 1;
    },
    async claimCommit(id, block) {
      const result = await db.execute(sql`UPDATE payments SET data =
        (data::jsonb || jsonb_build_object('commitAttemptBlock', ${block.toString()}::text, 'durableCommit', true))::text
        WHERE id = ${id} AND data::jsonb ->> 'commitState' = 'pending'
          AND data::jsonb ->> 'commitAttemptBlock' IS NULL`);
      return result.rowCount === 1;
    },
    executions: (pending = false) =>
      many<PaymentRecord>(
        db,
        sql`
      SELECT data FROM payments WHERE data::jsonb -> 'execution' IS NOT NULL
        AND (NOT ${pending}::boolean OR (data::jsonb #> '{execution,payout}' IS NULL
          OR (data::jsonb ->> 'commitState' = 'pending' AND data::jsonb -> 'commitExpired' IS NULL)
          OR (data::jsonb #> '{execution,commitment}' IS NOT NULL
            AND data::jsonb #> '{execution,rebalance}' IS NULL
            AND data::jsonb #> '{execution,rebalanceExpired}' IS NULL)))
        ORDER BY CASE WHEN ${pending}::boolean THEN coalesce(data::jsonb #>> '{execution,checkedAt}', '') END,
          data::jsonb ->> 'receivedAt' DESC, id
        LIMIT ${pending ? 1 : 100}`,
      ),
    async saveExecution(id, execution: CheckoutExecution, txs = []) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE payments SET data = jsonb_set(data::jsonb, '{execution}', ${JSON.stringify(execution)}::jsonb)::text
          WHERE id = ${id}`);
        for (const record of txs) await insertTx(tx, record);
      });
    },
    async pruneExpiredAuthorizations(now) {
      await db.execute(sql`UPDATE checkout_intents SET data = (data::jsonb #- '{authorization,payload}')::text
        WHERE valid_before <= ${now} AND data::jsonb #> '{authorization,payload}' IS NOT NULL`);
    },
    pendingCheckouts: () =>
      many<CheckoutIntent>(
        db,
        sql`
      SELECT c.data FROM checkout_intents c LEFT JOIN payments p ON p.id = c.authorization_id
      WHERE c.data::jsonb ->> 'scanFrom' IS NOT NULL AND c.data::jsonb ->> 'failure' IS NULL
        AND coalesce(p.data::jsonb #>> '{settlement,success}', 'false') <> 'true'
      ORDER BY c.data::jsonb ->> 'receivedAt', c.id LIMIT 25`,
      ),
    pendingCommits: () =>
      many<PaymentRecord>(
        db,
        sql`SELECT data FROM payments
      WHERE data::jsonb ->> 'commitState' = 'pending' AND data::jsonb ->> 'commitExpired' IS NULL
        AND data::jsonb -> 'execution' IS NULL
      ORDER BY data::jsonb ->> 'receivedAt', id LIMIT 25`,
      ),
    async expireCommit(id) {
      await db.execute(sql`UPDATE payments SET data = jsonb_set(data::jsonb, '{commitExpired}', 'true')::text
        WHERE id = ${id} AND data::jsonb ->> 'commitState' = 'pending'`);
    },
    payment: (id) =>
      one<PaymentRecord>(db, sql`SELECT data FROM payments WHERE id = ${id}`),
    paymentForProof: (network, hash) =>
      one<PaymentRecord>(
        db,
        sql`
      SELECT data FROM payments WHERE network = ${network} AND tx_hash = ${hash.toLowerCase()}`,
      ),
    paymentForThesis(hash) {
      return one<PaymentRecord>(
        db,
        sql`SELECT data FROM payments
        WHERE lower(data::jsonb #>> '{call,thesisHash}') = ${hash.toLowerCase()}
          AND data::jsonb #>> '{settlement,success}' = 'true' LIMIT 1`,
      );
    },
    savePayment(record, checkoutId) {
      return db.transaction(async (tx) => {
        const id = record.id;
        const result = await tx.execute(sql`INSERT INTO payments VALUES
          (${id}, ${record.settlement.transaction}, ${record.settlement.network}, ${JSON.stringify(record)})
          ON CONFLICT (id) DO UPDATE SET data = excluded.data, tx_hash = excluded.tx_hash
          WHERE payments.data::jsonb #>> '{settlement,success}' <> 'true'`);
        if (!result.rowCount) {
          const prior = await one<PaymentRecord>(
            tx,
            sql`SELECT data FROM payments WHERE id = ${id}`,
          );
          if (!prior) throw new Error('Missing payment after conflict');
          return { payment: prior, written: false };
        }
        if (record.settlement.success) {
          if (checkoutId)
            await tx.execute(sql`UPDATE checkout_intents
            SET data = (data::jsonb #- '{authorization,payload}')::text WHERE id = ${checkoutId}`);
          if (record.call) await insertCall(tx, record.call);
          await insertTx(tx, {
            network: record.settlement.network,
            hash: record.settlement.transaction as Hex,
            kind: 'payment',
          });
        }
        return { payment: record, written: true };
      });
    },
    async recordCommit(record, call, txs) {
      await db.transaction(async (dbTx) => {
        await insertCall(dbTx, call);
        for (const tx of txs) await insertTx(dbTx, tx);
        await dbTx.execute(
          sql`UPDATE payments SET data = ${JSON.stringify({ ...record, commitState: 'recorded' })} WHERE id = ${record.id}`,
        );
      });
    },
    latestCall: (only = false) =>
      one<CallSnapshot>(
        db,
        sql`SELECT data FROM calls
      WHERE NOT ${only}::boolean OR data::jsonb ->> 'commitTx' IS NOT NULL
      ORDER BY observed_at DESC, ordinal DESC LIMIT 1`,
      ),
    calls: () =>
      many<CallSnapshot>(
        db,
        sql`SELECT data FROM calls ORDER BY observed_at DESC, ordinal DESC LIMIT 100`,
      ),
    async grades(ticker = null, marketOpen = null) {
      return (
        await gradeRows(
          db,
          ticker,
          marketOpen === null ? null : Number(marketOpen),
        )
      ).map(payload<Grade>);
    },
    async gradesWithCalls() {
      return (await gradeRows(db, null, null)).map((row) => ({
        ...payload<Grade>(row),
        callId: row.call_id,
      }));
    },
    async activity() {
      const [count] = await read<{ count: string }>(
        db,
        sql`SELECT count(*) FROM tx_history WHERE kind = 'payment'`,
      );
      const observed = await many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history WHERE kind = 'tidepoolSweep'`,
      );
      return {
        paidRequests: Number(count?.count ?? 0),
        observedSweepUsdc: observed.reduce(
          (sum, tx) => sum + BigInt(tx.netFundingUsdc ?? '0'),
          0n,
        ),
      };
    },
    history: () =>
      many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history ORDER BY ordinal DESC LIMIT 100`,
      ),
    async fundingUsdc(treasury, indexedBlock) {
      const rows = await many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history
        WHERE data::jsonb ->> 'netFundingUsdc' IS NOT NULL AND data::jsonb ->> 'treasury' = ${treasury}
        AND (${indexedBlock?.toString() ?? null}::numeric IS NULL OR (data::jsonb ->> 'block')::numeric <= ${indexedBlock?.toString() ?? null})`,
      );
      return rows.reduce(
        (sum, tx) => sum + BigInt(tx.netFundingUsdc ?? '0'),
        0n,
      );
    },
    async trades(treasury, indexedBlock) {
      const rows = await many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history WHERE kind = 'trade' AND data::jsonb ->> 'treasury' = ${treasury}
        AND (${indexedBlock?.toString() ?? null}::numeric IS NULL OR (data::jsonb ->> 'block')::numeric <= ${indexedBlock?.toString() ?? null})
        ORDER BY (data::jsonb ->> 'block')::numeric NULLS FIRST, log_index`,
      );
      return rows.flatMap(({ trade }) => (trade ? [trade] : []));
    },
    async cursor(name) {
      const [row] = await read<{ next_block: string }>(
        db,
        sql`SELECT next_block FROM cursors WHERE name = ${name}`,
      );
      return row ? BigInt(row.next_block) : undefined;
    },
    async saveHistory(name, nextBlock, txs) {
      await db.transaction(async (dbTx) => {
        await dbTx.execute(sql`INSERT INTO cursors VALUES (${name}, ${nextBlock.toString()})
          ON CONFLICT (name) DO UPDATE SET next_block = excluded.next_block
          WHERE cursors.next_block::numeric < excluded.next_block::numeric`);
        for (const tx of txs) await insertTx(dbTx, tx);
      });
    },
    async observe(samples, cutoff) {
      await db.transaction(async (tx) => {
        for (const sample of samples) {
          await tx.execute(sql`INSERT INTO research_observations VALUES (${sample.ticker}, ${sample.bucket}, ${sample.observedAt}, ${JSON.stringify(sample)})
            ON CONFLICT (ticker, bucket) DO NOTHING`);
        }
        await tx.execute(
          sql`DELETE FROM research_observations WHERE observed_at < ${cutoff}`,
        );
      });
    },
    observations(from, ticker = null, limit = null, availableThrough = null) {
      return many<ResearchObservation>(
        db,
        sql`SELECT data FROM research_observations
        WHERE observed_at >= ${from} AND (${ticker}::text IS NULL OR ticker = ${ticker})
          AND (${availableThrough}::text IS NULL OR (observed_at <= ${availableThrough} AND COALESCE(data::jsonb ->> 'collectedAt', observed_at) <= ${availableThrough}))
        ORDER BY bucket, ticker LIMIT ${limit}`,
      );
    },
    async saveTreasuryValuation(treasury, bucket, valuation) {
      await db.execute(sql`INSERT INTO treasury_valuations VALUES
        (${treasury.toLowerCase()}, ${bucket}, ${valuation.observedAt}, ${JSON.stringify(valuation)})
        ON CONFLICT (treasury, bucket) DO NOTHING`);
    },
    treasuryValuations(treasury, from, through) {
      return many<TreasuryValuation>(
        db,
        sql`SELECT data FROM treasury_valuations
        WHERE treasury = ${treasury.toLowerCase()} AND observed_at >= ${from} AND observed_at <= ${through} ORDER BY observed_at`,
      );
    },
    epochRebalances(treasury, network, epoch) {
      return many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history
        WHERE network = ${network} AND kind = 'rebalance' AND data::jsonb ->> 'epoch' = ${epoch}
          AND (data::jsonb ->> 'treasury' IS NULL OR lower(data::jsonb ->> 'treasury') = ${treasury.toLowerCase()})
        ORDER BY (data::jsonb ->> 'block')::numeric, log_index`,
      );
    },
    treasuryEvents(treasury, network, after, through) {
      return many<TxRecord>(
        db,
        sql`SELECT data FROM tx_history
        WHERE network = ${network} AND lower(data::jsonb ->> 'treasury') = ${treasury.toLowerCase()}
          AND (data::jsonb ->> 'block')::numeric > ${after}::numeric
          AND (data::jsonb ->> 'block')::numeric <= ${through}::numeric
          AND (kind = 'trade' OR data::jsonb ->> 'netFundingUsdc' IS NOT NULL)`,
      );
    },
    async saveResearchSummaries(bucket, summaries) {
      await db.transaction(async (tx) => {
        for (const summary of summaries) {
          await tx.execute(sql`INSERT INTO research_summaries VALUES (${summary.ticker}, ${bucket}, ${JSON.stringify(summary)})
            ON CONFLICT (ticker) DO UPDATE SET bucket = excluded.bucket, data = excluded.data
            WHERE excluded.bucket >= research_summaries.bucket`);
        }
      });
    },
    researchSummaries() {
      return many<ResearchSummary>(
        db,
        sql`SELECT data FROM research_summaries ORDER BY ticker`,
      );
    },
    async grade(marks: readonly MarketMark[], markedAt) {
      const cutoff = new Date(
        Date.parse(markedAt) - 25 * 3600000,
      ).toISOString();
      const calls = await many<CallSnapshot>(
        db,
        sql`SELECT data FROM calls
        WHERE observed_at >= ${cutoff} AND data::jsonb ->> 'commitTx' IS NOT NULL`,
      );
      await db.transaction(async (tx) => {
        for (const call of calls)
          for (const grade of gradesForCall(call, marks, markedAt))
            await tx.execute(sql`INSERT INTO grades VALUES
              (${call.id}, ${grade.ticker}, ${grade.horizonHours}, ${JSON.stringify(grade)}) ON CONFLICT DO NOTHING`);
      });
    },
    feedbackSubmission: (paymentId) =>
      one<SignedFeedback>(
        db,
        sql`
      SELECT data FROM feedback_submissions WHERE payment_id = ${paymentId}`,
      ),
    async signedTransaction(operation) {
      const [row] = await read<{ hash: Hex; serialized: Hex; nonce: string }>(
        db,
        sql`
        SELECT hash, serialized, nonce FROM signed_transactions WHERE operation = ${operation}`,
      );
      return row && signedRow(row);
    },
    async pendingTransactions(chain, signer) {
      return (
        await read<{ hash: Hex; serialized: Hex; nonce: string }>(
          db,
          sql`
        SELECT hash, serialized, nonce FROM signed_transactions
        WHERE chain_id = ${chain} AND signer = ${signer} AND NOT confirmed ORDER BY nonce`,
        )
      ).map(signedRow);
    },
    async lastNonce(chain, signer) {
      const [row] = await read<{ nonce: string | null }>(
        db,
        sql`
        SELECT max(nonce) AS nonce FROM signed_transactions WHERE chain_id = ${chain} AND signer = ${signer}`,
      );
      return row?.nonce == null
        ? -1
        : signedRow({ hash: '0x', serialized: '0x', nonce: row.nonce }).nonce;
    },
    async saveSignedTransaction(operation, chain, signer, signed) {
      await db.execute(sql`INSERT INTO signed_transactions (operation, chain_id, signer, nonce, hash, serialized)
        VALUES (${operation}, ${chain}, ${signer}, ${signed.nonce}, ${signed.hash}, ${signed.serialized})
        ON CONFLICT DO NOTHING`);
    },
    async confirmTransaction(hash) {
      await db.execute(
        sql`UPDATE signed_transactions SET confirmed = true WHERE hash = ${hash}`,
      );
    },
    async feedbackMetadata(paymentId, rating) {
      return (
        await read<FeedbackMetadata & Record<string, unknown>>(
          db,
          sql`
        SELECT uri, json FROM feedback_metadata WHERE payment_id = ${paymentId} AND rating = ${rating}`,
        )
      )[0];
    },
    async saveFeedbackMetadata(paymentId, rating, meta) {
      await db.execute(sql`INSERT INTO feedback_metadata VALUES (${paymentId}, ${rating}, ${meta.uri}, ${meta.json})
        ON CONFLICT (payment_id) DO NOTHING`);
    },
  };
}
