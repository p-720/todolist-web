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
