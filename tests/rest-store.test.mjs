// Rest store checks: run with `node --test tests/rest-store.test.mjs`.
// The store owns a real createRestTimer and exposes no clock to swap out, so
// time-sensitive cases use short durations and real awaits, and every test
// stops the clock on the way out — a left-over armed heartbeat would keep the
// process alive long after the assertions passed.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { get } from "svelte/store";
import {
	configureRest,
	nudgeRest,
	pauseRest,
	restActive,
	restProgress,
	restState,
	resumeRest,
	startRest,
	stopRest,
} from "../src/lib/stores/rest.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const state = () => get(restState);
// Real clocks with fixed sleeps go flaky the moment another test file shares the box,
// so anything time-sensitive waits for the store to actually move and only then asserts.
async function waitFor(label, predicate, timeoutMs = 4000) {
	const until = Date.now() + timeoutMs;
	for (;;) {
		if (predicate()) return;
		if (Date.now() > until) throw new assert.AssertionError({ message: `timed out waiting for ${label}` });
		await sleep(20);
	}
}

afterEach(() => stopRest());

test("a fresh store is idle, with nothing armed", async () => {
	// a cache-busting query = a genuinely unevaluated module, so this proves the
	// store's own initial value and not whatever an earlier test left behind
	const fresh = await import(`../src/lib/stores/rest.js?fresh=${process.hrtime.bigint()}`);
	assert.deepEqual(get(fresh.restState), {
		status: "idle", remaining: 0, duration: 180, startedAt: null, endsAt: null,
	});
	assert.equal(get(fresh.restActive), false);
	assert.equal(get(fresh.restProgress), 0);
});

test("startRest() pushes a live countdown into restState", () => {
	configureRest({ duration: 180 });
	startRest(10);
	assert.equal(state().status, "running");
	assert.equal(state().remaining, 10);
	assert.equal(state().duration, 10);
	assert.ok(state().startedAt && state().endsAt > Date.now());
	assert.equal(get(restActive), true);
});

test("startRest() with no argument uses the configured length", () => {
	configureRest({ duration: 45 });
	startRest();
	assert.equal(state().status, "running");
	assert.equal(state().duration, 45);
	assert.equal(state().remaining, 45);
});

test("nudgeRest() moves the countdown both ways and clamps at the ends", () => {
	configureRest({ duration: 180 });
	startRest(60);

	nudgeRest(30);
	assert.equal(state().remaining, 90);
	assert.equal(state().duration, 60, "still the length it was started with, so the bar keeps its scale");

	nudgeRest(-30);
	assert.equal(state().remaining, 60);

	// the low end: past zero is a finished rest, not a negative one
	nudgeRest(-999);
	assert.equal(state().status, "done");
	assert.equal(state().remaining, 0);
	assert.equal(get(restActive), false);
	assert.equal(get(restProgress), 1);

	nudgeRest(30);
	assert.equal(state().status, "done", "a finished rest stays finished until the next set");
	assert.equal(get(restProgress), 1);
});

test("nudgeRest() on an idle store stays idle", () => {
	stopRest();
	for (const delta of [30, -30, 0, NaN]) nudgeRest(delta);
	assert.equal(state().status, "idle");
	assert.equal(get(restActive), false);
	assert.equal(get(restProgress), 0);
});

test("stopRest() returns the store to idle", () => {
	configureRest({ duration: 180 });
	startRest(120);
	stopRest();
	assert.deepEqual(state(), { status: "idle", remaining: 0, duration: 180, startedAt: null, endsAt: null });
	assert.equal(get(restActive), false);
	assert.equal(get(restProgress), 0);
});

test("configureRest() on an idle store sets the length a later bare startRest() uses", () => {
	configureRest({ duration: 30 });
	assert.equal(state().status, "idle", "settings alone must never arm a clock");
	assert.equal(state().duration, 30, "the idle snapshot reports the length the next rest will use");
	startRest();
	assert.equal(state().duration, 30);
	assert.equal(state().remaining, 30);
});

test("configureRest() mid-rest leaves the running countdown exactly where it was", () => {
	configureRest({ duration: 180 });
	startRest(45);
	const before = state();

	configureRest({ duration: 60, sound: false, vibrate: false });

	const after = state();
	assert.equal(after.status, "running");
	assert.equal(after.startedAt, before.startedAt);
	assert.equal(after.endsAt, before.endsAt, "the deadline is untouched — the real proof nothing restarted");
	assert.equal(after.duration, 45, "this run still counts down from what it was started with");
	assert.ok(after.remaining > 40);

	// and the new length takes over for the next rest
	stopRest();
	startRest();
	assert.equal(state().duration, 60);
});

test("pauseRest()/resumeRest() drive the store through a pause", () => {
	startRest(60);
	pauseRest();
	assert.equal(state().status, "paused");
	assert.equal(state().endsAt, null, "a paused clock is not running to any deadline");
	assert.equal(get(restActive), true, "a paused rest is still a rest the user is in");

	resumeRest();
	assert.equal(state().status, "running");
	assert.ok(state().endsAt > Date.now());
	assert.equal(get(restActive), true);
});

test("restActive and restProgress track a run all the way to expiry", async () => {
	// Six seconds, not two: the first heartbeat lands about a second in, and with a
	// two-second run a loaded box can publish that heartbeat after the clock has
	// already expired, so the "still running" assertion below becomes a race.
	configureRest({ duration: 6 });
	assert.equal(get(restActive), false, "idle before the rest");
	assert.equal(get(restProgress), 0);

	startRest();
	assert.equal(get(restActive), true);
	assert.equal(get(restProgress), 0);

	await waitFor("the first heartbeat to publish", () => state().remaining < state().duration);
	const mid = state();
	assert.equal(mid.status, "running");
	const progress = get(restProgress);
	assert.ok(progress > 0 && progress < 1, `mid-run progress is between the ends, got ${progress}`);
	assert.equal(progress, 1 - mid.remaining / mid.duration, "the line agrees with the digits on screen");

	await waitFor("expiry", () => state().status === "done", 9000);
	assert.equal(state().remaining, 0);
	assert.equal(get(restActive), false);
	assert.equal(get(restProgress), 1);

	// and the clock is really disarmed: a later read cannot drift backwards
	await sleep(50);
	assert.equal(state().status, "done");
	assert.equal(get(restProgress), 1);
});

test("onExpire gets the state and the notification flags as they are now", () => {
	const seen = [];
	configureRest({
		duration: 30,
		sound: false,
		vibrate: true,
		onExpire: (s, flags) => seen.push([s.status, flags]),
	});

	// a zero-length rest expires on the spot, which keeps this synchronous
	startRest(0);
	assert.equal(seen.length, 1);
	// `native` tells the caller whether the Android app already alerted this break; outside
	// the app it is false and the page still owns the beep/buzz/notification.
	assert.deepEqual(seen[0], ["done", { sound: false, vibrate: true, seconds: 0, native: false }]);

	// the hook follows the settings, not the timer built back at the first start
	configureRest({ vibrate: false });
	startRest(0);
	assert.deepEqual(seen.at(-1)[1], { sound: false, vibrate: false, seconds: 0, native: false });

	configureRest({ onExpire: null });
	startRest(0);
	assert.equal(seen.length, 2, "a cleared hook stops being called");
});

test("importing and driving the store without navigator/document never touches them", async () => {
	const touched = [];
	const trap = (name) => new Proxy({}, { get: (_t, prop) => { touched.push(`${name}.${String(prop)}`); return undefined; } });
	const keys = ["window", "navigator", "document"];
	const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
	try {
		assert.equal(typeof globalThis.window, "undefined", "node itself has no window");
		for (const key of keys) {
			Object.defineProperty(globalThis, key, { configurable: true, get: () => trap(key) });
		}
		const m = await import(`../src/lib/stores/rest.js?ssr=${process.hrtime.bigint()}`);
		m.configureRest({ duration: 20, sound: true, vibrate: true, onExpire: () => {} });
		m.startRest();
		m.nudgeRest(-5);
		m.pauseRest();
		m.resumeRest();
		m.stopRest();
		assert.equal(get(m.restState).status, "idle");
		assert.equal(get(m.restActive), false);
		assert.equal(get(m.restProgress), 0);
		// The store now probes one thing on the page: the Android app's `Pomo` bridge, so a
		// break can be handed to the app's native countdown. That probe is the whole host
		// surface — no navigator, no document, nothing else under window — and it is guarded
		// by `typeof window`, so a real SSR build (where `window` does not exist at all) never
		// evaluates it and still gets an untouched, working countdown.
		assert.deepEqual([...new Set(touched)], ["window.Pomo"], `expected only the bridge probe, saw ${touched.join(", ")}`);
		assert.deepEqual(touched.filter((t) => !t.startsWith("window.Pomo")), []);
		assert.equal(m.restNativeAvailable?.(), undefined, "the store does not re-export the bridge");
	} finally {
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else delete globalThis[key];
		}
	}
});

test("a break is handed to the app's native countdown, and only while it should be", async () => {
	const calls = [];
	const send = (name) => (...args) => calls.push([name, ...args]);
	const bridge = { restArm: send("arm"), restDisarm: send("disarm"), restNudge: send("nudge") };
	const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
	try {
		Object.defineProperty(globalThis, "window", { configurable: true, value: { Pomo: bridge } });
		const m = await import(`../src/lib/stores/rest.js?native=${process.hrtime.bigint()}`);

		// the break-end switch governs the native path too, so it has to be off by default
		m.startRest(60, "Bench press");
		assert.deepEqual(calls, [["disarm"]], "notify off by default announces nothing");
		calls.length = 0;

		m.configureRest({ notify: true, sound: false, vibrate: true });
		m.startRest(60, " Bench press ");
		assert.equal(calls.length, 1, "one arm per move, not one per repaint");
		const [name, endsAt, label, sound, vibrate] = calls[0];
		assert.equal(name, "arm");
		assert.ok(endsAt > Date.now() + 55_000 && endsAt <= Date.now() + 61_000, `deadline ${endsAt - Date.now()}ms out`);
		assert.equal(label, "Bench press");
		assert.deepEqual([sound, vibrate], [false, true], "the user's own switches ride along");

		m.nudgeRest(30);
		assert.deepEqual(calls.slice(1).map((c) => c[0]), ["arm", "nudge"], "the page's ±30s reaches the phone");
		assert.equal(calls.at(-1)[1], 30);

		m.pauseRest();
		m.resumeRest();
		m.stopRest();
		assert.equal(calls.at(-1)[0], "disarm", "a stopped break stops being counted natively");
	} finally {
		if (saved) Object.defineProperty(globalThis, "window", saved);
		else delete globalThis.window;
	}
});

console.log("rest store OK");
