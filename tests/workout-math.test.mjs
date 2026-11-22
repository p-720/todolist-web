// Workout PR/volume math checks: run with `node tests/workout-math.test.mjs`
// The FITNOTES_DIST fixture is the verified max-weight-per-rep-count row of
// the user's real export (25 rep counts, top estimated 1RM 22.5 = Leg Press
// 20 kg × 5); it is inlined so the test needs no attachment and no DB.
import assert from "node:assert/strict";
import {
	e1rm,
	repWeightForE1rm,
	repMaxTable,
	prEvents,
	volume,
	totalVolume,
	volumeByWeek,
	fillWeeks,
	breakdown,
	weekStart,
	bestRepsForWeight,
} from "../src/lib/workout-math.js";

// e1rm — Brzycki ≤10 reps, Epley above
assert.equal(e1rm(50, 5), 56.26);
assert.equal(e1rm(20, 15), 30);
// spec sheet said 12.98 here; the Brzycki branch (10 reps is still ≤10) is
// 10 / 0.7498 = 13.34 — asserted against the formula, not the typo
assert.equal(e1rm(10, 10), 13.34);
assert.equal(e1rm(20, 12), 28);
assert.equal(e1rm(1, 1), 1);
assert.equal(e1rm(0, 10), 0);
assert.equal(e1rm(10, 0), 0);
assert.equal(e1rm(-5, 5), 0);
assert.equal(e1rm(10, -1), 0);
assert.equal(e1rm(10, 0), 0);
// verified against the user's FitNotes export: its single best estimated 1RM
assert.equal(e1rm(20, 5), 22.5); // Leg Press, 2024-09-13
assert.equal(e1rm(16, 12), 22.4); // Dumbbell Squat
assert.equal(e1rm(11, 26), 20.53); // Seated Cable Row

// repWeightForE1rm — the two grid formulas inverted
assert.equal(repWeightForE1rm(22.5, 5), 20);
assert.equal(repWeightForE1rm(22.5, 15), 15);
assert.equal(repWeightForE1rm(22.5, 26), 12.05);
assert.equal(repWeightForE1rm(22.5, 10), 16.87);
assert.equal(repWeightForE1rm(56.26, 5), 50);
assert.equal(repWeightForE1rm(0, 5), 0);
assert.equal(repWeightForE1rm(10, 0), 0);

// volume = weight × reps, never sets × reps
assert.equal(volume(20, 12), 240);
assert.equal(volume(2.5, 3), 7.5);
assert.equal(volume(0, 10), 0);
assert.equal(totalVolume([{ weight: 10, reps: 5 }, { weight: 20, reps: 3 }]), 110);
assert.equal(totalVolume([]), 0);

// weekStart — Monday-relative, UTC-parsed
assert.equal(weekStart("2025-12-22"), "2025-12-22"); // Monday
assert.equal(weekStart("2025-12-28"), "2025-12-22"); // Sunday in that week
assert.equal(weekStart("2026-01-01"), "2025-12-29"); // Thu → prior Mon, year boundary
assert.equal(weekStart("2024-12-31"), "2024-12-30"); // Tue before New Year 2025
assert.equal(weekStart(weekStart("2026-01-04")), weekStart("2026-01-04"));
assert.equal(weekStart("2025-12-29"), "2025-12-29"); // Monday

// volumeByWeek over two weeks
const weekSets = [
	{ id: 1, exerciseId: 1, exerciseName: "Squat", date: "2025-12-22", weight: 10, reps: 5, categoryId: 1, categoryName: "Lower" },
	{ id: 2, exerciseId: 2, exerciseName: "Bench", date: "2025-12-28", weight: 20, reps: 3, categoryId: 2, categoryName: "Upper" },
	{ id: 3, exerciseId: 1, exerciseName: "Squat", date: "2026-01-01", weight: 10, reps: 2, categoryId: 1, categoryName: "Lower" },
	{ id: 4, exerciseId: 2, exerciseName: "Bench", date: "2026-01-04", weight: 5, reps: 4, categoryId: 2, categoryName: "Upper" },
];
assert.deepEqual(volumeByWeek(weekSets), [
	{ weekStart: "2025-12-22", volume: 110, sets: 2, reps: 8, days: 2 },
	{ weekStart: "2025-12-29", volume: 40, sets: 2, reps: 6, days: 2 },
]);
// nowDateIso is accepted but changes nothing
assert.deepEqual(volumeByWeek(weekSets, "2026-01-10"), volumeByWeek(weekSets));
assert.deepEqual(volumeByWeek([]), []);

// fillWeeks — a week you skipped stays on the chart as a zero rather than vanishing.
const sparseWeeks = volumeByWeek([
	{ id: 1, exerciseId: 1, exerciseName: "Squat", date: "2025-12-22", weight: 10, reps: 5 },
	{ id: 2, exerciseId: 1, exerciseName: "Squat", date: "2026-01-05", weight: 10, reps: 5 },
]);
assert.deepEqual(sparseWeeks.map((w) => w.weekStart), ["2025-12-22", "2026-01-05"]);
assert.deepEqual(fillWeeks(sparseWeeks, { from: "2025-12-22", to: "2026-01-11" }), [
	{ weekStart: "2025-12-22", volume: 50, sets: 1, reps: 5, days: 1 },
	{ weekStart: "2025-12-29", volume: 0, sets: 0, reps: 0, days: 0 },
	{ weekStart: "2026-01-05", volume: 50, sets: 1, reps: 5, days: 1 },
]);
// `from` and `to` are any day in the window: a 30-day range that starts on a Wednesday
// still reports whole weeks, or the last bar would be a partial week beside full ones.
assert.deepEqual(
	fillWeeks(sparseWeeks, { from: "2025-12-24", to: "2026-01-12" }).map((w) => w.weekStart),
	["2025-12-22", "2025-12-29", "2026-01-05", "2026-01-12"],
);
// no window given: the data's own first and last week, so interior gaps fill but the
// chart does not run out into a year of zeros on either side
assert.deepEqual(fillWeeks(sparseWeeks).map((w) => [w.weekStart, w.volume]), [
	["2025-12-22", 50],
	["2025-12-29", 0],
	["2026-01-05", 50],
]);
// an empty range still draws the weeks it was asked about
assert.deepEqual(fillWeeks([], { from: "2026-01-05", to: "2026-01-18" }), [
	{ weekStart: "2026-01-05", volume: 0, sets: 0, reps: 0, days: 0 },
	{ weekStart: "2026-01-12", volume: 0, sets: 0, reps: 0, days: 0 },
]);
assert.deepEqual(fillWeeks([]), []);
assert.deepEqual(fillWeeks(null, { from: "2026-01-05", to: "2026-01-05" }), [
	{ weekStart: "2026-01-05", volume: 0, sets: 0, reps: 0, days: 0 },
]);
// across a year boundary, and the year keeps up with the Monday it came from
assert.deepEqual(
	fillWeeks([], { from: "2025-12-28", to: "2026-01-04" }).map((w) => w.weekStart),
	["2025-12-22", "2025-12-29"],
);

const sparseBefore = structuredClone(sparseWeeks);
fillWeeks(sparseWeeks, { from: "2025-12-22", to: "2026-02-01" });
assert.deepEqual(sparseWeeks, sparseBefore);

// breakdown — category labels via the categories map, fallbacks, all metrics
const bdSets = [
	{ id: 1, exerciseId: 10, exerciseName: "Squat", date: "2024-01-01", weight: 100, reps: 5, categoryId: 1, categoryName: "Lower" },
	{ id: 2, exerciseId: 11, exerciseName: "Bench", date: "2024-01-02", weight: 60, reps: 8, categoryId: 2, categoryName: "Upper" },
	{ id: 3, exerciseId: 12, exerciseName: "Mystery", date: "2024-01-03", weight: 20, reps: 10, categoryId: null, categoryName: null },
];
const byCat = breakdown(bdSets, { categories: { 1: { name: "Legs" } } });
assert.deepEqual(byCat, [
	{ key: "1", label: "Legs", value: 500, share: 0.4237 },
	{ key: "2", label: "Upper", value: 480, share: 0.4068 },
	{ key: "0", label: "Uncategorised", value: 200, share: 0.1695 },
]);
assert.ok(Math.abs(byCat.reduce((a, r) => a + r.share, 0) - 1) < 1e-9);
// without the map, categoryName is the label
assert.deepEqual(
	breakdown(bdSets).map((r) => r.label),
	["Lower", "Upper", "Uncategorised"],
);
const byEx = breakdown(bdSets, { by: "exercise" });
assert.deepEqual(byEx.map((r) => [r.key, r.label, r.value]), [
	["10", "Squat", 500],
	["11", "Bench", 480],
	["12", "Mystery", 200],
]);
assert.ok(Math.abs(byEx.reduce((a, r) => a + r.share, 0) - 1) < 1e-9);
assert.deepEqual(
	breakdown(bdSets, { by: "exercise", metric: "reps" }).map((r) => [r.label, r.value]),
	[["Mystery", 10], ["Bench", 8], ["Squat", 5]],
);
const byCatSets = breakdown(bdSets, { metric: "sets" });
assert.deepEqual(byCatSets.map((r) => r.value), [1, 1, 1]);
assert.ok(Math.abs(byCatSets.reduce((a, r) => a + r.share, 0) - 1) < 0.01);
assert.deepEqual(breakdown([]), []);

// breakdown with colours — a category wears its own colour, an exercise wears its
// category's, and a slice with nothing to wear falls back to the app's muted grey.
const colourSets = [
	{ id: 1, exerciseId: 11, exerciseName: "Squat", date: "2024-01-01", weight: 100, reps: 5, categoryId: 1 },
	{ id: 2, exerciseId: 12, exerciseName: "Bench", date: "2024-01-02", weight: 60, reps: 8, categoryId: 2 },
	{ id: 3, exerciseId: 13, exerciseName: "Fly", date: "2024-01-03", weight: 20, reps: 10, categoryId: 2 },
	{ id: 4, exerciseId: 14, exerciseName: "Mystery", date: "2024-01-04", weight: 10, reps: 10, categoryId: null },
];
const colourMap = { 1: { name: "Legs", color: "#54b2b6" }, 2: { name: "Upper", color: "#c0392b" } };
assert.deepEqual(breakdown(colourSets, { categories: colourMap, withColor: true }), [
	{ key: "2", label: "Upper", value: 680, share: 0.5313, color: "#c0392b" },
	{ key: "1", label: "Legs", value: 500, share: 0.3906, color: "#54b2b6" },
	{ key: "0", label: "Uncategorised", value: 100, share: 0.0781, color: "#6c7086" },
]);
assert.deepEqual(
	breakdown(colourSets, { by: "exercise", categories: colourMap, withColor: true }).map((r) => [r.label, r.color]),
	[["Squat", "#54b2b6"], ["Bench", "#c0392b"], ["Fly", "#c0392b"], ["Mystery", "#6c7086"]],
);
// without the flag the rows are exactly what they were before it existed
assert.deepEqual(breakdown(colourSets, { categories: colourMap }).map((r) => Object.keys(r)), [
	["key", "label", "value", "share"],
	["key", "label", "value", "share"],
	["key", "label", "value", "share"],
]);

// breakdown with a top — the 21st-strongest exercise is not worth a wedge of its own
const tailSets = Array.from({ length: 10 }, (_, i) => ({
	id: i + 1,
	exerciseId: i + 1,
	exerciseName: `Ex${i + 1}`,
	date: "2024-01-01",
	weight: (10 - i) * 10,
	reps: 1,
	categoryId: 1,
}));
const collapsed = breakdown(tailSets, { by: "exercise", top: 3, categories: colourMap, withColor: true });
assert.equal(collapsed.length, 4);
assert.deepEqual(collapsed.map((r) => [r.label, r.value]), [["Ex1", 100], ["Ex2", 90], ["Ex3", 80], ["Other", 280]]);
assert.deepEqual(collapsed.at(-1), { key: "other", label: "Other", value: 280, share: 0.5091, color: "#6c7086" });
// the collapse has to keep the shares adding up, or the legend lies
assert.ok(Math.abs(collapsed.reduce((a, r) => a + r.share, 0) - 1) < 1e-9);
// a tail shorter than the cap collapses nothing and adds no `Other`
assert.equal(breakdown(tailSets, { by: "exercise", top: 10 }).length, 10);
assert.equal(breakdown(tailSets, { by: "exercise", top: 20 }).length, 10);
// the collapse counts whatever metric was asked for, and the label tie-break still
// decides which of a set of equal slices survives the cut
assert.deepEqual(
	breakdown(tailSets, { by: "exercise", metric: "sets", top: 3 }).map((r) => [r.label, r.value]),
	[["Ex1", 1], ["Ex10", 1], ["Ex2", 1], ["Other", 7]],
);

// repMaxTable — the reps >= r projection (the subtle rule)
const projection = [
	{ id: 1, exerciseId: 1, exerciseName: "Press", date: "2024-01-01", weight: 40, reps: 4, categoryId: 1, categoryName: "Upper" },
	{ id: 2, exerciseId: 1, exerciseName: "Press", date: "2025-01-01", weight: 50, reps: 5, categoryId: 1, categoryName: "Upper" },
];
const table = repMaxTable(projection);
// 1RM…5RM, not just the two rep counts you did: the 50 × 5 is also your 4RM, 3RM,
// 2RM and 1RM, so the table has to have a row for each of them or the grid lies.
assert.equal(table.rows.length, 5);
assert.deepEqual(
	table.rows.map((r) => [r.reps, r.weight, r.setId, r.superseded, r.estimated]),
	[
		[1, 50, 2, true, false],
		[2, 50, 2, true, false],
		[3, 50, 2, true, false],
		[4, 50, 2, true, false], // 4RM is the 5-rep set's 50 kg, not the old 40
		[5, 50, 2, false, false],
	],
);
assert.equal(table.rows[0].date, "2025-01-01");
assert.equal(table.maxReps, 5);
assert.equal(table.bestE1rm, 56.26);

// the fill, spelled out: one heavy set at 5 reps is every rep max at or below it
const oneSet = repMaxTable([{ id: 1, exerciseId: 1, exerciseName: "Squat", date: "2024-06-01", weight: 100, reps: 5 }]);
assert.deepEqual(oneSet.rows.map((r) => r.reps), [1, 2, 3, 4, 5]);
assert.deepEqual(oneSet.rows.map((r) => r.weight), [100, 100, 100, 100, 100]);
// the rep count you actually did is the only un-faded one — every lower cell is the
// same lift read as a stronger context, which is what FitNotes greys for
assert.deepEqual(oneSet.rows.map((r) => r.superseded), [true, true, true, true, false]);
// every lower cell is at least as heavy as the set it was projected from
assert.ok(oneSet.rows.every((r) => r.weight >= 100));

// and a heavier low-rep set cuts the ladder in two: 60 × 3 owns 1RM…3RM, 50 × 8 owns
// 4RM…8RM — including the four rep counts nobody ever did.
const split = repMaxTable([
	{ id: 1, exerciseId: 1, exerciseName: "Press", date: "2024-01-01", weight: 60, reps: 3 },
	{ id: 2, exerciseId: 1, exerciseName: "Press", date: "2024-02-01", weight: 50, reps: 8 },
]);
assert.deepEqual(
	split.rows.map((r) => [r.reps, r.weight, r.setId, r.superseded]),
	[
		[1, 60, 1, true], // the 60 kg you lifted for 3 counts at 1 too
		[2, 60, 1, true],
		[3, 60, 1, false], // nothing above 3 reps lifted 60, so this one stands
		[4, 50, 2, true],
		[5, 50, 2, true],
		[6, 50, 2, true],
		[7, 50, 2, true],
		[8, 50, 2, false],
	],
);
assert.deepEqual(split.rows.map((r) => r.reps), [1, 2, 3, 4, 5, 6, 7, 8]); // no holes

// heldReps: which lift the weight actually came from. 60 kg owns 1RM…3RM but it was
// lifted for 3 — a weight list that says "1RM 60 kg" without the reps is advertising a
// single the user never did.
assert.deepEqual(split.rows.map((r) => r.heldReps), [3, 3, 3, 8, 8, 8, 8, 8]);

// invalid sets never participate; ties go to earlier date then lower id
const tieTable = repMaxTable([
	{ id: 2, date: "2024-02-01", weight: 30, reps: 6 },
	{ id: 3, date: "2024-01-01", weight: 30, reps: 6 },
	{ id: 4, date: "2024-01-01", weight: 0, reps: 6 },
	{ id: 5, date: "2024-01-01", weight: 50, reps: 0 },
]);
assert.deepEqual(
	tieTable.rows.map((r) => [r.reps, r.weight, r.setId]),
	[[1, 30, 3], [2, 30, 3], [3, 30, 3], [4, 30, 3], [5, 30, 3], [6, 30, 3]],
);
assert.equal(tieTable.maxReps, 6);

// float noise must not flip records: 20.0000000001 and 20 are the same lift
const noiseTable = repMaxTable([
	{ id: 1, date: "2024-01-01", weight: 20.0000000001, reps: 12 },
	{ id: 2, date: "2024-01-02", weight: 20, reps: 5 },
]);
assert.deepEqual(
	noiseTable.rows.map((r) => [r.reps, r.weight, r.setId]),
	// the 12-rep set is the same lift and older, so it holds the ladder all the way down
	[[1, 20, 1], [2, 20, 1], [3, 20, 1], [4, 20, 1], [5, 20, 1], [6, 20, 1],
	 [7, 20, 1], [8, 20, 1], [9, 20, 1], [10, 20, 1], [11, 20, 1], [12, 20, 1]],
);

// estimated mode projects everything from the single best e1RM, for every rep count
const estimated = repMaxTable([{ id: 1, date: "2024-01-01", weight: 50, reps: 5 }], { estimated: true });
assert.deepEqual(
	estimated.rows.map((r) => [r.reps, r.weight, r.estimated, r.superseded, r.setId, r.date]),
	[
		[1, 56.26, true, false, 1, "2024-01-01"], // at 1 rep the projection IS the e1RM
		[2, 54.7, true, false, 1, "2024-01-01"],
		[3, 53.13, true, false, 1, "2024-01-01"],
		[4, 51.57, true, false, 1, "2024-01-01"],
		[5, 50, true, false, 1, "2024-01-01"], // and it still names the set it came from
	],
);
assert.equal(estimated.bestE1rm, 56.26);

// the user's real rep-count distribution (max kg per rep count) as a fixture
const FITNOTES_DIST = [
	[2, 5], [3, 11], [4, 11], [5, 20], [6, 12], [7, 11], [8, 16], [9, 11], [10, 11],
	[11, 11], [12, 16], [13, 11], [14, 8], [15, 10], [16, 12], [17, 11], [18, 11],
	[19, 3], [20, 11], [21, 8], [22, 11], [23, 11], [24, 8], [25, 8], [26, 11],
];
const fixture = FITNOTES_DIST.map(([reps, weight], i) => ({
	id: i + 1,
	exerciseId: 1,
	exerciseName: "Fixture",
	date: "2024-01-01",
	weight,
	reps,
	categoryId: 1,
	categoryName: "Fixture",
}));
const fx = repMaxTable(fixture);
assert.equal(fx.rows.length, 26); // reps 1…26 — rep count 1 was never logged, and is a 1RM anyway
assert.equal(fx.maxReps, 26);
assert.deepEqual(fx.rows.map((r) => r.reps), Array.from({ length: 26 }, (_, i) => i + 1));
assert.equal(fx.bestE1rm, 22.5); // the export's true max estimated 1RM
assert.equal(totalVolume(fixture), 3586);
const fxRow = (reps) => fx.rows.find((r) => r.reps === reps);
// the fill below the lowest rep count anyone did: 20 kg × 5 is your 1RM too
assert.deepEqual([fxRow(1).weight, fxRow(1).setId, fxRow(1).superseded], [20, 4, true]);
assert.deepEqual([fxRow(2).weight, fxRow(2).setId, fxRow(2).superseded], [20, 4, true]);
assert.deepEqual([fxRow(5).weight, fxRow(5).setId, fxRow(5).superseded], [20, 4, false]);
// reps 6/7/8 all project onto 16 kg, which was first lifted at 8 reps
assert.deepEqual([fxRow(6).weight, fxRow(6).setId], [16, 7]);
assert.equal(fxRow(8).superseded, true); // a 16 kg × 12 exists higher up
assert.deepEqual([fxRow(12).weight, fxRow(12).setId, fxRow(12).superseded], [16, 11, false]);
assert.deepEqual([fxRow(26).weight, fxRow(26).setId, fxRow(26).superseded], [11, 25, false]);
const fxEst = repMaxTable(fixture, { estimated: true });
assert.equal(fxEst.rows.length, 26);
// in estimated mode every rep count is the same projection of one number, so nothing
// is "superseded by a better-tested higher rep count" — the flag would only be noise
assert.ok(fxEst.rows.every((r) => r.estimated && !r.superseded));
assert.deepEqual(
	fxEst.rows.filter((r) => [1, 5, 10, 26].includes(r.reps)).map((r) => [r.reps, r.weight, r.estimated, r.superseded]),
	[[1, 22.5, true, false], [5, 20, true, false], [10, 16.87, true, false], [26, 12.05, true, false]],
);
// a projection is never heavier than the lift it was read from, or the grid would
// sell you a lift you did not do
assert.ok(fxEst.rows.every((r, i) => i === 0 || r.weight < fxEst.rows[i - 1].weight));

// inputs must never be mutated
const before = structuredClone(fixture);
repMaxTable(fixture);
prEvents(fixture);
volumeByWeek(fixture);
breakdown(fixture);
assert.deepEqual(fixture, before);

assert.deepEqual(repMaxTable([]), { rows: [], bestE1rm: 0, maxReps: 0 });

// prEvents — worked example: only the 50 × 5 set is an event
assert.deepEqual(prEvents(projection), [
	{ date: "2025-01-01", exerciseId: 1, exerciseName: "Press", weight: 50, reps: 5, e1rm: 56.26, setId: 2 },
]);

// same weight at the same rep count: only the first date holds the record
const dupes = prEvents([
	{ id: 1, exerciseId: 1, exerciseName: "Row", date: "2024-01-01", weight: 30, reps: 5 },
	{ id: 2, exerciseId: 1, exerciseName: "Row", date: "2025-01-01", weight: 30, reps: 5 },
]);
assert.deepEqual(dupes.map((e) => e.setId), [1]);

// a heavier lift at FEWER reps does not erase the lighter high-rep PR
const fewerReps = prEvents([
	{ id: 1, exerciseId: 1, exerciseName: "Press", date: "2024-01-01", weight: 50, reps: 8 },
	{ id: 2, exerciseId: 1, exerciseName: "Press", date: "2025-01-01", weight: 60, reps: 5 },
]);
assert.deepEqual(fewerReps.map((e) => e.setId), [2, 1]); // newest first
assert.equal(fewerReps.find((e) => e.setId === 1).reps, 8);

// but tying the higher-rep max is NOT a record
const tieHigher = prEvents([
	{ id: 1, exerciseId: 1, exerciseName: "Press", date: "2024-01-01", weight: 50, reps: 5 },
	{ id: 2, exerciseId: 1, exerciseName: "Press", date: "2024-02-01", weight: 50, reps: 8 },
]);
assert.deepEqual(tieHigher.map((e) => e.setId), [2]);

// 2dp equality: the float-noise set is the same lift, so the 5-rep one ties
// the 12-rep max and is not a record
assert.deepEqual(
	prEvents([
		{ id: 1, date: "2024-01-01", weight: 20.0000000001, reps: 12 },
		{ id: 2, date: "2024-01-02", weight: 20, reps: 5 },
	]),
	[{ date: "2024-01-01", exerciseId: undefined, exerciseName: undefined, weight: 20, reps: 12, e1rm: 28, setId: 1 }],
);

// repCap: above the cap the 30 kg × 12 swallows the 25 kg × 5; with a cap the
// high-rep set is dropped entirely and the moderate one records
const capSets = [
	{ id: 1, exerciseId: 1, exerciseName: "Curl", date: "2024-01-01", weight: 30, reps: 12 },
	{ id: 2, exerciseId: 1, exerciseName: "Curl", date: "2025-01-01", weight: 25, reps: 5 },
];
assert.deepEqual(prEvents(capSets).map((e) => e.setId), [1]);
assert.deepEqual(prEvents(capSets, { repCap: 10 }).map((e) => e.setId), [2]);

// on the real distribution: capped at 10 reps, reps 12/16/26 disappear and
// the 11 kg × 10 becomes a record instead of being eaten by 16 kg × 12
assert.deepEqual(prEvents(fixture).map((e) => e.setId), [25, 15, 11, 4]);
assert.deepEqual(prEvents(fixture, { repCap: 10 }).map((e) => e.setId), [9, 7, 4]);

// events carry the e1RM of the set itself
assert.deepEqual(
	prEvents([{ id: 1, exerciseId: 7, exerciseName: "Leg Press", date: "2024-09-13", weight: 20, reps: 5 }]),
	[{ date: "2024-09-13", exerciseId: 7, exerciseName: "Leg Press", weight: 20, reps: 5, e1rm: 22.5, setId: 1 }],
);

assert.deepEqual(prEvents([]), []);
assert.deepEqual(
	prEvents([{ id: 1, date: "2024-01-01", weight: 0, reps: 0 }]),
	[],
);

// bestRepsForWeight — the "what is good at this load" hint, from all-time
// { weight, reps } buckets in any order
const history = [
	{ weight: 20, reps: 10 },
	{ weight: 25, reps: 6 },
	{ weight: 30, reps: 3 },
];
assert.deepEqual(bestRepsForWeight(history, 25), { weight: 25, reps: 6, exact: true });
// nothing at 22.5, so the 20 kg × 10 is the read on what 22.5 should feel like
assert.deepEqual(bestRepsForWeight(history, 22.5), { weight: 20, reps: 10, exact: false });
// heaviest strictly below, not nearest in absolute terms: 27.5 sits nearer 30
// but 30 has never been lifted, so 25 × 6 is the only number on offer
assert.deepEqual(bestRepsForWeight(history, 27.5), { weight: 25, reps: 6, exact: false });
assert.deepEqual(bestRepsForWeight(history, 100), { weight: 30, reps: 3, exact: false });
// lighter than everything ever lifted — there is no lighter lift to extrapolate from
assert.equal(bestRepsForWeight(history, 15), null);
// a hair over the top bucket is past the tolerance, so it is a new best lift
// with the old one as its only context
assert.deepEqual(bestRepsForWeight(history, 30.02), { weight: 30, reps: 3, exact: false });
// kg↔lb round-trip noise is the same lift, so it counts as exact — and the
// stored weight is what comes back, not the 1e-10 the caller typed
assert.deepEqual(bestRepsForWeight(history, 20.0000000001), { weight: 20, reps: 10, exact: true });
assert.deepEqual(bestRepsForWeight(history, 19.995), { weight: 20, reps: 10, exact: true });
// just outside the tolerance it is a different (heavier) load, and nothing
// lighter than 20 has ever been lifted here
assert.equal(bestRepsForWeight(history, 19.98), null);

// order never matters, and the same weight twice (an export and a manual entry
// at the same load) answers with the best reps ever done at it
const shuffled = [
	{ weight: 30, reps: 3 },
	{ weight: 20, reps: 8 },
	{ weight: 25, reps: 6 },
	{ weight: 20, reps: 12 },
];
assert.deepEqual(bestRepsForWeight(shuffled, 20), { weight: 20, reps: 12, exact: true });
assert.deepEqual(bestRepsForWeight(shuffled, 22), { weight: 20, reps: 12, exact: false });
assert.deepEqual(bestRepsForWeight(shuffled, 24.9), { weight: 20, reps: 12, exact: false });
assert.deepEqual(bestRepsForWeight([{ weight: 20, reps: 10 }, { weight: 24, reps: 5 }], 24.9), {
	weight: 24,
	reps: 5,
	exact: false,
});

// no data in any shape
assert.equal(bestRepsForWeight([], 20), null);
assert.equal(bestRepsForWeight(null, 20), null);
assert.equal(bestRepsForWeight(undefined, 20), null);
// an empty weight field is what the input is while the user is mid-typing
for (const bad of [NaN, Infinity, -Infinity, undefined, null, "", "20", {}]) {
	assert.equal(bestRepsForWeight(history, bad), null, `weight ${JSON.stringify(bad)}`);
}
// unloaded rows (weight 0 is what a set saves as before you type) are not
// buckets, and 20 kg is above 10 rather than below it
assert.equal(bestRepsForWeight([{ weight: 0, reps: 20 }, { weight: 20, reps: 5 }], 10), null);

const historyBefore = structuredClone(history);
bestRepsForWeight(history, 22.5);
bestRepsForWeight(history, 25);
assert.deepEqual(history, historyBefore);

console.log("workout math OK");
