import dayjs from "dayjs";
import { derived, get, writable } from "svelte/store";
import { base } from "$app/paths";
import { send } from "./sync.js";

export const groupsStore = writable([]);

// fire-and-forget: google latency/errors must never block or break the timer
export function postCalendarEvent(habit, event, durationSeconds) {
	fetch(`${base}/api/calendar?action=timer`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ habit, event, durationSeconds }),
	}).catch(() => {});
}

export const habitsStore = derived(groupsStore, ($groups) => {
	return $groups.flatMap((g) => g.habits);
});

export const weekSummaryStore = writable("");

export const hideCompletedStore = writable(false);

export const weekDataStore = writable([]); // { habitId: [ { date, duration_seconds, value }, ... ] }

// Caps hand-mirrored with ws-server.js — that file ships without src/, so it
// cannot import this one.
export const MAX_SESSION_SECONDS = 6 * 60 * 60;

// server clock − our clock, from the last server-stamped state. A run can be
// started by a phone / rofi / laptop and stopped by any other client, and their
// wall clocks disagree (skew, suspend, NTP jumps). That disagreement used to be
// written straight into sessions.duration_seconds.
let serverOffsetMs = 0;
let startedHere = false; // start pressed in THIS page, not restored from timer:sync
let reAnnounced = false; // already told a server that forgot our run about it
let stopInFlight = false; // a stop is mid-flight; a second tap must not post again

export const timerStore = writable({
	activeHabitId: null,
	name: null,
	mode: "stopwatch",
	elapsed: 0,
	running: false,
	startTime: null,
	elapsedBefore: 0,
	// server-assigned identity of this run + when the server saw it start. Both
	// come from the server only; a client echoing them back is stripped there.
	runKey: null,
	serverStartMs: null,
});

// Same identity formula as runKeyOf() in ws-server.js. Derived from state every
// client shares, so N clients stopping one run collide on a single
// sessions.run_key instead of writing N sessions.
export function runKeyOf(state) {
	if (!state?.running) return null;
	const who = state.activeHabitId ?? state.name ?? "none";
	return `${who}:${state.startTime ?? "none"}:${state.elapsedBefore ?? 0}`;
}

// The one elapsed calculation every display and every save must use.
timerStore.elapsedSeconds = (state = get(timerStore)) => {
	if (!state) return 0;
	if (state.serverStartMs) {
		const s = Math.floor((Date.now() + serverOffsetMs - state.serverStartMs) / 1000);
		if (Number.isFinite(s) && s >= 0) return Math.min(s, MAX_SESSION_SECONDS);
	}
	if (!state.startTime) return state.elapsedBefore || 0;
	return Math.max(0, Math.floor((Date.now() - state.startTime) / 1000) + (state.elapsedBefore || 0));
};

// Uncapped: the save guard needs to SEE an absurd value to refuse it. Never
// negative — a clock jump backwards can put the server's start in our future, and
// a negative run used to mean "POST nothing, report success".
function elapsedUncapped(state, serverElapsed) {
	if (Number.isFinite(serverElapsed)) return Math.max(0, Math.floor(serverElapsed));
	if (state.serverStartMs) {
		const s = Math.floor((Date.now() + serverOffsetMs - state.serverStartMs) / 1000);
		if (Number.isFinite(s)) return Math.max(0, s);
	}
	if (!state.startTime) return Math.max(0, state.elapsedBefore || 0);
	return Math.max(0, Math.floor((Date.now() - state.startTime) / 1000) + (state.elapsedBefore || 0));
}

timerStore.begin = ({ activeHabitId = null, name = null }) => {
	startedHere = true;
	reAnnounced = false;
	// a stop whose cleanup never ran must not swallow this run too
	stopInFlight = false;
	timerStore.update((v) => ({
		...v,
		activeHabitId,
		name,
		elapsed: 0,
		running: true,
		startTime: Date.now(),
		elapsedBefore: 0,
		// this is a new run: drop any previous run's stamps before they can
		// be charged to it
		runKey: null,
		serverStartMs: null,
	}));
};

// Ad-hoc timer: not a habit, no session row — calendar only (pseudo id -1,
// truthy so the route's `if (!habit?.id)` guard passes; no real habit has id -1).
timerStore.startQuick = (name) => {
	const trimmed = (name || "").trim();
	if (!trimmed) return;
	timerStore.begin({ name: trimmed });
	postCalendarEvent({ id: -1, description: trimmed }, "start");
	send({ type: "timer:update", data: get(timerStore) });
};

// Returns { elapsed, saved, reason }. Callers must not paint or announce a
// duration that was not saved.
timerStore.stop = async ({ serverElapsed } = {}) => {
	const state = get(timerStore);
	if (!state?.running) return { elapsed: 0, saved: false, reason: "not-running" };
	if (stopInFlight) return { elapsed: 0, saved: false, reason: "already-stopping" };
	stopInFlight = true;

	const elapsed = elapsedUncapped(state, serverElapsed);
	const habits = get(habitsStore);
	const habit = habits.find((h) => h.id === state.activeHabitId);
	const isQuick = !habit && state.activeHabitId == null && !!state.name;
	const runKey = state.runKey ?? runKeyOf(state);

	// Reset before anything can await: the UI must stop showing ⏹ (and stop
	// accepting a second press) the instant the user commits to stopping.
	timerStore.set({
		activeHabitId: null,
		name: null,
		mode: state.mode,
		elapsed: 0,
		running: false,
		startTime: null,
		elapsedBefore: 0,
		runKey: null,
		serverStartMs: null,
	});
	startedHere = false;
	// its own send can throw on a backpressured socket; that must not strand
	// stopInFlight (every later stop would answer "already-stopping") nor skip the
	// session POST below
	try {
		send({
			type: "timer:update",
			data: get(timerStore),
			sessionDate: dayjs().format("YYYY-MM-DD"),
		});
	} catch (e) {
		console.error("timer: state broadcast dropped", e);
	}

	try {
		if (elapsed > MAX_SESSION_SECONDS) {
			// the timer state was stale/skewed — writing it would corrupt the
			// habit's day, so drop it and tell the user. Deliberately no calendar
			// event either: the point is that this duration did not happen.
			console.error(
				`timer: refusing to save ${elapsed}s for ${habit?.description ?? state.name} (cap ${MAX_SESSION_SECONDS}s)`,
			);
			return { elapsed, saved: false, reason: "too-long" };
		}

		if (elapsed <= 0 && habit) {
			// Nothing tracked for the habit, and a client whose state was already
			// stopped must not claim the run_key before the client that knows the
			// duration. A quick timer still gets its calendar stop below, or its
			// start event would hang open.
			return { elapsed, saved: false, reason: "nothing-tracked" };
		}

		if (habit) {
			const res = await fetch(`${base}/api/sessions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					habitId: habit.id,
					date: dayjs().format("YYYY-MM-DD"),
					durationSeconds: elapsed,
					runKey,
				}),
			});
			// fetch resolves on 4xx/5xx: without this a dead server reported a saved
			// session, and the row the UI marked complete would not exist
			if (!res.ok) throw new Error(`sessions POST ${res.status}`);
			send({ type: "sessions:update" });
			window.dispatchEvent(new CustomEvent("sync:sessions"));
			postCalendarEvent({ id: habit.id, description: habit.description }, "stop", elapsed);
		} else if (isQuick) {
			postCalendarEvent({ id: -1, description: state.name }, "stop", elapsed);
		}

		return { elapsed, saved: true, reason: "saved" };
	} catch (e) {
		console.error("Failed to save session:", e);
		return { elapsed, saved: false, reason: "error" };
	} finally {
		stopInFlight = false;
	}
};

// Apply server state. Returns true if applied, "reannounce" if the server is
// unaware of a run we started here and we should re-announce instead.
// `remote: false` means this is our own outgoing message being dispatched
// locally, whose `serverNow` is of arbitrary age.
timerStore.acceptRemote = (data, { isSync = false, remote = true } = {}) => {
	if (!data) return false;
	if (remote && typeof data.serverNow === "number") serverOffsetMs = data.serverNow - Date.now();

	// A run started in this page must not be wiped by a server that never got the
	// start (it was sent while the socket was still CONNECTING), nor by a stale
	// snapshot of a different run: re-announce ours and let the server stamp it.
	const local = get(timerStore);
	if (isSync && local.running && startedHere && !reAnnounced) {
		if (runKeyOf(data) !== runKeyOf(local)) {
			reAnnounced = true;
			return "reannounce";
		}
	}

	// Once the server has acknowledged our run, drop the latch: a second bout of
	// server amnesia (a restart, the ghost TTL) should be corrected again rather
	// than silently replacing a live run with STOPPED for the rest of its life.
	if (local.running && runKeyOf(data) === runKeyOf(local)) reAnnounced = false;

	timerStore.set({ ...data, elapsed: data.elapsed ?? 0 });
	return true;
};

// How long the run has been going, as claimed to a server that has never seen
// it — kept under the cap so a stale local state can't buy back a huge run.
timerStore.claimedElapsed = () => {
	const state = get(timerStore);
	return Math.max(0, Math.min(MAX_SESSION_SECONDS, Math.floor(timerStore.elapsedSeconds(state))));
};
