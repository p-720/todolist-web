// Apply a workout-history JSON (see export-workout.cjs) to a pomotasker DB.
//
// Refuses to run against a DB that already has workout rows, so a repeated deploy cannot
// double-insert: every id in the export is an explicit integer, and a second pass would either
// collide or silently duplicate the whole history.
//
// `--from-user` / `--to-user` remap the user_id column rather than trusting ids to match
// between two databases. Nothing else is rewritten: every other id in the export is internal
// to the copied set (categories, exercises, sessions, ...), so they stay consistent with each
// other as long as the whole set moves together.
//
// Run: node apply-workout.mjs <db> <history.json> [--from-user 1] [--to-user 1] [--dry-run]
// Rehearsing on a copy of the box's DB is the whole point of this script existing, so the
// better-sqlite3 handle is overridable; the default resolves from whichever checkout this file
// sits in, which is also how it finds the app's own copy on the server.
const Database = require(process.env.BETTER_SQLITE3 || 'better-sqlite3');
const fs = require('fs');

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i === -1 ? dflt : args[i + 1];
};

const DB_PATH = positional[0];
const HISTORY = positional[1];
const FROM_USER = Number(flag('from-user', 1));
const TO_USER = Number(flag('to-user', FROM_USER));
const DRY = args.includes('--dry-run');

if (!DB_PATH || !HISTORY) {
  console.error('usage: node apply-workout.mjs <db> <history.json> [--from-user N] [--to-user N] [--dry-run]');
  process.exit(2);
}

const history = JSON.parse(fs.readFileSync(HISTORY, 'utf8'));
const tables = Object.keys(history.tables);
const db = new Database(DB_PATH);

const count = (t) => db.prepare(`select count(*) c from ${t}`).get().c;
console.log(`target: ${DB_PATH}  (dry-run: ${DRY ? 'yes' : 'no'})`);
console.log(`mapping user ${FROM_USER} -> ${TO_USER}`);

// The user we are about to attribute 200+ sessions to has to exist; sqlite would happily
// invent an orphan otherwise (PRAGMA foreign_keys is off in this app).
const targetUser = db.prepare('select id, username from users where id = ?').get(TO_USER);
if (!targetUser) {
  console.error(`ABORT: no user id ${TO_USER} on this box`);
  process.exit(1);
}
console.log(`attributing to user id ${targetUser.id} (${targetUser.username})`);

const already = tables.filter((t) => count(t) > 0);
if (already.length) {
  console.error('ABORT: this DB already has workout rows, so this export is not the first copy:');
  for (const t of already) console.error(`   ${t}: ${count(t)}`);
  process.exit(1);
}

const before = Object.fromEntries(tables.map((t) => [t, count(t)]));

const insert = db.transaction(() => {
  for (const table of tables) {
    const rows = history.tables[table];
    if (!rows.length) continue;
    const colsToUse = Object.keys(rows[0]);
    const sql = `insert into ${table} (${colsToUse.join(',')}) values (${colsToUse.map(() => '?').join(',')})`;
    const stmt = db.prepare(sql);
    for (const row of rows) {
      const values = colsToUse.map((c) => (c === 'user_id' && row[c] === FROM_USER ? TO_USER : row[c]));
      stmt.run(...values);
    }
    console.log(String(rows.length).padStart(6), table);
  }
});

if (DRY) {
  console.log('dry run: nothing written');
} else {
  insert();
}

console.log('== after:');
for (const t of tables) {
  const now = count(t);
  console.log(`  ${t.padEnd(20)} ${String(before[t]).padStart(6)} -> ${String(now).padStart(6)}`);
}
console.log('integrity_check:', db.prepare('PRAGMA integrity_check').get().integrity_check);
console.log('sets/days:', JSON.stringify(db.prepare('select count(*) c, count(distinct date) d from workout_sets').get()));
console.log('date range:', JSON.stringify(db.prepare('select min(date) a, max(date) b from workout_sets').get()));
db.close();
