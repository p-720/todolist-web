import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import dayjs from "dayjs";
import path from "node:path";
import { signUserToken } from "../auth-server.js";
import { e1rm, repMaxTable, repWeightForE1rm, weekStart } from "../src/lib/workout-math.js";

// The app's only login is a password whose hash is the sole copy of it in the repo, so
// the spec can't derive it. Instead it mints the same `pomo_token` cookie the login
// endpoint would set. POMOTASK_TEST_PASSWORD still wins when set, for runs against a
// remote APP_URL where the local DB isn't reachable.
const BASE_URL = process.env.APP_URL || "http://localhost:5173/pomotask";
const DB_PATH = process.env.POMOTASK_DB || path.resolve("data/pomotasker.db");
const TEST_USER = process.env.POMOTASK_TEST_USER || "p720";

/** Rows the spec writes, torn down by name so a failed run cannot pollute history. */
const SCRATCH_EXERCISE = "Zz Spec Scratch Curl";
const SCRATCH_PB_EXERCISE = "Zz Spec PB Curl";
const SCRATCH_RENAMED = "Zz Spec Renamed Curl";
// Its own name for the multi-device tests: two sockets of one user writing the same
// exercise is hard enough to debug without it doubling up as another test's subject.
const SCRATCH_SYNC = "Zz Spec Sync Curl";
const SCRATCH_VOLUME_EXERCISE = "Zz Spec Volume Curl";
const SCRATCH_CATEGORY = "Zz Spec Scratch Category";
const SCRATCH_RENAMED_CAT = "Zz Spec Renamed Category";

let token = null;

async function mintToken() {
	if (token) return token;
	const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
	const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(TEST_USER);
	db.close();
	if (!user) throw new Error(`no user ${TEST_USER} in ${DB_PATH}`);
	token = await signUserToken({ id: user.id, username: user.username });
	return token;
}

async function signIn(page, request) {
	if (process.env.POMOTASK_TEST_PASSWORD) {
		const res = await request.post(`${BASE_URL}/api/auth`, {
			data: { action: "login", username: TEST_USER, password: process.env.POMOTASK_TEST_PASSWORD },
		});
		if (!res.ok()) throw new Error(`login as ${TEST_USER} failed: ${res.status()}`);
		const match = res.headers()["set-cookie"]?.match(/^([^=]+)=([^;]*)/);
		if (match) {
			await page.context().addCookies([
				{ name: match[1], value: match[2], domain: new URL(BASE_URL).hostname, path: "/", httpOnly: true },
			]);
			return;
		}
	}
	const jwt = await mintToken();
	await page.context().addCookies([{ name: "pomo_token", value: jwt, url: BASE_URL }]);
}

const api = (path) => `${BASE_URL}/api/workout/${path}`;

// The Workout tab is in the side nav on wide viewports and the bottom bar on narrow
// ones; whichever is visible is the one to click.
async function openWorkout(page) {
	await page.goto(BASE_URL);
	const nav = page.getByText("Workout", { exact: true });
	for (let i = 0; i < (await nav.count()); i++) {
		if (await nav.nth(i).isVisible()) {
			await nav.nth(i).click();
			break;
		}
	}
}

// Wipes a date the spec built in the UI, so the imported history stays the only data.
async function wipeDay(date) {
	const db = new Database(DB_PATH);
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	const session = db.prepare("SELECT id FROM workout_sessions WHERE user_id = ? AND date = ?").get(user.id, date);
	if (session) {
		db.prepare("DELETE FROM workout_sets WHERE session_exercise_id IN (SELECT id FROM session_exercises WHERE session_id = ?)").run(session.id);
		db.prepare("DELETE FROM session_exercises WHERE session_id = ?").run(session.id);
		db.prepare("DELETE FROM session_groups WHERE session_id = ?").run(session.id);
		db.prepare("DELETE FROM workout_sessions WHERE id = ?").run(session.id);
	}
	db.close();
}

// Local calendar date offset by days: the app treats dates as calendar days, so a UTC
// format here would drift a day for anyone east of Greenwich.
function localDate(days) {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function openDb(readonly) {
	return new Database(DB_PATH, readonly ? { readonly: true, fileMustExist: true } : undefined);
}

// The newest month the imported history actually trained in, ignoring anything ahead of
// today: that is the month the grid is expected to open on, and any day in it can be
// tapped without arrowing anywhere.
function latestTrainedMonth() {
	const db = openDb(true);
	const row = db
		.prepare(
			"SELECT MAX(s.date) AS d FROM workout_sets s JOIN users u ON u.id = s.user_id WHERE u.username = ? AND s.date <= date('now', 'localtime')",
		)
		.get(TEST_USER);
	db.close();
	return row.d.substring(0, 7);
}

// Days the imported history has in `month` (YYYY-MM), newest first. Read from the file so
// the grid is checked against the data rather than against the endpoint it draws from.
function monthDays(month) {
	const db = openDb(true);
	const rows = db
		.prepare(
			`SELECT s.date, COUNT(*) AS sets, COUNT(DISTINCT s.exercise_id) AS exercises,
                 SUM(s.weight_kg * s.reps) AS volume
            FROM workout_sets s JOIN users u ON u.id = s.user_id
           WHERE u.username = ? AND substr(s.date, 1, 7) = ?
           GROUP BY s.date
           ORDER BY s.date DESC`,
		)
		.all(TEST_USER, month);
	db.close();
	return rows;
}

// The heaviest day ever logged, which is what `maxVolume` is supposed to be measured against.
function allTimeHeaviestDay() {
	const db = openDb(true);
	const row = db
		.prepare(
			`SELECT s.date, SUM(s.weight_kg * s.reps) AS volume
            FROM workout_sets s JOIN users u ON u.id = s.user_id
           WHERE u.username = ?
           GROUP BY s.date
           ORDER BY volume DESC
           LIMIT 1`,
		)
		.get(TEST_USER);
	db.close();
	return row;
}

const monthLabel = (month) => dayjs(`${month}-01`).format("MMMM YYYY");

// Mondays the weekly graph is meant to draw: the week of `from` through the week you are
// standing in, inclusive. `weekStart` is the app's own, whose Monday rule is pinned in
// tests/workout-math.test.mjs — a second copy here could drift and still pass.
function mondayCount(from, to) {
	let n = 0;
	for (let w = weekStart(from); w <= weekStart(to); w = dayjs(w).add(7, "day").format("YYYY-MM-DD")) n++;
	return n;
}

function firstLoggedDate() {
	const db = openDb(true);
	const row = db
		.prepare("SELECT MIN(s.date) AS d FROM workout_sets s JOIN users u ON u.id = s.user_id WHERE u.username = ?")
		.get(TEST_USER);
	db.close();
	return row.d;
}

// The category that has ever moved the most tonnage, worked out of the file rather than
// out of the endpoint the donut draws from. Same no-is_complete filter the app uses.
function heaviestCategoryAllTime() {
	const db = openDb(true);
	const row = db
		.prepare(
			`SELECT c.name AS label, SUM(s.weight_kg * s.reps) AS volume,
                (SELECT SUM(s2.weight_kg * s2.reps) FROM workout_sets s2
                   JOIN users u2 ON u2.id = s2.user_id WHERE u2.username = ?) AS total
           FROM workout_sets s
           JOIN users u ON u.id = s.user_id
           JOIN exercises e ON e.id = s.exercise_id
           JOIN exercise_categories c ON c.id = e.category_id
          WHERE u.username = ?
          GROUP BY c.id
          ORDER BY volume DESC
          LIMIT 1`,
		)
		.get(TEST_USER, TEST_USER);
	db.close();
	return { label: row.label, volume: row.volume, share: row.volume / row.total };
}

// The analysis cards sit below the month grid and its day list, so a run has to bring
// them into the scroller before anything in them can be tapped.
async function openHistoryAnalysis(page) {
	await openWorkout(page);
	await page.getByRole("button", { name: "History" }).click();
	await page.locator(".analysis-grid").scrollIntoViewIfNeeded();
}

const metricSeg = (page) => page.locator(".analysis .seg").nth(0);
const rangeSeg = (page) => page.locator(".analysis .seg").nth(1);

// Same grouping the tooltip uses, spelled out here so a change to the format has to be
// noticed in two places rather than one.
const grouped = (value) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

// One arrow, one month: `month` is what the caller believes is on screen, and the header
// has to say the next one after the click.
async function shiftMonth(page, month, delta) {
	const to = dayjs(`${month}-01`).add(delta, "month");
	await page.getByRole("button", { name: delta < 0 ? "Previous month" : "Next month" }).click();
	await expect(page.locator(".month-title")).toHaveText(to.format("MMMM YYYY"));
	return to.format("YYYY-MM");
}

// An exercise only lists in the library once it has a set behind it, so the editor tests
// need one on the books - on a date ahead of everything, which wipeDay then removes
// wholesale, session and all.
async function createLoggedExercise(request, name, date) {
	const headers = { Authorization: `Bearer ${await mintToken()}` };
	const created = await (await request.post(api("exercises"), { headers, data: { name } })).json();
	if (!created.id) throw new Error(`could not create ${name}: ${JSON.stringify(created)}`);
	const logged = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 12.5, reps: 8 } })).json();
	if (!logged.id) throw new Error(`could not log a set for ${name}: ${JSON.stringify(logged)}`);
	return created.id;
}

// Archiving leaves a row in the library forever, so the spec's own exercises are
// hard-deleted by the ids it minted. Sets go first: the API refuses to delete an exercise
// that has history, and the rows the spec logged are its own.
async function dropExercise(id) {
	const db = new Database(DB_PATH);
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	const sessions = db.prepare("SELECT DISTINCT session_id FROM session_exercises WHERE exercise_id = ?").all(id).map((r) => r.session_id);
	db.prepare("DELETE FROM workout_sets WHERE user_id = ? AND exercise_id = ?").run(user.id, id);
	db.prepare("DELETE FROM session_exercises WHERE exercise_id = ?").run(id);
	db.prepare("DELETE FROM exercise_targets WHERE exercise_id = ?").run(id);
	db.prepare("DELETE FROM exercises WHERE id = ?").run(id);
	// A day emptied this way stays behind as a session with nothing in it, which shows up
	// as a phantom 0-set day and survives every other teardown in the file.
	for (const sid of sessions) {
		if (db.prepare("SELECT COUNT(*) AS n FROM session_exercises WHERE session_id = ?").get(sid).n) continue;
		db.prepare("DELETE FROM session_groups WHERE session_id = ?").run(sid);
		db.prepare("DELETE FROM workout_sessions WHERE id = ?").run(sid);
	}
	db.close();
}

// Read straight from the file so a teardown still finds the row after the API has
// archived it: the categories endpoint hides exactly what cleanup needs to see.
function categoryRow(name) {
	const db = new Database(DB_PATH, { readonly: true });
	const row = db.prepare("SELECT id, name, color, archived_at FROM exercise_categories WHERE name = ?").get(name);
	db.close();
	return row ?? null;
}

async function dropCategory(name) {
	const row = categoryRow(name);
	if (!row) return;
	const db = new Database(DB_PATH);
	db.prepare("DELETE FROM exercise_categories WHERE id = ?").run(row.id);
	db.close();
}

// deleteExerciseCategory creates the Uncategorised bucket on demand. When the user did
// not have one before the run, the row this spec caused is the row it has to remove -
// and only while nothing points at it.
async function pruneUncategorised(createdByThisRun) {
	if (!createdByThisRun) return;
	const id = categoryRow("Uncategorised")?.id;
	if (!id) return;
	const db = new Database(DB_PATH);
	const used = db.prepare("SELECT COUNT(*) AS n FROM exercises WHERE category_id = ?").get(id).n;
	if (!used) db.prepare("DELETE FROM exercise_categories WHERE id = ?").run(id);
	db.close();
}

// Mirrors the app's own plural, so a tooltip assertion reads like the tooltip.
function plural(n, word) {
	return `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
}

// --- exercise library -------------------------------------------------------

const SCRATCH_UNTRAINED = "Zz Spec Never Trained";
const SCRATCH_ARCHIVED = "Zz Spec Archived Curl";
const SCRATCH_DELETED = "Zz Spec Deleted Curl";

const SCOPE_LABELS = { trained: "Trained", all: "All", archived: "Archived" };

// Every assertion about the library is a lie if it was read off a different scope than
// the test thinks, so switching scopes proves it landed before anything is asserted.
async function openLibrary(page, scope = "trained", viewport = null) {
	if (viewport) await page.setViewportSize(viewport);
	await openWorkout(page);
	await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
	await expect(page.locator(".lib-scope")).toBeVisible();
	if (scope !== "trained") {
		await page.locator(".lib-scope .seg-btn", { hasText: SCOPE_LABELS[scope] }).click();
		await expect(page.locator(".lib-scope .seg-btn.active")).toHaveText(SCOPE_LABELS[scope]);
	}
}

const libRow = (page, name) => page.locator(".table .row", { hasText: name });

// The counts line is checked against the exercise table, not against the endpoint that
// draws it: a query quietly counting the wrong rows has to fail here.
function exerciseCountsFromDb() {
	const db = openDb(true);
	const row = db
		.prepare(
			`SELECT COUNT(*) FILTER (WHERE e.archived_at IS NULL) AS defined,
			        COUNT(*) FILTER (WHERE e.archived_at IS NULL AND EXISTS
			            (SELECT 1 FROM workout_sets s WHERE s.exercise_id = e.id)) AS trained,
			        COUNT(*) FILTER (WHERE e.archived_at IS NOT NULL) AS archived
		   FROM exercises e
		  WHERE e.user_id = (SELECT id FROM users WHERE username = ?)`,
		)
		.get(TEST_USER);
	db.close();
	return row;
}

// The app's own sentence for those numbers, so the assertion reads like the line does.
const countsLine = (c) =>
	`${c.trained} trained · ${c.defined} defined${c.archived ? ` · ${c.archived} archived` : ""}`;

// --- creating an exercise ---------------------------------------------------

// The one thing FitNotes could do and this tab could not: log an exercise nobody in your
// history has ever done. Everything below is a row these tests minted through the UI.
const SCRATCH_CREATE_PICKER = "Zz Spec Picker Split Squat";
const SCRATCH_CREATE_SHEET = "Zz Spec Sheet Row Press";
const SCRATCH_CREATE_DUP = "Zz Spec Dup";
const SCRATCH_CREATE_SYNC = "Zz Spec Live Curl";
const SCRATCH_CREATE_CAT = "Zz Spec Create Category";

// A picker row the server actually returned. `.create` is the offer to mint one, which is
// offered for any name the list does not already show - so "is this exercise there?" and
// "is this exercise offered?" have to be different questions.
const pickerExerciseRow = (page, name) => page.locator(".sheet .row:not(.create)", { hasText: name });

// SQLite's LIKE ignores case for ASCII, so this counts the pair a duplicate would have
// made ("Zz Spec Dup" and "zz spec dup") rather than one spelling of it.
function scratchExerciseCount(name) {
	const db = openDb(true);
	const n = db.prepare("SELECT COUNT(*) AS n FROM exercises WHERE name LIKE ?").get(`${name}%`).n;
	db.close();
	return n;
}

// --- plans -------------------------------------------------------------------

const SCRATCH_PLAN = "Zz Spec Plan Edit";
const SCRATCH_PLAN_RENAMED = "Zz Spec Plan Renamed";
const SCRATCH_PLAN_BLOCKS = "Zz Spec Plan Blocks";
const SCRATCH_PLAN_DELETED = "Zz Spec Plan Deleted";
const SCRATCH_PLAN_SHOT = "Zz Spec Plan Shot";
const SCRATCH_BLOCK_A = "Zz Spec Block A";
const SCRATCH_BLOCK_B = "Zz Spec Block B";
const SCRATCH_BLOCK_RENAMED = "Zz Spec Block Renamed";
const SCRATCH_BLOCK_PUSH = "Zz Spec Block Push";
const SCRATCH_BLOCK_PULL = "Zz Spec Block Pull";
const SCRATCH_PUSH = "Zz Spec Plan Press";
const SCRATCH_PULL = "Zz Spec Plan Row";
const SCRATCH_HOLD = "Zz Spec Plan Hold";
const SCRATCH_EXTRA = "Zz Spec Plan Fly";
const SCRATCH_LOST = "Zz Spec Plan Deleted Curl";

async function mintExercise(request, name) {
	const headers = { Authorization: `Bearer ${await mintToken()}` };
	const created = await (await request.post(api("exercises"), { headers, data: { name } })).json();
	if (!created.id) throw new Error(`could not create ${name}: ${JSON.stringify(created)}`);
	return created.id;
}

// A plan can only be minted from a logged day, so stage one: blocks, exercises under them,
// then save that day as a plan. The caller wipes the staged day straight after — a plan is
// meant to outlive the day it was copied from, which is what these tests then lean on.
// `date` comes back out for teardown: the exact string that was written, never a fresh
// localDate() that may since have rolled over into a different day.
async function mintPlan(request, { name, date, blocks }) {
	const headers = { Authorization: `Bearer ${await mintToken()}` };
	const exerciseIds = [];
	for (const block of blocks) {
		const group = await (await request.post(api("day/groups"), { headers, data: { date, name: block.name } })).json();
		if (!group.id) throw new Error(`could not create block ${block.name}: ${JSON.stringify(group)}`);
		for (const exerciseName of block.exercises) {
			const id = await mintExercise(request, exerciseName);
			exerciseIds.push(id);
			const res = await request.post(api("day/exercises"), { headers, data: { date, exerciseId: id, groupId: group.id } });
			if (!res.ok()) throw new Error(`could not stage ${exerciseName} on ${date}: ${await res.text()}`);
		}
	}
	const res = await request.post(api("templates"), { headers, data: { date, name } });
	const body = await res.json();
	if (!res.ok()) throw new Error(`could not save ${name} as a plan: ${JSON.stringify(body)}`);
	return { id: body.id, name: body.name, exerciseIds };
}

// Teardown for a plan the run minted, by id, straight to the file so it still works when
// the endpoint under test is the thing that is broken. Children first: the FK cascades are
// declared on these tables, but the connection never turns on `PRAGMA foreign_keys`.
function dropPlan(id) {
	if (!id) return;
	const db = new Database(DB_PATH);
	db.prepare("DELETE FROM template_exercises WHERE template_group_id IN (SELECT id FROM template_groups WHERE template_id = ?)").run(id);
	db.prepare("DELETE FROM template_groups WHERE template_id = ?").run(id);
	db.prepare("DELETE FROM session_templates WHERE id = ?").run(id);
	db.close();
}

// The sheet refetches this every time it opens, so a plan that only *looks* saved in the
// client fails here rather than in a screenshot.
async function planApi(request) {
	const headers = { Authorization: `Bearer ${await mintToken()}` };
	return (await (await request.get(api("templates"), { headers })).json()).templates;
}

const planExerciseIds = (plan) => plan.groups.flatMap((g) => g.exercises.map((e) => e.id));

// The Plans sheet's block of rows for one plan, keyed on the pencil's label because the
// row's own text is the thing a rename changes.
const sheetPlan = (page, name) =>
	page.locator(".sheet .plan").filter({ has: page.getByRole("button", { name: `Edit ${name}`, exact: true }) });

const planEditor = (page) => page.getByRole("dialog", { name: "Edit plan" });

// Land the day view on `date` and prove it: the header is the only place the view says what
// it is really showing, and wiping a date the run merely meant to visit is how a phantom day
// survives in the user's history.
async function openDay(page, date) {
	await openWorkout(page);
	const steps = Math.round((new Date(`${date}T12:00:00`).getTime() - new Date(`${localDate(0)}T12:00:00`).getTime()) / 86400000);
	for (let i = 0; i < steps; i++) {
		await page.locator(".day-head .arrow").nth(1).click();
		await page.waitForTimeout(220);
	}
	await expect(page.locator(".day-head .date")).toContainText(dayjs(date).format("D MMM YYYY"));
	return date;
}

// --- workout settings -------------------------------------------------------

// These rows are the user's real settings, not scratch data: a run that leaves the rest at
// 45s follows them around for the rest of their life. Every test that changes one captures
// the rows first and replays them in `finally`.
function workoutSettingsRows() {
	const db = openDb(true);
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	// Scoped to the test user on purpose. These rows get replayed by `restoreWorkoutSettings`
	// under that one user id, so a capture that also read somebody else's settings would
	// write their values onto p720.
	const rows = db.prepare("SELECT key, value FROM settings WHERE user_id = ? AND key LIKE 'workout_%' ORDER BY key").all(user.id);
	db.close();
	// An empty value is what makes setSetting DELETE the row, so a capture that could not
	// tell one apart would quietly leave the setting missing after the run.
	for (const r of rows) if (typeof r.value !== "string" || !r.value.trim()) throw new Error(`cannot restore ${r.key}: empty value`);
	return rows;
}

// A user who has never opened the settings sheet has no workout_* rows at all: the server
// answers defaults (rest 180s, every flag on, notify off).
// Tests that read the file directly were quietly asserting "this row exists", which is only
// true of the dev DB they were written against — against a fresh user, or a server whose DB
// was migrated before the workout feature existed, they read `undefined` and compared it to
// the 180 the app actually serves. So the shipped default is written down here next to the
// reader, and `??` has to remember it.
const SETTING_DEFAULTS = {
	workout_rest_seconds: "180",
	workout_rest_sound: "1",
	workout_rest_vibrate: "1",
	workout_rest_notify: "0",
	workout_mark_complete: "1",
};

function workoutSetting(key) {
	const db = openDb(true);
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	const value = db.prepare("SELECT value FROM settings WHERE user_id = ? AND key = ?").get(user.id, key)?.value;
	db.close();
	return value;
}

// Straight to the table rather than through the UI: a test about what a setting *does* should
// not depend on the sheet that edits it, and the UI is asserted to agree right afterwards.
function setWorkoutSetting(key, value) {
	const db = openDb();
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	db.prepare(
		"INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
	).run(user.id, key, String(value), new Date().toISOString().replace("T", " ").substring(0, 19));
	db.close();
}

// The "has never opened the sheet" state, made real: defaults only mean anything if a fresh
// user really has no rows, and deleting them all is how this asks the question.
function clearWorkoutSettings() {
	const db = openDb();
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	db.prepare("DELETE FROM settings WHERE user_id = ? AND key LIKE 'workout_%'").run(user.id);
	db.close();
}

function restoreWorkoutSettings(rows) {
	const db = openDb();
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	const up = db.prepare(
		"INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
	);
	const ts = new Date().toISOString().replace("T", " ").substring(0, 19);
	// Delete then replay, in one transaction: a save writes every switch the sheet holds, so a
	// key that did not exist before a run can appear during one. "As we found it" has to mean
	// the same set of keys, not just the same values for whichever keys happened to exist.
	db.transaction(() => {
		db.prepare("DELETE FROM settings WHERE user_id = ? AND key LIKE 'workout_%'").run(user.id);
		for (const r of rows) up.run(user.id, r.key, r.value, ts);
	})();
	db.close();
}

const settingsSheet = (page) => page.getByRole("dialog", { name: "Workout settings" });

// Matched by their own wording, not by role name: the accessible name carries the On/Off word
// too, so a switch that changes state would stop matching its own locator.
const settingsToggle = (page, wording) => settingsSheet(page).locator(".toggle").filter({ hasText: wording });

// Lat Pulldown has no rest of its own, so the day's ⏱ chip and the countdown both fall back
// to the default under test rather than to a per-exercise length.
const SETTINGS_SUBJECT = "Lat Pulldown";

// --- rep max grid -----------------------------------------------------------

// The screen shows 1RM…12RM; the ladder a row can have is capped by the exercise's own
// top rep count, so both numbers come from the file rather than from the endpoint.
const GRID_CAP = 12;
// The exercise card's own ladder, which is longer than the grid's on purpose: a vertical
// ladder has room for 30 tiles, a matrix with a column per rep count does not.
const LADDER_CAP = 30;

const r2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

// How many columns the grid draws: the widest rep count in the file, cut off at the cap.
function gridColumnCount() {
	const db = openDb(true);
	const row = db
		.prepare(
			`SELECT MAX(s.reps) AS n FROM workout_sets s
             JOIN users u ON u.id = s.user_id
             JOIN exercises e ON e.id = s.exercise_id
            WHERE u.username = ? AND e.archived_at IS NULL AND s.reps > 0 AND s.weight_kg > 0`,
		)
		.get(TEST_USER);
	db.close();
	return Math.min(GRID_CAP, row.n);
}

// The grid's ladder is `max weight among sets with reps >= r` for EVERY r from 1 to the
// exercise's top rep count — including the counts the user never tested. Worked out here
// from the file, so the grid is checked against the lifts and not against the endpoint it
// draws on. The subject is the busiest exercise whose ladder is not one flat number and
// that has a rep count nobody ever did: the case the fill exists for.
function gridSubject() {
	const db = openDb(true);
	const candidates = db
		.prepare(
			`SELECT e.id, e.name, COUNT(s.id) AS sets, MAX(s.reps) AS max_reps
             FROM exercises e
             JOIN workout_sets s ON s.exercise_id = e.id
             JOIN users u ON u.id = s.user_id
            WHERE u.username = ? AND e.archived_at IS NULL AND s.reps > 0 AND s.weight_kg > 0
            GROUP BY e.id
            ORDER BY sets DESC, e.name`,
		)
		.all(TEST_USER);

	for (const c of candidates.slice(0, 12)) {
		// id and date are in the select because repMaxTable breaks weight ties on them.
		const sets = db
			.prepare(
				"SELECT id, date, weight_kg AS weight, reps FROM workout_sets WHERE exercise_id = ? AND reps > 0 AND weight_kg > 0 ORDER BY date, id",
			)
			.all(c.id);
		const logged = new Set(sets.map((s) => s.reps));
		const rows = [];
		for (let r = 1; r <= Math.min(GRID_CAP, c.max_reps); r++) {
			rows.push({
				reps: r,
				weight: r2(Math.max(...sets.filter((s) => s.reps >= r).map((s) => s.weight))),
				logged: logged.has(r),
			});
		}
		const gap = rows.find((r) => !r.logged);
		if (gap && rows.some((r) => r.weight !== rows[0].weight)) {
			// What the exercise card shows: the same ladder, cut further down than the grid's.
			const full = repMaxTable(sets).rows.slice(0, LADDER_CAP).map((r) => ({ reps: r.reps, weight: r2(r.weight) }));
			db.close();
			return { ...c, rows, full, gap, bestE1rm: r2(Math.max(...sets.map((s) => e1rm(s.weight, s.reps)))) };
		}
	}
	db.close();
	throw new Error("no exercise in the file has both an unlogged rep count and a varying ladder");
}

async function openRecords(page) {
	await openWorkout(page);
	await page.getByRole("button", { name: "Records" }).click();
}

// Land a Records-tab section with its own title and the grid's header row in view.
// scrollIntoViewIfNeeded tucks them under the sticky tab bar, which is the part a
// screenshot of this screen needs.
async function showSection(page, label) {
	await page.evaluate((wanted) => {
		const scroller = document.querySelector(".workout-scroll");
		const title = [...document.querySelectorAll(".section-title")].find((e) => e.textContent.trim() === wanted);
		scroller.scrollTop += title.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 70;
	}, label);
}

const gridCells = (page, id, extra = "") => page.locator(`.g-cell[data-exercise="${id}"]${extra}`);

// Style assertions compare computed values, and the browser has already turned the
// category's hex into rgb() by the time the test looks at it.
function rgbOf(hex) {
	const n = Number(`0x${hex.slice(1)}`);
	return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// The grid scrolls sideways inside itself on a phone; the panels around it must not.
async function pageOverflow(page) {
	return page.evaluate(() => {
		const wide = (el) => el.scrollWidth - el.clientWidth;
		return Math.max(wide(document.querySelector(".app")), wide(document.querySelector(".workout-scroll")));
	});
}

test.describe("Workout tab", () => {
	test.beforeEach(async ({ page, request }) => {
		await signIn(page, request);
	});

	test("history shows the imported totals and the month's day rows", async ({ page, request }) => {
		const summary = await (await request.get(api("stats?type=summary"), { headers: { Authorization: `Bearer ${await mintToken()}` } })).json();
		expect(summary.sets).toBeGreaterThan(0);

		await openWorkout(page);
		// Day is the landing view now (it is what you open the app to log), so the
		// totals card needs the History tab.
		await page.getByRole("button", { name: "History" }).click();

		await expect(page.getByText(String(summary.sets), { exact: true })).toBeVisible();
		await expect(page.getByText(String(summary.days), { exact: true })).toBeVisible();

		// The list is scoped to the month the grid is showing, so its row count is that
		// month's trained-day count and the paging button it replaces is gone.
		const month = latestTrainedMonth();
		await expect(page.locator(".month-title")).toHaveText(monthLabel(month));
		await expect(page.locator(".day-row")).toHaveCount(monthDays(month).length);
		await expect(page.locator(".day-row").first()).toContainText(/sets?/);
		await expect(page.getByRole("button", { name: "Older sessions" })).toHaveCount(0);
		expect(summary.first_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	test("history grid: a coloured cell per imported day, arrows move the month, a cell opens its day", async ({ page }) => {
		// The newest month with data is where the grid lands on first paint, so the test
		// needs no navigation to find a cell to tap. Its heaviest day is the one it taps.
		const month = latestTrainedMonth();
		const days = monthDays(month);
		expect(days.length).toBeGreaterThan(0);
		const day = days.reduce((a, b) => (b.volume > a.volume ? b : a));

		await openWorkout(page);
		await page.getByRole("button", { name: "History" }).click();
		await expect(page.locator(".month-title")).toHaveText(monthLabel(month));
		// Monday first: the first number of the month sits under "Mon" when the month
		// starts on one, so the header's column order is what the grid is drawn with.
		await expect(page.locator(".week-days span")).toHaveText(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
		// Untrained days are not buttons, so the grid only holds the tab stops it can act on.
		await expect(page.locator(".cells button")).toHaveCount(days.length);

		const cell = page.locator(`.cell.trained[data-date="${day.date}"]`);
		await expect(cell).toHaveText(String(Number(day.date.substring(8))));
		await expect(cell).toHaveClass(/(^|\s)trained l[1-5](\s|$)/);
		// Coloured for real, not just marked up as coloured: the fill has to differ from a
		// day with nothing logged.
		const painted = (locator) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
		expect(await painted(cell)).not.toBe(await painted(page.locator(".cells .cell:not(.trained)").first()));
		await expect(cell).toHaveAttribute(
			"title",
			`${dayjs(day.date).format("D MMM YYYY")} — ${grouped(day.volume)} kg · ${plural(day.sets, "set")} · ${plural(day.exercises, "exercise")}`,
		);

		// One arrow moves the month, and the list below moves with it.
		const earlier = await shiftMonth(page, month, -1);
		await expect(page.locator(".day-row")).toHaveCount(monthDays(earlier).length);
		await shiftMonth(page, earlier, 1);
		await expect(page.locator(".day-row")).toHaveCount(days.length);

		// Keyboard path: cells are real buttons, so tabbing reaches one and Enter is the tap.
		for (let i = 0; i < 30; i++) {
			await page.keyboard.press("Tab");
			if (await page.evaluate(() => document.activeElement?.matches(".cell.trained"))) break;
		}
		const focused = page.locator(":focus");
		await expect(focused).toHaveClass(/cell trained/);
		// The app's own accent, not the browser default: the ring has to read over a filled tile.
		await expect(focused).toHaveCSS("outline-color", "rgb(180, 190, 254)");
		const opened = await focused.evaluate((el) => el.dataset.date);
		await page.keyboard.press("Enter");
		await expect(page.locator(".day-head .date")).toContainText(dayjs(opened).format("ddd D MMM YYYY"));
		await page.getByRole("button", { name: "History" }).click();
		await expect(page.locator(".month-title")).toHaveText(monthLabel(month));

		// Tapping the cell lands on that day with its sets, which is the whole point of
		// replacing the scroll-to-a-month hunt.
		await cell.click();
		await expect(page.locator(".day-head .date")).toContainText(dayjs(day.date).format("ddd D MMM YYYY"));
		await expect(page.locator(".ex")).toHaveCount(day.exercises);
		await expect(page.locator(".set-row")).toHaveCount(day.sets);
		await page.screenshot({ path: "/tmp/month-day-view.png" });
	});

	test("calendar colours use one all-time scale, not the month's own", async ({ request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const heaviest = allTimeHeaviestDay();
		const home = heaviest.date.substring(0, 7);
		const shown = await (await request.get(api(`stats?type=calendar&month=${home}`), { headers })).json();
		const elsewhere = await (await request.get(api(`stats?type=calendar&month=${latestTrainedMonth()}`), { headers })).json();

		// The scale field is global by design: if it were per month, every cell would
		// recolour the moment you arrowed, and the grid would stop meaning anything.
		expect(shown.month).toBe(home);
		expect(elsewhere.month).not.toBe(home);
		expect(elsewhere.maxVolume).toBe(shown.maxVolume);
		expect(Math.round(shown.maxVolume)).toBe(Math.round(heaviest.volume));

		// A month nobody trained in comes back as that month with no rows, rather than
		// quietly substituting a month that has some.
		const empty = await (await request.get(api("stats?type=calendar&month=2019-03"), { headers })).json();
		expect(empty).toMatchObject({ month: "2019-03", days: [] });
	});

	test("records list derived PRs, exercise detail renders graph + rep maxes", async ({ page }) => {
		await openWorkout(page);
		await page.getByRole("button", { name: "Records" }).click();
		await expect(page.getByText("Recent records")).toBeVisible();
		await expect(page.locator(".pr-list li").first()).toContainText(/RM/);

		await page.getByRole("button", { name: "Exercises" }).click();
		await page.locator("button.row").first().click();

		await expect(page.locator(".detail h2")).toBeVisible();
		// The graph is the only SVG in the detail card; an empty range draws nothing.
		await expect(page.locator(".card.detail svg path").first()).toBeVisible();
		await expect(page.getByText("best estimated 1RM")).toBeVisible();
		await expect(page.locator(".repmax-cell").first()).toContainText(/RM/);
	});

	test("logging a set reports the PR, and a lighter set after it does not", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const created = await (await request.post(api("exercises"), { headers, data: { name: SCRATCH_EXERCISE } })).json();
		expect(created.id).toBeTruthy();
		const date = new Date().toISOString().substring(0, 10);

		try {
			const first = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 20, reps: 10 } })).json();
			expect(first.isRepMax).toBe(true);
			expect(first.prLabel).toBe("New 10-rep max");

			// Heavier for fewer reps is a different rep max, so the 10RM stands as a PR.
			const second = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 25, reps: 5 } })).json();
			expect(second.isRepMax).toBe(true);
			expect(second.prLabel).toBe("New 5-rep max");

			// Same reps, lighter: the 20x10 above still owns the 10-rep max.
			const third = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 15, reps: 10 } })).json();
			expect(third.isRepMax).toBe(false);
			expect(third.prLabel).toBe(null);

			const detail = await (await request.get(api(`stats?type=exercise&exerciseId=${created.id}&range=all`), { headers })).json();
			expect(detail.stats.sets).toBe(3);
			expect(detail.prs.length).toBe(2);
			expect(detail.repMax.bestE1rm).toBeGreaterThan(0);

			// A write carries the same all-time snapshot the day loader computes, so the
			// editing tab can repaint stars and the hint without reloading the day.
			expect(first.prSetIds).toContain(first.id);
			expect(first.bestRepsByWeight).toContainEqual({ weight: 20, reps: 10 });
			const patched = await (
				await request.patch(api(`sets/${third.id}`), { headers, data: { weight: 30, reps: 10 } })
			).json();
			expect(patched.prLabel).toBe("New 10-rep max");
			expect(patched.prSetIds).toEqual([third.id]);
			expect(patched.bestRepsByWeight).toContainEqual({ weight: 30, reps: 10 });
			const dayBody = await (await request.get(api(`day?date=${date}`), { headers })).json();
			const records = dayBody.exercises.find((e) => e.exercise_id === created.id).sets.map((s) => s.isRecord);
			expect(records).toEqual([false, false, true]);

			await openWorkout(page);
			await page.getByRole("button", { name: "Exercises" }).click();
			await expect(page.getByText(SCRATCH_EXERCISE)).toBeVisible();
		} finally {
			// Archive alone would leave the row in the library forever, so the spec's own
			// rows are hard-deleted by the ids it minted.
			await dropExercise(created.id);
		}
	});

	test("editing a set moves the star and refreshes the hint without a refresh", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const created = await (
			await request.post(api("exercises"), {
				headers,
				data: { name: SCRATCH_PB_EXERCISE, weightIncrement: 5 },
			})
		).json();
		expect(created.id).toBeTruthy();
		const date = localDate(2);
		await wipeDay(date);
		try {
			await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 20, reps: 10 } });
			await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 15, reps: 10 } });

			await openDay(page, date);
			const ex = page.locator(".ex").first();
			await expect(ex.locator(".set-row")).toHaveCount(2);
			await expect(ex.locator(".set-row.record")).toHaveCount(1);
			await expect(ex.locator(".set-row").first()).toHaveClass(/record/);

			// Two taps of the heavier arrow: 15 -> 20 (a tie, star stays) -> 25 (star
			// moves). No blur and no reload in between - the tap itself commits.
			const row = ex.locator(".set-row").nth(1);
			await row.getByLabel("Increase set 2 weight").click();
			await expect(row.locator("input").first()).toHaveValue("20");
			await expect(ex.locator(".set-row").first()).toHaveClass(/record/);
			await row.getByLabel("Increase set 2 weight").click();
			await expect(row.locator("input").first()).toHaveValue("25");
			await expect(row).toHaveClass(/record/);
			await expect(ex.locator(".set-row.record")).toHaveCount(1);
			await expect(row.locator(".star")).toBeVisible();
			await expect(page.locator(".flash")).toContainText("New 10-rep max");

			// The hint comes from the same snapshot, so it cannot still name the old best.
			await expect(ex.locator(".set-hint").filter({ hasText: "best ever at 25 kg: 10 reps" })).toBeVisible();
			await expect.poll(async () => {
				const body = await (await request.get(api(`day?date=${date}`), { headers })).json();
				return body.exercises[0].sets.at(-1).weight;
			}).toBe(25);

			// The entry row has no saved set yet: its arrows change the draft only.
			const entry = ex.locator(".entry");
			await entry.getByLabel("Weight", { exact: true }).fill("30");
			await entry.getByLabel("Increase weight").click();
			await expect(entry.getByLabel("Weight", { exact: true })).toHaveValue("35");
			await entry.getByLabel("Reps", { exact: true }).fill("5");
			await entry.getByLabel("Increase reps").click();
			await expect(entry.getByLabel("Reps", { exact: true })).toHaveValue("6");
			await expect(ex.locator(".set-row")).toHaveCount(2);
		} finally {
			await dropExercise(created.id);
			await wipeDay(date);
		}
	});

	test("the card shows the exercise's volume today beside its best day", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const created = await (
			await request.post(api("exercises"), {
				headers,
				data: { name: SCRATCH_VOLUME_EXERCISE, weightIncrement: 5 },
			})
		).json();
		expect(created.id).toBeTruthy();
		const bestDay = localDate(3);
		const today = localDate(2);
		await wipeDay(bestDay);
		await wipeDay(today);
		try {
			// 100 × 10 = a 1000 kg best day, and 50 × 10 = 500 today
			await request.post(api("sets"), { headers, data: { exerciseId: created.id, date: bestDay, weight: 100, reps: 10 } });
			await request.post(api("sets"), { headers, data: { exerciseId: created.id, date: today, weight: 50, reps: 10 } });

			await openDay(page, today);
			const ex = page.locator(".ex").first();
			const line = ex.locator(".ex-volume");
			const text = async () => (await line.innerText()).replace(/\s+/g, " ").trim();
			expect(await text()).toBe("Volume 500 · best 1 000 kg");

			// 60 × 10 = 600 more, so the day passes its own best without a reload
			await ex.getByLabel("Weight", { exact: true }).fill("60");
			await ex.getByLabel("Reps", { exact: true }).fill("10");
			await ex.getByRole("button", { name: "Log" }).click();
			await expect.poll(text).toBe("Volume 1 100 · best 1 100 kg BEST DAY");
			await expect(line).toHaveClass(/is-best/);
		} finally {
			await wipeDay(bestDay);
			await wipeDay(today);
			await dropExercise(created.id);
		}
	});

	test("day view: plans tick in from the sheet, sets log as editable rows", async ({ page, request }) => {
		// A date ahead of everything in the history, so the day starts empty and the
		// prefill still has something to reach back to.
		const scratch = localDate(1);
		// Wipe up front too, not just in `finally`: a probe or an interrupted run that
		// leaves the scratch date logged otherwise makes the "day starts empty" assertion
		// fail for reasons that have nothing to do with the app.
		await wipeDay(scratch);
		try {
			await openWorkout(page);
			await expect(page.locator(".day-head .date")).toBeVisible();
			// On today, so no "today" jump chip; what is logged today varies by the day the
			// user last trained, so nothing here asserts on today's contents.
			await expect(page.locator(".back-to-today")).toHaveCount(0);

			await page.locator(".day-head .arrow").nth(1).click();
			await expect(page.locator(".back-to-today")).toBeVisible();
			await expect(page.locator(".ex")).toHaveCount(0);

			// Tapping a plan opens it in the sheet with a tick box per exercise: the sheet
			// is the decision, no second step. Counted from the API rather than the sheet, so
			// a plan that lists one exercise twice still expects one box.
			// `exact` because "Save as plan" also contains "Plan".
			const headers = { Authorization: `Bearer ${await mintToken()}` };
			const plan = (await (await request.get(api("templates"), { headers })).json()).templates[0];
			const planExercises = [...new Set(plan.groups.flatMap((g) => g.exercises.map((e) => e.id)))];
			expect(planExercises.length).toBeGreaterThan(1);

						// Every plan is unfolded, so the boxes have to be scoped to the one plan this
			// test is about - and one exercise can legitimately sit in two plans' lists.
			const planBlock = page.locator(".sheet .plan").first();
			const picks = planBlock.locator(".pick");
			const planRow = planBlock.locator(".row");
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await expect(planRow).toBeVisible();
			await expect(planRow).toContainText(`0/${planExercises.length}`);
			await expect(picks).toHaveCount(planExercises.length);

			// The header folds a plan away and back - it is the only thing on the row now.
			await planRow.click();
			await expect(picks).toHaveCount(0);
			await planRow.click();
			await expect(picks).toHaveCount(planExercises.length);

			await picks.first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);
			await expect(planRow).toContainText(`1/${planExercises.length}`);

			// The sheet stays open so a session can be assembled one box at a time.
			await picks.nth(1).click();
			await expect(page.locator(".ex")).toHaveCount(2);

			// Un-ticking removes the exercise, and since adding it stamped in sets from
			// its last session, that removal asks first - in the app's own dialog now.
			await planBlock.locator(".pick.ticked").first().click();
			await expect(page.getByRole("alertdialog")).toContainText("Remove");
			await page.getByRole("button", { name: "Remove", exact: true }).click();
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);

			// The ticks follow the day, not the trip through the sheet: reopen and they are
			// still where the day actually left them.
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await expect(picks).toHaveCount(planExercises.length);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);
			await expect(planRow).toContainText(`1/${planExercises.length}`);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });

			const first = page.locator(".ex").first();
			await expect(first).toBeVisible();

			// Adding an exercise stamps in the sets from your last session for it, so
			// everything below counts relative to what the add seeded instead of assuming
			// an empty exercise. Read from the API: the day view is the thing under test.
			const seededBody = await (await request.get(api(`day?date=${scratch}`), { headers })).json();
			const seededFrom = seededBody.exercises[0].last.sets;
			expect(seededFrom.length).toBeGreaterThan(0);
			await expect(first.locator(".set-row")).toHaveCount(seededFrom.length);
			await expect(first.locator(".set-row").first().locator("input").first()).toHaveValue(String(seededFrom[0].weight));
			await expect(first.locator(".set-row").first().locator("input").nth(1)).toHaveValue(String(seededFrom[0].reps));
			// The copies come in unticked: a day should only look as done as it is.
			await expect(first.locator(".set-row.done")).toHaveCount(0);

			// The draft row is still there for the set after these.
			await expect(first.locator(".entry .num").first()).not.toHaveValue("0");

			await first.locator(".entry .num").first().fill("22.5");
			await first.locator(".entry .num").nth(1).fill("9");
			await first.locator(".log").click();

			// The set landed as a row, and the row is the editor: no tap-into-edit-mode.
			await expect(first.locator(".set-row")).toHaveCount(seededFrom.length + 1);
			const logged = first.locator(".set-row").nth(seededFrom.length);
			await expect(logged.locator("input").first()).toHaveValue("22.5");
			await expect(logged.locator("input").nth(1)).toHaveValue("9");

			// Two rest cards exist at once (mobile bar, desktop sidebar card) and CSS
			// picks one, so the spec has to name the one its viewport shows.
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
			await expect(page.locator(".rail-rest")).not.toBeVisible();
			await page.locator(".rest-slot .mini").last().click();
			await expect(page.locator(".rest-slot .rest")).toHaveCount(0);

			// Editing a logged set is just typing in it and leaving the field.
			await logged.locator("input").nth(1).fill("5");
			await logged.locator("input").nth(1).blur();
			await expect.poll(async () => {
				const res = await request.get(api(`day?date=${scratch}`), { headers: { Authorization: `Bearer ${await mintToken()}` } });
				const body = await res.json();
				return body.exercises[0].sets.at(-1).reps;
			}).toBe(5);

			// A set logged with "mark sets complete" on — the shipped default — arrives already
			// ticked, so un-tick and re-tick: the re-tick is the "I fixed a mistake, give me my
			// break back" case.
			await logged.locator(".tool.tick").click();
			await expect(logged).not.toHaveClass(/done/);
			await logged.locator(".tool.tick").click();
			await expect(logged).toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toBeVisible();

			// Un-ticking takes the tick away but not a break already running. That is a decision
			// rather than a bug, and this is the assertion that notices if it ever changes; a
			// re-tick is also still one clock, not two.
			await logged.locator(".tool.tick").click();
			await expect(logged).not.toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toHaveCount(1);
			await logged.locator(".tool.tick").click();
			await expect(logged).toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toHaveCount(1);
			await page.locator(".rest-slot .mini").last().click();

			const withPlan = await page.locator(".ex").count();
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Curl");
			// `:not(.create)` - the picker now offers a Create row first for a name nobody
			// has defined yet, and this test wants an exercise that already has history.
			await expect(page.locator(".sheet .row:not(.create)").first()).toBeVisible();
			await page.locator(".sheet .row:not(.create)").first().click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan + 1);

			// The exercise's own ✕, not one of the per-set ✕ that now sit in the rows.
			await page.locator(".ex").last().getByLabel("Remove exercise").click();
			await page.getByRole("button", { name: "Remove", exact: true }).click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan);
		} finally {
			await wipeDay(scratch);
		}
	});

	test("plan editor: rename it, reorder and swap its exercises, refuse to empty it", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const date = localDate(6);
		await wipeDay(date);
		const ids = [];
		let planId = null;
		let extraId = null;
		try {
			const minted = await mintPlan(request, {
				name: SCRATCH_PLAN,
				date,
				blocks: [
					{ name: SCRATCH_BLOCK_A, exercises: [SCRATCH_PUSH, SCRATCH_PULL] },
					{ name: SCRATCH_BLOCK_B, exercises: [SCRATCH_HOLD] },
				],
			});
			planId = minted.id;
			ids.push(...minted.exerciseIds);
			await wipeDay(date);

			await page.setViewportSize({ width: 390, height: 900 });
			await openWorkout(page);
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			const head = sheetPlan(page, SCRATCH_PLAN);
			await head.scrollIntoViewIfNeeded();
			await expect(head.locator(".pick")).toHaveCount(3);
			// the pencil sits in the header row, beside the tap that folds the plan
			await expect(head.getByRole("button", { name: `Edit ${SCRATCH_PLAN}`, exact: true })).toBeVisible();
			await page.screenshot({ path: "/tmp/plansheet-390.png" });

			await head.getByRole("button", { name: `Edit ${SCRATCH_PLAN}`, exact: true }).click();
			const editor = planEditor(page);
			await expect(editor).toBeVisible();
			await expect(editor.locator("input[type=text]").first()).toHaveValue(SCRATCH_PLAN);
			await expect(editor.locator(".block")).toHaveCount(2);
			await expect(editor.locator(".block").first().locator(".ex-name")).toHaveText([SCRATCH_PUSH, SCRATCH_PULL]);
			await page.screenshot({ path: "/tmp/peditor-390.png" });

			// rename the plan, rename its first block, and move its second exercise up — all
			// in one edit, saved once
			await editor.locator("input[type=text]").first().fill(SCRATCH_PLAN_RENAMED);
			await editor.locator(".block-name").first().fill(SCRATCH_BLOCK_RENAMED);
			await editor.locator(".block").first().getByRole("button", { name: `Move ${SCRATCH_PULL} up`, exact: true }).click();
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(editor).toHaveCount(0);
			await expect(page.locator(".flash")).toContainText(SCRATCH_PLAN_RENAMED);
			await expect(sheetPlan(page, SCRATCH_PLAN_RENAMED).locator(".row")).toContainText(SCRATCH_PLAN_RENAMED);

			await sheetPlan(page, SCRATCH_PLAN_RENAMED).getByRole("button", { name: `Edit ${SCRATCH_PLAN_RENAMED}`, exact: true }).click();
			await expect(editor.locator(".block-name").first()).toHaveValue(SCRATCH_BLOCK_RENAMED);
			await expect(editor.locator(".block").first().locator(".ex-name")).toHaveText([SCRATCH_PULL, SCRATCH_PUSH]);

			// add one from the block's own search, remove one, drop the second block
			extraId = await mintExercise(request, SCRATCH_EXTRA);
			ids.push(extraId);
			const first = editor.locator(".block").first();
			await first.locator(".search").fill(SCRATCH_EXTRA);
			await expect(first.locator(".result").first()).toBeVisible();
			await first.locator(".result").first().click();
			await first.getByRole("button", { name: `Remove ${SCRATCH_PULL} from plan`, exact: true }).click();
			await editor.locator(".block").nth(1).getByRole("button", { name: `Remove block ${SCRATCH_BLOCK_B}`, exact: true }).click();
			const blockAsk = page.getByRole("alertdialog");
			await expect(blockAsk).toContainText(`Remove ${SCRATCH_BLOCK_B}?`);
			await expect(blockAsk).toContainText("come off the plan");
			await blockAsk.getByTestId("confirm-yes").click();
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(editor).toHaveCount(0);

			// closing and reopening the sheet reads it back from the server, so what is on
			// screen now is what the plan actually became
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await sheetPlan(page, SCRATCH_PLAN_RENAMED).getByRole("button", { name: `Edit ${SCRATCH_PLAN_RENAMED}`, exact: true }).click();
			await expect(editor.locator(".block")).toHaveCount(1);
			await expect(editor.locator(".block-name").first()).toHaveValue(SCRATCH_BLOCK_RENAMED);
			await expect(editor.locator(".block").first().locator(".ex-name")).toHaveText([SCRATCH_PUSH, SCRATCH_EXTRA]);

			// down to its last exercise: removing that one is refused, because getTemplates
			// hides a plan with nothing in it and a plan the app ate looks like a lost day
			await editor.locator(".block").first().getByRole("button", { name: `Remove ${SCRATCH_PUSH} from plan`, exact: true }).click();
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(editor).toHaveCount(0);
			expect(planExerciseIds((await planApi(request)).find((t) => t.id === planId))).toEqual([extraId]);

			await sheetPlan(page, SCRATCH_PLAN_RENAMED).getByRole("button", { name: `Edit ${SCRATCH_PLAN_RENAMED}`, exact: true }).click();
			await editor.locator(".block").first().getByRole("button", { name: `Remove ${SCRATCH_EXTRA} from plan`, exact: true }).click();
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(editor.getByText("delete the plan instead")).toBeVisible();
			await expect(page.locator(".flash")).toContainText("delete the plan instead");
			// the plan survives its own emptying, with the exercise the server refused to drop
			expect(planExerciseIds((await planApi(request)).find((t) => t.id === planId))).toEqual([extraId]);

			// and an exercise that is not the user's cannot be written into a plan at all
			const foreign = await request.patch(api(`templates/${planId}`), {
				headers,
				data: { name: SCRATCH_PLAN_RENAMED, groups: [{ name: SCRATCH_BLOCK_RENAMED, color: null, exercises: [{ exerciseId: 987654321 }] }] },
			});
			expect(foreign.status()).toBe(400);
			expect(planExerciseIds((await planApi(request)).find((t) => t.id === planId))).toEqual([extraId]);
		} finally {
			dropPlan(planId);
			for (const id of ids) await dropExercise(id);
			await wipeDay(date);
		}
	});

	test("a plan ticked in lands in its own blocks, in the plan's order", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const date = localDate(7);
		await wipeDay(date);
		const ids = [];
		let planId = null;
		try {
			const minted = await mintPlan(request, {
				name: SCRATCH_PLAN_BLOCKS,
				date,
				blocks: [
					{ name: SCRATCH_BLOCK_PUSH, exercises: [SCRATCH_PUSH] },
					{ name: SCRATCH_BLOCK_PULL, exercises: [SCRATCH_PULL] },
				],
			});
			planId = minted.id;
			ids.push(...minted.exerciseIds);
			// the day the plan was copied from goes away, so everything below is the plan
			// rebuilding a day rather than the day still holding what it was built from
			await wipeDay(date);

			await openDay(page, date);
			await expect(page.locator(".ex")).toHaveCount(0);
			await expect(page.getByText("Nothing on this day yet")).toBeVisible();

			await page.getByRole("button", { name: "Plan", exact: true }).click();
			const head = sheetPlan(page, SCRATCH_PLAN_BLOCKS);
			await expect(head.locator(".pick")).toHaveCount(2);
			await head.locator(".pick").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			await head.locator(".pick").nth(1).click();
			await expect(page.locator(".block")).toHaveCount(2);

			// the day took the plan's blocks and their order, not the day's last block for
			// both of them, which is what the old add path could not do
			await expect(page.locator(".block-name")).toHaveText([SCRATCH_BLOCK_PUSH, SCRATCH_BLOCK_PULL]);
			await expect(page.locator(".block").first().locator(".ex-name")).toHaveText(SCRATCH_PUSH);
			await expect(page.locator(".block").nth(1).locator(".ex-name")).toHaveText(SCRATCH_PULL);

			const shown = await (await request.get(api(`day?date=${date}`), { headers })).json();
			expect(shown.groups.map((g) => g.name)).toEqual([SCRATCH_BLOCK_PUSH, SCRATCH_BLOCK_PULL]);
			expect(shown.groups.map((g) => g.exercises.map((e) => e.name))).toEqual([[SCRATCH_PUSH], [SCRATCH_PULL]]);

			// and the sheet still knows both are on the day
			await expect(head.locator(".pick.ticked")).toHaveCount(2);
			await expect(head.locator(".row-num")).toHaveText("2/2");

			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.screenshot({ path: "/tmp/plan-blocks-day.png" });

			// the block match is case-insensitive, so a second exercise aimed at the plan's own
			// block joins the one already on the day instead of minting a second copy of it
			const extraId = await mintExercise(request, SCRATCH_EXTRA);
			ids.push(extraId);
			const again = await request.post(api("day/exercises"), {
				headers,
				data: { date, exerciseId: extraId, group: { name: SCRATCH_BLOCK_PUSH.toLowerCase(), color: null } },
			});
			expect(again.ok()).toBe(true);
			const reused = await (await request.get(api(`day?date=${date}`), { headers })).json();
			expect(reused.groups.map((g) => g.name)).toEqual([SCRATCH_BLOCK_PUSH, SCRATCH_BLOCK_PULL]);
			expect(reused.groups.map((g) => g.exercises.map((e) => e.name))).toEqual([
				[SCRATCH_PUSH, SCRATCH_EXTRA],
				[SCRATCH_PULL],
			]);

			// and the day's own ＋ Exercise is untouched: with no block named it still drops
			// into the last block instead of opening a third one
			const blocks = await page.locator(".block").count();
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Curl");
			await expect(page.locator(".sheet .row:not(.create)").first()).toBeVisible();
			await page.locator(".sheet .row:not(.create)").first().click();
			await expect(page.locator(".block")).toHaveCount(blocks);
			await expect(page.locator(".block").nth(blocks - 1).locator(".ex")).toHaveCount(2);
		} finally {
			dropPlan(planId);
			for (const id of ids) await dropExercise(id);
			await wipeDay(date);
		}
	});

	test("deleting a plan takes the plan away and nothing else", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const date = localDate(8);
		await wipeDay(date);
		let exId = null;
		let planId = null;
		try {
			exId = await mintExercise(request, SCRATCH_LOST);
			const logged = await (await request.post(api("sets"), { headers, data: { exerciseId: exId, date, weight: 15, reps: 6 } })).json();
			expect(logged.id).toBeTruthy();
			const plan = await (await request.post(api("templates"), { headers, data: { date, name: SCRATCH_PLAN_DELETED } })).json();
			planId = plan.id;

			await openDay(page, date);
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(page.locator(".set-row")).toHaveCount(1);

			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await sheetPlan(page, SCRATCH_PLAN_DELETED).getByRole("button", { name: `Edit ${SCRATCH_PLAN_DELETED}`, exact: true }).click();
			await planEditor(page).getByRole("button", { name: "Delete plan", exact: true }).click();
			const ask = page.getByRole("alertdialog");
			await expect(ask).toContainText(`Delete ${SCRATCH_PLAN_DELETED}?`);
			// the copy has to answer the only question a delete really raises: what happens to
			// the days already stamped from this plan, and can it be undone
			await expect(ask).toContainText("keep every exercise and every set");
			await expect(ask).toContainText("no undo");
			await page.screenshot({ path: "/tmp/plan-delete-confirm.png" });
			await ask.getByTestId("confirm-yes").click();

			await expect(ask).toHaveCount(0);
			await expect(planEditor(page)).toHaveCount(0);
			await expect(sheetPlan(page, SCRATCH_PLAN_DELETED)).toHaveCount(0);
			await expect(page.locator(".flash")).toContainText("Plan deleted");
			expect((await planApi(request)).map((t) => t.id)).not.toContain(planId);

			// the logged day is the real proof, so it gets rebuilt from the server rather than
			// left showing what the client remembered before the delete
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.locator(".day-head .arrow").nth(1).click();
			await page.waitForTimeout(300);
			await page.locator(".day-head .arrow").nth(0).click();
			await expect(page.locator(".day-head .date")).toContainText(dayjs(date).format("D MMM YYYY"));
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(page.locator(".set-row")).toHaveCount(1);

			const db = openDb(true);
			expect(db.prepare("SELECT COUNT(*) AS n FROM workout_sets WHERE exercise_id = ?").get(exId).n).toBe(1);
			expect(db.prepare("SELECT COUNT(*) AS n FROM session_templates WHERE id = ?").get(planId).n).toBe(0);
			expect(db.prepare("SELECT COUNT(*) AS n FROM template_exercises WHERE template_group_id IN (SELECT id FROM template_groups WHERE template_id = ?)").get(planId).n).toBe(0);
			expect(db.prepare("SELECT COUNT(*) AS n FROM template_groups WHERE template_id = ?").get(planId).n).toBe(0);
			db.close();
		} finally {
			dropPlan(planId);
			if (exId) await dropExercise(exId);
			await wipeDay(date);
		}
	});

	test("plan editor at 390, 900 and 1440, with its Save clear of the bottom bar", async ({ page, request }) => {
		const date = localDate(9);
		await wipeDay(date);
		const ids = [];
		let planId = null;
		try {
			const minted = await mintPlan(request, {
				name: SCRATCH_PLAN_SHOT,
				date,
				blocks: [
					{ name: SCRATCH_BLOCK_A, exercises: [SCRATCH_PUSH, SCRATCH_PULL] },
					{ name: SCRATCH_BLOCK_B, exercises: [SCRATCH_HOLD, SCRATCH_EXTRA] },
				],
			});
			planId = minted.id;
			ids.push(...minted.exerciseIds);
			await wipeDay(date);

			await openWorkout(page);
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await sheetPlan(page, SCRATCH_PLAN_SHOT).getByRole("button", { name: `Edit ${SCRATCH_PLAN_SHOT}`, exact: true }).click();
			const editor = planEditor(page);
			await expect(editor).toBeVisible();
			await expect(editor.locator(".block")).toHaveCount(2);
			const padding = () => editor.evaluate((el) => getComputedStyle(el).paddingBottom);
			// the sheet scrolls inside itself, so a shot taken after a scroll would show the
			// middle of a plan instead of the shell it is supposed to be checking
			const toTop = () => editor.evaluate((el) => (el.scrollTop = 0));

			await page.setViewportSize({ width: 390, height: 900 });
			expect(await padding()).toBe("78px");
			await page.screenshot({ path: "/tmp/peditor-390.png" });

			// the fixed bottom bar paints over the last 64px of the screen, so the sheet has
			// to reserve that band itself or the last thing in it is unreachable by thumb
			await editor.locator(".danger-btn").scrollIntoViewIfNeeded();
			await expect(async () => {
				const r = await editor.locator(".danger-btn").boundingBox();
				expect(r.y + r.height).toBeLessThan(900 - 64);
			}).toPass();

			for (const width of [900, 1440]) {
				await page.setViewportSize({ width, height: 900 });
				await expect.poll(padding).toBe("18px");
				const r = await editor.boundingBox();
				expect(Math.round(r.width)).toBe(480);
				expect(Math.abs(r.x - (width - 480) / 2)).toBeLessThan(2);
				await toTop();
				await page.screenshot({ path: `/tmp/peditor-${width}.png` });
			}
		} finally {
			dropPlan(planId);
			for (const id of ids) await dropExercise(id);
			await wipeDay(date);
		}
	});

	test("category chips filter the exercise library", async ({ page }) => {
		await openWorkout(page);
		await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
		await expect(page.locator(".table .row").first()).toBeVisible();
		const everything = await page.locator(".table .row").count();

		const chip = page.locator(".chips button.chip", { hasText: "Chest" }).first();
		await chip.click();
		await expect.poll(() => page.locator(".table .row").count()).toBeLessThan(everything);
		await expect(chip).toHaveClass(/active/);

		// The chip is a toggle, so tapping it again is the way back - no separate clear.
		await chip.click();
		await expect.poll(() => page.locator(".table .row").count()).toBe(everything);
	});

	test("from 1360px up the rest moves to the right sidebar", async ({ page }) => {
		const scratch = localDate(2);
		await wipeDay(scratch);
		try {
			await page.setViewportSize({ width: 1440, height: 900 });
			await openWorkout(page);
			// Land on `scratch` specifically: wiping a date the run never wrote to leaves
			// every run's exercises behind, which is what a fixed one-arrow jump did.
			for (let i = 0; i < 2; i++) {
				await page.locator(".day-head .arrow").nth(1).click();
				await page.waitForTimeout(250);
			}
			await expect(page.locator(".day-head .arrow")).toHaveCount(2);

			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Lat Pulldown");
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);

			const first = page.locator(".ex").first();
			await first.locator(".entry .num").first().fill("20");
			await first.locator(".entry .num").nth(1).fill("10");
			await first.locator(".log").click();

			// The hint under the row quotes what this lifter has actually done at this
			// weight across all history - it is the reason to type a weight at all.
			await expect(first.locator(".set-hint").first()).toHaveText(
				/^best ever at [\d.]+ kg: \d+ reps$|never logged this heavy - \d+ reps at [\d.]+ kg$/,
			);

			// The sticky bar is for phones; on a desktop width the same countdown belongs
			// in the sidebar rail, and exactly one of the two is on screen.
			await expect(page.locator(".rail-rest")).toBeVisible();
			await expect(page.locator(".rail-rest .rest-time")).toBeVisible();
			await expect(page.locator(".rest-slot .rest")).not.toBeVisible();

			await page.locator(".rail-rest .mini").last().click();
			await expect(page.locator(".rail-rest")).toHaveCount(0);
		} finally {
			await wipeDay(scratch);
		}
	});

	test("exercise editor renames it, and the library behind the card agrees", async ({ page, request }) => {
		const scratch = localDate(3);
		await wipeDay(scratch);
		let id = null;
		try {
			id = await createLoggedExercise(request, SCRATCH_EXERCISE, scratch);

			await openWorkout(page);
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await page.locator(".table .row", { hasText: SCRATCH_EXERCISE }).first().click();
			await expect(page.locator(".detail h2")).toHaveText(SCRATCH_EXERCISE);

			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });
			await expect(editor).toBeVisible();
			// The sheet opens on what the card was already showing, not on empty fields.
			await expect(editor.locator("input[type=text]").first()).toHaveValue(SCRATCH_EXERCISE);

			await editor.locator("input[type=text]").first().fill(SCRATCH_RENAMED);
			await editor.getByRole("switch", { name: "Favourite" }).click();
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(editor).toHaveCount(0);

			// Both halves of the screen have to move: the card the editor was opened from,
			// and the list it was opened over.
			await expect(page.locator(".detail h2")).toHaveText(SCRATCH_RENAMED);
			await page.getByRole("button", { name: "All exercises" }).click();
			const row = page.locator(".table .row", { hasText: SCRATCH_RENAMED }).first();
			await expect(row).toBeVisible();
			await expect(page.locator(".table .row", { hasText: SCRATCH_EXERCISE })).toHaveCount(0);
			// The star replaces the category dot, so the favourite the editor set is visible
			// where the library is read - and nothing else in this library is starred.
			await expect(row.locator(".star")).toBeVisible();
			await expect(page.locator(".table .star")).toHaveCount(1);
			await page.screenshot({ path: "/tmp/editor-library-desktop.png" });

			const stored = await (await request.get(api("exercises?orderBy=recent"), { headers: { Authorization: `Bearer ${await mintToken()}` } })).json();
			expect(stored.find((e) => e.id === id).is_favourite).toBe(1);
		} finally {
			await wipeDay(scratch);
			if (id) await dropExercise(id);
		}
	});

	test("an exercise with history is offered archive only, never delete", async ({ page, request }) => {
		const scratch = localDate(4);
		await wipeDay(scratch);
		let id = null;
		try {
			id = await createLoggedExercise(request, SCRATCH_EXERCISE, scratch);

			await openWorkout(page);
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await page.locator(".table .row", { hasText: SCRATCH_EXERCISE }).first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });

			// It has a logged set, so Delete is not offered at all, and the sheet says why
			// rather than leaving the reader to find out from a failed request.
			await expect(editor.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
			await expect(editor.getByText("1 set logged with it")).toBeVisible();

			await editor.getByRole("button", { name: "Archive", exact: true }).click();
			const confirm = page.getByRole("alertdialog");
			await expect(confirm).toContainText("Archive this exercise?");
			await expect(confirm).toContainText("stay in your history");
			await confirm.getByTestId("confirm-yes").click();

			await expect(editor).toHaveCount(0);
			// Archiving takes it out of the library, so the card goes back to the list too.
			await expect(page.locator(".detail")).toHaveCount(0);
			await expect(page.locator(".table .row", { hasText: SCRATCH_EXERCISE })).toHaveCount(0);
		} finally {
			await wipeDay(scratch);
			if (id) await dropExercise(id);
		}
	});

	test("the library's All scope reaches the exercises you never trained, and says how many there are", async ({ page, request }) => {
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			id = await mintExercise(request, SCRATCH_UNTRAINED);

			await openLibrary(page, "trained");
			// What the tab has always shown: a row nothing was ever logged with is not here.
			await expect(libRow(page, SCRATCH_UNTRAINED)).toHaveCount(0);
			await page.screenshot({ path: "/tmp/lib-trained-390.png" });

			await openLibrary(page, "all");
			const row = libRow(page, SCRATCH_UNTRAINED).first();
			await expect(row).toBeVisible();
			// It is still a row you can open; it just has no last set to quote.
			await expect(row.locator(".dot")).toBeVisible();
			await expect(row.locator(".row-num")).toHaveText("—");
			// The quiet line has to agree with the table, including the row this run minted.
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(exerciseCountsFromDb()));
			// Scroll for the screenshot only: `orderBy=recent` puts an untouched exercise last,
			// so the top of the list looks exactly like the Trained scope without it.
			await row.scrollIntoViewIfNeeded();
			await page.screenshot({ path: "/tmp/lib-all-390.png" });

			// Same scope, desktop width: one bar above the chips, not beside them.
			await openLibrary(page, "all", { width: 1440, height: 900 });
			const wide = libRow(page, SCRATCH_UNTRAINED).first();
			await expect(wide).toBeVisible();
			await wide.scrollIntoViewIfNeeded();
			await page.screenshot({ path: "/tmp/lib-all-1440.png" });
		} finally {
			if (id) await dropExercise(id);
		}
	});

	test("archiving is reversible: it leaves Trained, waits in Archived, stays out of the picker, and Unarchive returns it", async ({ page, request }) => {
		const scratch = localDate(7);
		await wipeDay(scratch);
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			id = await createLoggedExercise(request, SCRATCH_ARCHIVED, scratch);

			await openLibrary(page);
			await libRow(page, SCRATCH_ARCHIVED).first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });
			await editor.getByRole("button", { name: "Archive", exact: true }).click();
			await page.getByRole("alertdialog").getByTestId("confirm-yes").click();
			await expect(editor).toHaveCount(0);
			await expect(libRow(page, SCRATCH_ARCHIVED)).toHaveCount(0);
			// It moved out of `defined` and into `archived`, which is only readable here.
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(exerciseCountsFromDb()));

			// Archived is its own scope, not just "everything": All stays non-archived.
			await openLibrary(page, "all");
			await expect(libRow(page, SCRATCH_ARCHIVED)).toHaveCount(0);

			await openLibrary(page, "archived");
			const archivedRow = libRow(page, SCRATCH_ARCHIVED).first();
			await expect(archivedRow).toBeVisible();
			await expect(archivedRow).toHaveClass(/archived/);
			// The seg's colour transition is 150ms; a shot taken on the click lands mid-fade
			// and shows an active button that is not yet the active button.
			await page.waitForTimeout(220);
			await page.screenshot({ path: "/tmp/lib-archived-390.png" });

			await archivedRow.click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			// The one-way door is the whole reason this screen changed.
			await expect(editor.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
			await expect(editor.getByRole("button", { name: "Archive", exact: true })).toHaveCount(0);
			await expect(editor.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
			await expect(editor.getByText(/kept while it is out of the library/)).toBeVisible();
			await page.screenshot({ path: "/tmp/editor-archived-390.png" });
			await editor.getByRole("button", { name: "Cancel", exact: true }).click();

			// The picker is the one place an archived row must never resurface: that is
			// where a row you meant to retire gets logged again by accident.
			await openDay(page, localDate(0));
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SCRATCH_ARCHIVED);
			await expect(page.locator(".sheet .row:not(.create)", { hasText: SCRATCH_ARCHIVED })).toHaveCount(0);
			// The Create row is offered, because the picker cannot see the archived holder of
			// that name - and the server is the one that knows it, so the tap refuses and
			// nothing lands. That is the difference between "hidden" and "gone".
			await expect(page.locator(".sheet .row.create")).toBeVisible();
			await page.locator(".sheet .row.create").click();
			await expect(page.locator(".sheet .form-error")).toContainText("already exists");
			await expect(page.locator(".sheet .form-error")).toContainText("(archived)");
			await expect(page.locator(".sheet .search")).toHaveValue(SCRATCH_ARCHIVED);
			await expect(page.locator(".sheet .row:not(.create)", { hasText: SCRATCH_ARCHIVED })).toHaveCount(0);

			await openLibrary(page, "archived");
			await libRow(page, SCRATCH_ARCHIVED).first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			await editor.getByRole("button", { name: "Unarchive", exact: true }).click();
			// A restore needs no confirm, so that tap is the only thing standing between
			// the row and the library.
			await expect(editor).toHaveCount(0);
			await openLibrary(page, "trained");
			await expect(libRow(page, SCRATCH_ARCHIVED).first()).toBeVisible();
			await expect(page.locator(".lib-counts")).not.toContainText("archived");
			expect(exerciseCountsFromDb().archived).toBe(0);

			// And the picker offers it again: without this half, the check above would also
			// pass on a search box that can find nothing at all. The name is on screen now, so
			// Create has to step aside - two offers for one exercise is how duplicates start.
			await openDay(page, localDate(0));
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SCRATCH_ARCHIVED.toLowerCase());
			await expect(page.locator(".sheet .row:not(.create)", { hasText: SCRATCH_ARCHIVED }).first()).toBeVisible();
			await expect(page.locator(".sheet .row.create")).toHaveCount(0);
		} finally {
			await wipeDay(scratch);
			if (id) await dropExercise(id);
		}
	});

	test("a never-trained exercise can be deleted for real, from the All scope", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			id = await mintExercise(request, SCRATCH_DELETED);

			await openLibrary(page, "all");
			await libRow(page, SCRATCH_DELETED).first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });
			// Nothing was ever logged with it, so both exits are on the table - which only
			// the All scope can reach, since Trained hides exactly these rows.
			await expect(editor.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
			await expect(editor.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
			await editor.getByRole("button", { name: "Delete", exact: true }).click();
			const confirm = page.getByRole("alertdialog");
			await expect(confirm).toContainText("has no logged sets");
			await confirm.getByTestId("confirm-yes").click();

			await expect(editor).toHaveCount(0);
			await expect(page.locator(".detail")).toHaveCount(0);
			await expect(libRow(page, SCRATCH_DELETED)).toHaveCount(0);
			// Gone from the file, not just off the screen: a 200 here would mean the list
			// lied and the row is still in the picker.
			expect((await request.get(api(`exercises/${id}`), { headers })).status()).toBe(404);
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(exerciseCountsFromDb()));
		} finally {
			if (id) await dropExercise(id);
		}
	});

	test("the day's picker can create the exercise you just typed, and it takes the same path as any other pick", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const date = localDate(11);
		const otherDate = localDate(12);
		await wipeDay(date);
		await wipeDay(otherDate);
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			const before = exerciseCountsFromDb();

			await openDay(page, date);
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SCRATCH_CREATE_PICKER);

			// The literal query offered as the first row. Until this tap existed, a name
			// nobody in the history had done meant curling the API.
			const offer = page.locator(".sheet .row.create");
			await expect(offer).toBeVisible();
			await expect(offer).toContainText(SCRATCH_CREATE_PICKER);
			await page.screenshot({ path: "/tmp/create-picker-390.png" });

			await offer.click();
			await expect(page.locator(".sheet")).toHaveCount(0);
			await expect(page.locator(".ex-name", { hasText: SCRATCH_CREATE_PICKER })).toBeVisible();

			// Not a row that only exists in the client: every other caller can see it.
			const rows = await (await request.get(api("exercises?includeAll=1"), { headers })).json();
			id = rows.find((r) => r.name === SCRATCH_CREATE_PICKER)?.id ?? null;
			expect(id).toBeTruthy();

			// Putting it on a day logs no set, so only `defined` may move.
			const after = exerciseCountsFromDb();
			expect(after.defined).toBe(before.defined + 1);
			expect(after.trained).toBe(before.trained);

			// A day that does not already hold it lists it as an ordinary row, with no second
			// offer for the same name - which is how one exercise becomes two.
			await openDay(page, otherDate);
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SCRATCH_CREATE_PICKER);
			await expect(pickerExerciseRow(page, SCRATCH_CREATE_PICKER).first()).toBeVisible();
			await expect(page.locator(".sheet .row.create")).toHaveCount(0);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });

			// This tab's library never refetches on a view change, and a write from this tab
			// never comes back over the socket, so the counts line here is the wiring working.
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(after));
			await page.locator(".lib-scope .seg-btn", { hasText: "All" }).click();
			const row = libRow(page, SCRATCH_CREATE_PICKER).first();
			await expect(row).toBeVisible();
			await row.scrollIntoViewIfNeeded();
			await page.screenshot({ path: "/tmp/lib-with-new-390.png" });
		} finally {
			await wipeDay(date);
			await wipeDay(otherDate);
			if (id) await dropExercise(id);
		}
	});

	test("the library's ＋ Exercise creates a row with its category and notes, and the editor opens on what you typed", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			const cat = await (await request.post(api("categories"), { headers, data: { name: SCRATCH_CREATE_CAT, color: "#f9e2af" } })).json();
			expect(cat.id).toBeTruthy();
			const before = exerciseCountsFromDb();

			await openLibrary(page, "all");
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(before));

			await page.getByRole("button", { name: "＋ Exercise" }).click();
			const sheet = page.getByRole("dialog", { name: "New exercise" });
			await expect(sheet).toBeVisible();
			await sheet.locator("input").first().fill(SCRATCH_CREATE_SHEET);
			await sheet.locator("select").selectOption({ label: SCRATCH_CREATE_CAT });
			await sheet.locator("textarea").fill("keep the elbow under the bar");
			await sheet.locator('input[placeholder="settings"]').fill("95");
			await page.screenshot({ path: "/tmp/create-sheet-390.png" });
			await sheet.getByRole("button", { name: "Create", exact: true }).click();
			await expect(sheet).toHaveCount(0);

			const rows = await (await request.get(api("exercises?includeAll=1"), { headers })).json();
			const created = rows.find((r) => r.name === SCRATCH_CREATE_SHEET);
			id = created?.id ?? null;
			expect(id).toBeTruthy();
			expect(created).toMatchObject({
				category_id: cat.id,
				notes: "keep the elbow under the bar",
				default_rest_seconds: 95,
			});

			// Same tab, no reload: the list it was created from shows it, in the category's
			// own colour, with the counts line agreeing with the table.
			const row = libRow(page, SCRATCH_CREATE_SHEET).first();
			await expect(row).toBeVisible();
			await expect(row.locator(".dot")).toHaveCSS("background-color", rgbOf(categoryRow(SCRATCH_CREATE_CAT).color));
			await expect(page.locator(".lib-counts")).toHaveText(countsLine(exerciseCountsFromDb()));
			await row.scrollIntoViewIfNeeded();

			// and nothing was dropped between the sheet and the row.
			await row.click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });
			await expect(editor.locator("input").first()).toHaveValue(SCRATCH_CREATE_SHEET);
			await expect(editor.locator("select")).toHaveValue(String(cat.id));
			await expect(editor.locator("textarea")).toHaveValue("keep the elbow under the bar");
			await expect(editor.locator('input[placeholder="settings"]')).toHaveValue("95");
			await editor.getByRole("button", { name: "Cancel", exact: true }).click();

			// Desktop: a centred card in the same shell, without the mobile bottom reserve.
			await openLibrary(page, "all", { width: 1440, height: 900 });
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await expect(sheet).toBeVisible();
			await page.screenshot({ path: "/tmp/create-sheet-1440.png" });
		} finally {
			if (id) await dropExercise(id);
			await dropCategory(SCRATCH_CREATE_CAT);
		}
	});

	test("a duplicate name is refused whatever case you typed it in, points at the row that exists, and keeps what you typed", async ({ page, request }) => {
		let id = null;
		try {
			await page.setViewportSize({ width: 390, height: 844 });
			id = await mintExercise(request, SCRATCH_CREATE_DUP);

			await openLibrary(page, "all");
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			const sheet = page.getByRole("dialog", { name: "New exercise" });
			// Different bytes, same exercise: UNIQUE(user_id, name) is case-sensitive in
			// SQLite, so without the server's own lower() check this lands as a second row.
			await sheet.locator("input").first().fill(SCRATCH_CREATE_DUP.toLowerCase());
			await sheet.getByRole("button", { name: "Create", exact: true }).click();

			await expect(sheet).toBeVisible();
			await expect(sheet.locator(".form-error")).toContainText("already exists");
			await expect(sheet.locator(".form-error")).toContainText(SCRATCH_CREATE_DUP);
			// Inline, and it has to keep the text: the name in the box is the thing to fix.
			await expect(sheet.locator("input").first()).toHaveValue(SCRATCH_CREATE_DUP.toLowerCase());
			await page.screenshot({ path: "/tmp/create-dup-error-390.png" });

			// One row, under the capitalisation you typed. LIKE is case-insensitive here on
			// purpose: that is exactly the pair this is proving did not both land.
			expect(scratchExerciseCount(SCRATCH_CREATE_DUP)).toBe(1);
			await sheet.getByRole("button", { name: "Cancel", exact: true }).click();

			// The picker cannot offer a second copy of a name its own list is showing, so the
			// two offers never compete - matched case-insensitively, same as the server.
			await openDay(page, localDate(0));
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SCRATCH_CREATE_DUP.toLowerCase());
			await expect(pickerExerciseRow(page, SCRATCH_CREATE_DUP).first()).toBeVisible();
			await expect(page.locator(".sheet .row.create")).toHaveCount(0);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
		} finally {
			if (id) await dropExercise(id);
		}
	});

	test("categories: add one, rename and recolour it, delete it while it is in use", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const scratchDay = localDate(5);
		await wipeDay(scratchDay);
		// Deleting is what risks leaving a bucket the user never asked for.
		const bucketBefore = categoryRow("Uncategorised")?.id ?? null;
		const list = async () => (await (await request.get(api("categories"), { headers })).json()).map((c) => c.name);
		let exerciseId = null;
		try {
			exerciseId = await createLoggedExercise(request, SCRATCH_EXERCISE, scratchDay);

			await openWorkout(page);
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await page.getByRole("button", { name: "Categories", exact: true }).click();
			const sheet = page.getByRole("dialog", { name: "Categories" });
			await expect(sheet).toBeVisible();

			await sheet.getByRole("button", { name: "New category" }).click();
			await sheet.locator(".new input").fill(SCRATCH_CATEGORY);
			await sheet.locator('.new .swatch[aria-label="Colour #f38ba8"]').click();
			await sheet.getByRole("button", { name: "Add", exact: true }).click();

			const row = sheet.locator(".list .row", { hasText: SCRATCH_CATEGORY });
			await expect(row).toBeVisible();
			await expect(row).toContainText("none");
			await expect(row.locator(".dot")).toHaveCSS("background-color", "rgb(243, 139, 168)");

			// Rename and recolour happen in the one row, and the list redraws from the server.
			await sheet.getByRole("button", { name: `Edit ${SCRATCH_CATEGORY}`, exact: true }).click();
			await expect(sheet.locator(".edit-row .name")).toHaveValue(SCRATCH_CATEGORY);
			await sheet.locator(".edit-row .name").fill(SCRATCH_RENAMED_CAT);
			await sheet.locator('.edit-row .swatch[aria-label="Colour #a6e3a1"]').click();
			await sheet.getByRole("button", { name: "Save", exact: true }).click();

			const renamed = sheet.locator(".list .row", { hasText: SCRATCH_RENAMED_CAT });
			await expect(renamed).toBeVisible();
			await expect(renamed.locator(".dot")).toHaveCSS("background-color", "rgb(166, 227, 161)");
			await expect(sheet.locator(".list .row", { hasText: SCRATCH_CATEGORY })).toHaveCount(0);
			expect(await list()).toContain(SCRATCH_RENAMED_CAT);

			// Closing has to show the same thing the sheet just changed.
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await expect(page.locator(".chips button.chip", { hasText: SCRATCH_RENAMED_CAT })).toBeVisible();

			// Move an exercise into it from the editor, so the delete below has something
			// to warn about, and the editor's category picker is exercised on the way.
			await page.locator(".table .row", { hasText: SCRATCH_EXERCISE }).first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			const editor = page.getByRole("dialog", { name: "Edit exercise" });
			await editor.locator("select").selectOption({ label: SCRATCH_RENAMED_CAT });
			await editor.getByRole("button", { name: "Save", exact: true }).click();
			await expect(page.locator(".detail .chip", { hasText: SCRATCH_RENAMED_CAT })).toBeVisible();

			await page.getByRole("button", { name: "All exercises" }).click();
			await page.getByRole("button", { name: "Categories", exact: true }).click();
			await expect(sheet.locator(".list .row", { hasText: SCRATCH_RENAMED_CAT })).toContainText("1 exercise");

			// Deleting is the step that sounds worse than it is: the copy has to say where
			// the exercise goes, because the answer is not "nowhere".
			await page.getByRole("button", { name: `Delete ${SCRATCH_RENAMED_CAT}`, exact: true }).click();
			const confirm = page.getByRole("alertdialog");
			await expect(confirm).toContainText(`Delete ${SCRATCH_RENAMED_CAT}?`);
			await expect(confirm).toContainText("Its 1 exercise moves to Uncategorised");
			await confirm.getByTestId("confirm-yes").click();
			await expect(sheet.locator(".list .row", { hasText: SCRATCH_RENAMED_CAT })).toHaveCount(0);
			expect(await list()).not.toContain(SCRATCH_RENAMED_CAT);

			// The exercise survives the move, and the manager does not reopen on the chip it
			// just removed.
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await expect(page.locator(".chips button.chip", { hasText: SCRATCH_RENAMED_CAT })).toHaveCount(0);
			await expect(page.locator(".table .row", { hasText: SCRATCH_EXERCISE })).toBeVisible();
		} finally {
			await wipeDay(scratchDay);
			if (exerciseId) await dropExercise(exerciseId);
			await dropCategory(SCRATCH_CATEGORY);
			await dropCategory(SCRATCH_RENAMED_CAT);
			await pruneUncategorised(!bucketBefore);
		}
	});

	test("editor and category sheet at 390, 900 and 1440", async ({ page }) => {
		// Nothing here saves, so the imported library is the model and the user's data is
		// left exactly as it was found.
		const shots = async (width) => {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(BASE_URL);
			const nav = page.getByText("Workout", { exact: true });
			for (let i = 0; i < (await nav.count()); i++) {
				if (await nav.nth(i).isVisible()) {
					await nav.nth(i).click();
					break;
				}
			}
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await page.locator(".table .row").first().click();
			await page.getByRole("button", { name: "Edit", exact: true }).click();
			await expect(page.getByRole("dialog", { name: "Edit exercise" })).toBeVisible();
			await page.screenshot({ path: `/tmp/editor-${width}.png` });
			await page.getByRole("button", { name: "Cancel", exact: true }).click();
			return page;
		};

		await shots(390);
		await shots(900);
		await shots(1440);

		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(BASE_URL);
			const nav = page.getByText("Workout", { exact: true });
			for (let i = 0; i < (await nav.count()); i++) {
				if (await nav.nth(i).isVisible()) {
					await nav.nth(i).click();
					break;
				}
			}
			await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
			await page.getByRole("button", { name: "Categories", exact: true }).click();
			await expect(page.getByRole("dialog", { name: "Categories" })).toBeVisible();
			await page.screenshot({ path: `/tmp/categories-${width}.png` });
		}
	});

	test("weekly graph: every week in the range is drawn, gaps for the weeks you skipped", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const all = await (await request.get(api("stats?type=progress&metric=volume&range=all"), { headers })).json();
		const month = await (await request.get(api("stats?type=progress&metric=volume&range=1m"), { headers })).json();

		expect(month.length).toBeGreaterThan(0);
		expect(all.length).toBeGreaterThan(month.length);
		// the same Monday-first window the pure rollup defines, edge to edge
		expect(all.length).toBe(mondayCount(firstLoggedDate(), localDate(0)));
		expect(all[0].week_start).toBe(weekStart(firstLoggedDate()));
		expect(all.at(-1).week_start).toBe(weekStart(localDate(0)));
		expect(Object.keys(all[0]).sort()).toEqual(["active_days", "reps", "sets", "volume", "week_start"]);
		// a week you did not train in is a row, not a hole in the history
		expect(all.filter((w) => w.active_days === 0).length).toBeGreaterThan(0);

		await openHistoryAnalysis(page);
		await rangeSeg(page).getByRole("button", { name: "all" }).click();
		// one bar per week that moved weight; the rest of the plot is the gaps between them
		await expect(page.locator(".analysis svg rect")).toHaveCount(all.filter((w) => w.volume > 0).length);
		// bars rest on a real zero, or a light week reads as a heavy one
		await expect(page.locator(".analysis svg > text").nth(2)).toHaveText("0");

		await rangeSeg(page).getByRole("button", { name: "1m" }).click();
		await expect(page.locator(".analysis svg rect")).toHaveCount(month.filter((w) => w.volume > 0).length);
		await page.screenshot({ path: "/tmp/analysis-weekly.png" });
	});

	test("the metric chips drive the graph and the donut with the same numbers", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const topRow = async (metric) =>
			(await (await request.get(api(`stats?type=breakdown&by=category&metric=${metric}&range=all`), { headers })).json())[0];

		await openHistoryAnalysis(page);
		await rangeSeg(page).getByRole("button", { name: "all" }).click();

		const legendTop = page.locator(".breakdown .legend .lg").first();
		const byVolume = await topRow("volume");
		await expect(legendTop.locator(".lg-label")).toHaveText(byVolume.label);
		await expect(legendTop.locator(".lg-value")).toHaveText(`${grouped(byVolume.value)} kg`);
		await expect(legendTop.locator(".lg-share")).toHaveText(`${Math.round(byVolume.share * 100)}%`);

		const axis = async () => (await page.locator(".analysis svg > text").allTextContents()).join("|");
		const axisBefore = await axis();

		await metricSeg(page).getByRole("button", { name: "Sets" }).click();

		const bySets = await topRow("sets");
		await expect(legendTop.locator(".lg-label")).toHaveText(bySets.label);
		await expect(legendTop.locator(".lg-value")).toHaveText(grouped(bySets.value));
		// the weekly graph runs off the same state, so its axis has to have moved with it
		await expect.poll(axis).not.toBe(axisBefore);
		await page.screenshot({ path: "/tmp/analysis-metric-sets.png" });
	});

	test("donut: shares add up, its top wedge is the heaviest category in the file", async ({ page }) => {
		await openHistoryAnalysis(page);
		await rangeSeg(page).getByRole("button", { name: "all" }).click();

		const rows = page.locator(".breakdown .legend .lg");
		// `.last()`, not `.first()`: the legend fills in top-down, so waiting on the first row
		// only guarantees the first row. Reading the shares then has caught 5 of 8 categories and
		// summed to 86, which looks exactly like a broken breakdown and is nothing of the kind.
		await expect(rows.last().locator(".lg-share")).toBeVisible();
		const shares = (await rows.locator(".lg-share").allTextContents()).map((t) => parseInt(t, 10));
		// eight rows of rounded percentages can land a point either side of 100 and still
		// be telling the truth; a row that vanished would not
		const sum = shares.reduce((a, s) => a + s, 0);
		// The rows in the message, because a sum that is short says nothing about which slice
		// went missing — and this one has been short once, in a full-suite run, and never again.
		const legend = () => rows.locator(".lg-label").allTextContents().then((l) => l.join(" | "));
		expect(sum, `shares ${shares.join("+")} = ${sum} across [${await legend()}]`).toBeGreaterThanOrEqual(97);
		expect(sum, `shares ${shares.join("+")} = ${sum} across [${await legend()}]`).toBeLessThanOrEqual(103);

		const heaviest = heaviestCategoryAllTime();
		await expect(rows.first().locator(".lg-label")).toHaveText(heaviest.label);
		await expect(rows.first().locator(".lg-value")).toHaveText(`${grouped(heaviest.volume)} kg`);
		await expect(rows.first().locator(".lg-share")).toHaveText(`${Math.round(heaviest.share * 100)}%`);
		// the wedge is the share: as much of the ring as the legend says it is
		const dash = await page.locator(".breakdown .slice").first().getAttribute("stroke-dasharray");
		expect(Math.abs(parseFloat(dash) / (2 * Math.PI * 52) - heaviest.share)).toBeLessThan(0.02);

		// exercises outnumber categories, so this is the view where the tail collapses
		await page.locator(".breakdown .seg").getByRole("button", { name: "Exercise" }).click();
		await expect(rows).toHaveCount(9);
		await expect(rows.last().locator(".lg-label")).toHaveText("Other");
		const collapsed = (await rows.locator(".lg-share").allTextContents()).map((t) => parseInt(t, 10));
		const collapsedSum = collapsed.reduce((a, s) => a + s, 0);
		expect(collapsedSum, `shares ${collapsed.join("+")} = ${collapsedSum} across [${await legend()}]`).toBeGreaterThanOrEqual(97);
		expect(collapsedSum, `shares ${collapsed.join("+")} = ${collapsedSum} across [${await legend()}]`).toBeLessThanOrEqual(103);
		await page.screenshot({ path: "/tmp/analysis-donut.png" });

		// an exercise row is a way into the exercise, from the same place the list rows are
		const name = (await rows.first().locator(".lg-label").textContent()).trim();
		await rows.first().click();
		await expect(page.locator(".detail h2")).toHaveText(name);
	});

	// The FitNotes rep-max grid: rows are the exercises you have logged, columns are rep
	// counts, and a column exists for every rep count whether or not you ever tested it —
	// `repMax(r) = max weight among sets with reps >= r`. Asserted against the file.
	test("rep max grid: one column per rep count down to 1RM, worked out of the file", async ({ page }) => {
		const subject = gridSubject();
		await openRecords(page);

		await expect(page.locator(`.g-name[data-exercise="${subject.id}"]`)).toContainText(subject.name);
		// the grid stays a grid: every row is as wide as the header, and the widths stop at
		// the cap instead of running to the 26 reps someone did once
		await expect(gridCells(page, subject.id)).toHaveCount(gridColumnCount());
		await expect(gridCells(page, subject.id, ".empty")).toHaveCount(gridColumnCount() - subject.rows.length);
		await expect(gridCells(page, subject.id, ":not(.empty)")).toHaveText(subject.rows.map((r) => String(r.weight)));

		// the cell nobody ever tested: it is there, it carries the heavier higher-rep lift,
		// and it is faded because that higher rep count already lifted as much
		const gapCell = page.locator(`.g-cell[data-exercise="${subject.id}"][data-reps="${subject.gap.reps}"]`);
		await expect(gapCell).toHaveText(String(subject.gap.weight));
		await expect(gapCell).toHaveClass(/faded/);
		// and it did not invent anything: a projection is never heavier than the top of
		// the ladder it was read off
		expect(subject.gap.weight).toBeLessThanOrEqual(subject.rows[0].weight);

		// what the cap hides is counted, not silently dropped
		if (subject.max_reps > subject.rows.length) {
			await expect(page.locator(`.g-name[data-exercise="${subject.id}"] .g-badge`)).toHaveText(`+${subject.max_reps - subject.rows.length}`);
		}
		await expect(page.getByText("Faded where a higher rep count has already lifted as much")).toBeVisible();
		await expect(page.getByText("open it for the rest")).toBeVisible();

		// the row's anchor, which is the same e1RM the exercise card leads with
		await expect(page.locator(".g-e1rm-head")).toBeVisible();
		const overview = await (await page.request.get(api(`stats?type=exercise&exerciseId=${subject.id}&range=all`))).json();
		expect(subject.bestE1rm).toBe(overview.repMax.bestE1rm);
	});

	test("the estimated switch turns the grid into the e1RM projection", async ({ page }) => {
		const subject = gridSubject();
		await openRecords(page);
		const logged = await gridCells(page, subject.id, ":not(.empty)").allTextContents();

		await page.locator(".grid-estimate").getByRole("button", { name: "Estimated" }).click();

		// At one rep the projection IS the best estimated 1RM, which is the one number here
		// a test can pin to the file without re-deriving the Brzycki/Epley split
		await expect(page.locator(`.g-cell[data-exercise="${subject.id}"][data-reps="1"]`)).toHaveText(String(subject.bestE1rm));
		const projected = await gridCells(page, subject.id, ":not(.empty)").allTextContents();
		expect(projected).toEqual(subject.rows.map((r) => String(repWeightForE1rm(subject.bestE1rm, r.reps))));
		expect(projected).not.toEqual(logged);
		// the difference has to be legible, not just a caption: dashed tiles in the e1RM
		// purple, so a projection cannot be read as a lift
		await expect(page.locator(".g-cell.projected").first()).toBeVisible();
		await expect(page.getByText("Projected from your best estimated 1RM")).toBeVisible();

		// switching back is a repaint, not a dead end
		await page.locator(".grid-estimate").getByRole("button", { name: "Logged" }).click();
		await expect(gridCells(page, subject.id, ":not(.empty)")).toHaveText(logged);
		await expect(page.locator(".g-cell.projected")).toHaveCount(0);
		await expect(page.getByText("Projected from your best estimated 1RM")).toHaveCount(0);
	});

	// A faded tile is a projection of a higher lift, not a dead cell: tapping it has to go
	// somewhere, and somewhere is the exercise's own ladder — which now fills the same way.
	test("a faded grid cell opens the exercise's full ladder", async ({ page }) => {
		const subject = gridSubject();
		await openRecords(page);
		const gapCell = page.locator(`.g-cell.faded[data-exercise="${subject.id}"][data-reps="${subject.gap.reps}"]`);
		await expect(gapCell).toHaveCount(1);
		await gapCell.click();

		await expect(page.locator(".detail h2")).toHaveText(subject.name);
		// The card runs past the grid's 12 columns, so this checks against the card's own
		// ladder rather than the grid's.
		const labels = await page.locator(".repmax-reps").allTextContents();
		expect(labels).toEqual(Array.from({ length: Math.min(LADDER_CAP, subject.max_reps) }, (_, i) => `${i + 1}RM`));
		await expect(page.locator(".repmax-weight")).toHaveText(subject.full.map((r) => String(r.weight)));
	});

	// The card's ladder stopped at 12, so a 19-rep or 21-rep set was never on screen. It runs
	// to 30 now, and names the rep counts it cut off rather than hiding them.
	test("an exercise's ladder runs past 12 reps, and to 30", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const day = localDate(-2);
		const created = await (await request.post(api("exercises"), { headers, data: { name: SCRATCH_EXERCISE } })).json();
		await wipeDay(day);
		try {
			for (const [weight, reps] of [[20, 4], [15, 20], [10, 35]]) {
				const logged = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date: day, weight, reps } })).json();
				expect(logged.id).toBeTruthy();
			}

			await page.setViewportSize({ width: 390, height: 844 });
			await openWorkout(page);
			await page.getByRole("button", { name: "Exercises" }).click();
			await page.locator(".table .row", { hasText: SCRATCH_EXERCISE }).first().click();
			await expect(page.locator(".detail h2")).toHaveText(SCRATCH_EXERCISE);

			// 35 reps on file, 30 tiles on screen, and the note says which five are not
			await expect(page.locator(".detail .repmax-cell")).toHaveCount(LADDER_CAP);
			await expect(page.locator(".detail .repmax-reps").last()).toHaveText("30RM");
			await expect(page.locator(".detail").getByText(/1RM–30RM shown/)).toBeVisible();
			// a rep count the ladder did not reach would also not be on the tile grid
			await expect(page.locator(".detail .repmax-cell:has-text('35RM')")).toHaveCount(0);
			await page.screenshot({ path: "/tmp/exercise-ladder-390.png" });
		} finally {
			await dropExercise(created.id);
			await wipeDay(day);
		}
	});

	test("the grid chips scope the grid without touching the library's filter", async ({ page }) => {
		const db = openDb(true);
		const cat = db
			.prepare(
				`SELECT c.id, c.name, c.color, COUNT(s.id) AS sets FROM exercise_categories c
                 JOIN exercises e ON e.category_id = c.id
                 JOIN workout_sets s ON s.exercise_id = e.id
                 JOIN users u ON u.id = s.user_id
                WHERE u.username = ? AND c.archived_at IS NULL AND e.archived_at IS NULL
                GROUP BY c.id ORDER BY sets DESC LIMIT 1`,
			)
			.get(TEST_USER);
		// an exercise from a different category, which must vanish once the chip is on
		const outside = db
			.prepare(
				`SELECT e.name FROM exercises e
                 JOIN workout_sets s ON s.exercise_id = e.id
                 JOIN users u ON u.id = s.user_id
                WHERE u.username = ? AND e.archived_at IS NULL AND s.reps > 0 AND s.weight_kg > 0
                  AND e.category_id != ?
                GROUP BY e.id LIMIT 1`,
			)
			.get(TEST_USER, cat.id);
		const allRows = db
			.prepare(
				`SELECT COUNT(DISTINCT e.id) AS n FROM exercises e
                 JOIN workout_sets s ON s.exercise_id = e.id
                 JOIN users u ON u.id = s.user_id
                WHERE u.username = ? AND e.archived_at IS NULL AND s.reps > 0 AND s.weight_kg > 0`,
			)
			.get(TEST_USER).n;
		db.close();

		await openRecords(page);
		await expect(page.locator(".g-name")).toHaveCount(allRows);
		await expect(page.locator(".g-name .dot").first()).toBeVisible();

		await page.locator(".grid-tools .chip").getByText(cat.name).click();
		const scoped = await (await page.request.get(api(`stats?type=repmax&categoryId=${cat.id}`))).json();
		expect(scoped.length).toBeLessThan(allRows);
		await expect(page.locator(".g-name")).toHaveCount(scoped.length);
		await expect(page.locator(".g-name", { hasText: outside.name })).toHaveCount(0);
		// the dots say the same thing the counts do: every row left wears that category
		await expect(page.locator(".g-name .dot").first()).toHaveCSS("background-color", rgbOf(cat.color));
		// the chip took the click, and "All" gave up being active
		await expect(page.locator(".grid-tools .chip", { hasText: cat.name }).first()).toHaveClass(/active/);
		await expect(page.locator(".grid-tools .chip.ghost")).not.toHaveClass(/active/);

		// and the library on the other tab is still showing everything: two screens, two
		// filter states, neither reaching into the other
		await page.getByRole("button", { name: "Exercises" }).click();
		await expect(page.locator(".chips .chip.ghost")).toHaveText("All");
		await expect(page.locator(".chips .chip.ghost.active")).toBeVisible();
		const libraryRows = await page.locator(".table .row").count();
		expect(libraryRows).toBeGreaterThan(scoped.length);
	});

	test("rep max grid at 390, 900 and 1440, estimated at 390, ladder at 390", async ({ page }) => {
		await openRecords(page);
		for (const width of [390, 900, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await showSection(page, "Rep max grid");
			await expect(page.getByText("Rep max grid")).toBeVisible();
			await expect(page.locator(".g-head").first()).toBeVisible();
			await page.screenshot({ path: `/tmp/repmax-${width}.png` });
			expect(await pageOverflow(page)).toBeLessThanOrEqual(1);
		}

		await page.setViewportSize({ width: 360, height: 880 });
		await expect(page.locator(".grid-scroll")).toBeVisible();
		expect(await pageOverflow(page)).toBeLessThanOrEqual(1);

		await page.setViewportSize({ width: 390, height: 900 });
		await page.locator(".grid-estimate").getByRole("button", { name: "Estimated" }).click();
		await expect(page.locator(".g-cell.projected").first()).toBeVisible();
		await showSection(page, "Rep max grid");
		await page.screenshot({ path: "/tmp/repmax-390-estimated.png" });
		expect(await pageOverflow(page)).toBeLessThanOrEqual(1);

		await page.locator(".grid-estimate").getByRole("button", { name: "Logged" }).click();
		await page.locator(".g-name").first().click();
		await expect(page.locator(".detail .repmax-cell").first()).toBeVisible();
		await showSection(page, "Rep maxes");
		await page.screenshot({ path: "/tmp/drill-ladder-390.png" });
		expect(await pageOverflow(page)).toBeLessThanOrEqual(1);
	});

	test("settings sheet: the default rest drives the countdown, and saving it needs no reload", async ({ page, request }) => {
		const saved = workoutSettingsRows();
		const date = localDate(11);
		await wipeDay(date);
		try {
			await page.setViewportSize({ width: 390, height: 900 });
			await openDay(page, date);

			// The gear sits beside the date rather than in the row next to ＋ Exercise: measured
			// at 390, that row wants 386px of buttons against the 374px it is given, so a fifth
			// one wrapped it. This shot covers both halves - gear present, row still one line.
			await page.screenshot({ path: "/tmp/day-actionrow-390.png" });
			await expect(page.locator(".day-head .gear")).toBeVisible();
			const actions = page.locator(".actions");
			await expect(actions.locator(".act")).toHaveCount(4);
			const bottoms = await actions.locator(".act").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
			expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(6); // one line, no wrap
			const gear = await page.locator(".day-head .gear").boundingBox();
			expect(gear.x + gear.width).toBeLessThan(390); // nothing clipped by the header's edge

			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SETTINGS_SUBJECT);
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			const first = page.locator(".ex").first();
			const seeded = await first.locator(".set-row").count();
			const original = workoutSetting("workout_rest_seconds") ?? SETTING_DEFAULTS.workout_rest_seconds;
			await expect(first.locator(".rest-set")).toHaveAttribute("title", `Rest ${original}s`);

			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsSheet(page)).toBeVisible();
			await expect(settingsSheet(page).locator("input.num")).toHaveValue(String(original));
			await settingsSheet(page).locator("input.num").fill("45");
			await expect(settingsSheet(page).locator(".read")).toHaveText("45s");
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page)).toHaveCount(0);
			await expect(page.locator(".flash")).toContainText("Settings saved.");

			// Server round-trip proved twice: the file, and the open day view repainting its
			// own ⏱ chip from it without a reload.
			await expect.poll(() => workoutSetting("workout_rest_seconds")).toBe("45");
			await expect(first.locator(".rest-set")).toHaveAttribute("title", "Rest 45s");
			// Legibly too: a 45s rest used to render on this chip as "0.8m".
			await expect(first.locator(".rest-set")).toHaveText("⏱ 45s");
			expect((await (await request.get(api("settings"), { headers: { Authorization: `Bearer ${await mintToken()}` } })).json()).restSeconds).toBe(45);

			// Reopen the day the way a user does, and log: the break has to take the new
			// length. The digits are already ticking, so this pins "armed at 45" - and rules
			// out the 3:00 it used to arm at - rather than "still exactly 45".
			await page.locator(".day-head .arrow").nth(1).click();
			await page.waitForTimeout(250);
			await page.locator(".day-head .arrow").nth(0).click();
			await expect(page.locator(".back-to-today")).toBeVisible();
			await first.locator(".entry .num").first().fill("32.5");
			await first.locator(".entry .num").nth(1).fill("8");
			await first.locator(".log").click();
			await expect(first.locator(".set-row")).toHaveCount(seeded + 1);
			// A logged set arms the break only while "mark sets complete" is on, which is the
			// default a user with no row gets. Either way it is the set, not the ⏱ button, that
			// starts this clock — hence reading the row with that default applied, not the row.
			if ((workoutSetting("workout_mark_complete") ?? SETTING_DEFAULTS.workout_mark_complete) !== "1")
				await first.locator(".set-row").nth(seeded).locator(".tool.tick").click();
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
			await expect(page.locator(".rest-slot .rest-time")).toHaveText(/^0:4\d/);
			await expect(first.locator(".rest-set")).toHaveAttribute("title", "Rest 45s");
			await page.screenshot({ path: "/tmp/settings-390-after.png" });
		} finally {
			restoreWorkoutSettings(saved);
			await wipeDay(date);
		}
	});

	// What a brand-new user gets, asserted rather than assumed. The server this was deployed to
	// had never held a single workout_* row, so "no rows" is not the odd case - it is the case.
	test("with no workout settings rows at all, the defaults are what a first session needs", async ({ page, request }) => {
		const saved = workoutSettingsRows();
		const date = localDate(14);
		await wipeDay(date);
		try {
			clearWorkoutSettings();
			const headers = { Authorization: `Bearer ${await mintToken()}` };
			const body = await (await request.get(api("settings"), { headers })).json();
			expect(body).toMatchObject({
				restSeconds: 180,
				restSound: true,
				restVibrate: true,
				restAutoStart: true,
				restNotify: false,
				markComplete: true,
				weightIncrement: 1,
				trackPrs: true,
			});

			// And the sheet reads the same defaults rather than blanks or a stale guess: this is
			// the first time anyone has looked at the user's settings, so it is what they see.
			await openDay(page, date);
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsSheet(page)).toBeVisible();
			await expect(settingsSheet(page).locator("input.num")).toHaveValue("180");
			await expect(settingsToggle(page, "Mark sets complete")).toHaveAttribute("aria-checked", "true");
			await expect(settingsToggle(page, "Sound when the break ends")).toHaveAttribute("aria-checked", "true");
			await expect(settingsToggle(page, "Notify when the break")).toHaveAttribute("aria-checked", "false");
			await page.screenshot({ path: "/tmp/settings-defaults.png" });

			// The default is the behaviour, not just the label: a set logged with nothing ever
			// configured arrives ticked, and the tick is what arms the break.
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SETTINGS_SUBJECT);
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			const first = page.locator(".ex").first();
			const seeded = await first.locator(".set-row").count();
			await first.locator(".entry .num").first().fill("25");
			await first.locator(".entry .num").nth(1).fill("12");
			await first.locator(".log").click();
			await expect(first.locator(".set-row")).toHaveCount(seeded + 1);
			await expect(first.locator(".set-row").nth(seeded)).toHaveClass(/\bdone\b/);
			await expect(first.locator(".set-row").nth(seeded).locator(".tool.tick")).toHaveAccessibleName(/Mark set \d+ not done$/);
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
		} finally {
			restoreWorkoutSettings(saved);
			await wipeDay(date);
		}
	});

	test("settings sheet: 'Mark sets complete as I log them' off leaves a logged set unticked", async ({ page }) => {
		const saved = workoutSettingsRows();
		const date = localDate(12);
		await wipeDay(date);
		try {
			setWorkoutSetting("workout_mark_complete", 0);
			await openDay(page, date);
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SETTINGS_SUBJECT);
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			const first = page.locator(".ex").first();

			// What the sheet shows has to be the row the server wrote, or the switch is
			// decoration and the next test's result means nothing.
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsToggle(page, "Mark sets complete")).toHaveAttribute("aria-checked", "false");
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });

			const seeded = await first.locator(".set-row").count();
			await first.locator(".entry .num").first().fill("30");
			await first.locator(".entry .num").nth(1).fill("10");
			await first.locator(".log").click();
			await expect(first.locator(".set-row")).toHaveCount(seeded + 1);
			const logged = first.locator(".set-row").nth(seeded);
			await expect(logged.locator("input").first()).toHaveValue("30");
			await expect(logged).not.toHaveClass(/\bdone\b/);
			// The tick's own label is the state ("Mark set 5 done" = unticked), which beats a
			// class match that could also hit the component's scope hash.
			await expect(logged.locator(".tool.tick")).toHaveAccessibleName(/Mark set \d+ done$/);

			// Turning it back on through the sheet, and logging again straight away: the day
			// view has to pick the new value up without a reload, or the sheet is a lie.
			await page.getByRole("button", { name: "Workout settings" }).click();
			await settingsToggle(page, "Mark sets complete").click();
			await expect(settingsToggle(page, "Mark sets complete")).toHaveAttribute("aria-checked", "true");
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page)).toHaveCount(0);

			await first.locator(".entry .num").first().fill("30");
			await first.locator(".entry .num").nth(1).fill("10");
			await first.locator(".log").click();
			await expect(first.locator(".set-row")).toHaveCount(seeded + 2);
			await expect(first.locator(".set-row").nth(seeded + 1)).toHaveClass(/\bdone\b/);
		} finally {
			restoreWorkoutSettings(saved);
			await wipeDay(date);
		}
	});

	test("settings sheet: 'Start the break when I tick a set' off leaves a tick unarmed", async ({ page }) => {
		const saved = workoutSettingsRows();
		const date = localDate(13);
		await wipeDay(date);
		try {
			setWorkoutSetting("workout_rest_auto_start", 0);
			await openDay(page, date);
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SETTINGS_SUBJECT);
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			const first = page.locator(".ex").first();
			await expect(first.locator(".set-row").first()).toBeVisible();

			// Ticking is the action that used to always arm the break, so with the switch off
			// it has to leave the clock alone... and the ⏱ button still has to start it.
			await first.locator(".set-row").first().locator(".tool.tick").click();
			await expect(first.locator(".set-row").first()).toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toHaveCount(0);

			await first.locator(".rest-set").click();
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
			await page.locator(".rest-slot .mini").last().click();
			await expect(page.locator(".rest-slot .rest")).toHaveCount(0);

			// ...and turning it back on in the sheet arms the very next tick, no reload.
			// 17 is also the value that used to die in the browser: as a multiple of no step the
			// native number box blocked the submit, so Save just sat there without asking anything.
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsToggle(page, "Start the break")).toHaveAttribute("aria-checked", "false");
			await settingsToggle(page, "Start the break").click();
			await settingsSheet(page).locator("input.num").fill("17");
			await expect(settingsSheet(page).locator(".read")).toHaveText("17s");
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page)).toHaveCount(0);
			await expect.poll(() => workoutSetting("workout_rest_auto_start")).toBe("1");
			await expect.poll(() => workoutSetting("workout_rest_seconds")).toBe("17");
			await expect(first.locator(".rest-set")).toHaveText("⏱ 17s");

			await first.locator(".set-row").nth(1).locator(".tool.tick").click();
			await expect(page.locator(".rest-slot .rest-time")).toHaveText(/^0:1\d/);
			await page.locator(".rest-slot .mini").last().click();
		} finally {
			restoreWorkoutSettings(saved);
			await wipeDay(date);
		}
	});

	// Nobody hears an oscillator and headless Firefox has no notification tray, so the two
	// host objects this feature touches are replaced with recorders before any app script
	// runs, and the shapes handed to them — timings, ramps, tag, body — are what gets
	// asserted. Whether a human can hear it from the next room stays a human call.
	test("break end: one AudioContext plays three pulses, and the notification follows its switch", async ({ page, request }) => {
		const saved = workoutSettingsRows();
		const date = localDate(15);
		await wipeDay(date);
		const errors = [];
		page.on("pageerror", (e) => errors.push(String(e)));
		try {
			await page.addInitScript(() => {
				const rec = (window.__alert = { ctx: 0, oscs: [], ramps: [], notifs: [], asks: [] });
				class Param {
					constructor() {
						this.value = 0;
					}
					setValueAtTime(v, t) { rec.ramps.push({ op: "set", v, t }); }
					linearRampToValueAtTime(v, t) { rec.ramps.push({ op: "ramp", v, t }); }
				}
				class FakeAudioContext {
					constructor() {
						// The counter is the point: building a context per beep was half the bug.
						rec.ctx++;
						this.state = "running";
						this.currentTime = 0;
						this.destination = { kind: "out" };
					}
					resume() { this.state = "running"; return Promise.resolve(); }
					createGain() { return { gain: new Param(), connect: (to) => to }; }
					createOscillator() {
						const osc = {
							type: "",
							frequency: { value: 0 },
							connect: (to) => to,
							start(t) { rec.oscs.push({ t, stop: null, hz: osc.frequency.value }); },
							stop(t) { rec.oscs[rec.oscs.length - 1].stop = t; },
					};
					return osc;
				}
				}
				window.AudioContext = FakeAudioContext;
				// A recorder rather than a browser: it is what makes tag/body/silent assertable, and
				// it lets each case decide what the permission answer was.
				window.__perm = "default";
				window.__ask = "granted";
				class FakeNotification {
					constructor(title, opts) { rec.notifs.push({ via: "ctor", title, ...opts }); }
					static get permission() { return window.__perm; }
					static requestPermission(cb) {
						rec.asks.push(window.__ask);
						// A real browser changes Notification.permission when the prompt is answered,
						// and this code reads permission before showing anything, so the fake has to.
						window.__perm = window.__ask;
						if (cb) cb(window.__ask);
						return Promise.resolve(window.__ask);
					}
				}
				window.Notification = FakeNotification;
				Object.defineProperty(navigator, "serviceWorker", {
					configurable: true,
					value: {
						controller: null,
						ready: Promise.resolve({ showNotification: () => {} }),
						addEventListener() {},
						register: async () => ({}),
						// A real visit has a registration, so this is the branch the shipped app takes;
						// the bare constructor stays the fallback.
						getRegistration: async () => ({
							showNotification: (title, opts) => rec.notifs.push({ via: "sw", title, ...opts }),
						}),
					},
				});
			});

			// 1s so the break actually lands inside the test's own patience.
			setWorkoutSetting("workout_rest_seconds", 1);
			setWorkoutSetting("workout_rest_sound", 1);
			setWorkoutSetting("workout_rest_vibrate", 1);
			// Forced off, so a run that died before its finally cannot hand this one a row that
			// turns the notification on by itself.
			setWorkoutSetting("workout_rest_notify", 0);

			const headers = { Authorization: `Bearer ${await mintToken()}` };
			expect((await (await request.get(api("settings"), { headers })).json()).restNotify).toBe(false);

			await page.setViewportSize({ width: 390, height: 900 });
			await openDay(page, date);
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill(SETTINGS_SUBJECT);
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			const first = page.locator(".ex").first();
			await expect(first.locator(".rest-set")).toHaveText("⏱ 1s");

			const alertLog = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__alert)));
			const spanOf = (oscs) => Math.max(...oscs.map((o) => o.stop)) - Math.min(...oscs.map((o) => o.t));
			// A break is over once its own three pulses have been scheduled. The beep is the event
			// the notification hangs off too, so waiting on it is what keeps this from racing the
			// countdown — or passing off the previous break's leftover 0:00 as the new one's.
			async function endBreak(beeps) {
				await first.locator(".rest-set").click();
				await expect.poll(async () => (await alertLog()).oscs.length, { timeout: 10000 }).toBe(beeps * 3);
				await expect(page.locator(".rest-slot .rest-time")).toHaveText(/^0:00/);
			}

			// --- off: it beeps, and shows nothing ------------------------------------------
			await endBreak(1);

			let log = await alertLog();
			expect(log.oscs.length, "three pulses per break").toBe(3);
			expect(log.ctx, "one context for the page, not one per beep").toBe(1);
			expect(log.oscs.map((o) => o.hz), "ascending, so it reads as an alert and not a drone").toEqual([660, 880, 1100]);
			for (const [i, o] of log.oscs.entries()) {
				expect(o.stop - o.t, `pulse ${i} is 0.3s of tone`).toBeCloseTo(0.3, 6);
				if (i) expect(o.t - log.oscs[i - 1].stop, `the gap after pulse ${i - 1}`).toBeCloseTo(0.15, 6);
			}
			expect(spanOf(log.oscs), "long enough to hear from the other room").toBeGreaterThanOrEqual(0.6);
			expect(spanOf(log.oscs), "0.9s of tone over a 1.2s span").toBeCloseTo(1.2, 6);
			expect(log.ramps.length, "a ramp on both edges of all three pulses, so none of them clicks").toBe(12);
			expect(Math.max(...log.ramps.map((r) => r.v)), "a beep, not a siren").toBeLessThanOrEqual(0.2);
			expect(log.notifs.length, "the notify switch is off, so nothing is shown").toBe(0);

			// --- turning it on in the sheet is also the permission ask -------------------
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsSheet(page)).toBeVisible();
			await expect(settingsSheet(page).locator(".toggle")).toHaveCount(5);
			await page.screenshot({ path: "/tmp/settings-notify-390.png" });
			await settingsToggle(page, "Notify when the break").click();
			await expect(settingsToggle(page, "Notify when the break")).toHaveAttribute("aria-checked", "true");
			log = await alertLog();
			expect(log.asks.length, "the ask happens inside that click, which is the only gesture it gets").toBe(1);
			expect(log.notifs.length, "asking for permission shows no notification").toBe(0);
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page)).toHaveCount(0);
			await expect.poll(() => workoutSetting("workout_rest_notify")).toBe("1");
			expect((await (await request.get(api("settings"), { headers })).json()).restNotify).toBe(true);

			// --- on: the same context keeps sounding the pulses, and the notification names the
			// lift the break was for. Twice, because a tag only proves itself against a second one.
			await endBreak(2);
			await endBreak(3);
			await expect.poll(async () => (await alertLog()).notifs.length).toBe(2);
			log = await alertLog();
			expect(log.ctx, "the later breaks reuse the first break's context").toBe(1);
			expect(log.oscs.length, "three pulses per break").toBe(9);
			expect(log.notifs[0].via, "a live app has a registration, and Android wants that path").toBe("sw");
			expect(log.notifs[0].title, "says what happened").toMatch(/break over/i);
			expect(log.notifs[0].body, "names what the user was resting from, so it says what to do next").toContain(SETTINGS_SUBJECT);
			expect(log.notifs[0].body).toMatch(/next set/i);
			expect(log.notifs[0].tag, "a non-empty tag, so a new break replaces the last one").toEqual(expect.any(String));
			expect(log.notifs[0].tag.length).toBeGreaterThan(0);
			expect(log.notifs[1].tag, "every break shares one tag: replacement, not a stack").toBe(log.notifs[0].tag);
			expect(log.notifs[0].silent, "the beep runs on its own switch, so this is not silenced").not.toBe(true);

			// --- off again, with permission already granted: the proof that it is the switch,
			// not the permission, holding the notification back
			await page.getByRole("button", { name: "Workout settings" }).click();
			await settingsToggle(page, "Notify when the break").click();
			await expect(settingsToggle(page, "Notify when the break")).toHaveAttribute("aria-checked", "false");
			expect((await alertLog()).asks.length, "switching it off asks for nothing").toBe(1);
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page)).toHaveCount(0);
			await expect.poll(() => workoutSetting("workout_rest_notify")).toBe("0");

			await endBreak(4);
			log = await alertLog();
			expect(log.notifs.length, "granted permission, switch off, so still nothing shown").toBe(2);

			// --- refused permission: the switch refuses out loud instead of lying
			await page.evaluate(() => { window.__perm = "denied"; window.__ask = "denied"; });
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsToggle(page, "Notify when the break")).toHaveAttribute("aria-checked", "false");
			await settingsToggle(page, "Notify when the break").click();
			await expect(settingsSheet(page).locator(".perm-note")).toHaveText(/blocking/i);
			await expect(settingsToggle(page, "Notify when the break")).toHaveAttribute("aria-checked", "false");
			await page.screenshot({ path: "/tmp/settings-notify-denied-390.png" });
			log = await alertLog();
			expect(log.asks.length, "asked inside the clicks that wanted permission, and in no other place").toBe(2);
			expect(log.notifs.length, "a refused permission shows nothing").toBe(2);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await expect(settingsSheet(page)).toHaveCount(0);

			// --- the row itself round-trips through the API in both directions
			for (const want of [true, false]) {
				const patched = await request.patch(api("settings"), { data: { restNotify: want }, headers });
				expect(patched.ok()).toBe(true);
				expect((await patched.json()).restNotify, "PATCH answers with the stored rows").toBe(want);
				await expect.poll(() => workoutSetting("workout_rest_notify")).toBe(want ? "1" : "0");
				expect((await (await request.get(api("settings"), { headers })).json()).restNotify, "GET reads back what was written").toBe(want);
			}

			expect(errors, "nothing threw, least of all the denied permission").toEqual([]);
		} finally {
			restoreWorkoutSettings(saved);
			await wipeDay(date);
		}
	});

	test("PATCH /api/workout/settings answers nonsense with a sentence and changes nothing", async ({ page, request }) => {
		const saved = workoutSettingsRows();
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		// The raw rows, so the refused-write assertions still mean "no row was created", and the
		// value the API answers with, which is the row or the default when there is none.
		const rawSeconds = workoutSetting("workout_rest_seconds");
		const rawSound = workoutSetting("workout_rest_sound");
		const originalSeconds = rawSeconds ?? SETTING_DEFAULTS.workout_rest_seconds;
		const originalSound = rawSound ?? SETTING_DEFAULTS.workout_rest_sound;
		try {
			for (const body of [
				{ data: { restSeconds: "soon" }, error: /Rest seconds have to be/ },
				{ data: { restSeconds: 99999 }, error: /Rest seconds have to be/ },
				{ data: { restSeconds: 45.5 }, error: /Rest seconds have to be/ },
				{ data: { restSeconds: -5 }, error: /Rest seconds have to be/ },
				{ data: { restSound: "loud" }, error: /Rest sound has to be on or off/ },
				{ data: { restSound: 1 }, error: /Rest sound has to be on or off/ },
				{ data: { restNotify: "on" }, error: /Notification when the break ends has to be on or off/ },
				{ data: { restNotify: 0 }, error: /Notification when the break ends has to be on or off/ },
				{ data: { markComplete: null }, error: /Mark sets complete has to be on or off/ },
				{ data: { weightIncrement: 5 }, error: /There is no setting called weightIncrement/ },
				{ data: { restSeconds_typo: 45 }, error: /There is no setting called/ },
			]) {
				const res = await request.patch(api("settings"), { data: body.data, headers });
				expect(res.status()).toBe(400);
				// A plain sentence the sheet can show as-is, not a validation blob or a stack.
				expect(await res.json()).toHaveProperty("error", expect.stringMatching(body.error));
			}

			// A bad key in an otherwise good body must not half-apply: a settings page that
			// saves some of what you asked for is worse than one that saves none of it.
			const mixed = await request.patch(api("settings"), { data: { restSeconds: 45, restSound: "loud" }, headers });
			expect(mixed.status()).toBe(400);

			// The refused writes left the file alone, and the endpoint agrees with the file.
			expect(workoutSetting("workout_rest_seconds")).toBe(rawSeconds);
			expect(workoutSetting("workout_rest_sound")).toBe(rawSound);
			const body = await (await request.get(api("settings"), { headers })).json();
			expect(body.restSeconds).toBe(Number(originalSeconds));
			expect(body.restSound).toBe(originalSound === "1");

			// And the sheet still shows what the file holds, not what the rejected bodies said.
			await page.setViewportSize({ width: 390, height: 900 });
			await openWorkout(page);
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsSheet(page).locator("input.num")).toHaveValue(String(originalSeconds));
			await expect(settingsToggle(page, "Sound when the break ends")).toHaveAttribute("aria-checked", originalSound === "1" ? "true" : "false");

			// A refused save has to be loud, not a Save button that appears to work: the server's
			// sentence goes in the sheet and in the day view's own warn flash, the sheet stays open
			// holding the value that failed, and the row behind it does not move.
			await settingsSheet(page).locator("input.num").fill("99999");
			await settingsSheet(page).getByRole("button", { name: "Save", exact: true }).click();
			await expect(settingsSheet(page).locator(".form-error")).toHaveText(/Rest seconds have to be/);
			await expect(page.locator(".flash.warn")).toContainText("Rest seconds have to be");
			await expect(settingsSheet(page)).toBeVisible();
			await expect(settingsSheet(page).locator("input.num")).toHaveValue("99999");
			expect(workoutSetting("workout_rest_seconds")).toBe(rawSeconds);

			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await expect(settingsSheet(page)).toHaveCount(0);
			// Reopening seeds from the day view's copy again, so the refused number does not
			// sit in the box waiting to be saved by the next innocent tap of Save.
			await page.getByRole("button", { name: "Workout settings" }).click();
			await expect(settingsSheet(page).locator("input.num")).toHaveValue(originalSeconds);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await expect(settingsSheet(page)).toHaveCount(0);
		} finally {
			restoreWorkoutSettings(saved);
		}
	});

	test("workout settings sheet at 390, 900 and 1440, with its Save clear of the bottom bar", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 900 });
		await openWorkout(page);
		await page.getByRole("button", { name: "Workout settings" }).click();
		await expect(settingsSheet(page)).toBeVisible();
		const padding = () => settingsSheet(page).evaluate((el) => getComputedStyle(el).paddingBottom);
		const save = settingsSheet(page).locator(".submit-btn");

		expect(await padding()).toBe("78px");
		await page.screenshot({ path: "/tmp/settings-390.png" });

		// The fixed bottom bar paints over the last 64px of the screen, so the sheet has to
		// reserve that band itself or Save is unreachable by thumb.
		await save.scrollIntoViewIfNeeded();
		await expect(async () => {
			const r = await save.boundingBox();
			expect(r.y + r.height).toBeLessThan(900 - 64);
		}).toPass();

		for (const width of [900, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await expect.poll(padding).toBe("18px");
			const r = await settingsSheet(page).boundingBox();
			expect(Math.round(r.width)).toBe(480);
			expect(Math.abs(r.x - (width - 480) / 2)).toBeLessThan(2);
			await settingsSheet(page).evaluate((el) => (el.scrollTop = 0));
			await page.screenshot({ path: `/tmp/settings-${width}.png` });
		}

		// Nothing was saved, so no settings to restore - but a sheet left open here hands the
		// next test a scrim over its clicks.
		await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
		await expect(settingsSheet(page)).toHaveCount(0);
	});
});

// --- multi-device sync -------------------------------------------------------

// The Android app lives in another repo, so "the phone" here is what the phone is from
// the server's point of view: one more authenticated socket for the same user, sending the
// same bare `workouts:update` the app sends, with no clientId and no browser attached.
async function phoneSocket() {
	const { default: WebSocket } = await import("ws");
	const jwt = await mintToken();
	const ws = new WebSocket(`${BASE_URL.replace(/^http/, "ws")}/ws?token=${jwt}`);
	await new Promise((resolve, reject) => {
		ws.on("open", resolve);
		ws.on("error", reject);
	});
	return ws;
}

// A second device for the same user: its own context (its own websocket), signed in the
// same way as every other test here, landed on `date` and proved to be standing there.
async function openSignedInTab(browser, request, date) {
	const context = await browser.newContext();
	const page = await context.newPage();
	await signIn(page, request);
	await openDay(page, date);
	return { context, page };
}

// Only the day's own data: any GET here can rebuild the rows under someone typing in them.
const DAY_GET = /\/api\/workout\/(day\?|stats\?type=)/;

const dayGets = (page) => {
	let count = 0;
	page.on("request", (r) => {
		if (DAY_GET.test(r.url())) count++;
	});
	return () => count;
};

// Any logged set of this exercise has to be gone before the exercise itself can be, so
// dropExercise does the sets, the day, and the row, whichever order the run left them in.
async function dropSyncExercise(request, exerciseId, date) {
	await dropExercise(exerciseId);
	await wipeDay(date);
}

test.describe("Workout sync across devices", () => {
	test("a set logged in one tab shows up in the other, and so does its deletion", async ({ browser, request }) => {
		const scratch = localDate(1);
		await wipeDay(scratch);
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const tabs = [];
		let exerciseId = null;
		let bLoads = 0;
		try {
			exerciseId = await mintExercise(request, SCRATCH_SYNC);
			await request.post(api("day/exercises"), { headers, data: { date: scratch, exerciseId } });

			const a = await openSignedInTab(browser, request, scratch);
			const b = await openSignedInTab(browser, request, scratch);
			tabs.push(a, b);
			// Attached after both tabs loaded: anything counted here is a full document
			// reload, which is exactly what live sync is supposed to avoid.
			b.page.on("load", () => bLoads++);

			await expect(a.page.locator(".set-row")).toHaveCount(0);
			await expect(b.page.locator(".set-row")).toHaveCount(0);

			const entry = a.page.locator(".ex").first().locator(".entry");
			await entry.locator(".num").first().fill("21.5");
			await entry.locator(".num").nth(1).fill("8");
			await a.page.locator(".ex").first().locator(".log").click();

			await expect(a.page.locator(".set-row")).toHaveCount(1);
			// B never touched: it heard about this over the socket and repainted.
			await expect(b.page.locator(".set-row")).toHaveCount(1);
			await expect(b.page.locator(".set-row").first().locator("input").first()).toHaveValue("21.5");
			await expect(b.page.locator(".set-row").first().locator("input").nth(1)).toHaveValue("8");

			await a.page.screenshot({ path: "/tmp/sync-day-a.png" });
			await b.page.screenshot({ path: "/tmp/sync-day-b.png" });

			await a.page.locator(".set-row").first().getByLabel("Delete set").click();
			await expect(a.page.locator(".set-row")).toHaveCount(0);
			await expect(b.page.locator(".set-row")).toHaveCount(0);

			expect(bLoads).toBe(0);
		} finally {
			for (const tab of tabs) await tab.context.close();
			if (exerciseId) await dropSyncExercise(request, exerciseId, scratch);
		}
	});

	test("a phone-shaped client repaints both open tabs, and a burst repaints once", async ({ browser, request }) => {
		const scratch = localDate(1);
		await wipeDay(scratch);
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const tabs = [];
		let exerciseId = null;
		let phone = null;
		try {
			exerciseId = await mintExercise(request, SCRATCH_SYNC);
			await request.post(api("day/exercises"), { headers, data: { date: scratch, exerciseId } });

			const a = await openSignedInTab(browser, request, scratch);
			const b = await openSignedInTab(browser, request, scratch);
			tabs.push(a, b);

			phone = await phoneSocket();
			await request.post(api("sets"), { headers, data: { exerciseId, date: scratch, weight: 40, reps: 5 } });
			phone.send(JSON.stringify({ type: "workouts:update" }));

			await expect(a.page.locator(".set-row")).toHaveCount(1);
			await expect(b.page.locator(".set-row")).toHaveCount(1);
			await expect(b.page.locator(".set-row").first().locator("input").first()).toHaveValue("40");

			// Four more sets, four messages, back to back: the tabs are allowed to coalesce
			// that into one repaint, and a per-message repaint would show up here as 4 GETs.
			const counted = dayGets(b.page);
			for (const [weight, reps] of [[41, 5], [42, 5], [43, 5], [44, 5]]) {
				await request.post(api("sets"), { headers, data: { exerciseId, date: scratch, weight, reps } });
			}
			for (let i = 0; i < 4; i++) phone.send(JSON.stringify({ type: "workouts:update" }));

			await expect(b.page.locator(".set-row")).toHaveCount(5);
			await expect(a.page.locator(".set-row")).toHaveCount(5);
			// Let the debounce window close before judging how many repaints it took.
			await b.page.waitForTimeout(900);
			expect(counted()).toBe(1);
		} finally {
			if (phone) phone.close();
			for (const tab of tabs) await tab.context.close();
			if (exerciseId) await dropSyncExercise(request, exerciseId, scratch);
		}
	});

	test("logging a set in this tab does not refetch this tab's day", async ({ browser, request }) => {
		const scratch = localDate(1);
		await wipeDay(scratch);
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const tabs = [];
		let exerciseId = null;
		try {
			exerciseId = await mintExercise(request, SCRATCH_SYNC);
			await request.post(api("day/exercises"), { headers, data: { date: scratch, exerciseId } });

			const a = await openSignedInTab(browser, request, scratch);
			// A second socket, so the server's echo to the sender really is on the wire and
			// "ignoring it" is a decision being tested rather than a missing connection.
			const b = await openSignedInTab(browser, request, scratch);
			tabs.push(a, b);

			const counted = dayGets(a.page);
			const entry = a.page.locator(".ex").first().locator(".entry");
			for (const [weight, reps] of [[21, 8], [22, 6]]) {
				await entry.locator(".num").first().fill(String(weight));
				await entry.locator(".num").nth(1).fill(String(reps));
				await a.page.locator(".ex").first().locator(".log").click();
			}

			await expect(a.page.locator(".set-row")).toHaveCount(2);
			await expect(b.page.locator(".set-row")).toHaveCount(2);
			// The logging tab already has the rows: this tab refetching its own day is how
			// a self-echo steals focus, so the right answer here is not "few", it is none.
			expect(counted()).toBe(0);
		} finally {
			for (const tab of tabs) await tab.context.close();
			if (exerciseId) await dropSyncExercise(request, exerciseId, scratch);
		}
	});

	test("a remote log does not steal the field the user is typing in", async ({ browser, request }) => {
		const scratch = localDate(1);
		await wipeDay(scratch);
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const tabs = [];
		let exerciseId = null;
		try {
			exerciseId = await mintExercise(request, SCRATCH_SYNC);
			await request.post(api("day/exercises"), { headers, data: { date: scratch, exerciseId } });
			await request.post(api("sets"), { headers, data: { exerciseId, date: scratch, weight: 20, reps: 10 } });

			const a = await openSignedInTab(browser, request, scratch);
			const b = await openSignedInTab(browser, request, scratch);
			tabs.push(a, b);

			const box = b.page.locator(".set-row").first().locator("input").first();
			await box.click({ clickCount: 3 });
			await box.pressSequentially("33", { delay: 40 });
			await expect(box).toHaveValue("33");

			const entry = a.page.locator(".ex").first().locator(".entry");
			await entry.locator(".num").first().fill("40");
			await entry.locator(".num").nth(1).fill("5");
			await a.page.locator(".ex").first().locator(".log").click();
			await expect(a.page.locator(".set-row")).toHaveCount(2);

			// Read from the API, not the screen: this proves the remote set is on the server
			// and the message has been sitting in B's debounce window, while B still refuses
			// to rebuild the rows under the cursor.
			await expect.poll(async () => (await (await request.get(api(`day?date=${scratch}`), { headers })).json()).exercises[0].sets.length).toBe(2);
			await b.page.waitForTimeout(900);
			await expect(box).toHaveValue("33");
			expect(await b.page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Set 1 weight");
			await expect(b.page.locator(".set-row")).toHaveCount(1);

			// Leaving the field is the signal that a refresh is safe. The commit the blur
			// itself triggers (33 kg) is what the row keeps showing, and the remote row lands
			// next to it.
			await box.blur();
			await expect(b.page.locator(".set-row")).toHaveCount(2);
			await expect(b.page.locator(".set-row").nth(1).locator("input").first()).toHaveValue("40");
		} finally {
			for (const tab of tabs) await tab.context.close();
			if (exerciseId) await dropSyncExercise(request, exerciseId, scratch);
		}
	});

	// The library's scope is client state, so a remote write is the one thing that can
	// quietly throw it back to Trained under someone reading 115 rows.
	test("a remote change keeps the library on the scope you were reading", async ({ page, request }) => {
		const urls = [];
		let phone = null;
		let id = null;
		try {
			// The sync describe has no signIn hook of its own: the other tests here get it
			// from openSignedInTab, and this one drives its own single tab.
			await signIn(page, request);
			await page.setViewportSize({ width: 390, height: 844 });
			id = await mintExercise(request, SCRATCH_UNTRAINED);
			await openLibrary(page, "all");
			const row = libRow(page, SCRATCH_UNTRAINED).first();
			await expect(row).toBeVisible();

			// Attached after the switch: everything counted here is the refresh the remote
			// message caused, which is the only way "it kept the scope" can be proved rather
			// than asserted about a screen that never moved.
			page.on("request", (r) => {
				if (r.url().includes("/api/workout/exercises")) urls.push(r.url());
			});
			phone = await phoneSocket();
			phone.send(JSON.stringify({ type: "workouts:update" }));

			await expect.poll(() => urls.length).toBeGreaterThan(0);
			await expect(page.locator(".lib-scope .seg-btn.active")).toHaveText("All");
			await expect(libRow(page, SCRATCH_UNTRAINED).first()).toBeVisible();
			// Every request the refresh made has to have asked for the scope on screen; one
			// bare `exercises?orderBy=recent` in here is the list snapping back to Trained.
			expect(urls.every((u) => u.includes("includeAll=1"))).toBe(true);
		} finally {
			if (phone) phone.close();
			if (id) await dropExercise(id);
		}
	});

	// A new exercise is the write with nothing on screen to repaint, so it is the case where
	// forgetting the broadcast would go unnoticed until the app restarted.
	test("an exercise created in one tab is on the other tab's day, and in its picker", async ({ browser, request }) => {
		const date = localDate(2);
		await wipeDay(date);
		const tabs = [];
		let id = null;
		try {
			const a = await openSignedInTab(browser, request, date);
			const b = await openSignedInTab(browser, request, date);
			tabs.push(a, b);
			await expect(a.page.locator(".ex")).toHaveCount(0);
			await expect(b.page.locator(".ex")).toHaveCount(0);

			await a.page.getByRole("button", { name: "＋ Exercise" }).click();
			await a.page.locator(".sheet .search").fill(SCRATCH_CREATE_SYNC);
			await expect(a.page.locator(".sheet .row.create")).toBeVisible();
			await a.page.locator(".sheet .row.create").click();
			await expect(a.page.locator(".ex-name", { hasText: SCRATCH_CREATE_SYNC })).toBeVisible();

			// B never touched anything: both the new row and the day holding it arrived over
			// the socket, which is the whole point of the rule this write could have skipped.
			await expect(b.page.locator(".ex-name", { hasText: SCRATCH_CREATE_SYNC })).toBeVisible();

			const headers = { Authorization: `Bearer ${await mintToken()}` };
			const rows = await (await request.get(api("exercises?includeAll=1"), { headers })).json();
			id = rows.find((r) => r.name === SCRATCH_CREATE_SYNC)?.id ?? null;
			expect(id).toBeTruthy();

			// One day over, where B's day does not already hold it: the picker B opens now was
			// loaded before this row existed, and lists it anyway - as a row, not an offer.
			await b.page.locator(".day-head .arrow").nth(1).click();
			await expect(b.page.locator(".day-head .date")).toContainText(dayjs(localDate(3)).format("D MMM YYYY"));
			await b.page.getByRole("button", { name: "＋ Exercise" }).click();
			await b.page.locator(".sheet .search").fill(SCRATCH_CREATE_SYNC);
			await expect(pickerExerciseRow(b.page, SCRATCH_CREATE_SYNC).first()).toBeVisible();
			await expect(b.page.locator(".sheet .row.create")).toHaveCount(0);
		} finally {
			for (const tab of tabs) await tab.context.close();
			await wipeDay(date);
			await wipeDay(localDate(3));
			if (id) await dropExercise(id);
		}
	});
});
