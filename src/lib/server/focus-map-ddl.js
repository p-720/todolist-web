// Focus Map (BJ Fogg's Behavior Design) tables. Kept in their own module so the
// feature can be read — and dropped — without touching the habit schema.

export const FOCUS_MAP_TABLES = `
    CREATE TABLE IF NOT EXISTS focus_aspirations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS focus_behaviors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      aspiration_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'one_time',
      impact_score REAL NOT NULL DEFAULT 0,
      feasibility_score REAL NOT NULL DEFAULT 0,
      is_golden INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
`;

export const FOCUS_MAP_INDEXES = `
    CREATE INDEX IF NOT EXISTS idx_focus_aspirations_user ON focus_aspirations(user_id);
    CREATE INDEX IF NOT EXISTS idx_focus_behaviors_aspiration ON focus_behaviors(aspiration_id);
`;
