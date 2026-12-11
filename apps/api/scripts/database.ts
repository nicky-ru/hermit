import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { connectPostgres } from '../src/postgres.js';
import { attestLegacyFeedback } from '../src/registration.js';

const tables = [
  {
    name: 'payments',
    columns: ['id', 'tx_hash', 'network', 'data'],
    key: ['id'],
  },
  {
    name: 'checkout_intents',
    columns: ['id', 'authorization_id', 'valid_before', 'data'],
    key: ['id'],
  },
  {
    name: 'calls',
    columns: ['id', 'ordinal', 'observed_at', 'market_open', 'data'],
    key: ['id'],
    rowid: true,
  },
  {
    name: 'grades',
    columns: ['call_id', 'ticker', 'horizon', 'data'],
    key: ['call_id', 'ticker', 'horizon'],
  },
  {
    name: 'tx_history',
    columns: ['ordinal', 'network', 'hash', 'kind', 'log_index', 'data'],
    key: ['ordinal'],
  },
  {
    name: 'feedback_submissions',
    optional: true,
    columns: ['payment_id', 'ordinal', 'data'],
    key: ['payment_id'],
    rowid: true,
  },
  {
    name: 'research_observations',
    columns: ['ticker', 'bucket', 'observed_at', 'data'],
    key: ['ticker', 'bucket'],
    optional: true,
  },
  {
    name: 'research_summaries',
    columns: ['ticker', 'bucket', 'data'],
    key: ['ticker'],
    optional: true,
  },
  {
    name: 'treasury_valuations',
    columns: ['treasury', 'bucket', 'observed_at', 'data'],
    key: ['treasury', 'bucket'],
    optional: true,
  },
  { name: 'cursors', columns: ['name', 'next_block'], key: ['name'] },
  {
    name: 'feedback_metadata',
    columns: ['payment_id', 'rating', 'uri', 'json'],
    key: ['payment_id'],
    optional: true,
  },
  {
    name: 'signed_transactions',
    columns: [
      'operation',
      'chain_id',
      'signer',
      'nonce',
      'hash',
      'serialized',
      'confirmed',
    ],
    key: ['operation'],
    optional: true,
  },
] as const;
type Database = ReturnType<typeof connectPostgres>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Table = (typeof tables)[number];
type Row = Record<string, string | null>;

async function migrate(db: Database, scope: string) {
  const directory = new URL('../migrations/', import.meta.url);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('hermit.database'))`,
    );
    await tx.execute(
      sql`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, sha256 text NOT NULL)`,
    );
    const filenames = (await readdir(directory))
      .filter((name) => /^\d+_.*\.sql$/.test(name))
      .sort();
    for (const filename of filenames) {
      const source = await readFile(new URL(filename, directory), 'utf8');
      const digest = createHash('sha256').update(source).digest('hex');
      const [previous] = (
        await tx.execute<{ sha256: string }>(sql`
        SELECT sha256 FROM schema_migrations WHERE version = ${filename}`)
      ).rows;
      if (previous) {
        if (previous.sha256 !== digest)
          throw new Error(`Migration changed after application: ${filename}`);
      } else {
        await tx.execute(sql.raw(source));
        await tx.execute(
          sql`INSERT INTO schema_migrations VALUES (${filename}, ${digest})`,
        );
      }
    }
    await tx.execute(
      sql`INSERT INTO deployment_scope (scope) VALUES (${scope}) ON CONFLICT DO NOTHING`,
    );
    await requireScope(tx, scope);
  });
}

async function requireScope(tx: Transaction, scope: string) {
  const [row] = (
    await tx.execute<{ scope: string }>(sql`SELECT scope FROM deployment_scope`)
  ).rows;
  if (row?.scope !== scope)
    throw new Error('Target database scope differs from HERMIT_DB_SCOPE');
}

function extract(backup: DatabaseSync, table: Table): Row[] {
  const check = backup.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
  );
  if ('optional' in table && !check.get(table.name)) return [];
  const columns = 'rowid' in table ? 'rowid AS ordinal, *' : '*';
  const statement = backup.prepare(`SELECT ${columns} FROM ${table.name}`);
  statement.setReadBigInts(true);
  return statement.all().map((row) =>
    Object.fromEntries(
      table.columns.map((column) => {
        let value = row[column];
        if (column === 'valid_before' && typeof row.data === 'string') {
          // The source column has SQLite integer affinity. The signed decimal string is authoritative.
          value = JSON.parse(row.data).authorization?.validBefore ?? value;
        }
        if (column === 'confirmed') value = value === 1n ? 'true' : 'false';
        if (value === undefined)
          throw new Error(`Missing ${table.name}.${column} in backup`);
        return [column, value === null ? null : String(value)];
      }),
    ),
  );
}

function columnsFor(table: Table) {
  return sql.join(
    table.columns.map((column) => sql.identifier(column)),
    sql`, `,
  );
}

async function reconcile(
  tx: Transaction,
  table: Table,
  source: Row[],
  verifyOnly: boolean,
) {
  const id = sql.identifier(table.name);
  if (!verifyOnly) {
    for (const row of source) {
      const values = sql.join(
        table.columns.map((column) => sql`${row[column]}`),
        sql`, `,
      );
      await tx.execute(
        sql`INSERT INTO ${id} (${columnsFor(table)}) VALUES (${values}) ON CONFLICT DO NOTHING`,
      );
    }
  }
  const projection = sql.join(
    table.columns.map((column) => {
      const field = sql.identifier(column);
      return sql`${field}::text AS ${field}`;
    }),
    sql`, `,
  );
  const target = (await tx.execute<Row>(sql`SELECT ${projection} FROM ${id}`))
    .rows;
  const key = (row: Row) =>
    JSON.stringify(table.key.map((column) => row[column]));
  const targetRows = new Map(target.map((row) => [key(row), row]));
  if (
    target.length !== source.length ||
    source.some((row) => {
      const found = targetRows.get(key(row));
      return (
        !found || table.columns.some((column) => row[column] !== found[column])
      );
    })
  )
    throw new Error(`Source and target differ in ${table.name}`);
  if (!verifyOnly && table.columns.some((column) => column === 'ordinal')) {
    await tx.execute(sql`SELECT setval(pg_get_serial_sequence(${table.name}, 'ordinal'),
      coalesce((SELECT max(ordinal) FROM ${id}), 1), EXISTS (SELECT 1 FROM ${id}))`);
  }
  return `${table.name} ${source.length}`;
}

function restoreFeedback(source: Map<string, Row[]>) {
  const byPayment = new Map(
    source.get('payments')?.map((row) => [row.id, row.data]),
  );
  const metadata = source.get('feedback_metadata') ?? [];
  for (const feedback of source.get('feedback_submissions') ?? []) {
    if (metadata.some((row) => row.payment_id === feedback.payment_id))
      continue;
    const payment = byPayment.get(feedback.payment_id);
    if (!payment || !feedback.data)
      throw new Error('Legacy feedback is missing its payment or transaction');
    const content = attestLegacyFeedback(
      JSON.parse(payment),
      JSON.parse(feedback.data),
    );
    metadata.push({
      payment_id: feedback.payment_id ?? null,
      rating: String(content.rating),
      uri: content.uri,
      json: content.json,
    });
  }
  source.set('feedback_metadata', metadata);
}

async function importBackup(
  db: Database,
  scope: string,
  filename: string,
  verifyOnly: boolean,
) {
  const backup = new DatabaseSync(filename, { readOnly: true });
  try {
    if (backup.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      throw new Error('SQLite backup integrity check failed');
    const source = new Map<string, Row[]>(
      tables.map((table) => [table.name, extract(backup, table)]),
    );
    restoreFeedback(source);
    const report = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('hermit.database'))`,
      );
      await requireScope(tx, scope);
      const counts = [];
      for (const table of tables)
        counts.push(
          await reconcile(tx, table, source.get(table.name) ?? [], verifyOnly),
        );
      if (!verifyOnly) {
        await tx.execute(sql`INSERT INTO checkout_retry_keys
          SELECT DISTINCT ON (data::jsonb ->> 'retryDigest') data::jsonb ->> 'retryDigest', id
          FROM checkout_intents ORDER BY data::jsonb ->> 'retryDigest', data::jsonb ->> 'receivedAt', id
          ON CONFLICT DO NOTHING`);
      }
      const [receipt] = (
        await tx.execute<{ data: string }>(sql`SELECT data FROM payments
        WHERE network = 'eip155:1301' AND tx_hash = '0x0d3c8d11d29371da45fdd7c7b2bc14f0e943bd680d08450d810baf72054d6846'`)
      ).rows;
      if (receipt) {
        const parsed = JSON.parse(receipt.data);
        if (
          parsed.settlement?.success !== true ||
          parsed.body?.action !== 'HOLD' ||
          parsed.commitState !== 'none'
        )
          throw new Error('Known receipt differs from the saved HOLD result');
        counts.push('Known Unichain receipt confirmed in the ledger with HOLD');
      }
      return counts;
    });
    for (const line of report) console.info(line);
  } finally {
    backup.close();
  }
}

const [command, filename] = process.argv.slice(2);
const scope = z
  .enum(['development', 'preview', 'production'])
  .parse(process.env.HERMIT_DB_SCOPE);
const connectionString = z
  .string()
  .url()
  .regex(/^postgres(?:ql)?:\/\//)
  .parse(process.env.DATABASE_URL);
const db = connectPostgres(connectionString);
try {
  if (command === 'migrate') await migrate(db, scope);
  else if ((command === 'import' || command === 'reconcile') && filename)
    await importBackup(db, scope, filename, command === 'reconcile');
  else
    throw new Error(
      'Usage: database.ts migrate | import <backup> | reconcile <backup>',
    );
  console.info(`Database ${command} complete`);
} finally {
  await db.$client.end();
}
