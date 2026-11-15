// Rest countdown for the Workout day log: FitNotes arms a rest after every
// logged set and beeps/vibrates at zero. Clock and scheduler are injected so
// the maths tests run without a real clock, and the only host API touched is a
// guarded timer lookup, so the same import works under SSR — the sound and
// vibration themselves stay in the caller's `notify`.

const DEFAULT_DURATION = 180; // what FitNotes ships as the default rest

const num = (v) => (typeof v === "number" ? v : Number(v));
const positive = (v) => Number.isFinite(v) && v > 0;

// Read the timer globals per call, never at module eval: a server build may
// load this before any timer global exists, and a missing one just means the
// caller drives `tick()` by hand.
function defaultSchedule(fn, ms) {
	return typeof globalThis.setTimeout === "function" ? globalThis.setTimeout(fn, ms) : undefined;
}

function defaultCancel(handle) {
	if (handle !== undefined && typeof globalThis.clearTimeout === "function") globalThis.clearTimeout(handle);
}

export function createRestTimer(options = {}) {
	const {
		duration: defaultDuration = DEFAULT_DURATION,
		now = () => Date.now(),
		schedule = defaultSchedule,
		cancel = defaultCancel,
		onChange = () => {},
		onExpire = () => {},
		notify = () => {},
		// FitNotes' two notification settings; the module only forwards them,
		// so the UI can pass its settings straight through.
		sound = true,
		vibrate = true,
	} = options;
	const baseDuration = positive(num(defaultDuration)) ? num(defaultDuration) : 0;

	let status = "idle";
	let runDuration = baseDuration;
	let startedAt = null;
	// null while paused: a deadline the clock is not actually running to is a
	// lie the UI would render against.
	let endsAt = null;
	let frozenMs = 0; // remaining held across a pause
	let fired = false; // one-shot latch: expiry is reported once per run
	let handle; // the single armed scheduler callback
	let lastSig = "";
	let lastEmitAt = 0;

	const msLeft = () => {
		if (status === "running") return endsAt - now();
		if (status === "paused") return frozenMs;
		return 0;
	};

	function state() {
		return {
			status,
			// ceil, never round: a countdown showing "0" while it still counts
			// looks finished a whole second before the beep lands.
			remaining: status === "running" || status === "paused"
				? Math.max(0, Math.ceil(msLeft() / 1000))
				: 0,
			duration: runDuration,
			startedAt,
			endsAt,
		};
	}

	// onChange is the UI's render signal, so it fires for anything the caller
	// did and for any tick that actually changed what is on screen; a tick
	// that changes nothing stays quiet, unless a whole second has gone by.
	function emit(force) {
		const snapshot = state();
		const sig = `${snapshot.status}:${snapshot.remaining}:${snapshot.duration}`;
		// the 1s floor only applies to a live countdown — a tick on an
		// idle/paused/done clock has nothing to repaint, however late it lands
		if (!force && sig === lastSig && (status !== "running" || now() - lastEmitAt < 1000)) return;
		lastSig = sig;
		lastEmitAt = now();
		onChange(snapshot);
	}

	function disarm() {
		if (handle !== undefined) cancel(handle);
		handle = undefined;
	}

	// One callback at a time, armed for the sooner of the next second and the
	// deadline itself — expiry must never wait for a second boundary to land.
	function arm() {
		disarm();
		if (status !== "running") return;
		handle = schedule(duely, Math.max(0, Math.min(1000, endsAt - now())));
	}

	function duely() {
		handle = undefined;
		tick();
	}

	function finish(at) {
		if (fired) return;
		fired = true;
		disarm();
		status = "done";
		frozenMs = 0;
		endsAt = endsAt ?? at;
		// state first: the UI should show 0:00 before the beep handler runs
		emit(true);
		onExpire(state());
		notify({ sound, vibrate, seconds: runDuration });
	}

	// Public because the scheduler is not the only thing that can wake us: a
	// backgrounded tab freezes timers for minutes, and this app lets sets be
	// edited while hidden, so the UI forces a recompute when the tab returns.
	function tick() {
		if (status === "running") {
			if (endsAt - now() <= 0) {
				finish(now());
				return;
			}
			arm();
		}
		emit(false);
	}

	// Rest 0 / negative / NaN is still a *finished* rest, not a swallowed one:
	// the caller's beep is the ack that the set got logged.
	function startZero() {
		status = "done";
		runDuration = 0;
		startedAt = now();
		endsAt = startedAt;
		frozenMs = 0;
		finish(startedAt);
	}

	function start(seconds) {
		disarm();
		fired = false;
		const secs = seconds == null ? baseDuration : num(seconds);
		if (!positive(secs)) {
			startZero();
			return;
		}
		status = "running";
		runDuration = secs;
		startedAt = now();
		frozenMs = 0;
		endsAt = startedAt + secs * 1000;
		arm();
		emit(true);
	}

	function pause() {
		if (status !== "running") return;
		const left = endsAt - now();
		// the deadline may have passed while the tab was asleep: that is an
		// expiry, not a pause at zero
		if (left <= 0) {
			finish(now());
			return;
		}
		frozenMs = left;
		status = "paused";
		endsAt = null;
		disarm();
		emit(true);
	}

	function resume() {
		if (status !== "paused") return;
		if (frozenMs <= 0) {
			finish(now());
			return;
		}
		status = "running";
		// re-armed off the frozen amount, not the original deadline, so a long
		// pause really did buy the user the whole rest back
		endsAt = now() + frozenMs;
		frozenMs = 0;
		arm();
		emit(true);
	}

	// The UI's ±30s buttons. A finished rest is over — the next logged set
	// starts a new one, so this is deliberately a no-op on idle and done.
	function add(seconds) {
		if (status !== "running" && status !== "paused") return;
		const delta = num(seconds);
		if (!Number.isFinite(delta) || delta === 0) return;
		if (status === "running") endsAt += delta * 1000;
		else frozenMs += delta * 1000;
		if (msLeft() <= 0) {
			finish(now());
			return;
		}
		arm();
		emit(true);
	}

	// Exactly the state a fresh createRestTimer() returns, so the UI needs no
	// special case after a stop.
	function stop() {
		disarm();
		status = "idle";
		runDuration = baseDuration;
		startedAt = null;
		endsAt = null;
		frozenMs = 0;
		fired = false;
		emit(true);
	}

	function progress() {
		if (status === "idle") return 0;
		if (status === "done") return 1;
		const total = runDuration * 1000;
		if (total <= 0) return 1;
		return Math.min(1, Math.max(0, 1 - msLeft() / total));
	}

	return { state, start, stop, pause, resume, add, tick, progress };
}
