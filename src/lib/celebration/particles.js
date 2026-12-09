// Confetti for the two top tiers, on one canvas that only exists while it is drawing.
// Tiers 1 and 2 are pure CSS — they have to land in the same frame as the tap, and a
// canvas that fades in has a frame of nothing in it.

const COLORS = ["#a6e3a1", "#b4befe", "#cba6f7", "#f9e2af", "#fab387", "#89b4fa"];

// Both tiers at once is the worst case: a tier 4 burst plus a tier 3 landing on top.
// Past this, extra particles are dropped rather than the frame rate.
const CAPACITY = 320;
const DPR_CAP = 2;

const SPEC = {
	3: { count: 40, life: 700, speed: [120, 420], gravity: 300, spread: 2.2 },
	4: { count: 160, life: 1200, speed: [220, 900], gravity: 1400, spread: 3.0 },
};

// Pooled and mutated in place: a day of tapping must not hand the GC a few thousand
// particle objects to collect mid-animation.
const pool = [];
let count = 0;
let canvas = null;
let ctx = null;
let rafId = 0;
let lastTs = 0;

function makeParticle() {
	return {
		x: 0, y: 0, vx: 0, vy: 0,
		life: 0, ttl: 1, size: 3,
		rot: 0, vrot: 0,
		gravity: 0,
		rect: false,
		color: COLORS[0],
	};
}

while (pool.length < CAPACITY) pool.push(makeParticle());

function ensureCanvas() {
	if (canvas) return true;
	if (typeof document === "undefined" || !document.body) return false;
	const el = document.createElement("canvas");
	el.setAttribute("aria-hidden", "true");
	// Nothing here may eat a tap: the confetti overlays the habit list it was fired from.
	el.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999";
	document.body.appendChild(el);
	canvas = el;
	ctx = el.getContext("2d");
	if (!ctx) {
		teardown();
		return false;
	}
	return true;
}

function sizeCanvas() {
	const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
	const w = Math.floor(window.innerWidth * dpr);
	const h = Math.floor(window.innerHeight * dpr);
	canvas.width = w;
	canvas.height = h;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function spawn(x, y, spec) {
	const [minSpeed, maxSpeed] = spec.speed;
	// A share of the budget is thrown before the loop so a burst reads as one event
	// instead of a stream.
	const n = Math.min(spec.count, CAPACITY - count);
	for (let i = 0; i < n; i++) {
		const p = pool[count++];
		// Upward bias: a sideways even spray reads as a water splash, and the tapped
		// circle is above the thumb that tapped it.
		const angle = -Math.PI / 2 + (Math.random() - 0.5) * spec.spread;
		const speed = minSpeed + Math.random() * (maxSpeed - minSpeed);
		p.x = x + (Math.random() - 0.5) * 12;
		p.y = y + (Math.random() - 0.5) * 12;
		p.vx = Math.cos(angle) * speed;
		p.vy = Math.sin(angle) * speed;
		p.ttl = spec.life * (0.7 + Math.random() * 0.6);
		p.life = p.ttl;
		p.gravity = spec.gravity;
		p.size = 2 + Math.random() * 4;
		p.rot = Math.random() * Math.PI;
		p.vrot = (Math.random() - 0.5) * 14;
		p.rect = Math.random() < 0.6;
		p.color = COLORS[(Math.random() * COLORS.length) | 0];
	}
}

function frame(ts) {
	if (!ctx) return;
	const dt = Math.min((ts - lastTs) / 1000, 0.05);
	lastTs = ts;

	ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

	let i = 0;
	while (i < count) {
		const p = pool[i];
		p.life -= dt * 1000;
		if (p.life <= 0) {
			// swap-remove: order means nothing here, and splice would copy the whole tail
			// on every death.
			count--;
			const last = pool[count];
			pool[count] = p;
			pool[i] = last;
			continue;
		}
		p.vy += p.gravity * dt;
		p.vx *= 0.99;
		p.x += p.vx * dt;
		p.y += p.vy * dt;
		p.rot += p.vrot * dt;

		const fade = Math.min(1, p.life / 220);
		ctx.globalAlpha = fade;
		ctx.fillStyle = p.color;
		if (p.rect) {
			ctx.save();
			ctx.translate(p.x, p.y);
			ctx.rotate(p.rot);
			ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
			ctx.restore();
		} else {
			ctx.beginPath();
			ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
			ctx.fill();
		}
		i++;
	}

	if (count === 0) {
		teardown();
		return;
	}
	rafId = requestAnimationFrame(frame);
}

function teardown() {
	if (rafId) cancelAnimationFrame(rafId);
	rafId = 0;
	count = 0;
	if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
	canvas = null;
	ctx = null;
}

export function burst({ tier, x, y }) {
	if (typeof window === "undefined" || typeof requestAnimationFrame === "undefined") return;
	// rAF is throttled to about 1 fps in a hidden tab, so a burst there would leave a
	// canvas on screen for a minute and animate it when you come back.
	if (document.hidden) return;
	try {
		if (!ensureCanvas()) return;
		const spec = SPEC[tier] || SPEC[3];
		if (!rafId) {
			sizeCanvas();
			lastTs = performance.now();
		}
		spawn(x, y, spec);
		if (!rafId) rafId = requestAnimationFrame(frame);
	} catch {
		// A celebration must never break the check-off that fired it.
		teardown();
	}
}

export function stopAll() {
	teardown();
}
