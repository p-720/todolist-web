// The break countdown for the Pomotasker Android app: a WebView of this page with a
// native foreground service behind the `Pomo` JS bridge (`app/src/main/java/.../TimerService.kt`).
//
// Why the countdown has to leave the page at all: Android stops servicing a hidden app's
// timers, so a break armed right before the phone goes into a pocket fires late or never,
// and a WebView raises no system notification by any route — no ServiceWorker registration,
// and `new Notification()` is not constructible there. So the deadline is handed to the
// service, which owns the tray countdown and the "Break over" alert with the screen off.
//
// Every entry point no-ops when the bridge is absent, so the rest store can call this
// blindly under SSR, under `node --test`, and in a desktop browser.

function bridge() {
	if (typeof window === "undefined") return null;
	const p = window.Pomo;
	return typeof p?.restArm === "function" ? p : null;
}

/** Whether this page is running inside the Android app rather than a browser. */
export function restNativeAvailable() {
	return bridge() !== null;
}

/**
 * Hand the live break to the native countdown. `state` is a rest-timer snapshot; `label`
 * names the next lift in the alert, and `sound` / `vibrate` are the user's own workout
 * switches, carried down so the phone obeys the same settings the page does.
 */
export function armRestNative(state, { label = null, sound = true, vibrate = true } = {}) {
	const b = bridge();
	if (!b) return false;
	if ((state.status === "running" || state.status === "paused") && state.endsAt > 0) {
		b.restArm(state.endsAt, label ?? "", sound, vibrate);
		return true;
	}
	b.restDisarm();
	return false;
}

export function disarmRestNative() {
	bridge()?.restDisarm();
}

/** Push a ±30s nudge made in the page down to the native countdown. */
export function nudgeRestNative(seconds) {
	bridge()?.restNudge(seconds);
}

/**
 * The deadline the service is counting to, in epoch ms, or null when nothing is armed.
 * The readback exists for `adoptNativeRest()`: a nudge tapped on the notification cannot
 * reach JavaScript, so the page has to ask rather than assume its own clock still wins.
 */
export function restNativeDeadlineMs() {
	const b = bridge();
	if (!b?.restDeadlineMs) return null;
	const ms = b.restDeadlineMs();
	return typeof ms === "number" && ms > 0 ? ms : null;
}
