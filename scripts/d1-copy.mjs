// Writes the local D1 database as one SQL file that hosted D1 accepts, then
// loads that file into a scratch SQLite database and compares it with the
// source. Run: npm run db:copy  (options: --database <file.sqlite> --out <file.sql>)
//
// Order: tables, rows, indexes, views, triggers. Triggers are created after the
// rows, so ledger, funding and immutability triggers do not fire during the
// load. Statements stay under D1's 100 KB limit: a longer value is staged in
// pieces in fpm_copy_staging and inserted with a subquery. Values over D1's
// 2 MB limit stop the copy before anything is written.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = fileURLToPath(new URL('..', import.meta.url));
const VALUE_BYTES = 2_000_000;
const STATEMENT_BYTES = 90_000;
const PIECE_BYTES = 80_000;
// Sign-in state and transient guards are not copied: people sign in again.
const SKIP_ROWS = new Set([
  'sessions',
  'oauth_login_attempts',
  'auth_rate_limits',
  'used_turnstile_tokens',
  'market_operation_guards',
  'trade_execution_guards',
  'settlement_write_guards',
  'settlement_leases',
]);

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const sourcePath = resolve(root, option('--database') ?? findLocalDatabase());
const outPath = resolve(root, option('--out') ?? '.wrangler/copy/fpm-copy.sql');

function findLocalDatabase() {
  const dir = join(root, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  const files = existsSync(dir)
    ? readdirSync(dir).filter(
        (f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite',
      )
    : [];
  if (files.length !== 1)
    fail(
      `Expected one local D1 database in ${dir}; found ${files.length}. Pass --database <file.sqlite>.`,
    );
  return join(dir, files[0]);
}
function fail(message) {
  console.error(message);
  process.exit(1);
}

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const quoteName = (name) => `"${name.replaceAll('"', '""')}"`;
const quoteText = (s) => `'${s.replaceAll("'", "''")}'`;
function literal(value) {
  if (value === null) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      fail(`Cannot copy non-finite number ${value}.`);
    // Keep REAL values REAL: 5.0 would otherwise load as INTEGER 5.
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
  }
  if (typeof value === 'string') return quoteText(value);
  if (value instanceof Uint8Array)
    return `X'${Buffer.from(value).toString('hex')}'`;
  fail(`Unsupported value type ${typeof value}.`);
}
function valueBytes(value) {
  if (typeof value === 'string') return bytes(value);
  if (value instanceof Uint8Array) return value.length;
  return 8;
}
/** Splits text into pieces whose quoted form is at most PIECE_BYTES. */
function pieces(text) {
  const out = [];
  let current = '',
    size = 2;
  for (const ch of text) {
    const add = ch === "'" ? 2 : bytes(ch);
    if (size + add > PIECE_BYTES) {
      out.push(current);
      current = '';
      size = 2;
    }
    current += ch;
    size += add;
  }
  out.push(current);
  return out;
}

const source = new DatabaseSync(sourcePath, { readOnly: true });
const master = source
  .prepare(
    "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY rowid",
  )
  .all();
const tables = master.filter((m) => m.type === 'table');

// Every migration must already be applied locally.
const applied = new Set(
  source
    .prepare('SELECT name FROM d1_migrations')
    .all()
    .map((r) => r.name),
);
const pending = readdirSync(join(root, 'migrations')).filter(
  (f) => f.endsWith('.sql') && !applied.has(f),
);
if (pending.length)
  fail(`Run npm run db:migrate first. Pending: ${pending.join(', ')}`);

function tableShape(name) {
  const columns = source
    .prepare(`SELECT name,type,pk FROM pragma_table_info(?) ORDER BY cid`)
    .all(name);
  const withoutRowid =
    source.prepare('SELECT wr FROM pragma_table_list WHERE name=?').get(name)
      ?.wr === 1;
  const pk = columns.filter((c) => c.pk > 0);
  const rowidAlias =
    pk.length === 1 && String(pk[0].type).toUpperCase() === 'INTEGER';
  // Keep rowids: some reads order by rowid.
  const keepRowid = !withoutRowid && !rowidAlias;
  const order = withoutRowid
    ? pk
        .sort((a, b) => a.pk - b.pk)
        .map((c) => quoteName(c.name))
        .join(',')
    : 'rowid';
  return {
    columns: columns.map((c) => c.name),
    keepRowid,
    withoutRowid,
    pk: pk.map((c) => c.name),
    order,
  };
}
function readRows(name, withRowid) {
  const statement = source.prepare(
    `SELECT ${withRowid ? 'rowid AS "__rowid",' : ''}* FROM ${quoteName(name)} ORDER BY ${tableShape(name).order}`,
  );
  statement.setReadBigInts(true);
  return statement.iterate();
}

// 1. Check D1's value and row limits before writing anything.
const tooLarge = [];
for (const { name } of tables) {
  if (SKIP_ROWS.has(name)) continue;
  const { keepRowid } = tableShape(name);
  let index = 0;
  for (const row of readRows(name, keepRowid)) {
    index++;
    let total = 0;
    for (const [column, value] of Object.entries(row)) {
      const size = valueBytes(value);
      total += size;
      if (size > VALUE_BYTES)
        tooLarge.push(`${name}.${column} row ${index}: ${size} bytes`);
    }
    if (total > VALUE_BYTES)
      tooLarge.push(`${name} row ${index}: ${total} bytes in total`);
  }
}
if (tooLarge.length)
  fail(
    `These values exceed hosted D1's 2,000,000-byte limit:\n${tooLarge.join('\n')}`,
  );

// Hosted D1 can commit an import in several transactions, so deferred foreign
// keys are not enough. Parent tables load first. Where tables point at each
// other (competitions and its current price version, period and settings), the
// nullable pointer columns load as NULL and an UPDATE sets them after every row.
function insertPlan() {
  const copied = new Set(tables.map((t) => t.name));
  const keys = new Map();
  // A column another table's foreign key points at cannot load as NULL.
  const referenced = new Set();
  for (const name of copied)
    for (const r of source
      .prepare(
        'SELECT "table" AS parent,"to" AS col FROM pragma_foreign_key_list(?)',
      )
      .all(name))
      if (r.col) referenced.add(`${r.parent}.${r.col}`);
  for (const name of copied) {
    const notNull = new Set(
      source
        .prepare('SELECT name FROM pragma_table_info(?) WHERE "notnull"=1')
        .all(name)
        .map((r) => r.name),
    );
    const groups = new Map();
    for (const r of source
      .prepare(
        'SELECT id,"table" AS parent,"from" AS col FROM pragma_foreign_key_list(?) ORDER BY id,seq',
      )
      .all(name)) {
      const group = groups.get(r.id) ?? { parent: r.parent, columns: [] };
      group.columns.push(r.col);
      groups.set(r.id, group);
    }
    keys.set(
      name,
      [...groups.values()]
        .filter((g) => copied.has(g.parent))
        .map((g) => ({
          ...g,
          nullable: g.columns.filter(
            (c) => !notNull.has(c) && !referenced.has(`${name}.${c}`),
          ),
        })),
    );
  }
  // Order by the keys that cannot be NULL, keeping creation order otherwise.
  const order = [];
  const done = new Set();
  const visiting = new Set();
  const visit = (name, path) => {
    if (done.has(name)) return;
    if (visiting.has(name))
      fail(
        `Required foreign keys form a cycle: ${[...path, name].join(' -> ')}`,
      );
    visiting.add(name);
    for (const key of keys.get(name))
      if (!key.nullable.length && key.parent !== name)
        visit(key.parent, [...path, name]);
    visiting.delete(name);
    done.add(name);
    order.push(name);
  };
  for (const { name } of tables) visit(name, []);
  const position = new Map(order.map((n, i) => [n, i]));
  const deferred = new Map();
  for (const name of order) {
    const columns = new Set();
    for (const key of keys.get(name))
      if (position.get(key.parent) >= position.get(name)) {
        if (!key.nullable.length)
          fail(`${name} requires ${key.parent} rows loaded first.`);
        key.nullable.forEach((c) => columns.add(c));
      }
    if (columns.size) deferred.set(name, columns);
  }
  return { order, deferred };
}
const plan = insertPlan();

// 2. Write the SQL file.
mkdirSync(dirname(outPath), { recursive: true });
const file = await open(outPath, 'w');
let pendingText = '';
const write = async (statement) => {
  pendingText += `${statement}\n`;
  if (pendingText.length > 4_000_000) {
    await file.write(pendingText);
    pendingText = '';
  }
};
await write('PRAGMA defer_foreign_keys = true;');
for (const table of tables) await write(`${table.sql};`);
await write(
  'CREATE TABLE fpm_copy_staging (id INTEGER PRIMARY KEY, body TEXT NOT NULL);',
);
let staged = 0;
const counts = {};
const updates = [];
for (const name of plan.order) {
  if (SKIP_ROWS.has(name)) continue;
  const { columns, keepRowid, withoutRowid, pk } = tableShape(name);
  const later = plan.deferred.get(name) ?? new Set();
  const names = [...(keepRowid ? ['rowid'] : []), ...columns]
    .map(quoteName)
    .join(',');
  let count = 0;
  for (const row of readRows(name, !withoutRowid)) {
    count++;
    const values = [
      ...(keepRowid ? [row.__rowid] : []),
      ...columns.map((c) => (later.has(c) ? null : row[c])),
    ];
    const set = [...later]
      .filter((c) => row[c] !== null)
      .map((c) => `${quoteName(c)}=${literal(row[c])}`);
    if (set.length) {
      const where = withoutRowid
        ? pk.map((c) => `${quoteName(c)}=${literal(row[c])}`).join(' AND ')
        : `rowid=${row.__rowid}`;
      updates.push(
        `UPDATE ${quoteName(name)} SET ${set.join(',')} WHERE ${where};`,
      );
    }
    let parts = values.map(literal);
    if (bytes(parts.join(',')) + names.length + 40 > STATEMENT_BYTES) {
      // Stage each long text value, then insert it through a subquery.
      parts = await Promise.all(
        values.map(async (value, i) => {
          if (typeof value !== 'string' || bytes(parts[i]) < 1000)
            return parts[i];
          const id = ++staged;
          const [first, ...rest] = pieces(value);
          await write(
            `INSERT INTO fpm_copy_staging(id,body) VALUES(${id},${quoteText(first)});`,
          );
          for (const piece of rest)
            await write(
              `UPDATE fpm_copy_staging SET body=body||${quoteText(piece)} WHERE id=${id};`,
            );
          return `(SELECT body FROM fpm_copy_staging WHERE id=${id})`;
        }),
      );
      if (bytes(parts.join(',')) + names.length + 40 > STATEMENT_BYTES)
        fail(`A ${name} row cannot be written under the statement limit.`);
    }
    await write(
      `INSERT INTO ${quoteName(name)}(${names}) VALUES(${parts.join(',')});`,
    );
  }
  counts[name] = count;
}
for (const update of updates) await write(update);
await write('DROP TABLE fpm_copy_staging;');
for (const type of ['index', 'view', 'trigger'])
  for (const item of master.filter((m) => m.type === type))
    await write(`${item.sql};`);
await file.write(pendingText);
await file.close();
const size = statSync(outPath).size;
console.log(
  `Wrote ${outPath} (${(size / 1e6).toFixed(1)} MB, ${Object.values(counts).reduce((a, b) => a + b, 0)} rows, ${staged} staged values).`,
);

// 3. Load the file into a scratch database and compare it with the source.
const copy = new DatabaseSync(':memory:');
copy.exec('PRAGMA foreign_keys = ON;');
// Each statement commits on its own, so every foreign key is checked as soon
// as its row loads. That is stricter than any way hosted D1 groups the file.
copy.exec(readFileSync(outPath, 'utf8'));
const problems = [];
const schema = (db) =>
  db
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY type,name",
    )
    .all()
    .map((r) => `${r.type}:${r.name}:${r.sql}`)
    .join('\n');
if (schema(source) !== schema(copy)) problems.push('Schema differs.');
for (const { name } of tables) {
  const { keepRowid } = tableShape(name);
  if (SKIP_ROWS.has(name)) {
    if (copy.prepare(`SELECT COUNT(*) c FROM ${quoteName(name)}`).get().c)
      problems.push(`${name} should be empty.`);
    continue;
  }
  const { order } = tableShape(name);
  const read = (db) => {
    const s = db.prepare(
      `SELECT ${keepRowid ? 'rowid AS "__rowid",' : ''}*, ${tableShape(name)
        .columns.map((c) => `typeof(${quoteName(c)})`)
        .join(',')} FROM ${quoteName(name)} ORDER BY ${order}`,
    );
    s.setReadBigInts(true);
    return s.iterate();
  };
  const a = read(source),
    b = read(copy);
  for (;;) {
    const x = a.next(),
      y = b.next();
    if (x.done || y.done) {
      if (!x.done || !y.done) problems.push(`${name}: row count differs.`);
      break;
    }
    const same =
      JSON.stringify(x.value, (_, v) =>
        typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? [...v] : v,
      ) ===
      JSON.stringify(y.value, (_, v) =>
        typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? [...v] : v,
      );
    if (!same) {
      problems.push(`${name}: a row differs.`);
      break;
    }
  }
}
const fk = copy.prepare('PRAGMA foreign_key_check').all();
if (fk.length) problems.push(`${fk.length} foreign key violations.`);
const integrity = copy.prepare('PRAGMA integrity_check').get();
if (Object.values(integrity)[0] !== 'ok')
  problems.push('Integrity check failed.');
for (const view of ['cash_reconciliation', 'holdings_reconciliation']) {
  const before = JSON.stringify(
    source.prepare(`SELECT * FROM ${view}`).all(),
    (_, v) => (typeof v === 'bigint' ? Number(v) : v),
  );
  const after = JSON.stringify(
    copy.prepare(`SELECT * FROM ${view}`).all(),
    (_, v) => (typeof v === 'bigint' ? Number(v) : v),
  );
  if (before !== after) problems.push(`${view} differs.`);
}
if (problems.length) fail(`The copy does not match:\n${problems.join('\n')}`);
console.log(
  'Checked: the file loads into an empty database with the same schema and rows, no foreign key violations and matching cash and holdings reconciliation.',
);
