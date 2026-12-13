// The system notification at the end of a rest, on its own rather than in the rest store:
// that store holds no window/navigator at all so the one countdown works under SSR, and a
// notification needs a browser permission state a countdown has no business owning.
import { base } from "$app/paths";
import { restNativeAvailable } from "./rest-native.js";

const TITLE = "Break over";
// One tag for every break: the next one replaces this notification instead of stacking a
// pile of them over the day.
const TAG = "rest-end";

let enabled = false;

/** Push the `restNotify` row down to the notifier. `undefined` leaves it as it was. */
export function configureRestNotify(on) {
	if (typeof on === "boolean") enabled = on;
}

/**
 * `label` is what the user was resting from, carried here by the expiry flags so the body
 * can name the next lift. Never throws: a break that cannot announce itself still ended,
 * and the beep and the buzz have already run by the time this is called.
 */
export function notifyRestEnd(label) {
	// The Android build alerts itself, properly: the app's foreground service has been
	// counting this break since it was armed and raises the notification, the sound and the
	// buzz with the screen off. Doing it again here would be a double alert for one break.
	if (restNativeAvailable()) return;
	// The honest limit, here rather than in the copy: only JavaScript still running can raise a
	// web notification — an open or backgrounded tab yes, one the OS killed no. That is not
	// fixable from here; it needs the countdown itself to move into the worker.
	if (!enabled || typeof Notification === "undefined" || Notification.permission !== "granted") return;
	const opts = {
		body: label ? `Back to ${label} — next set when you're ready` : "Next set when you're ready",
		icon: `${base}/icons/icon-192.png`,
		tag: TAG,
	};
	// getRegistration() rather than `ready`: ready waits on a controller a first visit may
	// never settle on, and a notification two minutes late is worse than none. Android also
	// only takes this path seriously; the constructor stays the desktop-with-no-worker fallback.
	navigator.serviceWorker
		?.getRegistration?.()
		.then((reg) => (reg ? reg.showNotification(TITLE, opts) : new Notification(TITLE, opts)))
		.catch(() => {
			try {
				new Notification(TITLE, opts);
			} catch {
				/* nothing left to ask */
			}
		});
}
