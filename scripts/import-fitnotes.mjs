#!/usr/bin/env node
// FitNotes backup -> PomoTasker DB. A FitNotes backup is itself a SQLite file, so this
// is a table-to-table copy plus the id-space translation FitNotes' own ids require.
// Kept out of the app: it is one-off and needs two DB connections open at once.
//
// ES2022 only (no structuredClone/.toSorted/Object.groupBy) - this has to run on the
// node 18 host, where the app is not built from source.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import Database from "better-sqlite3";

import {
	DEFAULT_GROUP_NAME,
	WORKOUT_INDEXES,
	WORKOUT_SOURCE_INDEXES,
	WORKOUT_TABLES,
	argbToHex,
	exerciseKindFromFitNotesTypeId,
} from "../src/lib/server/workout-ddl.js";

const DEFAULT_TARGET = "data/pomotasker.db";
const DEFAULT_USER = "p720";
const EXPECTED_USER_VERSION = 22;

// Measured on the target DB for the target user after import, against
// data/fitnotes/FitNotes_Backup.fitnotes. Only asserted when --to is the default DB.
const CHECKSUMS = [
	{ key: "sets", label: "sets", expected: 1589 },
	{ key: "days", label: "days (dates with sets)", expected: 215 },
	{ key: "exercised", label: "exercised (exercises with sets)", expected: 29 },
	{ key: "defined", label: "defined (exercises)", expected: 114 },
	{ key: "categories", label: "categories", expected: 9 },
	{ key: "targets", label: "targets", expected: 6 },
	{ key: "routines", label: "routines", expected: 2 },
	{ key: "templates", label: "templates", expected: 9 },
	{ key: "templateGroups", label: "template groups", expected: 9 },
	{ key: "sessions", label: "sessions (dates with sets)", expected: 215 },
];

const WORKOUT_TABLE_NAMES = [
	"exercise_categories",
	"exercises",
	"routines",
	"session_templates",
	"template_groups",
	"template_exercises",
	"workout_sessions",
	"session_groups",
	"session_exercises",
	"workout_sets",
	"exercise_targets",
];

const SKIPPED_SOURCE_TABLES = [
	"sqlite_sequence",
	"android_metadata",
	"BodyWeight",
	"Measurement",
	"MeasurementRecord",
	"MeasurementUnit",
	"Plate",
	"Barbell",
	"Comment",
	"WorkoutComment",
	"WorkoutTime",
	"WorkoutGroupExerciseSet",
	"RoutineSectionExerciseSet",
	"ExerciseGraphFavourite",
	"RepMaxGridFavourite",
];

// FitNotes GoalType 9 = ESTIMATED_1RM, and metric_weight holds the target e1RM in kg.
// Every other goal type has no column to land in here, so it is reported and skipped.
const GOAL_TYPE_E1RM = 9;

const SETTINGS_MAP = [
	["workout_rest_seconds", "rest_timer_seconds"],
	["workout_rest_auto_start", "rest_timer_auto_start"],
	["workout_rest_vibrate", "rest_timer_vibrate"],
	["workout_rest_sound", "rest_timer_sound"],
	["workout_weight_increment", "weight_increment"],
	["workout_week_start", "first_day_of_week"],
	["workout_track_prs", "track_personal_records"],
	["workout_mark_complete", "mark_sets_complete"],
];

// first_day_of_week is a java.util.Calendar constant in the source app (SUNDAY=1,
// MONDAY=2), while the app and dayjs both count Monday=1 — copying it raw would
// silently start every weekly rollup on Sunday.
const SETTINGS_TRANSFORM = {
	workout_week_start: (value) => (Number(value) === 1 ? 7 : Number(value) - 1),
};

// A fallback group has no source_id, so its name is how a re-run finds it - which only
// holds while it matches the name the app gives the group it creates for you.
const FALLBACK_GROUP_NAME = DEFAULT_GROUP_NAME;

const WEEKDAY_WORDS = {
	sunday: 7,
	monday: 1,
	tuesday: 2,
	wednesday: 3,
	thursday: 4,
	friday: 5,
	saturday: 6,
	sun: 7,
	mon: 1,
	tue: 2,
	tues: 2,
	wed: 3,
	thu: 4,
	thur: 4,
	thurs: 4,
	fri: 5,
	sat: 6,
};

function usage(message, code) {
	if (message) console.error("error: " + message);
	console.error(
		[
			"usage: node scripts/import-fitnotes.mjs <path.fitnotes> [--to <db>] [--user <username>] [--dry-run] [--verify]",
			"       defaults: --to " + DEFAULT_TARGET + ", --user " + DEFAULT_USER + ", write mode (dry-run is NOT the default)",
		].join("\n"),
	);
	process.exit(code);
}

function parseArgs(argv) {
	const opts = { source: null, target: DEFAULT_TARGET, user: DEFAULT_USER, dryRun: false, verify: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--dry-run") opts.dryRun = true;
		else if (arg === "--verify") opts.verify = true;
		else if (arg === "--help" || arg === "-h") usage(null, 0);
		else if (arg === "--to" || arg === "--user") {
			const value = argv[i + 1];
			if (!value || value.startsWith("--")) usage(arg + " needs a value", 2);
			if (arg === "--to") opts.target = value;
			else opts.user = value;
			i += 1;
		} else if (arg.startsWith("--")) usage("unknown flag " + arg, 2);
		else if (opts.source) usage("unexpected argument " + arg, 2);
		else opts.source = arg;
	}
	if (!opts.source) usage("no .fitnotes file given", 2);
	return opts;
}

function pad(text, width) {
	return String(text).padEnd(width);
}

// The day a template is for is not stored in FitNotes at all - it exists only as the
// leading word of the section name. "Everyday"/"Abs"/"Hips" have no such word -> NULL.
function weekdayFromName(name) {
	const first = /^\s*([A-Za-z]+)/.exec(String(name ?? ""));
	if (!first) return null;
	const day = WEEKDAY_WORDS[first[1].toLowerCase()];
	return day === undefined ? null : day;
}

function localTimestamp() {
	// Same shape db.ts's now() writes, or the app reads back a timestamp it cannot parse.
	return new Date().toISOString().replace("T", " ").slice(0, 19);
}

// A FitNotes date is a calendar day with no time at all. History must not import as
// "logged today", so every timestamp on a logged row is the date at midnight, not now().
function dayAtMidnight(date) {
	return date + " 00:00:00";
}

function createWorkoutSchema(target) {
	target.exec(WORKOUT_TABLES);
	target.exec(WORKOUT_INDEXES);
	// Statement by statement so one bad one does not lose the rest: the session_exercises
	// source index in WORKOUT_SOURCE_INDEXES names a column that table does not have, and
	// migrateWorkouts() in db.ts throws on it for the same reason.
	const failures = [];
	for (const raw of WORKOUT_SOURCE_INDEXES.split(";")) {
		const sql = raw.trim();
		if (!sql) continue;
		try {
			target.exec(sql);
		} catch (error) {
			failures.push(sql.replace(/\s+/g, " ").slice(0, 60) + " -> " + error.message);
		}
	}
	return failures;
}

// Every insert goes through here. Two lookup layers, in this order:
//  1. source_id - the only thing that proves a row came from this backup file.
//  2. the natural key - for rows the user made by hand before the import, so the UNIQUE
//     constraints do not throw and we do not fork a second copy of their data.
// Nothing is ever UPDATEd: a row that exists keeps the values it has.
function ensureRow(target, table, stats, spec) {
	const lookups = [];
	if (spec.sourceId !== undefined && spec.sourceId !== null) lookups.push({ clause: "source_id = ?", values: [spec.sourceId] });
	if (spec.natural) {
		lookups.push({
			clause: Object.keys(spec.natural)
				.map((col) => col + " = ?")
				.join(" AND "),
			values: Object.values(spec.natural),
		});
	}
	for (const lookup of lookups) {
		const hit = target.prepare("SELECT id FROM " + table + " WHERE " + spec.where + " AND " + lookup.clause).get(...lookup.values);
		if (hit) {
			stats.bump(table, false);
			return { id: Number(hit.id), inserted: false };
		}
	}
	const columns = Object.keys(spec.insert);
	const result = target
		.prepare("INSERT INTO " + table + " (" + columns.join(", ") + ") VALUES (" + columns.map(() => "?").join(", ") + ") ON CONFLICT DO NOTHING")
		.run(...columns.map((col) => spec.insert[col]));
	if (result.changes > 0) {
		stats.bump(table, true);
		return { id: Number(result.lastInsertRowid), inserted: true };
	}
	// The conflict swallowed the row and neither lookup above matched it, so there is no
	// local id to map the FitNotes row to. Staying quiet here would lose a whole subtree.
	throw new Error("could not map " + table + " row (source_id " + spec.sourceId + ", natural " + JSON.stringify(spec.natural || null) + ")");
}

function countIn(target, sql, ...params) {
	return target.prepare(sql).get(...params).c;
}

function importRows(source, target, userId, stats, notes) {
	const counters = {
		cardioSkipped: 0,
		zeroSets: 0,
		orphanSets: 0,
		orphanSessions: 0,
		orphanSessionGroups: 0,
		orphanSessionExercises: 0,
		defaultTemplateGroups: 0,
		ungroupedTemplateExercises: 0,
		loggedGroupsWithoutExercises: 0,
		loggedSessionsWithoutSets: 0,
		settingsSeeded: 0,
		settingsKept: 0,
	};
	const skippedGoalTypes = new Map();
	const categoryOf = new Map();
	const exerciseOf = new Map();
	const routineOf = new Map();
	const templateOf = new Map();
	const sessionIdByDate = new Map();
	const sessionExerciseKey = (date, exerciseId) => date + "\u0000" + exerciseId;
	const sessionExerciseOf = new Map();

	for (const row of source.prepare("SELECT _id, name, colour, sort_order FROM Category ORDER BY _id").all()) {
		const res = ensureRow(target, "exercise_categories", stats, {
			where: "user_id = " + userId,
			sourceId: row._id,
			natural: { name: row.name },
			insert: { user_id: userId, name: row.name, color: argbToHex(row.colour), order_index: row.sort_order, source_id: row._id },
		});
		categoryOf.set(row._id, res.id);
	}

	const kinds = new Map();
	let exerciseOrder = 0;
	for (const row of source
		.prepare("SELECT _id, name, category_id, exercise_type_id, notes, weight_increment, default_rest_time, is_favourite FROM exercise ORDER BY _id")
		.all()) {
		const kind = exerciseKindFromFitNotesTypeId(row.exercise_type_id);
		kinds.set(kind, (kinds.get(kind) || 0) + 1);
		const res = ensureRow(target, "exercises", stats, {
			where: "user_id = " + userId,
			sourceId: row._id,
			natural: { name: row.name },
			insert: {
				user_id: userId,
				name: row.name,
				category_id: categoryOf.get(row.category_id) ?? null,
				kind,
				notes: row.notes ?? null,
				weight_increment: row.weight_increment ?? null,
				default_rest_seconds: row.default_rest_time ?? null,
				is_favourite: row.is_favourite ? 1 : 0,
				// FitNotes stores no ordering for exercises; _id order is its list order.
				order_index: exerciseOrder,
				source_id: row._id,
			},
		});
		exerciseOrder += 1;
		exerciseOf.set(row._id, res.id);
	}
	counters.exerciseKinds = Array.from(kinds.entries())
		.map(([kind, n]) => kind + " " + n)
		.join(", ");

	let routineOrder = 0;
	for (const row of source.prepare("SELECT _id, name FROM Routine ORDER BY _id").all()) {
		const res = ensureRow(target, "routines", stats, {
			where: "user_id = " + userId,
			sourceId: row._id,
			natural: { name: row.name },
			insert: { user_id: userId, name: row.name, order_index: routineOrder, source_id: row._id },
		});
		routineOrder += 1;
		routineOf.set(row._id, res.id);
	}
	for (const row of source.prepare("SELECT _id, routine_id, name, sort_order FROM RoutineSection ORDER BY _id").all()) {
		const res = ensureRow(target, "session_templates", stats, {
			where: "user_id = " + userId,
			sourceId: row._id,
			natural: { name: row.name },
			insert: {
				user_id: userId,
				routine_id: routineOf.get(row.routine_id) ?? null,
				name: row.name,
				weekday: weekdayFromName(row.name),
				order_index: row.sort_order,
				source_id: row._id,
			},
		});
		templateOf.set(row._id, res.id);
	}

	// An empty-date WorkoutGroup is a superset group inside a routine section; a dated one
	// is a workout the user actually logged. One table, and the date is the only thing
	// telling the two roles apart.
	const sectionGroups = new Map();
	const groupedInSectionExercise = new Set();
	for (const row of source.prepare("SELECT workout_group_id, exercise_id FROM WorkoutGroupExercise WHERE date = '' ORDER BY _id").all()) {
		groupedInSectionExercise.add(row.workout_group_id + ":" + row.exercise_id);
	}
	for (const row of source.prepare("SELECT _id, routine_section_id, name, colour FROM WorkoutGroup WHERE date = '' ORDER BY _id").all()) {
		const templateId = templateOf.get(row.routine_section_id);
		if (templateId === undefined) {
			notes.push("WARNING empty-date group " + row._id + " references unknown section " + row.routine_section_id + ", skipped");
			continue;
		}
		const res = ensureRow(target, "template_groups", stats, {
			where: "template_id = " + templateId,
			sourceId: row._id,
			natural: { name: row.name },
			insert: {
				template_id: templateId,
				name: row.name,
				color: argbToHex(row.colour, null),
				order_index: countIn(target, "SELECT COUNT(*) AS c FROM template_groups WHERE template_id = ?", templateId),
				source_id: row._id,
			},
		});
		const list = sectionGroups.get(row.routine_section_id) || [];
		list.push({ sourceId: row._id, id: res.id });
		sectionGroups.set(row.routine_section_id, list);
	}

	for (const row of source.prepare("SELECT _id, routine_section_id, exercise_id, sort_order FROM RoutineSectionExercise ORDER BY _id").all()) {
		const templateId = templateOf.get(row.routine_section_id);
		const localExercise = exerciseOf.get(row.exercise_id);
		if (templateId === undefined || localExercise === undefined) {
			notes.push("WARNING section-exercise " + row._id + " is untranslatable, skipped");
			continue;
		}
		// FitNotes lists the exercise in the group that owns it; if no group claims it,
		// it is a plain section exercise and still needs a group row to hang off.
		let groupId = null;
		for (const group of sectionGroups.get(row.routine_section_id) || []) {
			if (groupedInSectionExercise.has(group.sourceId + ":" + row.exercise_id)) {
				groupId = group.id;
				break;
			}
		}
		if (groupId === null) {
			const res = ensureRow(target, "template_groups", stats, {
				where: "template_id = " + templateId,
				sourceId: null,
				natural: { name: FALLBACK_GROUP_NAME },
				insert: {
					template_id: templateId,
					name: FALLBACK_GROUP_NAME,
					color: null,
					order_index: countIn(target, "SELECT COUNT(*) AS c FROM template_groups WHERE template_id = ?", templateId),
					source_id: null,
				},
			});
			if (res.inserted) counters.defaultTemplateGroups += 1;
			groupId = res.id;
			counters.ungroupedTemplateExercises += 1;
		}
		// template_exercises has no source_id, so the pair itself is the identity.
		if (target.prepare("SELECT 1 FROM template_exercises WHERE template_group_id = ? AND exercise_id = ?").get(groupId, localExercise)) stats.bump("template_exercises", false);
		else {
			target.prepare("INSERT INTO template_exercises (template_group_id, exercise_id, order_index) VALUES (?, ?, ?)").run(groupId, localExercise, row.sort_order);
			stats.bump("template_exercises", true);
		}
	}

	// Logged groups and their exercises are walked in FitNotes _id order: that is the
	// order the user logged them in, and the app shows them in that order.
	// A FitNotes "workout" only exists where a set (or comment/timer) exists on that
	// date. Group rows with no members, and dates with no sets at all, are leftovers
	// from abandoned starts — importing them put empty days in history.
	const datesWithSets = new Set(source.prepare("SELECT DISTINCT date FROM training_log").all().map((r) => r.date));
	for (const group of source.prepare("SELECT _id, name, date, colour FROM WorkoutGroup WHERE date <> '' ORDER BY _id").all()) {
		const members = source.prepare("SELECT _id, exercise_id FROM WorkoutGroupExercise WHERE date <> '' AND workout_group_id = ? ORDER BY _id").all(group._id);
		if (members.length === 0) {
			counters.loggedGroupsWithoutExercises += 1;
			continue;
		}
		if (!datesWithSets.has(group.date)) {
			counters.loggedSessionsWithoutSets += 1;
			continue;
		}

		const session = ensureRow(target, "workout_sessions", stats, {
			where: "user_id = " + userId,
			sourceId: null,
			natural: { date: group.date },
			insert: { user_id: userId, date: group.date, created_at: dayAtMidnight(group.date) },
		});
		sessionIdByDate.set(group.date, session.id);

		const localGroup = ensureRow(target, "session_groups", stats, {
			where: "session_id = " + session.id,
			sourceId: group._id,
			natural: { name: group.name },
			insert: {
				session_id: session.id,
				name: group.name,
				color: argbToHex(group.colour, null),
				order_index: countIn(target, "SELECT COUNT(*) AS c FROM session_groups WHERE session_id = ?", session.id),
				source_id: group._id,
			},
		});

		let memberOrder = countIn(target, "SELECT COUNT(*) AS c FROM session_exercises WHERE group_id = ?", localGroup.id);
		for (const member of members) {
			const localExercise = exerciseOf.get(member.exercise_id);
			if (localExercise === undefined) {
				notes.push("WARNING logged exercise row " + member._id + " references unknown exercise " + member.exercise_id + ", skipped");
				continue;
			}
			const res = ensureRow(target, "session_exercises", stats, {
				where: "session_id = " + session.id,
				sourceId: member._id,
				natural: { exercise_id: localExercise },
				insert: { user_id: userId, session_id: session.id, group_id: localGroup.id, exercise_id: localExercise, order_index: memberOrder, source_id: member._id },
			});
			if (!sessionExerciseOf.has(sessionExerciseKey(group.date, localExercise))) sessionExerciseOf.set(sessionExerciseKey(group.date, localExercise), res.id);
			memberOrder += 1;
		}
	}

	// (user_id, source_id) is unique on workout_sets, so the insert itself is the
	// idempotency check and there is nothing to look up first.
	const setInsert = target.prepare(
		"INSERT INTO workout_sets (session_exercise_id, user_id, exercise_id, date, weight_kg, reps, is_complete, order_index, logged_at, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
	);
	const setOrder = new Map();
	for (const row of source.prepare("SELECT _id, exercise_id, date, metric_weight, reps, is_complete, distance, duration_seconds FROM training_log ORDER BY _id").all()) {
		// No distance/duration columns anywhere in the workout schema, so a cardio set
		// cannot be represented at all - reported, not turned into a bogus weight set.
		if (row.distance > 0 || row.duration_seconds > 0) {
			counters.cardioSkipped += 1;
			continue;
		}
		const localExercise = exerciseOf.get(row.exercise_id);
		if (localExercise === undefined) {
			notes.push("WARNING set " + row._id + " references unknown exercise " + row.exercise_id + ", skipped");
			continue;
		}
		// A 0x0 set is a placeholder the user left behind; FitNotes shows it as an
		// attempted set, so history keeps it.
		if (row.reps === 0 && row.metric_weight === 0) counters.zeroSets += 1;

		let sessionExerciseId = sessionExerciseOf.get(sessionExerciseKey(row.date, localExercise));
		if (sessionExerciseId === undefined) {
			counters.orphanSets += 1;
			let sessionId = sessionIdByDate.get(row.date);
			if (sessionId === undefined) {
				const session = ensureRow(target, "workout_sessions", stats, {
					where: "user_id = " + userId,
					sourceId: null,
					natural: { date: row.date },
					insert: { user_id: userId, date: row.date, created_at: dayAtMidnight(row.date) },
				});
				sessionId = session.id;
				sessionIdByDate.set(row.date, sessionId);
				if (session.inserted) counters.orphanSessions += 1;
			}
			// Land the straggler in the day's own group when it has one, rather than
			// splitting one day across two identical-looking groups.
			const existingGroup = target.prepare("SELECT id FROM session_groups WHERE session_id = ? AND name = ?").get(sessionId, FALLBACK_GROUP_NAME);
			let groupId = existingGroup ? Number(existingGroup.id) : null;
			if (existingGroup) stats.bump("session_groups", false);
			if (groupId === null) {
				const created = ensureRow(target, "session_groups", stats, {
					where: "session_id = " + sessionId,
					sourceId: null,
					natural: { name: FALLBACK_GROUP_NAME },
					insert: {
						session_id: sessionId,
						name: FALLBACK_GROUP_NAME,
						color: null,
						order_index: countIn(target, "SELECT COUNT(*) AS c FROM session_groups WHERE session_id = ?", sessionId),
						source_id: null,
					},
				});
				groupId = created.id;
				if (created.inserted) counters.orphanSessionGroups += 1;
			}
			const created = ensureRow(target, "session_exercises", stats, {
				where: "session_id = " + sessionId,
				sourceId: null,
				natural: { exercise_id: localExercise },
				insert: {
					user_id: userId,
					session_id: sessionId,
					group_id: groupId,
					exercise_id: localExercise,
					order_index: countIn(target, "SELECT COUNT(*) AS c FROM session_exercises WHERE group_id = ?", groupId),
					source_id: null,
				},
			});
			sessionExerciseId = created.id;
			sessionExerciseOf.set(sessionExerciseKey(row.date, localExercise), created.id);
			if (created.inserted) counters.orphanSessionExercises += 1;
		}

		// Per-session_exercise ordering, counted in JS: on a re-run nothing is inserted,
		// so reading the counter back from the DB would renumber the first run's rows.
		const nextOrder = setOrder.get(sessionExerciseId) || 0;
		setOrder.set(sessionExerciseId, nextOrder + 1);
		const result = setInsert.run(
			sessionExerciseId,
			userId,
			localExercise,
			row.date,
			row.metric_weight,
			row.reps,
			row.is_complete ? 1 : 0,
			nextOrder,
			dayAtMidnight(row.date),
			row._id,
		);
		stats.bump("workout_sets", result.changes > 0);
	}

	for (const row of source.prepare("SELECT _id, type_id, exercise_id, metric_weight, sort_order FROM Goal ORDER BY _id").all()) {
		if (row.type_id !== GOAL_TYPE_E1RM) {
			skippedGoalTypes.set(row.type_id, (skippedGoalTypes.get(row.type_id) || 0) + 1);
			continue;
		}
		const localExercise = exerciseOf.get(row.exercise_id);
		if (localExercise === undefined) {
			notes.push("WARNING goal " + row._id + " references unknown exercise " + row.exercise_id + ", skipped");
			continue;
		}
		ensureRow(target, "exercise_targets", stats, {
			where: "user_id = " + userId,
			sourceId: row._id,
			natural: { exercise_id: localExercise },
			insert: { user_id: userId, exercise_id: localExercise, target_e1rm_kg: row.metric_weight, order_index: row.sort_order, source_id: row._id },
		});
	}

	// Never overwrite: these read as the user's preferences in the app, and a re-run
	// would otherwise stomp an edit made after the first import.
	const settingsHit = target.prepare("SELECT 1 FROM settings WHERE user_id = ? AND key = ?");
	const settingsWrite = target.prepare("INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)");
	const sourceSettings = source.prepare("SELECT * FROM settings").get() || {};
	const settingsMissing = [];
	for (const [key, column] of SETTINGS_MAP) {
		if (!(column in sourceSettings) || sourceSettings[column] === null) {
			settingsMissing.push(key + " <- " + column);
			continue;
		}
		if (settingsHit.get(userId, key)) {
			counters.settingsKept += 1;
			continue;
		}
		settingsWrite.run(
			userId,
			key,
			String(SETTINGS_TRANSFORM[key] ? SETTINGS_TRANSFORM[key](sourceSettings[column]) : sourceSettings[column]),
			localTimestamp(),
		);
		counters.settingsSeeded += 1;
	}
	if (settingsMissing.length > 0) notes.push("settings columns absent from the backup, not seeded: " + settingsMissing.join(", "));

	return { counters, skippedGoalTypes };
}

function measure(target, userId) {
	const one = (sql) => target.prepare(sql).get(userId).c;
	return {
		sets: one("SELECT COUNT(*) AS c FROM workout_sets WHERE user_id = ?"),
		days: one("SELECT COUNT(DISTINCT date) AS c FROM workout_sets WHERE user_id = ?"),
		exercised: one("SELECT COUNT(DISTINCT exercise_id) AS c FROM workout_sets WHERE user_id = ?"),
		defined: one("SELECT COUNT(*) AS c FROM exercises WHERE user_id = ?"),
		categories: one("SELECT COUNT(*) AS c FROM exercise_categories WHERE user_id = ?"),
		targets: one("SELECT COUNT(*) AS c FROM exercise_targets WHERE user_id = ?"),
		routines: one("SELECT COUNT(*) AS c FROM routines WHERE user_id = ?"),
		templates: one("SELECT COUNT(*) AS c FROM session_templates WHERE user_id = ?"),
		templateGroups: one("SELECT COUNT(*) AS c FROM template_groups tg JOIN session_templates st ON st.id = tg.template_id WHERE st.user_id = ?"),
		sessions: one("SELECT COUNT(*) AS c FROM workout_sessions WHERE user_id = ?"),
	};
}

// Narrower readings of a few counts, so an unexpected checksum is diagnosable
// rather than just wrong.
function diagnostics(target, userId) {
	return {
		"exercised - counting only exercises reached via a FitNotes group row": countIn(
			target,
			"SELECT COUNT(DISTINCT se.exercise_id) AS c FROM session_exercises se WHERE se.source_id IS NOT NULL AND se.exercise_id IN (SELECT exercise_id FROM workout_sets WHERE user_id = ?)",
			userId,
		),
		"template groups - counting only those with a FitNotes source_id": countIn(
			target,
			"SELECT COUNT(*) AS c FROM template_groups tg JOIN session_templates st ON st.id = tg.template_id WHERE st.user_id = ? AND tg.source_id IS NOT NULL",
			userId,
		),
	};
}

function printReport(args) {
	const { opts, sourcePath, targetPath, userId, userVersion, indexFailures, stats, notes, counters, skippedGoalTypes, checksumValues, tableCounts, settingsCount, extra, replay } = args;
	const isDefaultTarget = targetPath === resolve(DEFAULT_TARGET);

	console.log("source  " + sourcePath + "  (PRAGMA user_version " + userVersion + (userVersion === EXPECTED_USER_VERSION ? "" : ", expected " + EXPECTED_USER_VERSION + " - continuing anyway") + ")");
	console.log("target  " + targetPath + "  user " + opts.user + " (id " + userId + ")");
	console.log("mode    " + (opts.dryRun ? "DRY RUN - everything below is rolled back, nothing is written" : "WRITE - committed as one transaction"));
	console.log("");

	console.log("inserted  skipped  table");
	for (const row of stats.rows()) console.log(pad(row.inserted, 9) + pad(row.skipped, 9) + row.table);
	console.log(pad(counters.settingsSeeded, 9) + pad(counters.settingsKept, 9) + "settings (no source_id column; 'skipped' = key already held a value)");
	console.log("");

	if (indexFailures.length > 0) {
		console.log("source indexes that failed to create (idempotency still holds, the pre-insert lookup does the work):");
		for (const message of indexFailures) console.log("  " + message);
		console.log("");
	}

	console.log("notes");
	console.log("  exercise kinds: " + counters.exerciseKinds);
	console.log("  cardio rows skipped: " + counters.cardioSkipped);
	console.log(
		"  skipped goal types: " +
			(skippedGoalTypes.size === 0 ? "none (all goals are type 9 / ESTIMATED_1RM)" : Array.from(skippedGoalTypes.entries()).map(([t, n]) => "type " + t + " x" + n).join(", ")),
	);
	console.log("  sets with reps=0 and weight_kg=0, imported anyway: " + counters.zeroSets);
	console.log("  sets with no matching (date, exercise) group row: " + counters.orphanSets + " -> extra sessions " + counters.orphanSessions + ", session groups " + counters.orphanSessionGroups + ", session exercises " + counters.orphanSessionExercises);
	console.log("  template groups created for sections with no FitNotes group: " + counters.defaultTemplateGroups + " (holding " + counters.ungroupedTemplateExercises + " plain section exercises)");
	console.log("  logged FitNotes groups with no exercise rows, skipped: " + counters.loggedGroupsWithoutExercises);
	console.log("  logged FitNotes dates with no sets at all, skipped: " + counters.loggedSessionsWithoutSets);
	for (const line of notes) console.log("  " + line);
	console.log("  skipped source tables (body weight, measurement tracker, plate/barbell calculator, comments, workout timers, set templates, graph favourites, settings._id): " + SKIPPED_SOURCE_TABLES.join(", "));
	console.log("");

	console.log("checksum for user " + userId + (isDefaultTarget ? "" : " (informational only: --to is not " + DEFAULT_TARGET + ")"));
	for (const item of CHECKSUMS) {
		const actual = checksumValues[item.key];
		console.log("  " + pad(item.label, 36) + pad("expected " + item.expected, 16) + pad("actual " + actual, 14) + (actual === item.expected ? "ok" : "MISMATCH"));
	}
	console.log("");
	console.log("same metrics under a narrower reading, in case an expectation was counted that way");
	for (const [label, value] of Object.entries(extra)) console.log("  " + pad(label, 74) + value);
	console.log("");

	console.log("final COUNT(*) per workout table (whole table, not just this user)");
	for (const row of tableCounts) console.log("  " + pad(row.table, 24) + row.rows);
	console.log("  " + pad("settings (this user)", 24) + settingsCount);
	console.log("");

	if (stats.totalInserted() === 0) console.log("RESULT no-op: 0 rows inserted anywhere - this import is already applied");
	else console.log("RESULT rows inserted this run: " + stats.totalInserted());

	if (replay) {
		console.log("");
		console.log("idempotency replay: the same import run again in the same transaction (dry run only)");
		console.log(
			"  pass 2 rows inserted: " +
				replay.inserted +
				(replay.inserted === 0 ? " -> nothing inserted twice, re-running the real import is a no-op" : " -> NOT IDEMPOTENT, the real import would duplicate rows"),
		);
		const drifted = CHECKSUMS.filter((item) => replay.checksums[item.key] !== checksumValues[item.key]);
		console.log("  pass 2 checksums: " + (drifted.length === 0 ? "identical to pass 1" : "drift on " + drifted.map((item) => item.label).join(", ")));
		console.log("  pass 2 settings seeded: " + replay.counters.settingsSeeded + " (pass 1 seeded " + counters.settingsSeeded + ")");
		console.log("  inserted  skipped  table (pass 2)");
		for (const row of replay.rows) console.log("  " + pad(row.inserted, 9) + pad(row.skipped, 9) + row.table);
	}
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const sourcePath = resolve(opts.source);
	const targetPath = resolve(opts.target);
	if (!existsSync(sourcePath)) usage("no such file: " + sourcePath, 2);

	const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
	const target = new Database(targetPath, { fileMustExist: false });
	// The live app holds this DB open while the import runs; without a busy timeout the
	// first write a running server happens to be doing makes BEGIN fail instantly.
	target.pragma("busy_timeout = 30000");
	target.pragma("journal_mode = WAL");

	const userVersion = source.pragma("user_version", { simple: true });
	let user = null;
	try {
		user = target.prepare("SELECT id, username FROM users WHERE username = ?").get(opts.user);
	} catch {
		user = null;
	}
	if (!user) {
		let known = [];
		try {
			known = target.prepare("SELECT username FROM users ORDER BY id").all().map((row) => row.username);
		} catch {
			known = [];
		}
		throw new Error(
			"no user " +
				JSON.stringify(opts.user) +
				" in " +
				targetPath +
				(known.length > 0 ? " (known users: " + known.join(", ") + ")" : " (cannot read a users table - is --to the right database?)"),
		);
	}
	const userId = user.id;

	const stats = tally();
	const notes = [];

	target.exec("BEGIN IMMEDIATE");
	try {
		// DDL inside the transaction: a dry run has to roll the tables it created back too,
		// otherwise the rehearsal leaves empty workout tables in the live DB.
		const indexFailures = createWorkoutSchema(target);

		const { counters, skippedGoalTypes } = importRows(source, target, userId, stats, notes);
		const checksumValues = measure(target, userId);
		const extra = diagnostics(target, userId);
		const tableCounts = WORKOUT_TABLE_NAMES.map((table) => ({ table, rows: countIn(target, "SELECT COUNT(*) AS c FROM " + table) }));
		const settingsCount = countIn(target, "SELECT COUNT(*) AS c FROM settings WHERE user_id = ?", userId);

		let replay = null;
		if (opts.dryRun) {
			// A dry run that rolls back can never show "0 inserts" on its own, so the import
			// is replayed in the same transaction. If the second pass inserts anything, a
			// real second run would duplicate it.
			const replayStats = tally();
			const replayNotes = [];
			const replayCounters = importRows(source, target, userId, replayStats, replayNotes);
			replay = {
				inserted: replayStats.totalInserted(),
				rows: replayStats.rows(),
				checksums: measure(target, userId),
				counters: replayCounters.counters,
			};
		}

		if (opts.dryRun) target.exec("ROLLBACK");
		else target.exec("COMMIT");

		printReport({ opts, sourcePath, targetPath, userId, userVersion, indexFailures, stats, notes, counters, skippedGoalTypes, checksumValues, tableCounts, settingsCount, extra, replay });

		if (replay && replay.inserted > 0) {
			console.log("IDEMPOTENCY FAILED: a second pass inserted " + replay.inserted + " rows");
			return 1;
		}

		if (opts.verify) {
			const isDefaultTarget = targetPath === resolve(DEFAULT_TARGET);
			const mismatches = isDefaultTarget ? CHECKSUMS.filter((item) => checksumValues[item.key] !== item.expected) : [];
			if (!isDefaultTarget) console.log("verify: --to is not " + DEFAULT_TARGET + ", so checksums were compared as information only");
			else if (mismatches.length > 0) {
				console.log("VERIFY FAILED " + mismatches.length + "/" + CHECKSUMS.length + ": " + mismatches.map((m) => m.label + " expected " + m.expected + ", got " + checksumValues[m.key]).join("; "));
				return 1;
			} else console.log("verify: all " + CHECKSUMS.length + " checksums met");
		}
		return 0;
	} catch (error) {
		try {
			target.exec("ROLLBACK");
		} catch {
			/* nothing to roll back if BEGIN never landed */
		}
		throw error;
	} finally {
		source.close();
		target.close();
	}
}

function tally() {
	const counters = new Map();
	return {
		bump(table, inserted) {
			const row = counters.get(table) || { inserted: 0, skipped: 0 };
			if (inserted) row.inserted += 1;
			else row.skipped += 1;
			counters.set(table, row);
		},
		totalInserted() {
			let sum = 0;
			for (const row of counters.values()) sum += row.inserted;
			return sum;
		},
		rows() {
			return Array.from(counters.entries()).map(([table, row]) => ({ table, inserted: row.inserted, skipped: row.skipped }));
		},
	};
}

try {
	process.exitCode = main();
} catch (error) {
	console.error("import aborted, transaction rolled back: " + (error && error.message ? error.message : String(error)));
	process.exitCode = 1;
}
