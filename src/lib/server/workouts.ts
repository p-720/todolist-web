// Workout data layer. Kept out of db.ts the way calendar.ts is: the habit side
// of the file is already 1100 lines and the workout queries share nothing with it.
//
// Personal-record rules are NEVER evaluated here — they live in
// src/lib/workout-math.js so the same numbers can be asserted without a browser.
import { getDb, getSetting, setSetting } from "./db.ts";
import { DEFAULT_GROUP_NAME } from "./workout-ddl.js";
import { breakdown, e1rm, fillWeeks, prEvents, repMaxTable, volumeByWeek } from "../workout-math.js";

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

// Local calendar today, not toISOString(): the dates in the DB are the user's calendar
// days, and a UTC today is yesterday for anyone east of Greenwich — which would cut the
// week you are standing in off the end of the weekly graph.
function todayLocal() {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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

// Archived-ness and trained-ness are separate axes. `archivedOnly` is the library's
// Archived scope and overrides includeArchived, so no caller can ask for "only archived"
// and "everything" at once. The day picker sends neither flag, which is what keeps it clean.
export function getExercises(
	userId,
	{ categoryId, q, includeAll, includeArchived, archivedOnly, orderBy } = {},
) {
	const db = getDb();
	const where = ["e.user_id = ?"];
	const args = [userId];
	if (archivedOnly) where.push("e.archived_at IS NOT NULL");
	else if (!includeArchived) where.push("e.archived_at IS NULL");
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

// UNIQUE(user_id, name) is case-sensitive in SQLite, so `Lat pulldown` and `Lat Pulldown`
// would both land: one exercise, two rows, records split in half - the worst failure a PB
// tracker can have. Archived rows are searched too; they are hidden but still hold the key.
export function findExerciseByName(userId, name) {
	const db = getDb();
	return db
		.prepare(`SELECT id, name, archived_at FROM exercises WHERE user_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))`)
		.get(userId, name);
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

// NOTE the plain-assignment columns (category_id, notes, weight_increment,
// default_rest_seconds) clear a field the caller leaves out, unlike the COALESCE ones.
// Kept that way deliberately: "unset" and "empty" are different answers, so a caller has
// to send the whole row — which every caller in the app does, having just read it back.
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
		fields.isFavourite === undefined ? null : fields.isFavourite ? 1 : 0,
		fields.orderIndex ?? null,
		id,
		userId,
	);
}

export function archiveExercise(userId, id) {
	const db = getDb();
	db.prepare("UPDATE exercises SET archived_at = ? WHERE id = ? AND user_id = ?").run(now(), id, userId);
}

// Deliberately an unconditional clear: unarchiving something that is not archived has
// nothing to undo, so it answers ok rather than making a client guess whether it raced.
export function unarchiveExercise(userId, id) {
	const db = getDb();
	db.prepare("UPDATE exercises SET archived_at = NULL WHERE id = ? AND user_id = ?").run(id, userId);
}

// The library's one honest number line: the whole library, not the rows a chip happens
// to be leaving on screen. `defined` is everything not archived, trained its subset.
export function getExerciseCounts(userId) {
	const db = getDb();
	return db
		.prepare(
			`SELECT COUNT(*) FILTER (WHERE archived_at IS NULL) AS defined,
			        COUNT(*) FILTER (WHERE archived_at IS NULL AND EXISTS
			              (SELECT 1 FROM workout_sets s WHERE s.exercise_id = exercises.id)) AS trained,
			        COUNT(*) FILTER (WHERE archived_at IS NOT NULL) AS archived
		   FROM exercises WHERE user_id = ?`,
		)
		.get(userId);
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

// Every distinct load ever lifted for the given exercises, with the best reps at each.
// Batched behind one IN because this is all-time history: a per-exercise version
// re-scans workout_sets once per exercise on every day load. The one-exercise form
// is the same query, so a write can refresh the hint without reloading the day.
export function bestRepsBuckets(userId, exerciseIds) {
	const buckets = new Map();
	if (!exerciseIds.length) return buckets;
	const db = getDb();
	const rows = db
		.prepare(
			`SELECT exercise_id, weight_kg, MAX(reps) AS reps
          FROM workout_sets
         WHERE user_id = ? AND exercise_id IN (${exerciseIds.map(() => "?").join(",")})
           AND weight_kg > 0 AND reps > 0
         GROUP BY exercise_id, weight_kg
         ORDER BY weight_kg ASC`,
		)
		.all(userId, ...exerciseIds);
	for (const r of rows) {
		if (!buckets.has(r.exercise_id)) buckets.set(r.exercise_id, []);
		buckets.get(r.exercise_id).push({ weight: round2(r.weight_kg), reps: r.reps });
	}
	return buckets;
}

// Best single-DAY volume per exercise, batched like bestRepsBuckets: the day view puts
// it next to today's total, so it has to be the same unit (a day's tonnage). A single
// set's tonnage would compare a 3-set day against one set and read as a loss.
export function bestVolumeBuckets(userId, exerciseIds) {
	const buckets = new Map();
	if (!exerciseIds.length) return buckets;
	const db = getDb();
	const rows = db
		.prepare(
			`SELECT exercise_id, MAX(day_volume) AS best FROM (
			   SELECT exercise_id, date, SUM(weight_kg * reps) AS day_volume
			   FROM workout_sets
			   WHERE user_id = ? AND exercise_id IN (${exerciseIds.map(() => "?").join(",")})
			   GROUP BY exercise_id, date
			 ) GROUP BY exercise_id`,
		)
		.all(userId, ...exerciseIds);
	for (const r of rows) buckets.set(r.exercise_id, round2(r.best || 0));
	return buckets;
}

// Everything the log screen derives from an exercise's whole history. The day
// endpoint computes this once at load; a write has to hand back the same answer,
// because reloading the day rebuilds the rows under a field someone is typing in.
export function prSnapshot(userId, exerciseId, setId = null) {
	const events = prEvents(getSetsForExercise(userId, exerciseId));
	const event = setId == null ? null : events.find((e) => e.setId === setId);
	return {
		prSetIds: events.map((e) => e.setId),
		prLabel: event ? `New ${event.reps}-rep max` : null,
		bestRepsByWeight: bestRepsBuckets(userId, [exerciseId]).get(exerciseId) ?? [],
		// Recomputed on every write: adding a set can move the best day up (and deleting
		// one can move it back down), and the card has no other chance to hear about it.
		bestVolume: bestVolumeBuckets(userId, [exerciseId]).get(exerciseId) ?? 0,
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
	const exerciseIds = [...new Set(exercises.map((ex) => ex.exercise_id))];
	const buckets = bestRepsBuckets(userId, exerciseIds);
	const bestVolumes = bestVolumeBuckets(userId, exerciseIds);
	// Two things the log screen cannot get from the day itself: what to prefill (the
	// previous session's numbers, which is what makes logging fast) and which of today's
	// sets are records. One query per exercise is fine — a day is ten exercises.
	const withSets = exercises.map((ex) => {
		const recordIds = new Set(prEvents(getSetsForExercise(userId, ex.exercise_id)).map((e) => e.setId));
		return {
			...ex,
			sets: (setsByExercise.get(ex.id) ?? []).map((s) => ({
				id: s.id,
				weight: round2(s.weight_kg),
				reps: s.reps,
				isComplete: !!s.is_complete,
				orderIndex: s.order_index,
				isRecord: recordIds.has(s.id),
			})),
			last: previousWorkout(userId, ex.exercise_id, date),
			// shaped for bestRepsForWeight() in workout-math.js, which the weight
			// field calls on every keystroke
			bestRepsByWeight: buckets.get(ex.exercise_id) ?? [],
			// Today's own total is computed in the client from `sets`, so a row typed in
			// mid-set updates the line without another round trip.
			bestVolume: bestVolumes.get(ex.exercise_id) ?? 0,
		};
	});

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

// A plan's own block names have to survive being ticked in, so a day-add can name a block
// the day does not have yet. Matched case-insensitively: a plan says "Push" and a block
// typed by hand says "push", and two blocks would split one superset across the day.
// Returns null when no block was named, which is the caller's cue to use the day's last.
function resolveGroup(db, session, { groupId, group }) {
	if (groupId) return groupId;
	const name = String(group?.name ?? "").trim();
	if (!name) return null;
	const found = db
		.prepare("SELECT id FROM session_groups WHERE session_id = ? AND TRIM(name) = ? COLLATE NOCASE")
		.get(session.id, name);
	if (found) return found.id;
	return db
		.prepare(
			`INSERT INTO session_groups (session_id, name, color, order_index)
          VALUES (?, ?, ?, (SELECT COALESCE(MAX(order_index), -1) + 1 FROM session_groups WHERE session_id = ?))`,
		)
		.run(session.id, name, group?.color ?? null, session.id).lastInsertRowid;
}

// Adding an exercise to a day with no block named appends to the last group — the user logs
// one superset per day in their whole history, so asking which group each time would be
// friction for a case that never happens.
function sessionExerciseFor(userId, date, exerciseId, spec = {}) {
	const db = getDb();
	const session = ensureSession(userId, date);
	const existing = db
		.prepare("SELECT * FROM session_exercises WHERE session_id = ? AND exercise_id = ?")
		.get(session.id, exerciseId);
	// id, not the row: callers bind this straight into a statement, and an object would
	// be read as named parameters.
	if (existing) {
		// Ungrouped has no header to render under, so an add aimed at a block pulls it in.
		// Anything already sitting in a block of its own stays where the user put it.
		if (existing.group_id == null) {
			const target = resolveGroup(db, session, spec) ?? ensureGroup(db, session.id);
			db.prepare("UPDATE session_exercises SET group_id = ? WHERE id = ?").run(target, existing.id);
		}
		return existing.id;
	}

	const targetGroupId = resolveGroup(db, session, spec) ?? ensureGroup(db, session.id);
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM session_exercises WHERE session_id = ?")
			.get(session.id).n) ?? 0;
	return db
		.prepare(
			"INSERT INTO session_exercises (user_id, session_id, group_id, exercise_id, order_index) VALUES (?, ?, ?, ?, ?)",
		)
		.run(userId, session.id, targetGroupId, exerciseId, next).lastInsertRowid;
}

// --- sets -------------------------------------------------------------------

export function getAllSets(userId, { from } = {}) {
	const db = getDb();
	// No `is_complete` filter anywhere in these rows: a set you saved counts whether or not
	// you ticked it done. `date >= from` is the only narrowing these rollups do.
	return db
		.prepare(
			`SELECT s.id, s.exercise_id AS exerciseId, e.name AS exerciseName, s.date,
                s.weight_kg AS weight, s.reps, s.is_complete AS isComplete,
                e.category_id AS categoryId, c.name AS categoryName
           FROM workout_sets s
           JOIN exercises e ON e.id = s.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE s.user_id = ?${from ? " AND s.date >= ?" : ""}`,
		)
		.all(...(from ? [userId, from] : [userId]));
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
			`SELECT se.* FROM session_exercises se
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

// FitNotes copies the weights and reps you logged last time rather than leaving you
// at zero, so the day tree carries them. Same shape as a logged set so the client can
// render the hint with the row it already has.
function previousWorkout(userId, exerciseId, date) {
	const db = getDb();
	const lastDate = db
		.prepare("SELECT MAX(date) AS d FROM workout_sets WHERE user_id = ? AND exercise_id = ? AND date < ?")
		.get(userId, exerciseId, date)?.d;
	if (!lastDate) return null;
	const sets = db
		.prepare(
			`SELECT weight_kg, reps FROM workout_sets
             WHERE user_id = ? AND exercise_id = ? AND date = ? ORDER BY order_index, id`,
		)
		.all(userId, exerciseId, lastDate)
		.map((s) => ({ weight: round2(s.weight_kg), reps: s.reps }));
	return { date: lastDate, sets };
}

export function addExerciseToDay(userId, { date, exerciseId, groupId, group }) {
	// The exercise is checked first on purpose: resolving `group` creates the block, and a
	// rejected add must not leave the day with a block nothing was ever put in it.
	if (!getExercise(userId, exerciseId)) return { error: "unknown exercise", status: 404 };
	const db = getDb();
	const id = sessionExerciseFor(userId, date, exerciseId, { groupId, group });
	copyPreviousSets(db, userId, { id, exerciseId, date });
	return { id };
}

// What the last session held becomes today's rows, ready to adjust and tick off. FitNotes
// does this, and it is what makes a familiar session a tick-off instead of a typing test.
// The copies start unticked, so the day still shows what you have actually done, and only
// a fresh add copies: `sessionExerciseFor` is idempotent, so a second tap on the same
// exercise would otherwise double its rows.
function copyPreviousSets(db, userId, { id, exerciseId, date }) {
	if (db.prepare("SELECT COUNT(*) AS n FROM workout_sets WHERE session_exercise_id = ?").get(id).n) return;
	const last = previousWorkout(userId, exerciseId, date);
	if (!last?.sets?.length) return;
	const insert = db.prepare(
		`INSERT INTO workout_sets (session_exercise_id, user_id, exercise_id, date, weight_kg, reps, is_complete, order_index, logged_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
	);
	last.sets.forEach((s, i) => insert.run(id, userId, exerciseId, date, s.weight, s.reps, i, now()));
}

// Deleting an exercise from a day takes that day's sets with it. Leaving them would
// orphan rows the tree has nowhere to render, and the alternative — hiding them while
// they still count towards every PR and volume total — would make the numbers lie.
export function removeExerciseFromDay(userId, id) {
	const db = getDb();
	const row = db
		.prepare(
			`SELECT se.id FROM session_exercises se
             JOIN workout_sessions ws ON ws.id = se.session_id
            WHERE se.id = ? AND ws.user_id = ?`,
		)
		.get(id, userId);
	if (!row) return false;
	db.transaction(() => {
		db.prepare("DELETE FROM workout_sets WHERE session_exercise_id = ?").run(row.id);
		db.prepare("DELETE FROM session_exercises WHERE id = ?").run(row.id);
	})();
	return true;
}

// --- superset blocks --------------------------------------------------------

function ownedGroup(db, userId, id) {
	return db
		.prepare(
			`SELECT g.* FROM session_groups g
             JOIN workout_sessions ws ON ws.id = g.session_id
            WHERE g.id = ? AND ws.user_id = ?`,
		)
		.get(id, userId);
}

export function addGroup(userId, date, name) {
	const db = getDb();
	const session = ensureSession(userId, date);
	const next =
		(db
			.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM session_groups WHERE session_id = ?")
			.get(session.id).n) ?? 0;
	return db
		.prepare("INSERT INTO session_groups (session_id, name, color, order_index) VALUES (?, ?, NULL, ?)")
		.run(session.id, (name || DEFAULT_GROUP_NAME).trim(), next).lastInsertRowid;
}

export function updateGroup(userId, id, { name, color }) {
	const db = getDb();
	const row = ownedGroup(db, userId, id);
	if (!row) return false;
	if (name !== undefined) db.prepare("UPDATE session_groups SET name = ? WHERE id = ?").run(String(name).trim() || row.name, id);
	if (color !== undefined) db.prepare("UPDATE session_groups SET color = ? WHERE id = ?").run(color || null, id);
	return true;
}

export function moveGroup(userId, id, direction) {
	const db = getDb();
	const row = ownedGroup(db, userId, id);
	if (!row) return false;
	const sibling = db
		.prepare(
			`SELECT * FROM session_groups
              WHERE session_id = ? AND id != ? AND order_index ${direction === "up" ? "<" : ">"} ?
              ORDER BY order_index ${direction === "up" ? "DESC" : "ASC"} LIMIT 1`,
		)
		.get(row.session_id, id, row.order_index);
	if (!sibling) return true;
	db.prepare("UPDATE session_groups SET order_index = ? WHERE id = ?").run(sibling.order_index, id);
	db.prepare("UPDATE session_groups SET order_index = ? WHERE id = ?").run(row.order_index, sibling.id);
	return true;
}

// Its exercises move out rather than being deleted with the block: losing logged sets
// because someone cleared a superset label is the worse failure, and the day tree
// already renders an ungrouped block.
export function deleteGroup(userId, id) {
	const db = getDb();
	const row = ownedGroup(db, userId, id);
	if (!row) return false;
	db.prepare("UPDATE session_exercises SET group_id = NULL WHERE group_id = ?").run(id);
	db.prepare("DELETE FROM session_groups WHERE id = ?").run(id);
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

	const dots = dotsBySession(db, days.map((d) => d.id));

	return days.map((d) => ({
		...d,
		volume: round2(d.volume),
		categories: (dots.get(d.id) ?? []).slice(0, 3),
	}));
}

// Category colours per day drive the dots on every day row the app draws. One GROUP BY
// over the days being shown, shared by history and calendar rather than forked per endpoint.
function dotsBySession(db, sessionIds) {
	const dots = new Map();
	if (!sessionIds.length) return dots;
	const rows = db
		.prepare(
			`SELECT se.session_id, c.id AS category_id, c.color, c.name, COUNT(s.id) AS sets
             FROM session_exercises se
             JOIN workout_sets s ON s.session_exercise_id = se.id
             JOIN exercises e ON e.id = se.exercise_id
             JOIN exercise_categories c ON c.id = e.category_id
            WHERE se.session_id IN (${sessionIds.map(() => "?").join(",")})
            GROUP BY se.session_id, c.id
            ORDER BY sets DESC`,
		)
		.all(...sessionIds);
	for (const r of rows) {
		if (!dots.has(r.session_id)) dots.set(r.session_id, []);
		dots.get(r.session_id).push({ id: r.category_id, name: r.name, color: r.color, sets: r.sets });
	}
	return dots;
}

// Next month's first day. `month` is validated YYYY-MM by the caller, so the bound is
// string math rather than a Date — a Date would roll to UTC and can name the wrong month.
function nextMonthStart(month) {
	const year = Number(month.slice(0, 4));
	const number = Number(month.slice(5, 7));
	return number === 12 ? `${year + 1}-01-01` : `${year}-${String(number + 1).padStart(2, "0")}-01`;
}

// Where the grid lands when no month was asked for: the newest month that actually has
// a set in it, so the History tab never opens on an empty month for anyone who took a
// week off.
function latestTrainedMonth(db, userId) {
	const last = db.prepare("SELECT MAX(date) AS d FROM workout_sets WHERE user_id = ?").get(userId)?.d;
	return last ? String(last).substring(0, 7) : null;
}

// One scalar, over every day ever logged — see getWorkoutCalendar for why it is not
// measured per month.
function maxDailyVolume(db, userId) {
	const row = db
		.prepare(
			`SELECT COALESCE(MAX(day_volume), 0) AS n FROM (
             SELECT COALESCE(SUM(s.weight_kg * s.reps), 0) AS day_volume
               FROM workout_sessions ws
               JOIN session_exercises se ON se.session_id = ws.id
               JOIN workout_sets s ON s.session_exercise_id = se.id
              WHERE ws.user_id = ?
              GROUP BY ws.id
           )`,
		)
		.get(userId);
	return round2(row?.n ?? 0);
}

// The History tab's month grid: one row per trained day, nothing for the days you did
// not train. `maxVolume` is measured across ALL history on purpose — a per-month maximum
// would repaint every cell in every month you arrowed back to, which is the one thing a
// colour scale cannot do.
export function getWorkoutCalendar(userId, { month } = {}) {
	const db = getDb();
	const target = month || latestTrainedMonth(db, userId);
	if (!target) return { month: null, maxVolume: 0, days: [] };

	const days = db
		.prepare(
			`SELECT ws.id, ws.date, COUNT(s.id) AS set_count, COUNT(DISTINCT s.exercise_id) AS exercise_count,
                COALESCE(SUM(s.weight_kg * s.reps), 0) AS volume
           FROM workout_sessions ws
           JOIN session_exercises se ON se.session_id = ws.id
           JOIN workout_sets s ON s.session_exercise_id = se.id
          WHERE ws.user_id = ? AND ws.date >= ? AND ws.date < ?
          GROUP BY ws.id
          ORDER BY ws.date DESC`,
		)
		.all(userId, `${target}-01`, nextMonthStart(target));

	const dots = dotsBySession(db, days.map((d) => d.id));

	return {
		month: target,
		maxVolume: maxDailyVolume(db, userId),
		days: days.map((d) => ({
			date: d.date,
			volume: round2(d.volume),
			set_count: d.set_count,
			exercise_count: d.exercise_count,
			categories: (dots.get(d.id) ?? []).slice(0, 3),
		})),
	};
}

// --- over-time analysis ------------------------------------------------------

// A donut with 29 wedges is unreadable, so the tail past the first 8 slices is one slice.
const TOP_SLICES = 8;

// One row per Monday in the window, oldest first — including the Mondays with nothing on
// them, which `fillWeeks` adds back. `range=all` runs from the first day ever logged, so
// the graph's own x-axis is the whole history rather than a window the user cannot see.
export function getWorkoutProgress(userId, { range } = {}) {
	const db = getDb();
	const from = rangeFrom(range);
	const weeks = volumeByWeek(getAllSets(userId, { from }));
	const start = from ?? db.prepare("SELECT MIN(date) AS d FROM workout_sets WHERE user_id = ?").get(userId)?.d;
	return fillWeeks(weeks, { from: start, to: todayLocal() }).map((w) => ({
		week_start: w.weekStart,
		volume: w.volume,
		sets: w.sets,
		reps: w.reps,
		active_days: w.days,
	}));
}

export function getWorkoutBreakdown(userId, { by = "category", metric = "volume", range } = {}) {
	// id-keyed so the pure rollup can look up both the label and the colour of a slice;
	// an exercise slice wears the colour of the category it sits in.
	const categories = Object.fromEntries(getExerciseCategories(userId).map((c) => [c.id, c]));
	return breakdown(getAllSets(userId, { from: rangeFrom(range) }), {
		by,
		metric,
		categories,
		top: TOP_SLICES,
		withColor: true,
	});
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
		const rep_max = {};
		for (const row of table.rows) rep_max[row.reps] = { weight: round2(row.weight), superseded: row.superseded };
		// repMaxTable's camelCase is the pure module's own shape; API rows stay snake_case
		return { ...r, best_e1rm: round2(table.bestE1rm ?? 0), max_reps: table.maxReps, rep_max };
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
		// The exercise card dropped its bests list, so nothing here renders this any more. The
		// payload stays as it was: the Android app reads this endpoint.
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

// --- plans (FitNotes routines: a named group of exercises you stamp onto a day) ------

// One builder for the list the sheet paints and for the answer a save hands back, so the
// two cannot drift into different shapes of the same plan.
function planGroups(db, templateId) {
	const groups = db
		.prepare(
			"SELECT id, name, color, order_index FROM template_groups WHERE template_id = ? ORDER BY order_index, id",
		)
		.all(templateId);
	const exercises = db.prepare(
		`SELECT e.id, e.name, c.color AS category_color
           FROM template_exercises te
           JOIN exercises e ON e.id = te.exercise_id
           LEFT JOIN exercise_categories c ON c.id = e.category_id
          WHERE te.template_group_id = ? ORDER BY te.order_index, te.id`,
	);
	return groups.map((g) => ({ ...g, exercises: exercises.all(g.id) }));
}

export function getTemplates(userId) {
	const db = getDb();
	const templates = db
		.prepare("SELECT id, name, order_index FROM session_templates WHERE user_id = ? ORDER BY order_index, id")
		.all(userId);
	return templates
		.map((t) => ({ ...t, groups: planGroups(db, t.id) }))
		// A plan with nothing in it is a row the importer left behind, not a choice.
		.filter((t) => t.groups.some((g) => g.exercises.length > 0));
}

export function getTemplate(userId, id) {
	const db = getDb();
	const row = db
		.prepare("SELECT id, name, order_index FROM session_templates WHERE id = ? AND user_id = ?")
		.get(id, userId);
	return row ? { ...row, groups: planGroups(db, row.id) } : null;
}

// Whole-structure replace, not a diff: a plan's blocks have no identity the client can
// carry across a reorder (template_groups.id is a row id the UI never sees), so the only
// honest write is "here is the plan now". order_index is rewritten to match array order
// in both directions — blocks first, then the exercises inside each block.
export function updateTemplate(userId, id, { name, groups }) {
	const db = getDb();
	const plan = db.prepare("SELECT id FROM session_templates WHERE id = ? AND user_id = ?").get(id, userId);
	if (!plan) return { error: "unknown plan", status: 404 };

	const trimmed = String(name ?? "").trim();
	if (!trimmed) return { error: "A plan needs a name.", status: 400 };
	if (!Array.isArray(groups)) return { error: "missing groups", status: 400 };

	const exerciseIds = [
		...new Set(
			groups.flatMap((g) => (g?.exercises ?? []).map((e) => Number(e?.exerciseId)).filter(Number.isInteger)),
		),
	];
	// getTemplates hides a plan with nothing in it, so an emptied plan would look like the
	// app ate it. The way to get rid of a plan is to delete it, and the copy says so.
	if (!exerciseIds.length) {
		return { error: "A plan needs at least one exercise - delete the plan instead.", status: 400 };
	}
	const mine = new Set(
		db
			.prepare(`SELECT id FROM exercises WHERE user_id = ? AND id IN (${exerciseIds.map(() => "?").join(",")})`)
			.all(userId, ...exerciseIds)
			.map((r) => r.id),
	);
	const foreign = exerciseIds.filter((x) => !mine.has(x));
	if (foreign.length) return { error: "unknown exercise in plan", status: 400 };

	db.transaction(() => {
		db.prepare("UPDATE session_templates SET name = ? WHERE id = ? AND user_id = ?").run(trimmed, id, userId);
		// FK cascades are declared on these tables but the connection never turns on
		// `PRAGMA foreign_keys`, so the children go here by hand.
		db.prepare("DELETE FROM template_exercises WHERE template_group_id IN (SELECT id FROM template_groups WHERE template_id = ?)").run(id);
		db.prepare("DELETE FROM template_groups WHERE template_id = ?").run(id);
		groups.forEach((g, gi) => {
			const groupId = db
				.prepare("INSERT INTO template_groups (template_id, name, color, order_index) VALUES (?, ?, ?, ?)")
				.run(id, String(g?.name ?? "").trim() || DEFAULT_GROUP_NAME, g?.color ?? null, gi).lastInsertRowid;
			(g?.exercises ?? []).forEach((e, ei) => {
				const exerciseId = Number(e?.exerciseId);
				if (!Number.isInteger(exerciseId)) return;
				db.prepare("INSERT INTO template_exercises (template_group_id, exercise_id, order_index) VALUES (?, ?, ?)").run(groupId, exerciseId, ei);
			});
		});
	})();
	return getTemplate(userId, id);
}

// Hard delete, not archive: a plan has no history of its own and nothing can ever show an
// archived one again, so an archive would just be an invisible row. Nothing points at a
// plan — not a session, not a set — so no logged day can be reached from here.
export function deleteTemplate(userId, id) {
	const db = getDb();
	if (!db.prepare("SELECT id FROM session_templates WHERE id = ? AND user_id = ?").get(id, userId)) return false;
	db.transaction(() => {
		db.prepare("DELETE FROM template_exercises WHERE template_group_id IN (SELECT id FROM template_groups WHERE template_id = ?)").run(id);
		db.prepare("DELETE FROM template_groups WHERE template_id = ?").run(id);
		db.prepare("DELETE FROM session_templates WHERE id = ? AND user_id = ?").run(id, userId);
	})();
	return true;
}

// Idempotent by design: the day's exercises are keyed on (session, exercise), so
// re-applying a plan tops the day up instead of doubling every block.
export function applyTemplate(userId, templateId, date) {
	const db = getDb();
	const template = db.prepare("SELECT id, name FROM session_templates WHERE id = ? AND user_id = ?").get(templateId, userId);
	if (!template) return { error: "unknown plan", status: 404 };
	const session = ensureSession(userId, date);
	const groupIdFor = new Map();
	let added = 0;
	for (const tg of db
		.prepare("SELECT id, name, color FROM template_groups WHERE template_id = ? ORDER BY order_index, id")
		.all(template.id)) {
		for (const te of db
			.prepare("SELECT exercise_id FROM template_exercises WHERE template_group_id = ? ORDER BY order_index, id")
			.all(tg.id)) {
			if (db.prepare("SELECT 1 FROM session_exercises WHERE session_id = ? AND exercise_id = ?").get(session.id, te.exercise_id)) continue;
			// resolved on the first exercise that actually needs it, so a block whose every
			// exercise is already on the day does not appear on it as an empty header
			if (!groupIdFor.has(tg.id)) {
				groupIdFor.set(tg.id, resolveGroup(db, session, { group: { name: tg.name, color: tg.color } }));
			}
			sessionExerciseFor(userId, date, te.exercise_id, { groupId: groupIdFor.get(tg.id) });
			added += 1;
		}
	}
	return { added, name: template.name };
}

export function createTemplateFromDay(userId, { date, name }) {
	const db = getDb();
	const session = getSessionRow(userId, date);
	const rows = db
		.prepare(
			`SELECT se.group_id, se.exercise_id, se.order_index, g.name AS group_name, g.color AS group_color, g.order_index AS group_order
              FROM session_exercises se
              LEFT JOIN session_groups g ON g.id = se.group_id
             WHERE se.session_id = ?
             ORDER BY COALESCE(g.order_index, 9999), se.order_index, se.id`,
		)
		.all(session?.id ?? -1);
	if (!rows.length) return { error: "nothing logged on that day", status: 400 };

	const templateName = String(name || "").trim() || `Plan ${date}`;
	const id = db
		.prepare(
			`INSERT INTO session_templates (user_id, name, order_index)
              VALUES (?, ?, (SELECT COALESCE(MAX(order_index), -1) + 1 FROM session_templates WHERE user_id = ?))`,
		)
		.run(userId, templateName, userId).lastInsertRowid;

	// Blocks are deduped by name because a plan has no block identity beyond its name,
	// and a day's ungrouped exercises all land in one trailing block.
	const groupIds = new Map();
	let order = -1;
	for (const row of rows) {
		const key = row.group_name ?? null;
		if (!groupIds.has(key)) {
			order += 1;
			groupIds.set(
				key,
				db.prepare("INSERT INTO template_groups (template_id, name, color, order_index) VALUES (?, ?, ?, ?)").run(id, key ?? DEFAULT_GROUP_NAME, row.group_color ?? null, order).lastInsertRowid,
			);
		}
		db.prepare("INSERT INTO template_exercises (template_group_id, exercise_id, order_index) VALUES (?, ?, ?)").run(groupIds.get(key), row.exercise_id, row.order_index);
	}
	return { id, name: templateName };
}

// --- app settings (seeded by the importer, editable later in the UI) ------------------

function settingNumber(userId, key, fallback) {
	const raw = getSetting(userId, key)?.value;
	if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
	const n = Number(raw);
	return Number.isFinite(n) ? n : fallback;
}

const flag = (userId, key, fallback = 1) => settingNumber(userId, key, fallback) === 1;

// Rest seconds resolve per exercise first (ex.default_rest_seconds), then here — the
// same order FitNotes uses, so an imported exercise keeps the pause it was logged with.
export function getWorkoutSettings(userId) {
	return {
		restSeconds: settingNumber(userId, "workout_rest_seconds", 180),
		restAutoStart: flag(userId, "workout_rest_auto_start"),
		restVibrate: flag(userId, "workout_rest_vibrate"),
		restSound: flag(userId, "workout_rest_sound"),
		// The one switch here that defaults off: it asks the OS for a permission, and an
		// "on" switch the browser refuses to act on is exactly the silent failure this
		// feature exists to remove.
		restNotify: flag(userId, "workout_rest_notify", 0),
		weightIncrement: settingNumber(userId, "workout_weight_increment", 1),
		trackPrs: flag(userId, "workout_track_prs"),
		// On by default: the tick is also what starts the break, so a fresh user who has to tap
		// it on every set gets the friction first and the reason to keep using it never.
		// Anyone who logs ahead of themselves turns it off in the settings sheet.
		markComplete: flag(userId, "workout_mark_complete"),
	};
}

// PATCH owns exactly these. `workout_weight_increment` and `workout_track_prs` are still
// reported above because the import wrote them, but nothing reads either one — accepting
// a write for them would let the UI promise a behaviour that does not exist.
const WRITABLE_SETTINGS = {
	restSeconds: { column: "workout_rest_seconds", sentence: "Rest seconds have to be a whole number of seconds from 0 to 3600." },
	restAutoStart: { column: "workout_rest_auto_start", flag: true, sentence: "Start the break when I tick a set has to be on or off." },
	restSound: { column: "workout_rest_sound", flag: true, sentence: "Rest sound has to be on or off." },
	restVibrate: { column: "workout_rest_vibrate", flag: true, sentence: "Vibrate has to be on or off." },
	restNotify: { column: "workout_rest_notify", flag: true, sentence: "Notification when the break ends has to be on or off." },
	markComplete: { column: "workout_mark_complete", flag: true, sentence: "Mark sets complete has to be on or off." },
};

// Partial update, camelCase in. Validates the whole body before touching the DB so a
// request that would be rejected half-way cannot leave the settings disagreeing.
// Returns { error, status } or null on success — the caller answers with getWorkoutSettings
// so the client repaints from the row it just wrote rather than from what it typed.
export function updateWorkoutSettings(userId, body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Send the settings you want changed as a JSON object.", status: 400 };

	const writes = [];
	for (const [name, value] of Object.entries(body)) {
		const spec = WRITABLE_SETTINGS[name];
		// Refused rather than skipped: silently dropping a key is what makes a setting
		// look saved in the UI when the row behind it never changed.
		if (!spec) return { error: `There is no setting called ${name}.`, status: 400 };
		if (value === undefined) continue;

		if (spec.flag) {
			if (typeof value !== "boolean") return { error: spec.sentence, status: 400 };
			// "1"/"0", never true/false: setSetting binds a string, and the same trap that
			// makes updateExercise 500 on a boolean lives here too.
			writes.push([spec.column, value ? "1" : "0"]);
			continue;
		}
		// A number that is not an integer (or is a numeric string) is nonsense for a length
		// in seconds, so it is rejected instead of rounded to something the user did not ask for.
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 3600) return { error: spec.sentence, status: 400 };
		writes.push([spec.column, String(value)]);
	}

	if (!writes.length) return null;
	// One transaction: setSetting deletes on an empty value, so a mid-list throw would
	// otherwise leave the flags half-applied and the sheet showing something else.
	getDb().transaction(() => {
		for (const [column, value] of writes) setSetting(userId, column, value);
	})();
	return null;
}
