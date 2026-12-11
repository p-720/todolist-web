import { getDb } from "./db";

// Everything here is scoped to a user and to one aspiration. Nothing in this
// module writes to habits/sessions: Golden Behaviors are a reference list, and
// creating the real habit stays a manual step in the Today tab.

const KINDS = new Set(["one_time", "habit_start", "habit_stop"]);
export const DEFAULT_ASPIRATION = "Master Tiny Habits";

function now() {
	return new Date().toISOString().replace("T", " ").substring(0, 19);
}

function kindOf(value) {
	return KINDS.has(value) ? value : "one_time";
}

// Scores are axis fractions (-1..1) the grid multiplies by half its width, so a
// wild value from an old client parks the card outside the canvas and it can
// never be dragged back in.
function score(value, fallback = 0) {
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(1, Math.max(-1, n));
}

// sqlite has no boolean type; everything above this line works in 0/1.
function behavior(row) {
	return {
		...row,
		impact_score: Number(row.impact_score),
		feasibility_score: Number(row.feasibility_score),
		is_golden: !!row.is_golden,
		is_archived: !!row.is_archived,
	};
}

// --- Aspirations ------------------------------------------------------------

export function listAspirations(userId) {
	return getDb()
		.prepare("SELECT * FROM focus_aspirations WHERE user_id = ? ORDER BY id ASC")
		.all(userId);
}

export function getAspiration(id, userId) {
	return getDb()
		.prepare("SELECT * FROM focus_aspirations WHERE id = ? AND user_id = ?")
		.get(id, userId);
}

// The tab is unusable without an aspiration to point the axes at, so the first
// read seeds one (same idea as ensureDefaultGroup for habits).
export function ensureAspiration(userId) {
	const existing = listAspirations(userId)[0];
	if (existing) return existing;
	const id = getDb()
		.prepare("INSERT INTO focus_aspirations (user_id, title, created_at) VALUES (?, ?, ?)")
		.run(userId, DEFAULT_ASPIRATION, now()).lastInsertRowid;
	return getAspiration(id, userId);
}

export function addAspiration(userId, title) {
	const clean = String(title ?? "").trim();
	if (!clean) return null;
	return getDb()
		.prepare("INSERT INTO focus_aspirations (user_id, title, created_at) VALUES (?, ?, ?)")
		.run(userId, clean, now()).lastInsertRowid;
}

export function renameAspiration(id, userId, title) {
	const clean = String(title ?? "").trim();
	// An empty title would blank every axis label on the map; keep the old one.
	if (!clean) return false;
	return getDb()
		.prepare("UPDATE focus_aspirations SET title = ? WHERE id = ? AND user_id = ?")
		.run(clean, id, userId).changes > 0;
}

export function deleteAspiration(id, userId) {
	const db = getDb();
	const run = db.transaction(() => {
		db.prepare("DELETE FROM focus_behaviors WHERE aspiration_id = ? AND user_id = ?").run(id, userId);
		db.prepare("DELETE FROM focus_aspirations WHERE id = ? AND user_id = ?").run(id, userId);
	});
	run();
}

// --- Behaviors --------------------------------------------------------------

export function listBehaviors(userId, aspirationId) {
	return getDb()
		.prepare(
			"SELECT * FROM focus_behaviors WHERE user_id = ? AND aspiration_id = ? ORDER BY id ASC",
		)
		.all(userId, aspirationId)
		.map(behavior);
}

export function getBehavior(id, userId) {
	const row = getDb()
		.prepare("SELECT * FROM focus_behaviors WHERE id = ? AND user_id = ?")
		.get(id, userId);
	return row ? behavior(row) : null;
}

export function addBehavior(userId, aspirationId, title, kind) {
	const clean = String(title ?? "").trim();
	if (!clean) return null;
	// A behavior hanging off someone else's aspiration would vanish from every
	// map but its own id would still be answerable.
	if (!getAspiration(aspirationId, userId)) return null;
	return getDb()
		.prepare(
			`INSERT INTO focus_behaviors (user_id, aspiration_id, title, kind, impact_score, feasibility_score, is_golden, is_archived, created_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?)`,
		)
		.run(userId, aspirationId, clean, kindOf(kind), now()).lastInsertRowid;
}

export function updateBehavior(id, userId, patch) {
	const db = getDb();
	const row = getBehavior(id, userId);
	if (!row) return false;

	const fields = [];
	const params = [];
	const set = (column, value) => {
		fields.push(`${column} = ?`);
		params.push(value);
	};

	if (patch.title !== undefined && String(patch.title).trim()) {
		set("title", String(patch.title).trim());
	}
	if (patch.kind !== undefined) set("kind", kindOf(patch.kind));
	if (patch.impactScore !== undefined) set("impact_score", score(patch.impactScore, row.impact_score));
	if (patch.feasibilityScore !== undefined) {
		set("feasibility_score", score(patch.feasibilityScore, row.feasibility_score));
	}
	if (patch.isGolden !== undefined) set("is_golden", patch.isGolden ? 1 : 0);
	if (patch.isArchived !== undefined) set("is_archived", patch.isArchived ? 1 : 0);

	if (!fields.length) return false;
	params.push(id, userId);
	db.prepare(`UPDATE focus_behaviors SET ${fields.join(", ")} WHERE id = ? AND user_id = ?`).run(
		...params,
	);
	return true;
}

export function deleteBehavior(id, userId) {
	return getDb().prepare("DELETE FROM focus_behaviors WHERE id = ? AND user_id = ?").run(id, userId)
		.changes > 0;
}

// "Hide the ones I didn't pick": the swarm is meant to be big and disposable, so
// clearing the map is one click and undo is one click back.
export function setNonGoldenArchived(userId, aspirationId, archived) {
	return getDb()
		.prepare(
			"UPDATE focus_behaviors SET is_archived = ? WHERE user_id = ? AND aspiration_id = ? AND is_golden = 0",
		)
		.run(archived ? 1 : 0, userId, aspirationId).changes;
}
