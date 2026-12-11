// Focus Map geometry. Plain JS with no imports: the grid component and the
// node tests both use it, and the map's meaning lives in these few functions.
//
// The map is a square from -1 to 1 on both axes. x is feasibility ("can I get
// myself to do this?"), y is impact ("would it help my aspiration?"). 0 on
// either axis is the crosshair, i.e. "not placed yet" — see quadrantOf.

export const KINDS = ["one_time", "habit_start", "habit_stop"];

export const KIND_LABELS = {
	one_time: "One-time action",
	habit_start: "Habit to start",
	habit_stop: "Habit to stop",
};

export const KIND_SHORT = {
	one_time: "once",
	habit_start: "start",
	habit_stop: "stop",
};

export function clampScore(value) {
	const n = Number(value);
	if (!Number.isFinite(n)) return 0;
	return Math.min(1, Math.max(-1, n));
}

// Score as a percentage across the axis: -1 is 0%, 0 is 50%, 1 is 100%.
export function toPercent(value) {
	return ((clampScore(value) + 1) / 2) * 100;
}

// The four quadrants plus the two "not placed" bands. Impact decides the row,
// feasibility the column, so the map reads like the paper exercise.
export function quadrantOf(behavior) {
	const impact = clampScore(behavior?.impact_score);
	const feasible = clampScore(behavior?.feasibility_score);
	if (impact === 0 || feasible === 0) return "center";
	if (impact > 0) return feasible > 0 ? "golden" : "hard";
	return feasible > 0 ? "weak" : "low";
}

export function isGoldenCandidate(behavior) {
	return quadrantOf(behavior) === "golden";
}

// Drag deltas to scores. Half the canvas is one score unit, so the centre-to-edge
// distance is a whole point and a card at 0.5 sits halfway out.
// A locked pass suppresses the other axis entirely — that is what makes Pass 1
// and Pass 2 honest: you cannot sneak "but it's hard" into the impact decision.
export function dragToScores(scores, delta, size, mode) {
	const width = Math.max(1, Number(size?.width) || 1);
	const height = Math.max(1, Number(size?.height) || 1);
	const near = mode === "impact" ? 0 : (Number(delta?.dx) || 0) / (width / 2);
	const far = mode === "feasibility" ? 0 : -(Number(delta?.dy) || 0) / (height / 2);
	return {
		impact: clampScore(clampScore(scores?.impact_score) + far),
		feasibility: clampScore(clampScore(scores?.feasibility_score) + near),
	};
}

export function roundScore(value) {
	// Two decimals: the column is REAL and the grid is 480px wide, so anything
	// finer is below one pixel and only makes the numbers unreadable.
	return Math.round(clampScore(value) * 100) / 100;
}

export function goldenBehaviors(behaviors) {
	return (behaviors ?? [])
		.filter((b) => b.is_golden)
		.sort((a, b) => b.impact_score - a.impact_score || a.id - b.id);
}

// Row order for the swarm list: what the map can't show is the title, so sort by
// kind (start habits first, they're the ones the method cares about) then newest.
export function sortSwarm(behaviors) {
	const order = { habit_start: 0, habit_stop: 1, one_time: 2 };
	return [...(behaviors ?? [])].sort(
		(a, b) => (order[a.kind] ?? 3) - (order[b.kind] ?? 3) || a.id - b.id,
	);
}
