import { DatabaseSync } from 'node:sqlite';
import {
  GRADE_HOURS,
  type Grade,
  gradeOutcome,
  type Investigation,
  type MarketMark,
} from '@hermit/agent-core';
import type { SettleResponse } from '@x402/core/types';
import type { Hex } from 'viem';

export interface CallSnapshot {
  readonly id: string;
  readonly observedAt: string;
  readonly isMarketOpen: boolean;
  readonly marks: readonly MarketMark[];
  readonly decision: Investigation;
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
  readonly call?: CallSnapshot;
  readonly update?: { call: CallSnapshot; market: string };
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
  readonly logIndex?: number;
  readonly treasury?: string;
  readonly netFundingUsdc?: string;
  readonly sourceTxHash?: Hex;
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
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, tx_hash TEXT NOT NULL, network TEXT NOT NULL, data TEXT NOT NULL,
      UNIQUE(network, tx_hash)
    );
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
    CREATE TABLE IF NOT EXISTS cursors (name TEXT PRIMARY KEY, next_block TEXT NOT NULL);
  `);

  const readPayment = db.prepare('SELECT data FROM payments WHERE id = ?');
  const writePayment =
    db.prepare(`INSERT INTO payments (id, tx_hash, network, data) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data`);
  const writeCall = db.prepare(
    'INSERT OR IGNORE INTO calls VALUES (?, ?, ?, ?)',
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
    DO UPDATE SET next_block = excluded.next_block`);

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

  function transaction(run: () => void) {
    db.exec('BEGIN IMMEDIATE');
    try {
      run();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    close: () => db.close(),
    payment(id: string) {
      const row = readPayment.get(id);
      return row ? json<PaymentRecord>(row) : undefined;
    },
    paymentForProof(network: string, hash: Hex) {
      const row = db
        .prepare('SELECT data FROM payments WHERE network = ? AND tx_hash = ?')
        .get(network, hash.toLowerCase());
      return row ? json<PaymentRecord>(row) : undefined;
    },
    savePayment(record: PaymentRecord) {
      transaction(() => {
        insertPayment(record);
        if (record.settlement.success) {
          if (record.call && record.commitState === 'none') {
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
      return db
        .prepare(`SELECT g.data FROM grades g JOIN calls c ON c.id = g.call_id
        WHERE (? IS NULL OR g.ticker = ?) AND (? IS NULL OR c.market_open = ?)
        ORDER BY c.observed_at DESC, g.horizon, g.ticker`)
        .all(
          ticker,
          ticker,
          marketOpen === null ? null : Number(marketOpen),
          Number(marketOpen),
        )
        .map(json<Grade>);
    },
    history: () =>
      db
        .prepare('SELECT data FROM tx_history ORDER BY ordinal DESC LIMIT 100')
        .all()
        .map(json<TxRecord>),
    fundingUsdc(treasury: string) {
      const rows = db
        .prepare(
          `SELECT data FROM tx_history WHERE json_extract(data, '$.netFundingUsdc') IS NOT NULL AND json_extract(data, '$.treasury') = ?`,
        )
        .all(treasury);
      return rows.reduce(
        (sum, row) => sum + BigInt(json<TxRecord>(row).netFundingUsdc ?? '0'),
        0n,
      );
    },
    trades(treasury: string) {
      return db
        .prepare(
          `SELECT data FROM tx_history WHERE kind = 'trade' AND json_extract(data, '$.treasury') = ?
            ORDER BY CAST(json_extract(data, '$.block') AS INTEGER), log_index`,
        )
        .all(treasury)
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
        for (const call of calls) gradeCall(call, marks, markedAt, writeGrade);
      });
    },
  };
}

function gradeCall(
  call: CallSnapshot,
  marks: readonly MarketMark[],
  markedAt: string,
  insert: ReturnType<DatabaseSync['prepare']>,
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
      const ids = allocation?.evidenceIds ?? [];
      const directions: Record<string, 'bullish' | 'bearish'> =
        Object.create(null);
      for (const id of ids) {
        const card = call.decision.citations[id];
        if (!card) continue;
        if (card.direction !== 'neutral')
          directions[card.toolId] = card.direction;
        else if (
          !directions[card.toolId] &&
          allocation?.stance === 'OVERWEIGHT'
        )
          directions[card.toolId] = 'bullish';
        else if (!directions[card.toolId] && allocation?.stance === 'AVOID')
          directions[card.toolId] = 'bearish';
      }
      const grade = gradeOutcome(entry, mark, horizon, markedAt, directions);
      const weightedReturnBps =
        (grade.returnBps * (allocation?.weightBps ?? 0)) / 10_000;
      insert.run(
        call.id,
        entry.ticker,
        horizon,
        JSON.stringify({ ...grade, weightedReturnBps }),
      );
    }
  }
}

export type Store = ReturnType<typeof openStore>;
