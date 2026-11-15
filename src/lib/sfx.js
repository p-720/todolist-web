// The noise at the end of a rest, kept out of the day view on purpose: the countdown
// now lives in a store and outlives the view that armed it (switch to History mid-rest
// and it keeps running), so whoever registered the expiry hook has to be able to make
// a sound from anywhere in the app.
export function beep() {
	if (typeof window === 'undefined') return;
	const Ctx = window.AudioContext || window.webkitAudioContext;
	if (!Ctx) return;
	try {
		const ctx = new Ctx();
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.frequency.value = 880;
		gain.gain.value = 0.08;
		osc.connect(gain).connect(ctx.destination);
		osc.start();
		osc.stop(ctx.currentTime + 0.25);
		osc.onended = () => ctx.close();
	} catch {
		/* autoplay policy can refuse until a gesture; the vibration still fires */
	}
}

export function buzz(pattern = [140, 60, 140]) {
	if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(pattern);
}
