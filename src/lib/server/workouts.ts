// Workout data layer. Kept out of db.ts the way calendar.ts is: the habit side
// of the file is already 1100 lines and the workout queries share nothing with it.
//
// Personal-record rules are NEVER evaluated here — they live in
// src/lib/workout-math.js so the same numbers can be asserted without a browser.
import { getDb } from "./db.ts";
import { DEFAULT_GROUP_NAME } from "./workout-ddl.js";
import { e1rm, prEvents, repMaxTable } from "../workout-math.js";

function now() {
	return new Date().toISOString().replace("T", " ").substring(0, 19);
}

const RANGES = { "1m": 30, "3m": 90, "6m": 180, "1y": 365 };

function rangeFrom(range) {
	const days = RANGES[range];
	if (!days) return null;
	const d = new Date();
	d.setDate(d.getDate() - days);
	return d.toISOString().substring(0, 10);
}

function round2(value) {
	return Math.round((Number(value) || 0) * 100) / 100;
}

// --- categories -------------------------------------------------------------

export function getExerciseCategories(userId) {
	const db = getDb();
	return db
		.prepare(
			`SELECT c.*, (SELECT COUNT(*) FROM exercises e WHERE e.category_id = c.id AND e.archived_at IS NULL) AS exercise_count
       FROM exercise_categories c
      WHERE c.user_id = ? AND c.archived_at IS NULL
      ORDER BY c.order_index, c.name`,
		)
		.all(userId);
}

export function addExerciseCategory(userId, name, color) {
	const db = getDb();
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM exercise_categories WHERE user_id = ?")
			.get(userId).n) ?? 0;
	return db
		.prepare(
			"INSERT INTO exercise_categories (user_id, name, color, order_index) VALUES (?, ?, ?, ?)",
		)
		.run(userId, name, color || "#89b4fa", next).lastInsertRowid;
}

export function updateExerciseCategory(userId, id, { name, color, orderIndex }) {
	const db = getDb();
	db.prepare(
		`UPDATE exercise_categories
        SET name = COALESCE(?, name), color = COALESCE(?, color), order_index = COALESCE(?, order_index)
      WHERE id = ? AND user_id = ?`,
	).run(name ?? null, color ?? null, orderIndex ?? null, id, userId);
}

// Moving exercises out of a deleted category is what the user agreed to (no
// exercises vanish), so the bucket is created on demand rather than seeded for
// every user up front.
function uncategorisedId(userId) {
	const db = getDb();
	const existing = db
		.prepare("SELECT id FROM exercise_categories WHERE user_id = ? AND name = 'Uncategorised'")
		.get(userId);
	if (existing) return existing.id;
	return db
		.prepare(
			"INSERT INTO exercise_categories (user_id, name, color, order_index) VALUES (?, 'Uncategorised', '#6c7086', ?)",
		)
		.run(userId, 9999).lastInsertRowid;
}

export function deleteExerciseCategory(userId, id) {
	const db = getDb();
	const fallback = uncategorisedId(userId);
	db.prepare("UPDATE exercises SET category_id = ? WHERE category_id = ? AND user_id = ?").run(
		fallback,
		id,
		userId,
	);
	db.prepare("UPDATE exercise_categories SET archived_at = ? WHERE id = ? AND user_id = ?").run(
		now(),
		id,
		userId,
	);
}

// --- exercises --------------------------------------------------------------

const EXERCISE_COLUMNS = `e.id, e.name, e.category_id, e.kind, e.notes, e.weight_increment,
  e.default_rest_seconds, e.is_favourite, e.order_index, e.archived_at,
  c.name AS category_name, c.color AS category_color,
  (SELECT COUNT(*) FROM workout_sets s WHERE s.exercise_id = e.id) AS set_count,
  (SELECT MAX(s.date) FROM workout_sets s WHERE s.exercise_id = e.id) AS last_date,
  (SELECT s.weight_kg FROM workout_sets s WHERE s.exercise_id = e.id ORDER BY s.date DESC, s.id DESC LIMIT 1) AS last_weight,
  (SELECT s.reps FROM workout_sets s WHERE s.exercise_id = e.id ORDER BY s.date DESC, s.id DESC LIMIT 1) AS last_reps,
  (SELECT MAX(s.weight_kg) FROM workout_sets s WHERE s.exercise_id = e.id AND s.reps > 0) AS best_weight`;

export function getExercises(userId, { categoryId, q, includeAll, includeArchived, orderBy } = {}) {
	const db = getDb();
	const where = ["e.user_id = ?"];
	const args = [userId];
	if (!includeArchived) where.push("e.archived_at IS NULL");
	// The picker defaults to what you actually train; "show everything" is a toggle.
	if (!includeAll) where.push("set_count > 0");
	if (categoryId) {
		where.push("e.category_id = ?");
		args.push(categoryId);
	}
	if (q) {
		where.push("lower(e.name) LIKE ?");
		args.push(`%${q.toLowerCase()}%`);
	}
	const order =
		orderBy === "recent"
			? "last_date IS NULL, last_date DESC, e.name"
			: "c.order_index, e.name, c.name";
	return db
		.prepare(
			`SELECT ${EXERCISE_COLUMNS}
         FROM exercises e LEFT JOIN exercise_categories c ON c.id = e.category_id
        WHERE ${where.join(" AND ")}
        ORDER BY ${order}`,
		)
		.all(...args);
}

export function getExercise(userId, id) {
	const db = getDb();
	return db
		.prepare(
			`SELECT ${EXERCISE_COLUMNS}, e.source_id
         FROM exercises e LEFT JOIN exercise_categories c ON c.id = e.category_id
        WHERE e.id = ? AND e.user_id = ?`,
		)
		.get(id, userId);
}

export function addExercise(userId, { name, categoryId, kind, notes, weightIncrement, defaultRestSeconds }) {
	const db = getDb();
	return db
		.prepare(
			`INSERT INTO exercises (user_id, name, category_id, kind, notes, weight_increment, default_rest_seconds)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			userId,
			name,
			categoryId ?? null,
			kind || "weight_reps",
			notes || null,
			weightIncrement ?? null,
			defaultRestSeconds ?? null,
		).lastInsertRowid;
}

export function updateExercise(userId, id, fields) {
	const db = getDb();
	db.prepare(
		`UPDATE exercises
         SET name = COALESCE(?, name),
             category_id = ?,
             kind = COALESCE(?, kind),
             notes = ?,
             weight_increment = ?,
             default_rest_seconds = ?,
             is_favourite = COALESCE(?, is_favourite),
             order_index = COALESCE(?, order_index)
       WHERE id = ? AND user_id = ?`,
	).run(
		fields.name ?? null,
		fields.categoryId ?? null,
		fields.kind ?? null,
		fields.notes === undefined ? null : fields.notes,
		fields.weightIncrement === undefined ? null : fields.weightIncrement,
		fields.defaultRestSeconds === undefined ? null : fields.defaultRestSeconds,
		fields.isFavourite ?? null,
		fields.orderIndex ?? null,
		id,
		userId,
	);
}

export function archiveExercise(userId, id) {
	const db = getDb();
	db.prepare("UPDATE exercises SET archived_at = ? WHERE id = ? AND user_id = ?").run(now(), id, userId);
}

// History belongs to the exercise even when the exercise is archived, so a
// mistake in the picker cannot quietly rewrite personal records.
export function deleteExercise(userId, id) {
	const db = getDb();
	const sets = db
		.prepare("SELECT COUNT(*) AS n FROM workout_sets WHERE exercise_id = ? AND user_id = ?")
		.get(id, userId).n;
	if (sets > 0) return { deleted: false, reason: "has history", sets };
	db.prepare("DELETE FROM exercises WHERE id = ? AND user_id = ?").run(id, userId);
	return { deleted: true };
}

export function setExerciseFavourite(userId, id, favourite) {
	const db = getDb();
	db.prepare("UPDATE exercises SET is_favourite = ? WHERE id = ? AND user_id = ?").run(
		favourite ? 1 : 0,
		id,
		userId,
	);
}

// --- the day (one session per user per date) ---------------------------------

function getSessionRow(userId, date) {
	const db = getDb();
	return db.prepare("SELECT * FROM workout_sessions WHERE user_id = ? AND date = ?").get(userId, date);
}

export function ensureSession(userId, date) {
	const db = getDb();
	const existing = getSessionRow(userId, date);
	if (existing) return existing;
	return {
		id: db
			.prepare("INSERT INTO workout_sessions (user_id, date, created_at) VALUES (?, ?, ?)")
			.run(userId, date, now()).lastInsertRowid,
		user_id: userId,
		date,
	};
}

export function getWorkoutDay(userId, date) {
	const db = getDb();
	const session = getSessionRow(userId, date);
	if (!session) return { date, session: null, groups: [], exercises: [] };

	const groups = db
		.prepare(
			"SELECT * FROM session_groups WHERE session_id = ? ORDER BY order_index, id",
		)
		.all(session.id);
	const exercises = db
		.prepare(
			`SELECT se.id, se.group_id, se.exercise_id, se.order_index,
                e.name, e.kind, e.notes, e.weight_increment, e.default_rest_seconds,
                c.name AS category_name, c.color AS category_color
           FROM session_exercises se
           JOIN exercises e ON e.id = se.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE se.session_id = ?
          ORDER BY se.order_index, se.id`,
		)
		.all(session.id);
	const sets = db
		.prepare(
			`SELECT id, session_exercise_id, exercise_id, date, weight_kg, reps, is_complete, order_index
           FROM workout_sets
          WHERE session_exercise_id IN (SELECT id FROM session_exercises WHERE session_id = ?)
          ORDER BY order_index, id`,
		)
		.all(session.id);

	const setsByExercise = new Map();
	for (const s of sets) {
		if (!setsByExercise.has(s.session_exercise_id)) setsByExercise.set(s.session_exercise_id, []);
		setsByExercise.get(s.session_exercise_id).push(s);
	}
	const withSets = exercises.map((ex) => ({ ...ex, sets: setsByExercise.get(ex.id) ?? [] }));

	// Ungrouped exercises ride in an implicit last block so the UI has one shape
	// to render; FitNotes logs the same way (its groups are optional too).
	const byGroup = new Map(groups.map((g) => [g.id, { ...g, exercises: [] }]));
	const ungrouped = [];
	for (const ex of withSets) {
		const group = ex.group_id ? byGroup.get(ex.group_id) : null;
		if (group) group.exercises.push(ex);
		else ungrouped.push(ex);
	}
	const orderedGroups = [...byGroup.values()].filter((g) => g.exercises.length > 0);
	if (ungrouped.length) orderedGroups.push({ id: null, name: null, color: null, exercises: ungrouped });

	return { date, session, groups: orderedGroups, exercises: withSets };
}

// The day tree renders a header per group, so a session_exercise without one has no
// label to show. The last group of the day is where a new exercise belongs; a day with
// no group at all gets the same name the importer gives its leftover rows.
function ensureGroup(db, sessionId) {
	const found = db
		.prepare("SELECT id FROM session_groups WHERE session_id = ? ORDER BY order_index DESC, id DESC LIMIT 1")
		.get(sessionId);
	if (found) return found.id;
	return db
		.prepare("INSERT INTO session_groups (session_id, name, color, order_index) VALUES (?, ?, NULL, 0)")
		.run(sessionId, DEFAULT_GROUP_NAME).lastInsertRowid;
}

// Adding an exercise to a day appends to the last group — the user logs one
// superset per day in their whole history, so asking which group each time
// would be friction for a case that never happens.
function sessionExerciseFor(userId, date, exerciseId, groupId) {
	const db = getDb();
	const session = ensureSession(userId, date);
	const existing = db
		.prepare("SELECT * FROM session_exercises WHERE session_id = ? AND exercise_id = ?")
		.get(session.id, exerciseId);
	// id, not the row: callers bind this straight into a statement, and an object would
	// be read as named parameters.
	if (existing) {
		if (existing.group_id == null) {
			db.prepare("UPDATE session_exercises SET group_id = ? WHERE id = ?").run(ensureGroup(db, session.id), existing.id);
		}
		return existing.id;
	}

	const group = groupId || ensureGroup(db, session.id);
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM session_exercises WHERE session_id = ?")
			.get(session.id).n) ?? 0;
	return db
		.prepare(
			"INSERT INTO session_exercises (user_id, session_id, group_id, exercise_id, order_index) VALUES (?, ?, ?, ?, ?)",
		)
		.run(userId, session.id, group, exerciseId, next).lastInsertRowid;
}

// --- sets -------------------------------------------------------------------

export function getAllSets(userId) {
	const db = getDb();
	return db
		.prepare(
			`SELECT s.id, s.exercise_id AS exerciseId, e.name AS exerciseName, s.date,
                s.weight_kg AS weight, s.reps, s.is_complete AS isComplete, s.date,
                e.category_id AS categoryId, c.name AS categoryName
           FROM workout_sets s
           JOIN exercises e ON e.id = s.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE s.user_id = ?`,
		)
		.all(userId);
}

export function getSetsForExercise(userId, exerciseId) {
	const db = getDb();
	return db
		.prepare(
			`SELECT s.id, s.exercise_id AS exerciseId, e.name AS exerciseName, s.date,
                s.weight_kg AS weight, s.reps, s.is_complete AS isComplete,
                e.category_id AS categoryId, c.name AS categoryName
           FROM workout_sets s
           JOIN exercises e ON e.id = s.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE s.user_id = ? AND s.exercise_id = ?
          ORDER BY s.date, s.id`,
		)
		.all(userId, exerciseId);
}

// A set "holds the rep max" when it is the table's holder for its own rep count
// and nothing at a higher rep count outweighs it — the same condition FitNotes
// uses to light the trophy, asked of the table instead of stored in a column.
export function holdsRepMax(sets, setId) {
	const table = repMaxTable(sets);
	const target = sets.find((s) => s.id === setId);
	if (!target || !(target.reps > 0) || !(target.weight > 0)) return null;
	const row = table.rows.find((r) => r.reps === target.reps);
	if (!row || row.setId !== setId) return null;
	const higher = table.rows.filter((r) => r.reps > target.reps);
	if (higher.some((r) => round2(r.weight) >= round2(target.weight))) return null;
	return { reps: target.reps, weight: round2(target.weight) };
}

export function addSet(userId, { exerciseId, date, weight, reps, isComplete }) {
	const db = getDb();
	if (!getExercise(userId, exerciseId)) return { error: "unknown exercise", status: 404 };
	const sessionExerciseId = sessionExerciseFor(userId, date, exerciseId);
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM workout_sets WHERE session_exercise_id = ?")
			.get(sessionExerciseId).n) ?? 0;
	const info = db
		.prepare(
			`INSERT INTO workout_sets (session_exercise_id, user_id, exercise_id, date, weight_kg, reps, is_complete, order_index, logged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			sessionExerciseId,
			userId,
			exerciseId,
			date,
			round2(weight ?? 0),
			Math.max(0, Math.floor(reps ?? 0)),
			isComplete ? 1 : 0,
			next,
			now(),
		);
	const id = Number(info.lastInsertRowid);
	const record = holdsRepMax(getSetsForExercise(userId, exerciseId), id);
	return {
		id,
		isRepMax: !!record,
		prLabel: record ? `New ${record.reps}-rep max` : null,
	};
}

export function updateSet(userId, id, { weight, reps, isComplete }) {
	const db = getDb();
	const set = db.prepare("SELECT * FROM workout_sets WHERE id = ? AND user_id = ?").get(id, userId);
	if (!set) return null;
	db.prepare(
		`UPDATE workout_sets
         SET weight_kg = COALESCE(?, weight_kg), reps = COALESCE(?, reps), is_complete = COALESCE(?, is_complete)
       WHERE id = ? AND user_id = ?`,
	).run(
		weight === undefined ? null : round2(weight),
		reps === undefined ? null : Math.max(0, Math.floor(reps)),
		isComplete === undefined ? null : isComplete ? 1 : 0,
		id,
		userId,
	);
	return getSet(userId, id);
}

export function getSet(userId, id) {
	const db = getDb();
	return db.prepare("SELECT * FROM workout_sets WHERE id = ? AND user_id = ?").get(id, userId);
}

export function deleteSet(userId, id) {
	const db = getDb();
	const set = db.prepare("SELECT * FROM workout_sets WHERE id = ? AND user_id = ?").get(id, userId);
	if (!set) return false;
	db.prepare("DELETE FROM workout_sets WHERE id = ? AND user_id = ?").run(id, userId);
	// A block with no sets left is clutter: drop the exercise row (its sets are
	// already gone) and the group if it became empty too.
	const leftover = db
		.prepare("SELECT COUNT(*) AS n FROM workout_sets WHERE session_exercise_id = ?")
		.get(set.session_exercise_id).n;
	if (leftover === 0) {
		db.prepare("DELETE FROM session_exercises WHERE id = ?").run(set.session_exercise_id);
		if (set.group_id) {
			const groupLeft = db
				.prepare("SELECT COUNT(*) AS n FROM session_exercises WHERE group_id = ?")
				.get(set.group_id).n;
			if (groupLeft === 0) db.prepare("DELETE FROM session_groups WHERE id = ?").run(set.group_id);
		}
	}
	return true;
}

export function moveSet(userId, id, direction) {
	const db = getDb();
	const set = db.prepare("SELECT * FROM workout_sets WHERE id = ? AND user_id = ?").get(id, userId);
	if (!set) return false;
	const sibling = db
		.prepare(
			`SELECT * FROM workout_sets
          WHERE session_exercise_id = ? AND id != ? AND order_index ${direction === "up" ? "<" : ">"} ?
          ORDER BY order_index ${direction === "up" ? "DESC" : "ASC"} LIMIT 1`,
		)
		.get(set.session_exercise_id, id, set.order_index);
	if (!sibling) return false;
	db.prepare("UPDATE workout_sets SET order_index = ? WHERE id = ?").run(sibling.order_index, set.id);
	db.prepare("UPDATE workout_sets SET order_index = ? WHERE id = ?").run(set.order_index, sibling.id);
	return true;
}

export function moveSessionExercise(userId, id, { direction, groupId }) {
	const db = getDb();
	const row = db
		.prepare(
			`SELECT se.*, ws.session_id FROM session_exercises se
             JOIN workout_sessions ws ON ws.id = se.session_id
            WHERE se.id = ? AND ws.user_id = ?`,
		)
		.get(id, userId);
	if (!row) return false;
	if (groupId !== undefined && groupId !== row.group_id) {
		db.prepare("UPDATE session_exercises SET group_id = ? WHERE id = ?").run(groupId ?? null, id);
	}
	if (direction) {
		const sibling = db
			.prepare(
				`SELECT * FROM session_exercises
              WHERE session_id = ? AND id != ? AND order_index ${direction === "up" ? "<" : ">"} ?
              ORDER BY order_index ${direction === "up" ? "DESC" : "ASC"} LIMIT 1`,
			)
			.get(row.session_id, id, row.order_index);
		if (sibling) {
			db.prepare("UPDATE session_exercises SET order_index = ? WHERE id = ?").run(sibling.order_index, id);
			db.prepare("UPDATE session_exercises SET order_index = ? WHERE id = ?").run(row.order_index, sibling.id);
		}
	}
	return true;
}

// --- history / personal records --------------------------------------------

export function getWorkoutHistory(userId, { limit = 30, before } = {}) {
	const db = getDb();
	const where = ["ws.user_id = ?"];
	const args = [userId];
	if (before) {
		where.push("ws.date < ?");
		args.push(before);
	}
	const days = db
		.prepare(
			`SELECT ws.id, ws.date, COUNT(s.id) AS set_count, COUNT(DISTINCT s.exercise_id) AS exercise_count,
                COALESCE(SUM(s.weight_kg * s.reps), 0) AS volume,
                COALESCE(SUM(s.reps), 0) AS total_reps
           FROM workout_sessions ws
           JOIN session_exercises se ON se.session_id = ws.id
           JOIN workout_sets s ON s.session_exercise_id = se.id
          WHERE ${where.join(" AND ")}
          GROUP BY ws.id
          ORDER BY ws.date DESC
          LIMIT ?`,
		)
		.all(...args, limit);

	// Category colours per day drive the month strip's dots; fetching them in one
	// query beats the N+1 the habit stats route lives with.
	const ids = days.map((d) => d.id);
	const dots = new Map();
	if (ids.length) {
		const rows = db
			.prepare(
				`SELECT se.session_id, c.id AS category_id, c.color, c.name, COUNT(s.id) AS sets
             FROM session_exercises se
             JOIN workout_sets s ON s.session_exercise_id = se.id
             JOIN exercises e ON e.id = se.exercise_id
             JOIN exercise_categories c ON c.id = e.category_id
            WHERE se.session_id IN (${ids.map(() => "?").join(",")})
            GROUP BY se.session_id, c.id
            ORDER BY sets DESC`,
			)
			.all(...ids);
		for (const r of rows) {
			if (!dots.has(r.session_id)) dots.set(r.session_id, []);
			dots.get(r.session_id).push(r);
		}
	}

	return days.map((d) => ({
		...d,
		volume: round2(d.volume),
		categories: (dots.get(d.id) ?? []).slice(0, 3).map((c) => ({
			id: c.category_id,
			name: c.name,
			color: c.color,
			sets: c.sets,
		})),
	}));
}

export function getWorkoutSummary(userId) {
	const db = getDb();
	const row = db
		.prepare(
			`SELECT COUNT(*) AS sets, COUNT(DISTINCT date) AS days,
                COALESCE(SUM(weight_kg * reps), 0) AS volume,
                COALESCE(SUM(reps), 0) AS reps,
                MIN(date) AS first_date, MAX(date) AS last_date
           FROM workout_sets WHERE user_id = ?`,
		)
		.get(userId);
	return { ...row, volume: round2(row.volume) };
}

export function getWorkoutPBs(userId, { limit = 40 } = {}) {
	const sets = getAllSets(userId);
	const events = prEvents(sets)
		.slice(0, limit)
		.map((e) => ({ ...e, weight: round2(e.weight), e1rm: round2(e.e1rm) }));

	const db = getDb();
	const leaders = db
		.prepare(
			`SELECT e.id AS exercise_id, e.name, c.name AS category_name, c.color AS category_color,
                COUNT(s.id) AS sets, COUNT(DISTINCT s.date) AS days,
                MAX(CASE WHEN s.reps > 0 THEN s.weight_kg END) AS best_weight,
                MAX(s.date) AS last_date,
                COALESCE(SUM(s.weight_kg * s.reps), 0) AS volume
           FROM workout_sets s
           JOIN exercises e ON e.id = s.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE s.user_id = ?
          GROUP BY e.id
          HAVING COUNT(s.id) > 0
          ORDER BY days DESC, sets DESC`,
		)
		.all(userId)
		.map((l) => {
			// e1RM comes from the same table the exercise page uses: doing it in SQL
			// would fork the Brzycki/Epley split into a second, drifting copy.
			const table = repMaxTable(sets.filter((s) => s.exerciseId === l.exercise_id));
			return {
				...l,
				best_weight: round2(l.best_weight),
				volume: round2(l.volume),
				best_e1rm: round2(table.bestE1rm ?? 0),
			};
		});

	return { events, leaders };
}

export function getRepMaxGrid(userId, { categoryId, estimated } = {}) {
	const db = getDb();
	const where = ["s.user_id = ?", "s.reps > 0", "s.weight_kg > 0", "e.archived_at IS NULL"];
	const args = [userId];
	if (categoryId) {
		where.push("e.category_id = ?");
		args.push(categoryId);
	}
	const rows = db
		.prepare(
			`SELECT e.id, e.name, c.name AS category_name, c.color AS category_color, COUNT(s.id) AS sets
            FROM exercises e
            JOIN workout_sets s ON s.exercise_id = e.id
            LEFT JOIN exercise_categories c ON c.id = e.category_id
           WHERE ${where.join(" AND ")}
           GROUP BY e.id
           ORDER BY sets DESC, e.name`,
		)
		.all(...args);

	const all = getAllSets(userId);
	return rows.map((r) => {
		const sets = all.filter((s) => s.exerciseId === r.id);
		const table = repMaxTable(sets, { estimated: !!estimated });
		const byReps = {};
		for (const row of table.rows) byReps[row.reps] = { weight: round2(row.weight), superseded: row.superseded };
		return { ...r, bestE1rm: round2(table.bestE1rm ?? 0), maxReps: table.maxReps, repMax: byReps };
	});
}

// --- single exercise drill-down ---------------------------------------------

export function getExerciseOverview(userId, exerciseId, range) {
	const exercise = getExercise(userId, exerciseId);
	if (!exercise) return null;
	const from = rangeFrom(range);
	const sets = getSetsForExercise(userId, exerciseId);
	const inRange = from ? sets.filter((s) => s.date >= from) : sets;

	const byDate = new Map();
	for (const s of inRange) {
		const prev = byDate.get(s.date);
		const volume = (s.weight || 0) * (s.reps || 0);
		const point = prev ?? { date: s.date, maxWeight: 0, maxReps: 0, volume: 0, sets: 0, bestE1rm: 0 };
		point.maxWeight = Math.max(point.maxWeight, s.weight || 0);
		point.maxReps = Math.max(point.maxReps, s.reps || 0);
		point.volume = round2(point.volume + volume);
		point.sets += 1;
		point.bestE1rm = Math.max(point.bestE1rm, e1rm(s.weight || 0, s.reps || 0));
		byDate.set(s.date, point);
	}
	const points = [...byDate.values()]
		.sort((a, b) => (a.date < b.date ? -1 : 1))
		.map((p) => ({ ...p, maxWeight: round2(p.maxWeight), bestE1rm: round2(p.bestE1rm) }));

	const table = repMaxTable(sets);
	const events = prEvents(sets);
	const target = withTargetProgress(userId, getTargetForExercise(userId, exerciseId));

	return {
		exercise,
		target,
		graph: { points, range: range || "all" },
		repMax: {
			rows: table.rows.map((r) => ({ ...r, weight: round2(r.weight) })),
			bestE1rm: round2(table.bestE1rm ?? 0),
			maxReps: table.maxReps,
		},
		stats: {
			sets: inRange.length,
			reps: inRange.reduce((a, s) => a + (s.reps || 0), 0),
			volume: round2(inRange.reduce((a, s) => a + (s.weight || 0) * (s.reps || 0), 0)),
			sessions: byDate.size,
			averageWeight: round2(
				inRange.length
					? inRange.reduce((a, s) => a + (s.weight || 0), 0) / inRange.length
					: 0,
			),
			prCount: events.length,
			bestWeight: round2(table.rows.reduce((a, r) => Math.max(a, r.weight || 0), 0)),
		},
		prs: events.slice(0, 20).map((e) => ({ ...e, weight: round2(e.weight), e1rm: round2(e.e1rm) })),
	};
}

// --- estimated-1RM targets ---------------------------------------------------

// A raw exercise_targets row is not renderable: the card needs the e1RM you are
// standing at to know how far the goal is. Shared so the target list and the exercise
// detail cannot drift apart.
function withTargetProgress(userId, target) {
	if (!target) return null;
	const best = round2(repMaxTable(getSetsForExercise(userId, target.exercise_id)).bestE1rm ?? 0);
	return {
		...target,
		current_e1rm: best,
		// Actionable line: standing at the machine, "reach 12kg e1RM" is not
		// something you can aim at, "10 reps at 8.4kg" is.
		at_ten_reps: round2((best || target.target_e1rm_kg) * (1.0278 - 0.0278 * 10)),
		reached: best >= round2(target.target_e1rm_kg),
	};
}

export function getTargets(userId) {
	const db = getDb();
	return db
		.prepare(
			`SELECT t.*, e.name AS exercise_name, c.color AS category_color
           FROM exercise_targets t
           JOIN exercises e ON e.id = t.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE t.user_id = ?
          ORDER BY t.order_index, e.name`,
		)
		.all(userId)
		.map((t) => withTargetProgress(userId, t));
}

export function getTargetForExercise(userId, exerciseId) {
	const db = getDb();
	return db
		.prepare("SELECT * FROM exercise_targets WHERE user_id = ? AND exercise_id = ?")
		.get(userId, exerciseId);
}

export function addTarget(userId, exerciseId, targetE1rmKg) {
	const db = getDb();
	const existing = getTargetForExercise(userId, exerciseId);
	if (existing) {
		db.prepare("UPDATE exercise_targets SET target_e1rm_kg = ? WHERE id = ? AND user_id = ?").run(
			round2(targetE1rmKg),
			existing.id,
			userId,
		);
		return existing.id;
	}
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM exercise_targets WHERE user_id = ?")
			.get(userId).n) ?? 0;
	return db
		.prepare(
			"INSERT INTO exercise_targets (user_id, exercise_id, target_e1rm_kg, order_index) VALUES (?, ?, ?, ?)",
		)
		.run(userId, exerciseId, round2(targetE1rmKg), next).lastInsertRowid;
}

export function deleteTarget(userId, id) {
	const db = getDb();
	db.prepare("DELETE FROM exercise_targets WHERE id = ? AND user_id = ?").run(id, userId);
}
