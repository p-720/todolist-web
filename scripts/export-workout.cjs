// Export the workout history from one pomotasker DB as JSON, for the apply-workout.mjs script.
// Read-only: this never touches the source DB beyond a readonly handle.
const Database = require('better-sqlite3');
const fs = require('fs');

const SRC = process.argv[2];
const OUT = process.argv[3];
const USER = Number(process.argv[4] || 1);

const db = new Database(SRC, { readonly: true, fileMustExist: true });

// 'user' = filter the table on its own user_id; { by, via } = keep rows whose `by` column
// points at a row of an already-exported table. Order matters: every `via` must come first.
// Dependency order matters for readability of the JSON, not for enforcement: this app never
// turns on `PRAGMA foreign_keys`, so nothing would stop a bad row.
const TABLES = [
  ['exercise_categories', 'user'],
  ['exercises', 'user'],
  ['exercise_targets', 'user'],
  ['workout_sessions', 'user'],
  ['session_groups', { by: 'session_id', via: 'workout_sessions' }],
  ['session_exercises', 'user'],
  ['workout_sets', 'user'],
  ['routines', 'user'],
  ['session_templates', 'user'],
  ['template_groups', { by: 'template_id', via: 'session_templates' }],
  ['template_exercises', { by: 'template_group_id', via: 'template_groups' }],
];

const out = { exportedAt: new Date().toISOString(), userId: USER, tables: {} };
for (const [table, filter] of TABLES) {
  let rows;
  if (filter === 'user') {
    rows = db.prepare(`select * from ${table} where user_id = ? order by id`).all(USER);
  } else {
    const ids = (out.tables[filter.via] || []).map((r) => r.id);
    rows = [];
    // Chunked rather than one giant IN(): SQLite's variable limit is 999 by default.
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      rows.push(...db.prepare(`select * from ${table} where ${filter.by} in (${chunk.map(() => '?').join(',')}) order by id`).all(...chunk));
    }
  }
  out.tables[table] = rows;
  console.log(String(rows.length).padStart(6), table);
}
db.close();

fs.writeFileSync(OUT, JSON.stringify(out));
console.log('wrote', OUT, fs.statSync(OUT).size, 'bytes');
