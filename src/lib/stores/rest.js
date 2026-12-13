// One rest countdown for the whole app, in a module singleton rather than in
// component state: the day view that arms it can unmount (History tab, a nav,
// a drawer) while the countdown still has minutes to run, and the mobile bar
// and the desktop rail both want to show the same clock. A component-local
// timer dies with the view; this one survives, and any number of components can
// render it at once.
//
// Nothing here touches window/navigator/document directly. The one exception is
// `rest-native.js`, which hands the deadline to the Android app's native countdown and is
// a no-op everywhere else — SSR and `node --test` included. The sound, the vibration and
// the notification still stay in the caller's `onExpire` hook, because only the component
// can own an AudioContext or ask the browser for a permission.
import { derived, writable } from "svelte/store";
import { createRestTimer } from "../rest-timer.js";
import {
	armRestNative,
	disarmRestNative,
	nudgeRestNative,
	restNativeAvailable,
	restNativeDeadlineMs,
} from "../rest-native.js";

const DEFAULT_DURATION = 180; // same default rest-timer ships with

const num = (v) => (typeof v === "number" ? v : Number(v));
const positive = (v) => Number.isFinite(num(v)) && num(v) > 0;

// Live settings. createRestTimer captures its duration/onExpire at
// construction, so the instance is never rebuilt on a settings change — the
// hooks below re-read this object when they fire instead.
//
// `notify` is the same workout switch `rest-notify.js` keeps a copy of for the web path:
// the store must not import that module (it pulls in `$app/paths`, and these stores are
// imported by plain node tests), so each side holds its own.
const settings = { duration: DEFAULT_DURATION, sound: true, vibrate: true, notify: false, onExpire: null };

// What the current rest was started from, carried to the expiry hook so the notification
// can name the next lift. Not a setting: it belongs to this run, not to the user.
let label = null;

let timer = null;

// Exactly what a fresh timer's state() returns, so nothing has to special-case
// a rest that has never been started.
export const restState = writable({
	status: "idle",
	remaining: 0,
	duration: DEFAULT_DURATION,
	startedAt: null,
	endsAt: null,
});

// The line and the digits must never disagree, so progress comes from the same
// ceil'd `remaining` the mm:ss shows: a 1/duration step per elapsed second,
// which is how often the countdown repaints anyway.
export const restProgress = derived(restState, (s) => {
	if (s.status === "done") return 1;
	if (s.status === "idle" || !positive(s.duration)) return 0;
	return Math.min(1, Math.max(0, 1 - s.remaining / s.duration));
});

export const restActive = derived(restState, (s) => s.status === "running" || s.status === "paused");

function publish(state) {
	// stop() rewinds `duration` to the length baked in when this timer was
	// built, which a later configureRest() may have changed. The idle bar is
	// hidden, but a stale length would still misreport the next bare startRest().
	const snapshot = state.status === "idle" ? { ...state, duration: settings.duration } : state;
	restState.set(snapshot);
	syncNative(snapshot);
}

// Key of the last thing the native countdown was told. A live break repaints once a
// second, and crossing the JS↔native boundary once a second for a clock that only moves
// on a nudge is how a bridge ends up costing the page its frame time.
let nativeKey = "";

function syncNative(state) {
	const key = `${state.status}:${state.endsAt ?? ""}:${settings.notify ? 1 : ""}`;
	if (key === nativeKey) return;
	nativeKey = key;
	// The break-end switch governs the native path too, so phone and desktop answer the
	// same setting instead of two different ones.
	if (!settings.notify) {
		disarmRestNative();
		return;
	}
	armRestNative(state, { label, sound: settings.sound, vibrate: settings.vibrate });
}

// Built on first use, never at module eval: SSR imports this file on the server
// too, and an idle countdown needs no armed scheduler callback.
function ensure() {
	if (!timer) {
		timer = createRestTimer({
			duration: settings.duration,
			onChange: publish,
			// onExpire rather than createRestTimer's `notify`: the beep and the
			// vibrate live in the component, and they get the switches as they
			// are when the countdown lands, not as they were when it was built.
			onExpire: (state) =>
				settings.onExpire?.(state, {
					sound: settings.sound,
					vibrate: settings.vibrate,
					seconds: state.duration,
					// only present when there is one, so a rest with no label still gets
					// exactly the flags shape it always had
					...(label ? { label } : {}),
					// in the Android build the native service has already alerted by the time
					// this runs, so the page must not beep over it — see `rest-native.js`
					native: restNativeAvailable(),
				}),
		});
	}
	return timer;
}

/**
 * Push the workout settings (from GET /api/workout/settings) up to the clock.
 * Partial is fine — `undefined` leaves a setting alone. `onExpire(state, flags)`
 * is the caller's side-effect hook; pass null to clear it. Never starts or
 * resets a running rest.
 */
export function configureRest(next = {}) {
	if (positive(next.duration)) settings.duration = num(next.duration);
	if (typeof next.sound === "boolean") settings.sound = next.sound;
	if (typeof next.vibrate === "boolean") settings.vibrate = next.vibrate;
	if (typeof next.notify === "boolean") settings.notify = next.notify;
	if ("onExpire" in next) settings.onExpire = typeof next.onExpire === "function" ? next.onExpire : null;
	// A paused or running rest keeps its clock: settings arriving mid-rest are
	// no reason to restart the countdown the user is waiting on. Only an idle
	// snapshot gets republished, so it shows the length a later bare start uses.
	if (timer && timer.state().status === "idle") publish(timer.state());
}

export function startRest(seconds, restLabel) {
	label = typeof restLabel === "string" && restLabel.trim() ? restLabel.trim() : null;
	// The timer's own default length is frozen at construction, so the store
	// always hands over the configured one for a bare call.
	ensure().start(seconds ?? settings.duration);
}

export function stopRest() {
	label = null;
	ensure().stop();
}

export function pauseRest() {
	ensure().pause();
}

export function resumeRest() {
	ensure().resume();
}

export function nudgeRest(deltaSeconds) {
	ensure().add(deltaSeconds);
	// The page only wins the argument if it makes it: the native countdown holds its own
	// deadline, and a +30s that never reaches it means the alert lands 30s early.
	if (settings.notify) nudgeRestNative(deltaSeconds);
}

/**
 * Take the deadline from the native countdown when the two disagree, which is the one-way
 * door of the handover: a +30s tapped on the notification lands while this page's timers
 * are frozen, and the page would otherwise re-arm its own shorter break the moment it is
 * back. Only a believable gap is adopted — a deadline left over from a break that ended
 * days ago must never shorten one that is live.
 */
export function adoptNativeRest(maxGapMs = 30 * 60_000) {
	const ms = restNativeDeadlineMs();
	const live = timer?.state();
	if (!ms || !live || live.status !== "running" || !live.endsAt) return false;
	const gap = ms - live.endsAt;
	if (Math.abs(gap) < 2000 || Math.abs(gap) > maxGapMs) return false;
	nudgeRest(Math.round(gap / 1000));
	return true;
}
