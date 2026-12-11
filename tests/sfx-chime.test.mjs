import assert from "node:assert";
import { chimeSpec, REST_BEEP_PEAK } from "../src/lib/sfx.js";
import { tierFor } from "../src/lib/celebration/tier.js";

// The chimes are pure data, so "does an ordinary yes/no check sound good" is answerable
// without an AudioContext. It is also the question that was answered wrongly twice, in
// two different tiers, so the test starts from the tier the code actually picks.

// Mirrors note(): linear ramp to peak over CHIME_RAMP, then an exponential decay to
// 0.0001 over the tier's length. Summed across notes, because partials that overlap add.
const RAMP = 0.02;
function envelope(peak, t, duration) {
	if (t <= 0) return 0;
	if (t < RAMP) return (peak * t) / RAMP;
	if (t >= duration) return 0.0001;
	return peak * (0.0001 / peak) ** ((t - RAMP) / (duration - RAMP));
}

/** Loudest simultaneous amplitude of the whole chime, in 1 ms steps. */
function combinedPeak(tier) {
	const { notes, length, peak } = chimeSpec(tier);
	let loudest = 0;
	for (let ms = 0; ms <= length * 1000; ms++) {
		let sum = 0;
		for (const [, offset] of notes) sum += envelope(peak, ms / 1000 - offset, length);
		loudest = Math.max(loudest, sum);
	}
	return Math.round(loudest * 1000) / 1000;
}

// Which tier an ordinary check actually lands on. Pinned, because the first fix here
// reworked tier 1 — the backfill sound — while every today-check was landing on tier 2.
const booleanHabit = { id: 1, habit_type: "boolean" };
const openDay = { streak: 0, todayDone: false, incompleteAfter: 30, habitsTotal: 31, weekComplete: false };
const everydayTier = tierFor({ habit: booleanHabit, context: openDay, change: { isToday: true } }).tier;
assert.strictEqual(everydayTier, 2, "an everyday yes/no check is tier 2 — the chime to fix");
const backfillTier = tierFor({ habit: booleanHabit, context: openDay, change: { isToday: false } }).tier;
assert.strictEqual(backfillTier, 1, "backfill is tier 1");

const everyday = chimeSpec(everydayTier);
const backfill = chimeSpec(backfillTier);

// The everyday sound is the most-heard chime in the app, so it needs body and a tail
// rather than a tick.
assert.ok(everyday.notes.length >= 3, `everyday chime needs body, got ${everyday.notes.length} note(s)`);
assert.ok(everyday.length >= 0.45, `everyday chime needs a tail, got ${everyday.length}s`);
assert.ok(everyday.peak > backfill.peak, "the everyday chime must be louder than backfill");

// Backfill stays a quiet acknowledgement: filling in last Tuesday is bookkeeping.
assert.ok(backfill.length <= 0.35, `backfill should stay short, got ${backfill.length}s`);

// A habit tap must never sound louder than a rest beep, and overlapping partials are the
// easy way to break that without touching a single number. Scope: the ordinary tiers.
// Tier 3/4 stack a chord on purpose (4 peaks at 0.36) — that is the jackpot, and beating
// the rest beep there is the point.
for (const tier of [1, 2]) {
	const peak = combinedPeak(tier);
	assert.ok(
		peak <= REST_BEEP_PEAK,
		`tier ${tier} peaks at ${peak}, over the ${REST_BEEP_PEAK} rest-beep budget`,
	);
}

// The ladder still climbs by note count and by length, with 4 the long one.
const counts = [1, 2, 3, 4].map((t) => chimeSpec(t).notes.length);
for (let i = 1; i < counts.length; i++) {
	assert.ok(counts[i] >= counts[i - 1], `note counts go backwards: ${counts}`);
}
const lengths = [1, 2, 3, 4].map((t) => chimeSpec(t).length);
for (let i = 2; i < lengths.length; i++) {
	assert.ok(lengths[i] >= lengths[i - 1], `a streak must not sound shorter than the day before it: ${lengths}`);
}
assert.ok(chimeSpec(4).length > chimeSpec(3).length, "tier 4 should be the long one");

// An unknown tier falls back to the floor rather than going silent.
assert.deepStrictEqual(chimeSpec(99).notes, backfill.notes);

console.log(
	`sfx chime: everyday=tier ${everydayTier} (${everyday.notes.length} notes, ${everyday.length}s, peak ${everyday.peak}), ` +
		`backfill=tier ${backfillTier} (${backfill.length}s, peak ${backfill.peak}); ` +
		`combined peaks ${[1, 2, 3, 4].map(combinedPeak).join(" / ")} under ${REST_BEEP_PEAK} for 1-2; ` +
		`lengths ${lengths.join("/")}`,
);
