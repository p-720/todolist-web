// Rest clock checks: run with `node --test tests/rest-timer.test.mjs`
// (or `node tests/rest-timer.test.mjs`). Time comes from a fake `now` and a
// fake `schedule` that only records callbacks, so nothing real is awaited and
// a test can assert how many callbacks are still armed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRestTimer } from "../src/lib/rest-timer.js";

const API = ["state", "start", "stop", "pause", "resume", "add", "tick", "progress"];

// ms is the only source of time; `pending` is the proof there is never more
// than one armed callback, and fire() runs exactly the one that is armed.
function make(options = {}) {
	let ms = 100000;
	const pending = [];
	const seen = { change: [], expire: 0, notify: [] };
	const timer = createRestTimer({
		...options,
		now: () => ms,
		schedule: (fn) => {
			const handle = { fn };
			pending.push(handle);
			return handle;
		},
		cancel: (handle) => {
			const i = pending.indexOf(handle);
			if (i >= 0) pending.splice(i, 1);
		},
		onChange: (state) => seen.change.push(state),
		onExpire: () => { seen.expire += 1; },
		notify: (flags) => seen.notify.push(flags),
	});
	return {
		timer,
		seen,
		pending,
		advance: (step) => { ms += step; },
		fire() {
			assert.equal(pending.length, 1, "exactly one scheduled callback armed");
			pending.shift().fn();
		},
	};
}

test("createRestTimer() defaults: 180s, idle, nothing counted", () => {
	const t = createRestTimer();
	assert.deepEqual(t.state(), { status: "idle", remaining: 0, duration: 180, startedAt: null, endsAt: null });
	assert.deepEqual(Object.keys(t.state()), ["status", "remaining", "duration", "startedAt", "endsAt"]);
	assert.deepEqual(Object.keys(t).sort(), API.slice().sort());
	assert.equal(t.progress(), 0);
});

test("state() is a fresh object every call", () => {
	const t = createRestTimer();
	const a = t.state();
	const b = t.state();
	assert.notEqual(a, b);
	assert.deepEqual(a, b);
	a.status = "running"; // mutating a snapshot must not reach the timer
	assert.equal(t.state().status, "idle");
});

test("start() runs down from the given length and across ticks", () => {
	const { timer, advance, fire, seen } = make();
	timer.start(10);
	assert.deepEqual(timer.state(), {
		status: "running", remaining: 10, duration: 10,
		startedAt: 100000, endsAt: 110000,
	});
	assert.deepEqual(seen.change.at(-1), timer.state());

	// the whole-second heartbeat keeps the display moving
	let left = 10;
	for (let i = 0; i < 7; i += 1) {
		advance(1000);
		fire();
		left -= 1;
		assert.equal(timer.state().remaining, left);
	}
	assert.equal(seen.change.length, 8, "one render per elapsed second");
	advance(3000);
	fire();
	assert.equal(timer.state().status, "done");
});

test("a partial second still reads 1, never 0", () => {
	const { timer, advance, fire } = make();
	timer.start(10);
	advance(9600);
	fire(); // 0.4s left
	assert.equal(timer.state().status, "running");
	assert.equal(timer.state().remaining, 1);
	assert.ok(timer.progress() < 1);
	advance(400);
	fire();
	assert.equal(timer.state().status, "done");
	assert.equal(timer.state().remaining, 0);
});

test("start() with no argument uses the configured duration", () => {
	const { timer, advance, fire } = make({ duration: 45 });
	timer.start();
	assert.equal(timer.state().duration, 45);
	assert.equal(timer.state().remaining, 45);
	advance(45000);
	fire();
	assert.equal(timer.state().status, "done");
});

test("expiry fires onExpire once, with the flags it was built from", () => {
	const { timer, advance, fire, seen, pending } = make({ sound: false, vibrate: true });
	timer.start(3);
	advance(2900);
	fire();
	assert.equal(timer.state().remaining, 1);
	assert.equal(seen.expire, 0, "not expired yet");
	advance(100);
	fire();
	assert.equal(seen.expire, 1);
	assert.deepEqual(seen.notify, [{ sound: false, vibrate: true, seconds: 3 }]);
	assert.equal(timer.state().status, "done");
	assert.equal(pending.length, 0, "nothing left armed after expiry");

	// a waking tab / a second timer can tick as much as it likes afterwards
	timer.tick();
	timer.tick();
	timer.pause();
	timer.resume();
	timer.add(30);
	assert.equal(seen.expire, 1);
	assert.equal(seen.notify.length, 1);
	assert.equal(timer.state().status, "done");
	assert.equal(timer.state().remaining, 0);
	assert.equal(pending.length, 0);
});

test("start(0), negative and NaN go straight to done and expire once", () => {
	for (const bad of [0, -5, NaN, -0.5]) {
		const { timer, seen, pending } = make();
		timer.start(bad);
		assert.equal(timer.state().status, "done", `start(${String(bad)})`);
		assert.equal(timer.state().remaining, 0);
		assert.equal(seen.expire, 1);
		assert.deepEqual(seen.notify, [{ sound: true, vibrate: true, seconds: 0 }]);
		assert.equal(pending.length, 0, "no heartbeat for a rest that never ran");
		timer.tick();
		timer.tick();
		assert.equal(seen.expire, 1);
	}
});

test("start() twice restarts: one armed callback, new length", () => {
	const { timer, advance, fire, pending, seen } = make();
	timer.start(30);
	assert.equal(pending.length, 1);
	timer.start(5);
	assert.equal(pending.length, 1, "a second start must not stack timers");
	assert.deepEqual(timer.state(), {
		status: "running", remaining: 5, duration: 5,
		startedAt: 100000, endsAt: 105000,
	});
	assert.equal(seen.expire, 0);

	// the discarded 30s run must not come back and expire later
	for (let i = 0; i < 5; i += 1) { advance(1000); fire(); }
	assert.equal(timer.state().status, "done");
	assert.equal(seen.expire, 1);
	for (let i = 0; i < 25; i += 1) { advance(1000); timer.tick(); }
	assert.equal(seen.expire, 1);
});

test("pause freezes remaining; resume re-arms from the frozen amount", () => {
	const { timer, advance, fire, seen, pending } = make();
	timer.start(20);
	advance(5000);
	fire();
	assert.equal(timer.state().remaining, 15);
	timer.pause();
	assert.deepEqual(timer.state(), {
		status: "paused", remaining: 15, duration: 20, startedAt: 100000, endsAt: null,
	});
	assert.equal(pending.length, 0, "a paused clock owns no timer");

	advance(10000);
	timer.tick();
	timer.tick();
	assert.equal(timer.state().remaining, 15, "frozen while the clock ran on");
	assert.equal(timer.state().status, "paused");
	assert.equal(seen.expire, 0);

	timer.resume();
	assert.equal(timer.state().status, "running");
	assert.equal(timer.state().endsAt, 115000 + 15000);
	assert.equal(pending.length, 1);
	// expires from the frozen 15s, not the original 20s deadline
	advance(14000);
	fire();
	assert.equal(timer.state().remaining, 1);
	assert.equal(seen.expire, 0);
	advance(1000);
	fire();
	assert.equal(seen.expire, 1);
	assert.equal(timer.state().status, "done");
});

test("pause/resume off a live clock are no-ops", () => {
	const { timer, seen, pending } = make();
	timer.pause();
	timer.resume();
	assert.deepEqual(timer.state(), { status: "idle", remaining: 0, duration: 180, startedAt: null, endsAt: null });
	assert.equal(seen.change.length, 0);
	assert.equal(pending.length, 0);

	timer.start(10);
	const before = seen.change.length;
	timer.resume(); // already running
	timer.pause();
	timer.pause(); // already paused
	assert.equal(timer.state().status, "paused");
	assert.equal(seen.change.length, before + 1, "only the one real change emitted");
});

test("add() extends, shortens, and past zero ends the rest once", () => {
	const { timer, advance, fire, seen, pending } = make();
	timer.start(10);
	timer.add(30);
	assert.equal(timer.state().remaining, 40);
	assert.equal(timer.state().duration, 10, "the length this run was started with");
	assert.equal(timer.state().endsAt, 140000);
	assert.equal(pending.length, 1, "still one heartbeat");

	timer.add(-30);
	assert.equal(timer.state().remaining, 10);

	// add(30) on a paused clock moves the frozen amount, not the wall clock
	timer.pause();
	timer.add(5);
	assert.equal(timer.state().remaining, 15);
	assert.equal(timer.state().status, "paused");
	timer.resume();
	assert.equal(timer.state().remaining, 15);

	const changes = seen.change.length;
	timer.add(-999);
	assert.equal(timer.state().status, "done");
	assert.equal(timer.state().remaining, 0);
	assert.equal(seen.expire, 1);
	assert.equal(seen.notify.length, 1);
	assert.equal(seen.change.length, changes + 1);
	assert.equal(pending.length, 0);

	timer.add(30);
	assert.equal(timer.state().status, "done", "a finished rest stays finished");
	assert.equal(seen.expire, 1);
});

test("add() on an idle timer is a no-op", () => {
	const { timer, seen, pending } = make();
	for (const delta of [30, -30, 0, NaN, Infinity]) {
		timer.add(delta);
		assert.equal(timer.state().status, "idle");
		assert.equal(timer.state().remaining, 0);
	}
	assert.equal(seen.change.length, 0, "no-op must not churn the UI");
	assert.equal(pending.length, 0);
	assert.equal(seen.expire, 0);
});

test("progress() is 0 at start, 1 at expiry, monotonic and clamped", () => {
	const { timer, advance, fire } = make();
	assert.equal(timer.progress(), 0);
	timer.start(10);
	assert.equal(timer.progress(), 0);
	const samples = [];
	for (let i = 0; i < 10; i += 1) {
		samples.push(timer.progress());
		advance(1000);
		fire();
	}
	assert.equal(timer.state().status, "done");
	assert.equal(timer.state().remaining, 0);
	samples.push(timer.progress());
	assert.equal(samples[0], 0);
	assert.equal(samples.at(-1), 1);
	assert.equal(samples.length, 11);
	for (let i = 1; i < samples.length; i += 1) {
		assert.ok(samples[i] >= samples[i - 1], `monotonic at ${i}: ${samples[i - 1]} -> ${samples[i]}`);
		assert.ok(samples[i] >= 0 && samples[i] <= 1, `clamped at ${i}: ${samples[i]}`);
	}
	assert.equal(timer.progress(), 1);

	// below the low end: add() past the original length must not go negative
	const late = make();
	late.timer.start(10);
	late.advance(2000);
	late.timer.add(30);
	assert.equal(late.timer.progress(), 0);
	// and a zero-length run is already at the top
	const zero = make();
	zero.timer.start(0);
	assert.equal(zero.timer.progress(), 1);
});

test("stop() clears the armed callback and returns to idle", () => {
	const { timer, seen, pending } = make();
	timer.start(60);
	assert.equal(pending.length, 1);
	timer.stop();
	assert.equal(pending.length, 0);
	assert.deepEqual(timer.state(), { status: "idle", remaining: 0, duration: 180, startedAt: null, endsAt: null });
	assert.equal(seen.change.at(-1).status, "idle");
	assert.equal(timer.progress(), 0);

	// nothing left armed to expire, and a later start works normally
	timer.tick();
	assert.equal(seen.expire, 0);
	timer.start(30);
	assert.deepEqual(timer.state(), {
		status: "running", remaining: 30, duration: 30, startedAt: 100000, endsAt: 130000,
	});
});

test("every mutating call reports once, and only once", () => {
	const { timer, seen, advance } = make();
	timer.start(10);
	timer.add(5);
	timer.pause();
	timer.resume();
	timer.add(5);
	timer.stop();
	assert.deepEqual(seen.change.map((s) => s.status), ["running", "running", "paused", "running", "running", "idle"]);
	assert.deepEqual(seen.change.map((s) => s.remaining), [10, 15, 15, 15, 20, 0]);
	advance(1000);
	timer.tick();
	assert.equal(seen.change.length, 6, "a tick with nothing new is silent");
});

test("onChange is called at most once per second while running", () => {
	const h = make();
	h.timer.start(10);
	assert.equal(h.seen.change.length, 1, "start reports once");

	// 5 manual ticks inside the same second show the same whole second, so
	// there is nothing new to render and the UI must not be churned
	for (let i = 0; i < 5; i += 1) {
		h.advance(100);
		h.timer.tick();
	}
	assert.equal(h.seen.change.length, 1, "at most one call per second");

	// the elapsed second itself still gets through
	h.advance(500);
	h.timer.tick();
	assert.equal(h.seen.change.length, 2);

	// a long rest counts on, one render per elapsed second
	const long = make();
	long.timer.start(120);
	const before = long.seen.change.length;
	for (let i = 0; i < 60; i += 1) {
		long.advance(1000);
		long.fire();
	}
	assert.equal(long.timer.state().remaining, 60);
	assert.equal(long.seen.change.length - before, 60);
});

test("SSR: a fresh import with window/navigator trapped never touches them", async () => {
	const touched = [];
	const trap = (name) => new Proxy({}, { get: (_t, prop) => { touched.push(`${name}.${String(prop)}`); return undefined; } });
	const saved = ["window", "navigator"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
	try {
		assert.equal(typeof globalThis.window, "undefined", "node itself has no window");
		for (const key of ["window", "navigator"]) {
			Object.defineProperty(globalThis, key, { configurable: true, get: () => trap(key) });
		}
		// cache-busting query = a genuinely fresh module evaluation, so an
		// import-time browser global would land in `touched`
		const fresh = await import(`../src/lib/rest-timer.js?ssr=${process.hrtime.bigint()}`);
		const timer = fresh.createRestTimer({ now: () => 5 });
		timer.start(10);
		timer.pause();
		timer.resume();
		timer.add(-5);
		timer.tick();
		timer.stop();
		assert.deepEqual(touched, []);
	} finally {
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else delete globalThis[key];
		}
	}
});

test("SSR: a missing setTimeout degrades to a caller-driven clock", () => {
	const saved = ["setTimeout", "clearTimeout"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
	try {
		for (const key of ["setTimeout", "clearTimeout"]) globalThis[key] = undefined;
		const t = createRestTimer({ duration: 30 });
		assert.equal(t.state().status, "idle");
		t.start(); // the default schedule must not throw
		assert.deepEqual(t.state(), { status: "running", remaining: 30, duration: 30, startedAt: t.state().startedAt, endsAt: t.state().startedAt + 30000 });
		t.pause();
		t.resume();
		t.add(5);
		t.tick();
		t.stop();
		assert.equal(t.state().status, "idle");
	} finally {
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else delete globalThis[key];
		}
	}
});

console.log("rest timer OK");
