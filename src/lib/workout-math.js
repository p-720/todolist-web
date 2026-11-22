// Pure workout math ported from FitNotes' decompiled behaviour. No $lib, no
// DB, no DOM, no Date.now — dates are YYYY-MM-DD strings so every caller
// (server, PWA, tests) gets identical answers.

// SQLite stores these columns as REAL despite the INT affinity; ROUND(x, 2)
// in FitNotes' SQL is what stops float noise from flipping a record on
// refresh, so all weight comparisons here compare at 2dp too.
const round2 = (x) => Math.round(x * 100) / 100;
const round4 = (x) => Math.round(x * 10000) / 10000;

const validSet = (s) => s.reps > 0 && s.weight > 0;

function sortedSets(sets) {
	// date ASC, id ASC — mirrors FitNotes' `ORDER BY date ASC, _id ASC` so
	// first-wins tie-breaks fall out of a plain forward scan. Sort a copy:
	// callers pass their live arrays in.
	return (sets ?? [])
		.filter(validSet)
		.slice()
		.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
}

// Which set "holds" the max weight: heavier wins; on equal weight the older
// (then lower-id) one does, matching FitNotes'
// `ORDER BY metric_weight DESC, date ASC, _id ASC` LIMIT 1.
function beatsWeight(a, b) {
	if (!a) return b;
	if (!b) return a;
	if (round2(b.weight) !== round2(a.weight)) return round2(b.weight) > round2(a.weight) ? b : a;
	if (a.date !== b.date) return a.date < b.date ? a : b;
	return a.id < b.id ? a : b;
}

// FitNotes' help site advertises Brzycki only, but the decompiled code picks
// the formula by rep count: Brzycki up to and including 10 reps, Epley
// (1 + reps/30) above it. Both branches matter — a single formula changes
// every estimated 1RM in the rep-max grid.
export function e1rm(weight, reps) {
	if (reps <= 0 || weight <= 0) return 0;
	const raw = reps <= 10
		? weight / (1.0278 - 0.0278 * reps)
		: weight * (1 + reps / 30);
	return round2(raw);
}

export function repWeightForE1rm(e1rmValue, reps) {
	if (reps <= 0 || e1rmValue <= 0) return 0;
	const raw = reps <= 10
		? e1rmValue * (1.0278 - 0.0278 * reps)
		: e1rmValue / (1 + reps / 30);
	return round2(raw);
}

export function volume(weight, reps) {
	return round2(weight * reps);
}

export function totalVolume(sets) {
	let sum = 0;
	for (const s of sets ?? []) sum += volume(s.weight, s.reps);
	return round2(sum);
}

// A rep max for r is the max weight over sets with reps >= r, NOT reps === r:
// FitNotes projects 4RM from 5-rep sets (50×5 is both the 4RM and the 5RM).
// So the table answers for EVERY rep count 1..maxReps, not just the ones you
// happened to do: a hole where you never tested 7 reps would read as "no 7RM",
// and you have one — you just never proved it. Equality is 2dp (see round2).
export function repMaxTable(sets, opts = {}) {
	const sorted = sortedSets(sets);
	const rowsDesc = [];
	let best = null; // set holding the max over rep counts > current (sweeping down)
	let bestE1rm = 0;
	let maxReps = 0;
	// Best set per rep count in one pass, so filling every rep count down to 1 does not
	// re-scan the sets per row (26 rep counts × a 1500-set history used to be the cost).
	const atRep = new Map();
	for (const s of sorted) {
		bestE1rm = Math.max(bestE1rm, e1rm(s.weight, s.reps));
		if (s.reps > maxReps) maxReps = s.reps;
		atRep.set(s.reps, beatsWeight(atRep.get(s.reps), s));
	}

	for (let reps = maxReps; reps >= 1; reps--) {
		const higherBest = best; // best over rep counts strictly above
		best = beatsWeight(best, atRep.get(reps)); // best over reps >= this one
		// FitNotes greys a cell out when some higher rep count already lifted
		// as much or more — same record, strictly stronger context. A rep count nobody
		// ever did is always superseded by that rule, which is the honest label for a
		// number you projected rather than tested.
		const superseded = !opts.estimated && higherBest !== null && round2(higherBest.weight) >= round2(best.weight);
		const estimated = Boolean(opts.estimated);
		const weight = opts.estimated ? repWeightForE1rm(bestE1rm, reps) : round2(best.weight);
		rowsDesc.push({
			reps,
			weight,
			// The rep max at r reps is usually held by a set of MORE reps (your 1RM is
			// the weight off your top set of 13). Without the real rep count of the
			// holding set a list of weight bests can only say "1RM 8 kg", which reads
			// like a lift you never did.
			heldReps: best.reps,
			// date/setId stay the real record's even in estimated mode —
			// the grid shows the projection against the set it came from
			date: best.date,
			setId: best.id,
			estimated,
			superseded,
		});
	}
	return {
		rows: rowsDesc.reverse(),
		bestE1rm,
		maxReps,
	};
}

// A PR event: the first (date, then id) set that holds its rep count's
// rep-max AND strictly beats everything at higher rep counts — a mere tie
// with a higher-rep set is not a record in FitNotes' tables.
export function prEvents(sets, opts = {}) {
	let candidates = sets ?? [];
	// repCap mirrors the `estimated_1rm_max_reps_to_include` setting: high-rep
	// junk sets otherwise swallow every moderate-rep record.
	if (opts.repCap != null) candidates = candidates.filter((s) => s.reps <= opts.repCap);
	const sorted = sortedSets(candidates);
	const events = [];

	const repCounts = [...new Set(sorted.map((s) => s.reps))].sort((a, b) => b - a);
	let higherMax = 0; // max 2dp weight over rep counts strictly above current
	for (const reps of repCounts) {
		let atRepMax = 0;
		let earliest = null; // first at this rep count whose weight equals the rep-max
		for (const s of sorted) {
			if (s.reps !== reps) continue;
			atRepMax = Math.max(atRepMax, round2(s.weight));
		}
		const repMax = Math.max(atRepMax, higherMax); // reps >= rule
		for (const s of sorted) {
			if (s.reps === reps && round2(s.weight) === repMax) { earliest = s; break; }
		}
		// strict >: a mere tie with a higher-rep set is not a record
		if (earliest && round2(earliest.weight) > higherMax) {
			events.push({
				date: earliest.date,
				exerciseId: earliest.exerciseId,
				exerciseName: earliest.exerciseName,
				weight: round2(earliest.weight),
				reps: earliest.reps,
				e1rm: e1rm(earliest.weight, earliest.reps),
				setId: earliest.id,
			});
		}
		higherMax = repMax;
	}
	return events.sort((a, b) => b.date < a.date ? -1 : b.date > a.date ? 1 : b.setId - a.setId);
}

// The muted grey every other unlabelled thing in the app uses, for the collapsed slice.
const OTHER_COLOR = "#6c7086";

// Monday-relative (the user's FitNotes week-start setting). Parsed with
// Date.UTC on purpose: `new Date("YYYY-MM-DD")` is local-time and would roll
// a boundary date back a day west of Greenwich.
export function weekStart(dateIso) {
	const [y, m, d] = dateIso.split("-").map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d));
	dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
	return dt.toISOString().slice(0, 10);
}

// nowDateIso is accepted for API symmetry with the other rollups but never
// filters: weeks are shown only where data exists, no zero-filled gaps.
export function volumeByWeek(sets, nowDateIso) {
	const weeks = new Map();
	for (const s of sets ?? []) {
		const ws = weekStart(s.date);
		if (!weeks.has(ws)) weeks.set(ws, { weekStart: ws, volume: 0, sets: 0, reps: 0, days: new Set() });
		const w = weeks.get(ws);
		w.volume += volume(s.weight, s.reps);
		w.sets += 1;
		w.reps += s.reps || 0;
		w.days.add(s.date);
	}
	return [...weeks.values()]
		.sort((a, b) => a.weekStart < b.weekStart ? -1 : a.weekStart > b.weekStart ? 1 : 0)
		.map((w) => ({ weekStart: w.weekStart, volume: round2(w.volume), sets: w.sets, reps: w.reps, days: w.days.size }));
}

// Monday after `weekStartIso`, which is already a Monday. Same Date.UTC parse as
// weekStart, so filling a run of weeks cannot drift a day west of Greenwich.
function nextMonday(weekStartIso) {
	const [y, m, d] = weekStartIso.split("-").map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d + 7));
	return dt.toISOString().slice(0, 10);
}

// Zero-fills the weeks a lifter skipped. volumeByWeek only answers for weeks that have
// sets, so a chart drawn straight from it drops the empty ones — and a dropped week reads
// as the line continuing, not as a week spent not training. `from`/`to` are any date
// strings in the window; both are snapped to their own Monday, so a 30-day range still
// starts on a whole week. Without either, the range is the data's own first and last week.
export function fillWeeks(weeks, { from, to } = {}) {
	const byWeek = new Map((weeks ?? []).map((w) => [w.weekStart, w]));
	const trained = [...byWeek.keys()].sort();
	const first = from ?? trained[0];
	const last = to ?? trained[trained.length - 1];
	if (!first || !last) return [...byWeek.values()];
	const start = weekStart(first);
	const end = weekStart(last);
	if (start > end) return [];
	const out = [];
	for (let ws = start; ws <= end; ws = nextMonday(ws)) {
		out.push(byWeek.get(ws) ?? { weekStart: ws, volume: 0, sets: 0, reps: 0, days: 0 });
	}
	return out;
}

// `top` collapses the long tail past the first N rows into one slice, because a donut
// with 29 slices is unreadable and the 21st-strongest exercise is not worth a wedge.
// `withColor` attaches the category colour — its own for a category slice, its parent
// category's for an exercise slice. Both opt-in: the callers that predate them get the
// exact rows they always got.
export function breakdown(sets, { by = "category", metric = "volume", categories, top = 0, withColor = false } = {}) {
	const groups = new Map();
	for (const s of sets ?? []) {
		const key = by === "exercise" ? String(s.exerciseId ?? 0) : String(s.categoryId ?? 0);
		const label = by === "exercise"
			? (s.exerciseName ?? "Unknown")
			: (categories?.[s.categoryId]?.name ?? s.categoryName ?? "Uncategorised");
		if (!groups.has(key)) groups.set(key, { key, label, value: 0, categoryId: s.categoryId ?? null });
		const g = groups.get(key);
		if (metric === "sets") g.value += 1;
		else if (metric === "reps") g.value += s.reps || 0;
		else g.value += volume(s.weight, s.reps);
	}
	const rows = [...groups.values()];
	const total = rows.reduce((sum, r) => sum + r.value, 0);
	const shape = (r) => ({
		key: r.key,
		label: r.label,
		value: round2(r.value),
		share: total ? round4(r.value / total) : 0,
		...(withColor ? { color: categories?.[r.categoryId]?.color ?? OTHER_COLOR } : null),
	});
	const sorted = rows
		// label tie-break keeps output stable across engine sorts
		.sort((a, b) => b.value - a.value || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
	if (!top || sorted.length <= top) return sorted.map(shape);

	const head = sorted.slice(0, top);
	const tail = sorted.slice(top);
	const rest = round2(tail.reduce((sum, r) => sum + r.value, 0));
	head.push({ key: "other", label: "Other", value: rest, categoryId: null });
	return head.map(shape);
}

// "Most reps I have ever done at this load" for the weight just typed, from the
// all-time buckets [{ weight, reps }] the day payload carries. Exact wins. The
// next best answer is the heaviest bucket STRICTLY below it: 10 reps at 20 kg is
// what tells you 22.5 kg is probably ~8, and the lighter neighbour is the only
// one that has ever been lifted, so it is the only one with a number attached.
// Returns the bucket's own weight, not the typed one — the DB value is the record
// the user is being told about, and it survives kg↔lb round-trip noise.
export function bestRepsForWeight(weightBuckets, weight) {
	if (!Number.isFinite(weight)) return null;
	// Same definition of a real lift as validSet above: unloaded rows (weight 0 is
	// what a fresh set saves as) would otherwise win the below-fallback by default.
	const buckets = (weightBuckets ?? []).filter((b) => b && Number.isFinite(b.weight) && b.weight > 0 && Number.isFinite(b.reps));
	if (!buckets.length) return null;

	// Tolerance, not round2 equality: a bucket stored from a lb→kg→lb conversion
	// can sit 1e-9 (or a rounding step) off what the user typed for the same lift.
	const EPS = 0.01;
	let exact = null;
	let below = null;
	for (const b of buckets) {
		if (Math.abs(b.weight - weight) <= EPS) {
			if (!exact || b.reps > exact.reps) exact = b;
			continue;
		}
		if (b.weight >= weight) continue;
		if (!below || b.weight > below.weight || (b.weight === below.weight && b.reps > below.reps)) below = b;
	}
	if (exact) return { weight: exact.weight, reps: exact.reps, exact: true };
	return below ? { weight: below.weight, reps: below.reps, exact: false } : null;
}
