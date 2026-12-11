// Celebration tier checks: run with `node tests/celebration-tier.test.mjs`
// (or `node --test`). Pure function, so nothing here touches window,
// AudioContext or a canvas — the effects are not asserted, the ranking is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tierFor, isRaise } from "../src/lib/celebration/tier.js";
import { notesFor } from "../src/lib/sfx.js";

// `streak` is the streak INCLUDING the check being celebrated, which is what
// the caller bumps optimistically before calling. `allTimeBest`/`last14` are
// the state BEFORE the change, or a new best can never be one.
function bool(change = {}, context = {}) {
	return tierFor({
		habit: { habit_type: "boolean" },
		context: { streak: 1, weekComplete: false, incompleteAfter: 2, habitsTotal: 3, ...context },
		change: { isToday: true, ...change },
	});
}

function num(value, context = {}) {
	return tierFor({
		habit: { habit_type: "number" },
		context: { allTimeBest: null, last14: [], ...context },
		change: { value, isToday: true },
	});
}

function tim(seconds, context = {}) {
	return tierFor({
		habit: { habit_type: "timer", timer_duration_seconds: 1800 },
		context: { allTimeBest: null, last14: [], ...context },
		change: { seconds, isToday: true },
	});
}

test("boolean: a check made today always sounds, backfill stays at the floor", () => {
	// A streak under 2 used to land on tier 1, the thinnest chime in the app — at exactly
	// the moment a brand-new habit needs the most encouragement.
	assert.deepEqual(bool({}, { streak: 1 }), { tier: 2, kind: "check" });
	assert.deepEqual(bool({}, { streak: 0 }), { tier: 2, kind: "check" });
	assert.deepEqual(bool({}, { streak: undefined }), { tier: 2, kind: "check" });
	// backfill: whole screen must not be taken over by a cell filled for Tuesday
	assert.deepEqual(
		bool({ isToday: false }, { streak: 30, weekComplete: true, incompleteAfter: 0 }),
		{ tier: 1, kind: "check" },
	);
	// ...and a backfilled fresh habit is still the floor, not the new default
	assert.deepEqual(bool({ isToday: false }, { streak: 1 }), { tier: 1, kind: "check" });
});

test("boolean: streak bands 2-6 / 7-29 / >=30", () => {
	assert.equal(bool({}, { streak: 2 }).tier, 2);
	assert.equal(bool({}, { streak: 6 }).tier, 2);
	assert.equal(bool({}, { streak: 7 }).tier, 3);
	assert.equal(bool({}, { streak: 29 }).tier, 3);
	assert.equal(bool({}, { streak: 30 }).tier, 4);
	assert.equal(bool({}, { streak: 31 }).tier, 3);
	assert.equal(bool({}, { streak: 99 }).tier, 3);
	assert.equal(bool({}, { streak: 100 }).tier, 4);
	assert.equal(bool({}, { streak: 365 }).tier, 4);
	assert.deepEqual(bool({}, { streak: 30 }), { tier: 4, kind: "milestone" });
});

test("boolean: week and day jackpots, and milestone wins over them", () => {
	assert.deepEqual(bool({}, { streak: 3, weekComplete: true }), { tier: 4, kind: "week" });
	assert.deepEqual(
		bool({}, { streak: 3, incompleteAfter: 0, habitsTotal: 3 }),
		{ tier: 4, kind: "day" },
	);
	assert.deepEqual(
		bool({}, { streak: 30, weekComplete: true, incompleteAfter: 0 }),
		{ tier: 4, kind: "milestone" },
	);
	// one more habit still open is not "day done"
	assert.equal(bool({}, { streak: 3, incompleteAfter: 1 }).kind, "check");
	// a single-habit user would otherwise get confetti every single day
	assert.deepEqual(
		bool({}, { streak: 3, incompleteAfter: 0, habitsTotal: 1 }),
		{ tier: 2, kind: "check" },
	);
});

test("number: cold start is T2, not confetti", () => {
	assert.deepEqual(num(5), { tier: 2, kind: "value" });
	assert.deepEqual(num(5, { allTimeBest: null, last14: [] }), { tier: 2, kind: "value" });
});

test("number: a new all-time best is the jackpot, at any level", () => {
	assert.deepEqual(num(11, { allTimeBest: 10, last14: [5, 6, 7] }), { tier: 4, kind: "best" });
	// a PR is a PR even when the day still runs below your average
	assert.deepEqual(num(11, { allTimeBest: 10, last14: [20, 22, 21] }), { tier: 4, kind: "best" });
	// matching the record is not beating it
	assert.equal(num(10, { allTimeBest: 10, last14: [10, 10, 10] }).tier, 1);
	// zero history with a zero record still lets a real number win
	assert.deepEqual(num(5, { allTimeBest: 0, last14: [0, 0] }), { tier: 4, kind: "best" });
});

test("number: ratio bands against the 14-day mean", () => {
	const at = (value) => num(value, { allTimeBest: 100, last14: [10, 10, 10] });
	assert.equal(at(10).tier, 1); // a met day
	assert.equal(at(12).tier, 1); // 1.2x: under the 1.25 band
	assert.equal(at(13).tier, 2); // 1.3x
	assert.equal(at(17).tier, 2); // 1.7x
	assert.equal(at(18).tier, 3); // 1.8x
	assert.equal(at(40).tier, 3);
});

test("number: the ratio needs an absolute +1 too", () => {
	// 1.67x on a habit averaging 1.2 a day is noise, not a blowout
	assert.equal(num(2, { allTimeBest: 50, last14: [1, 1, 2, 1] }).tier, 1);
	// the same ratio with a real delta is a blowout
	assert.equal(num(3, { allTimeBest: 50, last14: [1, 1, 2, 1] }).tier, 3);
	// delta of exactly 1 is enough, and 1.25x is the band edge
	assert.equal(num(5, { allTimeBest: 50, last14: [4, 4, 4] }).tier, 2);
});

test("number: last14 gaps are ignored, not counted as zero days", () => {
	const value = num(15, { allTimeBest: 100, last14: [10, null, undefined, 10] });
	assert.equal(value.tier, 2);
});

test("timer: ratio to the target, 25% and 75% edges", () => {
	assert.equal(tim(60).tier, 1); // first run ever, but 3% of target: still the floor
	assert.equal(tim(100).tier, 1); // 5.5%: never nothing, but floor
	assert.equal(tim(449).tier, 1); // 24.9%
	assert.equal(tim(450).tier, 2); // 25% exactly
	assert.equal(tim(1349).tier, 2); // 74.9%
	assert.equal(tim(1350).tier, 3); // 75% exactly
	assert.equal(tim(1800).tier, 3); // target hit
});

test("timer: new best duration is the jackpot", () => {
	assert.deepEqual(tim(3600, { allTimeBest: 1800 }), { tier: 4, kind: "best" });
	assert.equal(tim(1800, { allTimeBest: 1800 }).tier, 3); // matching is not beating
	// cold start only means something when there is no target to measure against
	const coldNoTarget = tierFor({
		habit: { habit_type: "timer", timer_duration_seconds: null },
		context: { allTimeBest: null, last14: [] },
		change: { seconds: 600, isToday: true },
	});
	assert.deepEqual(coldNoTarget, { tier: 2, kind: "value" });
});

test("timer: no target falls back to history bands in minutes", () => {
	const noTarget = (seconds) =>
		tierFor({
			habit: { habit_type: "timer", timer_duration_seconds: null },
			context: { allTimeBest: 7200, last14: [600, 600, 600] },
			change: { seconds, isToday: true },
		});
	assert.equal(noTarget(600).tier, 1);
	assert.equal(noTarget(900).tier, 2); // 1.5x
	assert.equal(noTarget(1200).tier, 3); // 2x
	// a 60 s delta on a 10-minute habit is not a blowout
	assert.equal(noTarget(660).tier, 1);
});

test("always a usable answer, and inputs are not mutated", () => {
	const context = { streak: 7, weekComplete: false, incompleteAfter: 2, habitsTotal: 3 };
	const habit = { habit_type: "boolean" };
	const change = { isToday: true };
	const before = structuredClone({ context, habit, change });
	const out = tierFor({ habit, context, change });
	assert.deepEqual({ context, habit, change }, before);
	assert.ok(out.tier >= 1 && out.tier <= 4);
	assert.equal(typeof out.kind, "string");
	// junk in, floor out — never a throw on the check-off path
	assert.deepEqual(
		tierFor({ habit: {}, context: {}, change: {} }),
		{ tier: 1, kind: "check" },
	);
});

test("chimes: every tier is a bell, and the ladder never inverts", () => {
	// The floor was a single tone, which reads as a UI tick rather than a reward. Pin the
	// shape here so it cannot quietly regress while the notes themselves stay tunable.
	for (const tier of [1, 2, 3, 4]) {
		assert.ok(notesFor(tier).length >= 2, `tier ${tier} must not be a single note`);
	}
	// more celebration must not mean fewer notes
	for (const tier of [2, 3, 4]) {
		assert.ok(
			notesFor(tier).length >= notesFor(tier - 1).length,
			`tier ${tier} has fewer notes than tier ${tier - 1}`,
		);
	}
	// unknown tier falls back to the floor instead of throwing
	assert.deepEqual(notesFor(99), notesFor(1));
});

test("isRaise: only a higher number counts", () => {
	assert.equal(isRaise(null, 5), true);
	assert.equal(isRaise(undefined, 5), true);
	assert.equal(isRaise(5, 6), true);
	assert.equal(isRaise(5, 5), false);
	assert.equal(isRaise(5, 4), false);
	assert.equal(isRaise(5, null), false);
});
