import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  GRADE_HOURS,
  type Grade,
  gradeOutcome,
  type Investigation,
  type MarketMark,
  scoreToolDirections,
} from '@hermit/agent-core';
import type {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
} from '@x402/core/types';
import type { Hex } from 'viem';
import type {
  ResearchObservation,
  ResearchSummary,
} from './research-history.js';
import type { TreasuryValuation } from './treasury-outcome.js';

export interface CallSnapshot {
  readonly id: string;
  readonly observedAt: string;
  readonly isMarketOpen: boolean;
  readonly marks: readonly MarketMark[];
  readonly decision: Omit<
    Investigation,
    'assessments' | 'allocationChange' | 'decisionReason'
  > &
    Partial<
      Pick<Investigation, 'assessments' | 'allocationChange' | 'decisionReason'>
    >;
  readonly validUntil?: string;
  readonly thesisHash: Hex;
  readonly commitTx?: Hex;
}

export interface PaymentRecord {
  readonly id: string;
  readonly resource: string;
  readonly retryDigest: string;
  readonly receivedAt: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly body: unknown;
  readonly settlement: SettleResponse;
  readonly commitState: 'none' | 'pending' | 'recorded';
  readonly commitAttemptBlock?: string;
  readonly commitExpired?: boolean;
  readonly durableCommit?: boolean;
  readonly call?: CallSnapshot;
  readonly update?: { call: CallSnapshot; market: string };
  readonly execution?: CheckoutExecution;
}

export interface CheckoutExecution {
  readonly checkedAt?: string;
  readonly payout?: {
    readonly matchId: Hex;
    readonly drainTx: Hex;
    readonly finalizationTx: Hex;
    readonly finalizationBlock: string;
    readonly receipt: TxRecord;
  };
  readonly commitment?: TxRecord;
  readonly callback?: TxRecord;
  readonly rebalance?: TxRecord;
  readonly rebalanceExpired?: boolean;
}

export interface CheckoutIntent {
  readonly id: string;
  readonly fingerprint: string;
  readonly retryDigest: string;
  readonly receivedAt: string;
  readonly resource: string;
  readonly authorization?: {
    readonly id: string;
    readonly terms: PaymentRequirements;
    readonly from: string;
    readonly nonce: Hex;
    readonly validBefore: string;
    readonly payload?: PaymentPayload;
  };
  readonly prepared?: Pick<
    PaymentRecord,
    'body' | 'commitState' | 'call' | 'update'
  >;
  readonly scanFrom?: string;
  readonly transaction?: Hex;
  readonly failure?: string;
}

export interface SignedFeedback {
  hash: Hex;
  serialized: Hex;
  nonce: number;
}

export interface TxRecord {
  readonly network: string;
  readonly hash: Hex;
  readonly kind:
    | 'payment'
    | 'priceSync'
    | 'weightsCommitted'
    | 'funding'
    | 'trade'
    | 'reactiveCallback'
    | 'rebalance'
    | 'tidepoolSweep';
  readonly block?: string;
  readonly epoch?: string;
  readonly swapsCount?: string;
  readonly logIndex?: number;
  readonly treasury?: string;
  readonly netFundingUsdc?: string;
  readonly sourceTxHash?: Hex;
  readonly thesisHash?: Hex;
  readonly trade?: {
    asset: string;
    side: 'buy' | 'sell';
    rawTokens: string;
    rawUsdc: string;
  };
}

function json<T>(row: Record<string, unknown>): T {
  if (typeof row.data !== 'string')
    throw new Error('Missing SQLite JSON payload');
  return JSON.parse(row.data) as T;
}

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, tx_hash TEXT NOT NULL, network TEXT NOT NULL, data TEXT NOT NULL,
      UNIQUE(network, tx_hash)
    );
    CREATE TABLE IF NOT EXISTS checkout_intents (
      id TEXT PRIMARY KEY, authorization_id TEXT UNIQUE, valid_before INTEGER, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS checkout_retry ON checkout_intents (json_extract(data, '$.retryDigest'));
    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY, observed_at TEXT NOT NULL, market_open INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grades (
      call_id TEXT NOT NULL, ticker TEXT NOT NULL, horizon INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (call_id, ticker, horizon), FOREIGN KEY (call_id) REFERENCES calls(id)
    );
    CREATE TABLE IF NOT EXISTS tx_history (
      ordinal INTEGER PRIMARY KEY, network TEXT NOT NULL, hash TEXT NOT NULL, kind TEXT NOT NULL,
      log_index INTEGER NOT NULL, data TEXT NOT NULL,
      UNIQUE(network, hash, kind, log_index)
    );
    CREATE TABLE IF NOT EXISTS feedback_submissions (
      payment_id TEXT PRIMARY KEY REFERENCES payments(id), data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leases (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_limits (minute INTEGER NOT NULL, buyer TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (minute, buyer));
    CREATE TABLE IF NOT EXISTS signed_transactions (
      operation TEXT PRIMARY KEY, chain_id INTEGER NOT NULL, signer TEXT NOT NULL, nonce INTEGER NOT NULL,
      hash TEXT NOT NULL, serialized TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
      UNIQUE (chain_id, signer, nonce)
    );
    CREATE TABLE IF NOT EXISTS feedback_metadata (
      payment_id TEXT NOT NULL REFERENCES payments(id), rating INTEGER NOT NULL,
      uri TEXT NOT NULL UNIQUE, json TEXT NOT NULL, PRIMARY KEY (payment_id)
    );
    CREATE TABLE IF NOT EXISTS research_observations (
      ticker TEXT NOT NULL, bucket INTEGER NOT NULL, observed_at TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (ticker, bucket)
    );
    CREATE INDEX IF NOT EXISTS research_observations_time ON research_observations (observed_at);
    CREATE TABLE IF NOT EXISTS research_summaries (
      ticker TEXT PRIMARY KEY, bucket INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS treasury_valuations (
      treasury TEXT NOT NULL, bucket INTEGER NOT NULL, observed_at TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (treasury, bucket)
    );
    CREATE INDEX IF NOT EXISTS treasury_valuations_time ON treasury_valuations (treasury, observed_at);
    CREATE INDEX IF NOT EXISTS paid_thesis_hash ON payments (lower(json_extract(data, '$.call.thesisHash')));
    CREATE INDEX IF NOT EXISTS treasury_rebalance_epoch ON tx_history (json_extract(data, '$.epoch')) WHERE kind = 'rebalance';
    CREATE TABLE IF NOT EXISTS cursors (name TEXT PRIMARY KEY, next_block TEXT NOT NULL);
  `);

  const readCheckout = db.prepare(
    'SELECT data FROM checkout_intents WHERE id = ?',
  );
  const reserveCheckout =
    db.prepare(`INSERT OR IGNORE INTO checkout_intents (id, data)
    SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM checkout_intents WHERE json_extract(data, '$.retryDigest') = ?)`);

  const writeCheckout = db.prepare(
    `UPDATE checkout_intents SET authorization_id = ?, valid_before = ?, data =
      CASE WHEN CAST(? AS INTEGER) <= unixepoch()
        OR EXISTS (SELECT 1 FROM payments WHERE id = ? AND json_extract(data, '$.settlement.success') = 1)
      THEN json_remove(?, '$.authorization.payload') ELSE ? END
      WHERE id = ? AND (? = 0 OR authorization_id IS NULL)`,
  );
  const clearAuthorization = db.prepare(
    "UPDATE checkout_intents SET data = json_remove(data, '$.authorization.payload') WHERE id = ?",
  );
  const clearExpired = db.prepare(`UPDATE checkout_intents
    SET data = json_remove(data, '$.authorization.payload') WHERE valid_before <= ?
    AND json_type(data, '$.authorization.payload') IS NOT NULL`);
  const readPayment = db.prepare('SELECT data FROM payments WHERE id = ?');
  const writePayment =
    db.prepare(`INSERT INTO payments (id, tx_hash, network, data) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, tx_hash = excluded.tx_hash`);
  const claimCommit =
    db.prepare(`UPDATE payments SET data = json_set(data, '$.commitAttemptBlock', ?, '$.durableCommit', json('true'))
    WHERE id = ? AND json_extract(data, '$.commitState') = 'pending'
    AND json_extract(data, '$.commitAttemptBlock') IS NULL`);
  const writeCall = db.prepare(
    'INSERT INTO calls VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
  );
  const writeGrade = db.prepare(
    'INSERT OR IGNORE INTO grades VALUES (?, ?, ?, ?)',
  );
  const writeTx =
    db.prepare(`INSERT OR IGNORE INTO tx_history (network, hash, kind, log_index, data)
    VALUES (?, ?, ?, ?, ?)`);
  const readCursor = db.prepare(
    'SELECT next_block FROM cursors WHERE name = ?',
  );
  const writeCursor =
    db.prepare(`INSERT INTO cursors VALUES (?, ?) ON CONFLICT(name)
    DO UPDATE SET next_block = excluded.next_block
    WHERE length(excluded.next_block) > length(cursors.next_block)
       OR (length(excluded.next_block) = length(cursors.next_block) AND excluded.next_block > cursors.next_block)`);

  const readGrades =
    db.prepare(`SELECT g.data, g.call_id FROM grades g JOIN calls c ON c.id = g.call_id
    WHERE (? IS NULL OR g.ticker = ?) AND (? IS NULL OR c.market_open = ?)
    ORDER BY c.observed_at DESC, g.horizon, g.ticker`);
  function gradeRows(
    ticker: string | null = null,
    marketOpen: boolean | null = null,
  ) {
    const market = marketOpen === null ? null : Number(marketOpen);
    return readGrades.all(ticker, ticker, market, market);
  }

  const insertTx = (tx: TxRecord) =>
    writeTx.run(
      tx.network,
      tx.hash,
      tx.kind,
      tx.logIndex ?? -1,
      JSON.stringify(tx),
    );
  const insertPayment = (record: PaymentRecord) =>
    writePayment.run(
      record.id,
      record.settlement.transaction,
      record.settlement.network,
      JSON.stringify(record),
    );

  function transaction<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction(() => {
      if (db.prepare('PRAGMA user_version').get()?.user_version !== 0) return;
      const updateGrade = db.prepare(
        'UPDATE grades SET data = ? WHERE rowid = ?',
      );
      const rows = db
        .prepare(`SELECT g.rowid, g.data, c.data AS call
        FROM grades g LEFT JOIN calls c ON c.id = g.call_id`)
        .all();
      for (const row of rows) {
        const grade = json<Grade>(row);
        const directions =
          typeof row.call === 'string'
            ? toolDirections(JSON.parse(row.call) as CallSnapshot, grade.ticker)
            : {};
        updateGrade.run(
          JSON.stringify({
            ...grade,
            toolHits: scoreToolDirections(grade.returnBps, directions),
          }),
          row.rowid ?? null,
        );
      }
      db.exec('PRAGMA user_version = 1');
    });
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    close: () => db.close(),
    claim(name: string, owner: string, seconds: number) {
      return (
        db
          .prepare(`INSERT INTO leases VALUES (?, ?, unixepoch() + ?)
        ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
        WHERE leases.expires_at <= unixepoch()`)
          .run(name, owner, seconds).changes === 1
      );
    },
    renew(name: string, owner: string, seconds: number) {
      return (
        db
          .prepare(`UPDATE leases SET expires_at = unixepoch() + ?
        WHERE name = ? AND owner = ? AND expires_at > unixepoch()`)
          .run(seconds, name, owner).changes === 1
      );
    },
    release(name: string, owner: string) {
      db.prepare('DELETE FROM leases WHERE name = ? AND owner = ?').run(
        name,
        owner,
      );
    },
    admitPurchase(buyer: string) {
      return transaction(() => {
        const minute = Math.floor(Date.now() / 60_000);
        db.prepare('DELETE FROM purchase_limits WHERE minute < ?').run(minute);
        const counts = db
          .prepare(`SELECT SUM(count) AS total, SUM(CASE WHEN buyer = ? THEN count ELSE 0 END) AS own
          FROM purchase_limits WHERE minute = ?`)
          .get(buyer, minute);
        if (Number(counts?.total ?? 0) >= 15 || Number(counts?.own ?? 0) >= 3)
          return false;
        db.prepare(`INSERT INTO purchase_limits VALUES (?, ?, 1) ON CONFLICT(minute, buyer)
          DO UPDATE SET count = count + 1`).run(minute, buyer);
        return true;
      });
    },
    pendingCheckouts() {
      return db
        .prepare(`SELECT c.data FROM checkout_intents c LEFT JOIN payments p ON p.id = c.authorization_id
        WHERE json_extract(c.data, '$.scanFrom') IS NOT NULL AND json_extract(c.data, '$.failure') IS NULL
        AND COALESCE(json_extract(p.data, '$.settlement.success'), 0) = 0 ORDER BY c.rowid LIMIT 25`)
        .all()
        .map(json<CheckoutIntent>);
    },
    pendingCommits() {
      return db
        .prepare(`SELECT data FROM payments WHERE json_extract(data, '$.commitState') = 'pending'
        AND json_extract(data, '$.commitExpired') IS NULL
        AND json_type(data, '$.execution') IS NULL ORDER BY rowid LIMIT 25`)
        .all()
        .map(json<PaymentRecord>);
    },
    expireCommit(id: string) {
      db.prepare(`UPDATE payments SET data = json_set(data, '$.commitExpired', 1)
        WHERE id = ? AND json_extract(data, '$.commitState') = 'pending'`).run(
        id,
      );
    },
    signedTransaction(operation: string) {
      return db
        .prepare(
          'SELECT hash, serialized, nonce FROM signed_transactions WHERE operation = ?',
        )
        .get(operation) as SignedFeedback | undefined;
    },
    pendingTransactions(chainId: number, signer: string) {
      return db
        .prepare(`SELECT hash, serialized, nonce FROM signed_transactions
        WHERE chain_id = ? AND signer = ? AND confirmed = 0 ORDER BY nonce`)
        .all(chainId, signer) as unknown as SignedFeedback[];
    },
    lastNonce(chainId: number, signer: string) {
      const row = db
        .prepare(
          'SELECT MAX(nonce) AS nonce FROM signed_transactions WHERE chain_id = ? AND signer = ?',
        )
        .get(chainId, signer);
      return Number(row?.nonce ?? -1);
    },
    saveSignedTransaction(
      operation: string,
      chainId: number,
      signer: string,
      signed: SignedFeedback,
    ) {
      db.prepare(`INSERT INTO signed_transactions (operation, chain_id, signer, nonce, hash, serialized)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
        operation,
        chainId,
        signer,
        signed.nonce,
        signed.hash,
        signed.serialized,
      );
    },
    confirmTransaction(hash: Hex) {
      db.prepare(
        'UPDATE signed_transactions SET confirmed = 1 WHERE hash = ?',
      ).run(hash);
    },
    feedbackMetadata(paymentId: string, rating: number) {
      return db
        .prepare(
          'SELECT uri, json FROM feedback_metadata WHERE payment_id = ? AND rating = ?',
        )
        .get(paymentId, rating) as FeedbackMetadata | undefined;
    },
    saveFeedbackMetadata(
      paymentId: string,
      rating: number,
      meta: FeedbackMetadata,
    ) {
      db.prepare(
        'INSERT OR IGNORE INTO feedback_metadata VALUES (?, ?, ?, ?)',
      ).run(paymentId, rating, meta.uri, meta.json);
    },
    checkout(id: string) {
      const row = readCheckout.get(id);
      return row ? json<CheckoutIntent>(row) : undefined;
    },
    checkoutForRetry(retryDigest: string) {
      const row = db
        .prepare(`SELECT data FROM checkout_intents WHERE json_extract(data, '$.retryDigest') = ?
        ORDER BY rowid LIMIT 1`)
        .get(retryDigest);
      return row && json<CheckoutIntent>(row);
    },
    reserveCheckout(intent: CheckoutIntent) {
      reserveCheckout.run(
        intent.id,
        JSON.stringify(intent),
        intent.retryDigest,
      );
    },
    saveCheckout(intent: CheckoutIntent, previouslyUnsigned = false) {
      const authorizationId = intent.authorization?.id ?? null;
      const expiresAt = intent.authorization?.validBefore ?? null;
      const data = JSON.stringify(intent);
      return (
        writeCheckout.run(
          authorizationId,
          expiresAt,
          expiresAt,
          authorizationId,
          data,
          data,
          intent.id,
          Number(previouslyUnsigned),
        ).changes === 1
      );
    },
    claimCommit(id: string, block: bigint) {
      return claimCommit.run(block.toString(), id).changes === 1;
    },
    executions(pending = false) {
      return db
        .prepare(`SELECT data FROM payments WHERE json_type(data, '$.execution') IS NOT NULL
        AND (? = 0 OR (json_type(data, '$.execution.payout') IS NULL
          OR (json_extract(data, '$.commitState') = 'pending' AND json_type(data, '$.commitExpired') IS NULL)
          OR (json_type(data, '$.execution.commitment') IS NOT NULL
            AND json_type(data, '$.execution.rebalance') IS NULL
            AND json_type(data, '$.execution.rebalanceExpired') IS NULL)))
        ORDER BY CASE WHEN ? = 1 THEN coalesce(json_extract(data, '$.execution.checkedAt'), '') END,
          rowid DESC
        LIMIT ?`)
        .all(Number(pending), Number(pending), pending ? 1 : 100)
        .map((row) => json<PaymentRecord>(row));
    },
    saveExecution(
      id: string,
      execution: CheckoutExecution,
      txs: readonly TxRecord[] = [],
    ) {
      transaction(() => {
        db.prepare(
          "UPDATE payments SET data = json_set(data, '$.execution', json(?)) WHERE id = ?",
        ).run(JSON.stringify(execution), id);
        for (const tx of txs) insertTx(tx);
      });
    },
    pruneExpiredAuthorizations(now: number) {
      clearExpired.run(now);
    },
    payment(id: string) {
      const row = readPayment.get(id);
      return row ? json<PaymentRecord>(row) : undefined;
    },
    feedbackSubmission(paymentId: string) {
      const row = db
        .prepare('SELECT data FROM feedback_submissions WHERE payment_id = ?')
        .get(paymentId);
      return row ? json<SignedFeedback>(row) : undefined;
    },
    paymentForProof(network: string, hash: Hex) {
      const row = db
        .prepare('SELECT data FROM payments WHERE network = ? AND tx_hash = ?')
        .get(network, hash.toLowerCase());
      return row ? json<PaymentRecord>(row) : undefined;
    },
    paymentForThesis(hash: Hex) {
      const row = db
        .prepare(`SELECT data FROM payments
        WHERE lower(json_extract(data, '$.call.thesisHash')) = ?
          AND json_extract(data, '$.settlement.success') = 1 LIMIT 1`)
        .get(hash.toLowerCase());
      return row ? json<PaymentRecord>(row) : undefined;
    },
    savePayment(record: PaymentRecord, checkoutId?: string) {
      return transaction(() => {
        const existing = readPayment.get(record.id);
        if (existing) {
          const saved = json<PaymentRecord>(existing);
          if (saved.settlement.success)
            return { payment: saved, written: false };
        }
        insertPayment(record);
        if (record.settlement.success) {
          if (checkoutId) clearAuthorization.run(checkoutId);
          if (record.call) {
            const { id, observedAt, isMarketOpen } = record.call;
            writeCall.run(
              id,
              observedAt,
              Number(isMarketOpen),
              JSON.stringify(record.call),
            );
          }
          insertTx({
            network: record.settlement.network,
            hash: record.settlement.transaction as Hex,
            kind: 'payment',
          });
        }
        return { payment: record, written: true };
      });
    },
    recordCommit(
      record: PaymentRecord,
      call: CallSnapshot,
      txs: readonly TxRecord[],
    ) {
      transaction(() => {
        writeCall.run(
          call.id,
          call.observedAt,
          Number(call.isMarketOpen),
          JSON.stringify(call),
        );
        for (const tx of txs) insertTx(tx);
        insertPayment({ ...record, commitState: 'recorded' });
      });
    },
    latestCall(committedOnly = false) {
      const row = db
        .prepare(
          "SELECT data FROM calls WHERE (? = 0 OR json_extract(data, '$.commitTx') IS NOT NULL) ORDER BY observed_at DESC, rowid DESC LIMIT 1",
        )
        .get(Number(committedOnly));
      return row ? json<CallSnapshot>(row) : undefined;
    },
    calls: () =>
      db
        .prepare(
          'SELECT data FROM calls ORDER BY observed_at DESC, rowid DESC LIMIT 100',
        )
        .all()
        .map(json<CallSnapshot>),
    grades(ticker: string | null = null, marketOpen: boolean | null = null) {
      return gradeRows(ticker, marketOpen).map(json<Grade>);
    },
    gradesWithCalls() {
      return gradeRows().map((row) => ({
        ...json<Grade>(row),
        callId: String(row.call_id),
      }));
    },
    activity() {
      const paidRequests = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM tx_history WHERE kind = 'payment'",
          )
          .get()?.count ?? 0,
      );
      const observed = db
        .prepare("SELECT data FROM tx_history WHERE kind = 'tidepoolSweep'")
        .all();
      const observedSweepUsdc = observed.reduce(
        (total, row) =>
          total + BigInt(json<TxRecord>(row).netFundingUsdc ?? '0'),
        0n,
      );
      return { paidRequests, observedSweepUsdc };
    },
    history: () =>
      db
        .prepare('SELECT data FROM tx_history ORDER BY ordinal DESC LIMIT 100')
        .all()
        .map(json<TxRecord>),
    fundingUsdc(treasury: string, indexedBlock?: bigint) {
      const rows = db
        .prepare(
          `SELECT data FROM tx_history WHERE json_extract(data, '$.netFundingUsdc') IS NOT NULL AND json_extract(data, '$.treasury') = ?
            AND (? IS NULL OR length(json_extract(data, '$.block')) < length(?)
              OR (length(json_extract(data, '$.block')) = length(?) AND json_extract(data, '$.block') <= ?))`,
        )
        .all(
          treasury,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
        );
      return rows.reduce(
        (sum, row) => sum + BigInt(json<TxRecord>(row).netFundingUsdc ?? '0'),
        0n,
      );
    },
    trades(treasury: string, indexedBlock?: bigint) {
      return db
        .prepare(
          `SELECT data FROM tx_history WHERE kind = 'trade' AND json_extract(data, '$.treasury') = ?
            AND (? IS NULL OR length(json_extract(data, '$.block')) < length(?)
              OR (length(json_extract(data, '$.block')) = length(?) AND json_extract(data, '$.block') <= ?))
            ORDER BY length(json_extract(data, '$.block')), json_extract(data, '$.block'), log_index`,
        )
        .all(
          treasury,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
          indexedBlock?.toString() ?? null,
        )
        .flatMap((row) => {
          const trade = json<TxRecord>(row).trade;
          return trade ? [trade] : [];
        });
    },
    cursor(name: string) {
      const row = readCursor.get(name);
      return typeof row?.next_block === 'string'
        ? BigInt(row.next_block)
        : undefined;
    },
    saveHistory(name: string, nextBlock: bigint, txs: readonly TxRecord[]) {
      transaction(() => {
        for (const tx of txs) insertTx(tx);
        writeCursor.run(name, nextBlock.toString());
      });
    },
    observe(samples: readonly ResearchObservation[], cutoff: string) {
      const insert = db.prepare(
        'INSERT OR IGNORE INTO research_observations VALUES (?, ?, ?, ?)',
      );
      transaction(() => {
        for (const sample of samples)
          insert.run(
            sample.ticker,
            sample.bucket,
            sample.observedAt,
            JSON.stringify(sample),
          );
        db.prepare(
          'DELETE FROM research_observations WHERE observed_at < ?',
        ).run(cutoff);
      });
    },
    observations(
      from: string,
      ticker: string | null = null,
      limit: number | null = null,
      availableThrough: string | null = null,
    ) {
      return db
        .prepare(
          `SELECT data FROM research_observations WHERE observed_at >= ? AND (? IS NULL OR ticker = ?)
          AND (? IS NULL OR (observed_at <= ? AND COALESCE(json_extract(data, '$.collectedAt'), observed_at) <= ?))
          ORDER BY bucket, ticker LIMIT COALESCE(?, -1)`,
        )
        .all(
          from,
          ticker,
          ticker,
          availableThrough,
          availableThrough,
          availableThrough,
          limit,
        )
        .map(json<ResearchObservation>);
    },
    saveTreasuryValuation(
      treasury: string,
      bucket: number,
      valuation: TreasuryValuation,
    ) {
      db.prepare(
        'INSERT OR IGNORE INTO treasury_valuations VALUES (?, ?, ?, ?)',
      ).run(
        treasury.toLowerCase(),
        bucket,
        valuation.observedAt,
        JSON.stringify(valuation),
      );
    },
    treasuryValuations(treasury: string, from: string, through: string) {
      return db
        .prepare(`SELECT data FROM treasury_valuations
        WHERE treasury = ? AND observed_at >= ? AND observed_at <= ? ORDER BY observed_at`)
        .all(treasury.toLowerCase(), from, through)
        .map(json<TreasuryValuation>);
    },
    epochRebalances(treasury: string, network: string, epoch: string) {
      return db
        .prepare(`SELECT data FROM tx_history
        WHERE network = ? AND kind = 'rebalance' AND json_extract(data, '$.epoch') = ?
          AND (json_extract(data, '$.treasury') IS NULL OR lower(json_extract(data, '$.treasury')) = ?)
        ORDER BY CAST(json_extract(data, '$.block') AS INTEGER), log_index`)
        .all(network, epoch, treasury.toLowerCase())
        .map(json<TxRecord>);
    },
    treasuryEvents(
      treasury: string,
      network: string,
      after: string,
      through: string,
    ) {
      return db
        .prepare(`SELECT data FROM tx_history
        WHERE network = ? AND lower(json_extract(data, '$.treasury')) = ?
          AND CAST(json_extract(data, '$.block') AS INTEGER) > CAST(? AS INTEGER)
          AND CAST(json_extract(data, '$.block') AS INTEGER) <= CAST(? AS INTEGER)
          AND (kind = 'trade' OR json_extract(data, '$.netFundingUsdc') IS NOT NULL)`)
        .all(network, treasury.toLowerCase(), after, through)
        .map(json<TxRecord>);
    },
    saveResearchSummaries(
      bucket: number,
      summaries: readonly ResearchSummary[],
    ) {
      const write = db.prepare(`INSERT INTO research_summaries VALUES (?, ?, ?)
        ON CONFLICT (ticker) DO UPDATE SET bucket = excluded.bucket, data = excluded.data
        WHERE excluded.bucket >= research_summaries.bucket`);
      transaction(() => {
        for (const summary of summaries)
          write.run(summary.ticker, bucket, JSON.stringify(summary));
      });
    },
    researchSummaries() {
      return db
        .prepare('SELECT data FROM research_summaries ORDER BY ticker')
        .all()
        .map(json<ResearchSummary>);
    },
    grade(marks: readonly MarketMark[], markedAt: string) {
      const hours = 3_600_000;
      const cutoff = new Date(Date.parse(markedAt) - 25 * hours).toISOString();
      const calls = db
        .prepare(
          "SELECT data FROM calls WHERE observed_at >= ? AND json_extract(data, '$.commitTx') IS NOT NULL",
        )
        .all(cutoff)
        .map(json<CallSnapshot>);
      transaction(() => {
        for (const call of calls)
          for (const grade of gradesForCall(call, marks, markedAt))
            writeGrade.run(
              call.id,
              grade.ticker,
              grade.horizonHours,
              JSON.stringify(grade),
            );
      });
    },
  };
}

function toolDirections(call: CallSnapshot, ticker: string) {
  const ids =
    call.decision.allocations.find((item) => item.ticker === ticker)
      ?.evidenceIds ?? [];
  const directions = new Map<string, 'bullish' | 'bearish' | 'conflict'>();
  for (const id of ids) {
    const card = call.decision.citations[id];
    if (!card || card.ticker !== ticker || card.direction === 'neutral')
      continue;
    const previous = directions.get(card.toolId);
    directions.set(
      card.toolId,
      previous && previous !== card.direction ? 'conflict' : card.direction,
    );
  }
  return Object.fromEntries(
    [...directions.entries()].filter(
      (entry): entry is [string, 'bullish' | 'bearish'] =>
        entry[1] !== 'conflict',
    ),
  );
}

export function* gradesForCall(
  call: CallSnapshot,
  marks: readonly MarketMark[],
  markedAt: string,
) {
  const elapsedMs = Date.parse(markedAt) - Date.parse(call.observedAt);
  const elapsedHours = elapsedMs / 3_600_000;
  for (const horizon of GRADE_HOURS) {
    // A delayed mark must not be reused as an earlier horizon.
    if (elapsedHours < horizon || elapsedHours >= horizon + 0.25) continue;
    for (const entry of call.marks) {
      const mark = marks.find((item) => item.ticker === entry.ticker);
      if (!mark) continue;
      const allocation = call.decision.allocations.find(
        (item) => item.ticker === entry.ticker,
      );
      const grade = gradeOutcome(
        entry,
        mark,
        horizon,
        markedAt,
        toolDirections(call, entry.ticker),
      );
      const weightedReturnBps =
        (grade.returnBps * (allocation?.weightBps ?? 0)) / 10_000;
      yield { ...grade, weightedReturnBps };
    }
  }
}

export interface FeedbackMetadata {
  uri: string;
  json: string;
}

type LocalStore = ReturnType<typeof openStore>;
export type Store = {
  [K in keyof LocalStore]: (
    ...args: Parameters<LocalStore[K]>
  ) => ReturnType<LocalStore[K]> | Promise<ReturnType<LocalStore[K]>>;
};
