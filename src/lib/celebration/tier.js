// Which celebration a check-off earns. Pure: no window, no canvas, no clock, so the
// table can be tested with plain `node tests/celebration-tier.test.mjs` while the
// effects that render it stay free to change.
//
// The caller owns the "optimistic" half of the deal: `streak`/`allTimeBest`/`last14`
// arrive as they will be AFTER the change (or, for number/timer, the record it has to
// beat — see allTimeBest below), so nothing here waits on a network round trip.

const MILESTONES = new Set([30, 100, 365]);

// A ratio alone ranks noise as a blowout: a habit averaging 1.2 a day "beating" its
// average by 1.67x is a normal Tuesday. Both bands therefore need a real absolute step.
const MIN_DELTA_NUMBER = 1;
const MIN_DELTA_SECONDS = 60;

export const KINDS = ["check", "milestone", "week", "day", "value", "best"];

function mean(values) {
	const nums = (values || []).filter((v) => typeof v === "number" && Number.isFinite(v));
	if (nums.length === 0) return null;
	let sum = 0;
	for (const n of nums) sum += n;
	return sum / nums.length;
}

function hasHistory(values) {
	return (values || []).some((v) => typeof v === "number" && Number.isFinite(v));
}

function ratioTier(value, baseline, minDelta) {
	if (baseline === null || baseline <= 0) return 1;
	const delta = value - baseline;
	if (delta < minDelta) return 1;
	const ratio = value / baseline;
	if (ratio >= 1.75) return 3;
	if (ratio >= 1.25) return 2;
	return 1;
}

function booleanTier(context, change) {
	// A cell filled for last Tuesday is bookkeeping, not an achievement — it must not
	// own the screen, or backfilling a month reads as a month of parties.
	if (change.isToday === false) return { tier: 1, kind: "check" };

	const streak = Number(context.streak) || 0;
	// Precedence, not accumulation: only one jackpot renders, and the rarest one wins.
	if (streak >= 30 && MILESTONES.has(streak)) return { tier: 4, kind: "milestone" };
	if (context.weekComplete) return { tier: 4, kind: "week" };
	// habitsTotal 1 would fire confetti every single day for a one-habit user, which is
	// the opposite of a celebration.
	if (context.incompleteAfter === 0 && Number(context.habitsTotal) >= 2) {
		return { tier: 4, kind: "day" };
	}

	if (streak >= 7) return { tier: 3, kind: "check" };
	// A yes/no check made today is never the floor. The floor's thin single note landed
	// hardest on a brand-new habit — streak under 2 is when encouragement matters most,
	// so a fresh habit sounded *less* rewarded than a week-old one. Backfill above keeps
	// tier 1 for the same reason it always did: bookkeeping is not an achievement.
	return { tier: 2, kind: "check" };
}

function historyTier(value, context, minDelta) {
	// Strictly greater: matching your record is not setting one, and re-saving a value
	// must not re-fire the jackpot.
	const best = context.allTimeBest;
	if (typeof best === "number" && Number.isFinite(best) && value > best) {
		return { tier: 4, kind: "best" };
	}
	// First number this habit has ever had. Nice moment, not confetti.
	if (!hasHistory(context.last14) && !(typeof best === "number")) {
		return { tier: 2, kind: "value" };
	}
	return { tier: ratioTier(value, mean(context.last14), minDelta), kind: "value" };
}

export function tierFor({ habit, context = {}, change = {} }) {
	const type = habit?.habit_type;

	if (type === "boolean") return booleanTier(context, change);

	if (type === "number") {
		const value = Number(change.value);
		if (!Number.isFinite(value)) return { tier: 1, kind: "value" };
		return historyTier(value, context, MIN_DELTA_NUMBER);
	}

	if (type === "timer") {
		const seconds = Number(change.seconds);
		if (!Number.isFinite(seconds) || seconds <= 0) return { tier: 1, kind: "value" };

		const best = context.allTimeBest;
		if (typeof best === "number" && Number.isFinite(best) && seconds > best) {
			return { tier: 4, kind: "best" };
		}

		const target = Number(habit.timer_duration_seconds);
		// Target is the natural yardstick for a timer, so it outranks the cold-start
		// courtesy: 100 s against a 30-minute target is the floor on your first run too.
		if (Number.isFinite(target) && target > 0) {
			const ratio = seconds / target;
			if (ratio >= 0.75) return { tier: 3, kind: "value" };
			if (ratio >= 0.25) return { tier: 2, kind: "value" };
			// A 4-second stop is not a failure, but it is not an achievement either.
			return { tier: 1, kind: "value" };
		}

		// First run ever on a habit saved without a target. Nice moment, not confetti.
		if (!hasHistory(context.last14) && !(typeof best === "number")) {
			return { tier: 2, kind: "value" };
		}
		// The 14-day mean is the fallback yardstick only when the habit has no target.
		return { tier: ratioTier(seconds, mean(context.last14), MIN_DELTA_SECONDS), kind: "value" };
	}

	// Unknown habit type: still answer, never throw on the check-off path.
	return { tier: 1, kind: "check" };
}

// Number habits overwrite (habit, date), so an edit that lowers a day must stay silent
// while one that raises it is the same moment as first logging it.
export function isRaise(previous, next) {
	if (typeof next !== "number" || !Number.isFinite(next)) return false;
	if (typeof previous !== "number" || !Number.isFinite(previous)) return previous === null || previous === undefined;
	return next > previous;
}
