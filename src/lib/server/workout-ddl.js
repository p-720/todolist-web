// Shared by db.ts (app runtime) and scripts/import-fitnotes.mjs (node, no bundle).
// One copy on purpose: the importer and the app disagreeing about column names is
// the exact class of bug the reminders.js schema mirror already has.

// Shared by the app (which appends to it) and the importer (which writes it): a day
// whose fallback group is spelled differently ends up split across two groups.
export const DEFAULT_GROUP_NAME = "Superset 1";

export const WORKOUT_TABLES = `
    CREATE TABLE IF NOT EXISTS exercise_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#89b4fa',
      order_index INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      source_id INTEGER,
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      category_id INTEGER,
      kind TEXT NOT NULL DEFAULT 'weight_reps',
      notes TEXT,
      weight_increment REAL,
      default_rest_seconds INTEGER,
      is_favourite INTEGER NOT NULL DEFAULT 0,
      order_index INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      source_id INTEGER,
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS routines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      source_id INTEGER,
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS session_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      routine_id INTEGER,
      name TEXT NOT NULL,
      weekday INTEGER,
      order_index INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      source_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS template_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT 'Superset 1',
      color TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      source_id INTEGER,
      FOREIGN KEY (template_id) REFERENCES session_templates(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS template_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_group_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (template_group_id) REFERENCES template_groups(id) ON DELETE CASCADE
    );

    -- One session per user per calendar day. FitNotes has no session row at all
    -- (a workout is just "a date that has sets"); the row is here because superset
    -- groups and template provenance need something to hang off.
    CREATE TABLE IF NOT EXISTS workout_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, date)
    );

    CREATE TABLE IF NOT EXISTS session_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT 'Superset 1',
      color TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      source_id INTEGER,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS session_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      session_id INTEGER NOT NULL,
      group_id INTEGER,
      exercise_id INTEGER NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      source_id INTEGER,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );

    -- user_id/exercise_id/date are denormalised from session_exercises on purpose:
    -- PB, calendar and volume queries must not join through the session tree. That
    -- join is what the OWNED_HABIT fragment in the habit-sessions path got wrong.
    CREATE TABLE IF NOT EXISTS workout_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_exercise_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      weight_kg REAL NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0,
      is_complete INTEGER NOT NULL DEFAULT 0,
      order_index INTEGER NOT NULL DEFAULT 0,
      logged_at TEXT NOT NULL,
      source_id INTEGER,
      FOREIGN KEY (session_exercise_id) REFERENCES session_exercises(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS exercise_targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      target_e1rm_kg REAL NOT NULL,
      achieved_at TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      source_id INTEGER,
      UNIQUE(user_id, exercise_id)
    );
`;

export const WORKOUT_INDEXES = `
    CREATE INDEX IF NOT EXISTS idx_exercises_category ON exercises(user_id, category_id);
    CREATE INDEX IF NOT EXISTS idx_workout_sets_user_exercise_date ON workout_sets(user_id, exercise_id, date);
    CREATE INDEX IF NOT EXISTS idx_workout_sets_user_date ON workout_sets(user_id, date);
    CREATE INDEX IF NOT EXISTS idx_session_exercises_session ON session_exercises(session_id);
    CREATE INDEX IF NOT EXISTS idx_template_exercises_group ON template_exercises(template_group_id);
  `;

// Partial so app-created rows (source_id NULL) never collide; without the WHERE
// clause every NULL would count as distinct anyway, but the intent should be legible.
export const WORKOUT_SOURCE_INDEXES = `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workout_sets_source ON workout_sets(user_id, source_id) WHERE source_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exercises_source ON exercises(user_id, source_id) WHERE source_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_source ON exercise_categories(user_id, source_id) WHERE source_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_session_exercises_source ON session_exercises(user_id, source_id) WHERE source_id IS NOT NULL;
  `;

// kind maps FitNotes exercise_type_id: 0 WEIGHT_AND_REPS -> weight_reps,
// 7 REPS -> reps_only, everything else (distance/time variants, paid supporter
// types) -> inactive, since no distance data exists to show for them.
export function exerciseKindFromFitNotesTypeId(typeId) {
	if (typeId === 0) return "weight_reps";
	if (typeId === 7) return "reps_only";
	return "inactive";
}

// FitNotes stores colours as signed 32-bit ARGB ints (e.g. -7453523 -> #2980b9).
export function argbToHex(value, fallback = "#89b4fa") {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const unsigned = value >>> 0;
	const rgb = unsigned & 0xffffff;
	if (rgb === 0) return fallback;
	return `#${rgb.toString(16).padStart(6, "0")}`;
}
