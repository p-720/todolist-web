// The check-off celebration: one place that decides how loud a moment was, plays it, and
// keeps the tier cache honest. Call sites pass what they just did; everything else (which
// tier, whether the jackpot already fired today) is decided here.
import { get, writable } from "svelte/store";
import dayjs from "dayjs";
import { base } from "$app/paths";
import { habitsStore, weekDataStore } from "$lib/stores/timer.js";
import { tierFor } from "$lib/celebration/tier.js";
import { burst } from "$lib/celebration/particles.js";
import { dayState, weekDates } from "$lib/habit-state.js";
import { celebrateBuzz, chime } from "$lib/sfx.js";

export const celebrationStore = writable({ loaded: false, sound: true, context: {} });

// Jackpots are once per habit per day per kind. Unchecking and rechecking must not let
// anyone farm confetti, but the chime still plays — it is the acknowledgement.
const latched = new Set();

// Habit ids this client has completed today, ahead of the week feed refetch. Without it a
// second check in the same second still sees the first habit as open (the week rows only
// arrive on the next loadData) and the "day is done" jackpot never fires.
const doneToday = new Set();

function today() {
	return dayjs().format("YYYY-MM-DD");
}

export async function loadCelebration() {
	// The server can't know which day it is on this device.
	const res = await fetch(`${base}/api/celebrations?date=${today()}`);
	if (!res.ok) return;
	const data = await res.json();
	celebrationStore.set({
		loaded: true,
		sound: data.sound !== false,
		context: data.context || {},
	});
}

export async function setCelebrationSound(on) {
	// Optimistic: a mute switch that lags behind the finger reads as broken.
	celebrationStore.update((s) => ({ ...s, sound: on }));
	try {
		const res = await fetch(`${base}/api/celebrations`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sound: on }),
		});
		if (!res.ok) return;
		const data = await res.json();
		celebrationStore.update((s) => ({ ...s, sound: data.sound !== false }));
	} catch {
		/* the next load reads the stored value back; a stale mute is not worth a retry */
	}
}

function rowsFor(week, habitId, date) {
	return week.filter((r) => r.habit_id === habitId && r.date === date);
}

function doneThatDay(habit, week, date) {
	if (date === today() && doneToday.has(habit.id)) return true;
	return dayState(habit, rowsFor(week, habit.id, date)).state === "complete";
}

function buildContext(habit, change) {
	const entry = get(celebrationStore).context[habit.id] || {};
	const week = get(weekDataStore);
	const context = {
		streak: Number(entry.streak) || 0,
		allTimeBest: entry.allTimeBest ?? null,
		last14: entry.last14 || [],
		todayDone: Boolean(entry.todayDone),
	};

	if (habit.habit_type === "boolean" && change.isToday !== false) {
		// The cached streak ends today when today is logged, and yesterday when it isn't.
		context.streak = context.todayDone ? context.streak : context.streak + 1;

		const habits = get(habitsStore);
		// "After this check": this habit is done by definition, so only the others count.
		context.incompleteAfter = habits.filter(
			(h) => h.id !== habit.id && !doneThatDay(h, week, today()),
		).length;
		context.habitsTotal = habits.length;

		const dates = weekDates(new Date());
		context.weekComplete = dates.every((d) => doneThatDay(habit, week, d));
	}

	return context;
}

function markBoolean(habitId) {
	celebrationStore.update((s) => {
		const entry = s.context[habitId];
		if (!entry) return s;
		const streak = entry.todayDone ? entry.streak : entry.streak + 1;
		return {
			...s,
			context: { ...s.context, [habitId]: { ...entry, streak, todayDone: true } },
		};
	});
}

function markHistory(habit, value) {
	const minValue = Number(habit.min_value);
	if (habit.habit_type === "number") {
		// A number only finishes its day once the day reaches the minimum.
		if (Number.isFinite(minValue) && value >= minValue) doneToday.add(habit.id);
		else doneToday.delete(habit.id);
	} else if (habit.habit_type === "timer") {
		const target = Number(habit.timer_duration_seconds);
		if (Number.isFinite(target) && target > 0 && value >= target) doneToday.add(habit.id);
		else doneToday.delete(habit.id);
	}

	celebrationStore.update((s) => {
		const entry = s.context[habit.id];
		if (!entry) return s;
		const last14 = [value, ...(entry.last14 || [])].slice(0, 14);
		const best =
			typeof entry.allTimeBest === "number" ? Math.max(entry.allTimeBest, value) : value;
		return { ...s, context: { ...s.context, [habit.id]: { ...entry, last14, allTimeBest: best } } };
	});
}

export function anchorFor(el) {
	if (typeof window === "undefined") return { x: 0, y: 0 };
	if (!el || typeof el.getBoundingClientRect !== "function") {
		return { x: window.innerWidth / 2, y: window.innerHeight * 0.4 };
	}
	const r = el.getBoundingClientRect();
	return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// The circle's own pop travels from here, not from the four call sites: the editors
// (number, manual time) never had a handle on the square, so a value saved from a sheet
// played the chime and skipped the animation.
function announcePop(habitId, date, tier) {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("celebrate:pop", { detail: { habitId, date, tier } }));
}

function reducedMotion() {
	return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

// Returns the tier it played (null when the habit is unknown). The caller only has to
// say what happened; the pop, the chime, the buzz and the confetti are all played here.
export function celebrate({ habit, change = {}, anchor = null }) {
	if (!habit) return null;

	// Marked before the ladder runs: a boolean check on today *is* the day being done.
	if (habit.habit_type === "boolean" && change.isToday !== false) doneToday.add(habit.id);

	const context = buildContext(habit, change);
	const result = tierFor({ habit, context, change });
	const date = change.date || today();
	const key = `${habit.id}|${date}|${result.kind}`;
	const repeat = latched.has(key);
	if (result.tier === 4) latched.add(key);

	announcePop(habit.id, date, result.tier);
	if (get(celebrationStore).sound) chime(result.tier);
	celebrateBuzz(result.tier);
	// A replayed jackpot gets no second fireworks display, but it does get its sound: the
	// tier is still true, only the confetti has been paid out today.
	if (result.tier >= 3 && !repeat && !reducedMotion()) {
		const point = anchor || anchorFor(null);
		burst({ tier: result.tier, x: point.x, y: point.y });
	}

	// Bump the cache now, or the next check in the same session re-reads yesterday's
	// numbers and ranks itself wrong.
	if (habit.habit_type === "boolean") {
		if (change.isToday !== false) markBoolean(habit.id);
	} else if (habit.habit_type === "number") {
		const value = Number(change.value);
		if (Number.isFinite(value)) markHistory(habit, value);
	} else if (habit.habit_type === "timer") {
		const seconds = Number(change.seconds);
		if (Number.isFinite(seconds)) markHistory(habit, seconds);
	}

	return result;
}

// Unchecking is not an achievement, but it must not look broken either.
export function uncelebrate({ habit, change = {}, anchor = null }) {
	if (!habit) return;
	announcePop(habit.id, change.date || today(), 1);
	celebrateBuzz(1);
	if (habit.habit_type === "boolean") {
		doneToday.delete(habit.id);
		celebrationStore.update((s) => {
			const entry = s.context[habit.id];
			if (!entry) return s;
			const streak = Math.max(0, (entry.streak || 0) - 1);
			return {
				...s,
				context: { ...s.context, [habit.id]: { ...entry, streak, todayDone: false } },
			};
		});
	}
}
