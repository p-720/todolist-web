// The noise at the end of a rest, kept out of the day view on purpose: the countdown
// now lives in a store and outlives the view that armed it (switch to History mid-rest
// and it keeps running), so whoever registered the expiry hook has to be able to make
// a sound from anywhere in the app.
//
// One AudioContext, made lazily and reused for every beep. Building it inside the expiry
// callback — which is what this did — is what silenced it on the phone: Chrome/Android
// start a context created outside a user gesture `suspended`, so osc.start() just
// schedules into a clock that never advances. No exception is thrown, so the catch below
// never saw it either. iOS also caps live contexts at about four.

// The beat both outputs share: three 300 ms pulses, 150 ms apart — 0.9 s of tone over a
// 1.2 s span. The old single 0.25 s tone at gain 0.08 was neither long enough nor loud
// enough to hear from the next room, and three beats carry that further than one shout.
const PULSE_MS = 300;
const GAP_MS = 150;
const RAMP_MS = 30; // both edges of every pulse, or each one starts and ends with a click
const PULSE = PULSE_MS / 1000;
const GAP = GAP_MS / 1000;
const RAMP = RAMP_MS / 1000;
const HZ = [660, 880, 1100];
const PEAK = 0.16; // roughly the old 0.08 doubled; still a polite sine, not a siren

// Exported so the chime budget is asserted against the real number instead of a copy.
export const REST_BEEP_PEAK = PEAK;

// vibrate() wants on/off pairs, so the buzz is literally the same three beats.
const PATTERN_MS = [PULSE_MS, GAP_MS, PULSE_MS, GAP_MS, PULSE_MS];

let ctx = null;

function audio() {
	if (ctx) return ctx;
	if (typeof window === "undefined") return null;
	const Ctx = window.AudioContext || window.webkitAudioContext;
	if (!Ctx) return null;
	try {
		ctx = new Ctx();
	} catch {
		return null;
	}
	return ctx;
}

const UNLOCK_EVENTS = ["click", "keydown", "touchstart"];

// The unlock has to happen on a gesture and the beep never gets one — it lands from a
// timer — so without this the reused context stays `suspended` and silent forever.
function unlock() {
	for (const type of UNLOCK_EVENTS) window.removeEventListener(type, unlock);
	const ac = audio();
	if (ac && ac.state !== "running") ac.resume().catch(() => {});
}

if (typeof window !== "undefined") {
	for (const type of UNLOCK_EVENTS) window.addEventListener(type, unlock, { passive: true });
}

export function beep() {
	const ac = audio();
	lastBeepAt = nowMs();
	if (!ac) return;
	// A hidden tab can suspend the context again after the unlock, so it is worth asking
	// once per beep rather than only once per page.
	if (ac.state !== "running") ac.resume().catch(() => {});
	try {
		// Everything is scheduled against currentTime rather than started on the spot, or
		// the three pulses land on top of each other and read as one long tone.
		let t = ac.currentTime + 0.02;
		for (const hz of HZ) {
			const osc = ac.createOscillator();
			const gain = ac.createGain();
			osc.type = "sine";
			osc.frequency.value = hz;
			gain.gain.setValueAtTime(0, t);
			gain.gain.linearRampToValueAtTime(PEAK, t + RAMP);
			gain.gain.setValueAtTime(PEAK, t + PULSE - RAMP);
			gain.gain.linearRampToValueAtTime(0, t + PULSE);
			osc.connect(gain).connect(ac.destination);
			osc.start(t);
			osc.stop(t + PULSE);
			t += PULSE + GAP;
		}
	} catch {
		/* autoplay policy can still refuse; the vibration fires either way */
	}
}

export function buzz(pattern = PATTERN_MS) {
	if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(pattern);
}

// --- celebration chime ---
// One pentatonic family for every tier, so a bigger celebration is the same chord with
// more of it, not a different noise. C major pentatonic: nothing here can clash.
const C5 = 523.25;
const D5 = 587.33;
const E5 = 659.25;
const G5 = 783.99;
const A5 = 880;
const C6 = 1046.5;

// Under the rest beep's 0.16 on purpose: a habit tap must never sound louder than a
// timer that matters.
const CHIME_PEAK = 0.12;
const CHIME_RAMP = 0.02;
// Two sounds at once read as a glitch, so a chime stays quiet while a rest beep rings.
const REST_GUARD_MS = 1500;

// The rest triple beep is the other thing that makes noise on this page, and it lands
// from a timer, not a gesture — whoever hears it has just finished a set.
const CHIMES = {
	// Bookkeeping only: a past-day cell filled in. `booleanTier` sends backfill here on
	// purpose, so this one is SHORT and quiet — it is not the everyday sound.
	1: { notes: [[G5, 0], [C6, 0.16]], length: 0.3, peak: 0.11 },
	// The everyday sound: every yes/no check made today that is not a streak, a week, a
	// milestone or the last habit of the day. It used to be three short notes at 0.12 /
	// 0.34 s, which read as a UI tick next to the five-note streak chime — so the habit
	// sounded *less* rewarded in its first week than in its second. Now it is a proper
	// bell: a low C5 for body, a 0.5 s tail, and the peak stays under the rest beep.
	2: { notes: [[C5, 0], [G5, 0.1], [C6, 0.22]], length: 0.5, peak: 0.13 },
	3: { notes: [[C5, 0], [E5, 0.1], [G5, 0.2], [A5, 0.3], [C6, 0.4]], length: 0.55 },
	4: { notes: [[C5, 0], [E5, 0], [G5, 0], [A5, 0.14], [C6, 0.28]], length: 1.1 },
};

let lastBeepAt = -Infinity;

function nowMs() {
	return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function note(ac, hz, at, duration, peak = CHIME_PEAK) {
	const osc = ac.createOscillator();
	osc.type = "sine";
	osc.frequency.value = hz;

	// A quieter detuned triangle under the sine is what makes it read as a bell rather
	// than a test tone.
	const sub = ac.createOscillator();
	sub.type = "triangle";
	sub.frequency.value = hz * 1.003;
	const subGain = ac.createGain();
	subGain.gain.value = 0.35;

	const gain = ac.createGain();
	gain.gain.setValueAtTime(0, at);
	gain.gain.linearRampToValueAtTime(peak, at + CHIME_RAMP);
	// Exponential decay is the part that sounds like a struck bell; a linear one sounds
	// like a key being released.
	gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);

	osc.connect(gain);
	sub.connect(subGain).connect(gain);
	gain.connect(ac.destination);

	osc.start(at);
	sub.start(at);
	osc.stop(at + duration);
	sub.stop(at + duration);
}

// Exported for tests: the chime shapes are pure data, and "tier 1 is not a single thin
// note" is worth pinning without an AudioContext.
export function notesFor(tier) {
	return (CHIMES[tier] || CHIMES[1]).notes;
}

// Same reason: the envelope of the most-heard chime is testable data.
export function chimeSpec(tier) {
	const spec = CHIMES[tier] || CHIMES[1];
	return { notes: spec.notes, length: spec.length, peak: spec.peak ?? CHIME_PEAK };
}

// Returns whether it actually played, so the caller (and a browser check) can tell a
// muted chime from a silent one.
export function chime(tier) {
	const spec = CHIMES[tier] || CHIMES[1];
	if (nowMs() - lastBeepAt < REST_GUARD_MS) return false;

	const ac = audio();
	if (!ac) return false;
	if (ac.state !== "running") ac.resume().catch(() => {});

	try {
		const start = ac.currentTime + 0.02;
		for (const [hz, offset] of spec.notes) {
			note(ac, hz, start + offset, spec.length, spec.peak ?? CHIME_PEAK);
		}
	} catch {
		return false;
	}
	return true;
}

// Android only: iOS Safari has no navigator.vibrate at all. buzz() no-ops there, which is
// why the chime has to carry the moment on its own.
const CELEBRATION_BUZZ = {
	1: [12],
	2: [12, 40, 12],
	3: [10, 30, 10, 30, 10],
	4: [18, 40, 18, 40, 42],
};

export function celebrateBuzz(tier) {
	buzz(CELEBRATION_BUZZ[tier] || CELEBRATION_BUZZ[1]);
}
