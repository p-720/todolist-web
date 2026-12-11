// Focus Map geometry, quadrant sorting and the spark bank. Plain node, no browser:
// run with `node tests/focus-map.test.mjs`.
import assert from "node:assert/strict";
import {
	clampScore,
	dragToScores,
	goldenBehaviors,
	isGoldenCandidate,
	quadrantOf,
	roundScore,
	sortSwarm,
	toPercent,
} from "../src/lib/focus-map.js";
import { sparkIdeas } from "../src/lib/focus-map-spark.js";

// --- axes -------------------------------------------------------------------

assert.equal(clampScore(0.5), 0.5);
assert.equal(clampScore(4), 1);
assert.equal(clampScore(-4), -1);
assert.equal(clampScore("0.25"), 0.25);
// NaN reaching an axis would position a pin at NaN% and make it undraggable
assert.equal(clampScore(NaN), 0);
assert.equal(clampScore(undefined), 0);

assert.equal(toPercent(-1), 0);
assert.equal(toPercent(0), 50);
assert.equal(toPercent(1), 100);
assert.equal(toPercent(9), 100);

assert.equal(roundScore(0.4449), 0.44);
assert.equal(roundScore(-0.4449), -0.44);
assert.equal(roundScore(3), 1);

// --- quadrants --------------------------------------------------------------

const at = (impact, feasibility) => ({ impact_score: impact, feasibility_score: feasibility });
assert.equal(quadrantOf(at(0.6, 0.6)), "golden");
assert.equal(quadrantOf(at(0.1, 0.05)), "golden");
assert.equal(quadrantOf(at(0.6, -0.6)), "hard");
assert.equal(quadrantOf(at(-0.6, 0.6)), "weak");
assert.equal(quadrantOf(at(-0.6, -0.6)), "low");
// The crosshair is "not placed", not "golden": 0 on any axis means the question
// has not been answered, which is what keeps new cards in the tray.
assert.equal(quadrantOf(at(0, 0)), "center");
assert.equal(quadrantOf(at(0, 0.8)), "center");
assert.equal(quadrantOf(at(0.8, 0)), "center");
assert.equal(isGoldenCandidate(at(0.6, 0.6)), true);
assert.equal(isGoldenCandidate(at(0, 0)), false);

// --- drag maths -------------------------------------------------------------

// Half a canvas is one score unit in each direction.
const size = { width: 400, height: 400 };
const start = { impact_score: 0, feasibility_score: 0 };
assert.deepEqual(dragToScores(start, { dx: 100, dy: 0 }, size, "impact"), {
	impact: 0,
	feasibility: 0,
});
assert.deepEqual(dragToScores(start, { dx: 0, dy: -100 }, size, "impact"), {
	impact: 0.5,
	feasibility: 0,
});
// Up is positive impact: the map's Y axis grows upward like a graph, not like CSS.
assert.deepEqual(dragToScores(start, { dx: 0, dy: -200 }, size, "impact"), {
	impact: 1,
	feasibility: 0,
});
assert.deepEqual(dragToScores(start, { dx: -100, dy: 0 }, size, "feasibility"), {
	impact: 0,
	feasibility: -0.5,
});
// Neither locked pass may write the other axis, or Pass 1 stops being about impact.
assert.equal(dragToScores(at(0.4, 0.2), { dx: 500, dy: 500 }, size, "impact").feasibility, 0.2);
assert.equal(dragToScores(at(0.4, 0.2), { dx: 500, dy: 500 }, size, "feasibility").impact, 0.4);
assert.deepEqual(dragToScores(start, { dx: 100, dy: -100 }, size, "free"), {
	impact: 0.5,
	feasibility: 0.5,
});
// A hard drag past the edge clamps instead of parking the pin outside the canvas.
assert.deepEqual(dragToScores(start, { dx: 9000, dy: -9000 }, size, "free"), {
	impact: 1,
	feasibility: 1,
});
assert.deepEqual(dragToScores(start, { dx: 0, dy: 0 }, { width: 0, height: 0 }, "free"), {
	impact: 0,
	feasibility: 0,
});

// --- golden / ordering ------------------------------------------------------

const rows = [
	{ id: 1, title: "a", kind: "one_time", impact_score: 0.2, feasibility_score: 0.9, is_golden: true },
	{ id: 2, title: "b", kind: "habit_stop", impact_score: 0.8, feasibility_score: 0.3, is_golden: true },
	{ id: 3, title: "c", kind: "habit_start", impact_score: 0.9, feasibility_score: 0.9, is_golden: false },
];
assert.deepEqual(
	goldenBehaviors(rows).map((b) => b.id),
	[2, 1],
);
assert.deepEqual(goldenBehaviors([]).length, 0);
assert.deepEqual(
	sortSwarm(rows).map((b) => b.id),
	[3, 2, 1],
);

// --- spark bank -------------------------------------------------------------

// Deterministic stand-in for Math.random so the picks are reproducible.
function seeded(seed = 7) {
	let s = seed;
	return () => {
		s = (s * 1103515245 + 12345) % 2147483648;
		return s / 2147483648;
	};
}

const stress = sparkIdeas("Reduce my stress", { count: 6, random: seeded() });
assert.equal(stress.length, 6);
assert.equal(new Set(stress.map((i) => i.title)).size, 6, "ideas must not repeat");
assert.deepEqual(new Set(stress.map((i) => i.kind)), new Set(["habit_start", "habit_stop", "one_time"]));
// Every idea is a real bank entry, and nothing is auto-added: this returns data only.
assert.ok(stress.every((i) => typeof i.title === "string" && i.title.length > 4));

const excluded = new Set(stress.map((i) => i.title.toLowerCase()));
const next = sparkIdeas("Reduce my stress", { count: 6, random: seeded(11), exclude: [...excluded] });
assert.ok(next.every((i) => !excluded.has(i.title.toLowerCase())), "already-swarmed ideas stay out");
assert.equal(next.length, 6);

// An aspiration that matches no theme still gets ideas (generic filler).
const generic = sparkIdeas("Master Tiny Habits", { count: 6, random: seeded(3) });
assert.equal(generic.length, 6);
assert.deepEqual(new Set(generic.map((i) => i.kind)), new Set(["habit_start", "habit_stop", "one_time"]));

assert.equal(sparkIdeas("anything", { count: 1, random: seeded() }).length, 1);
assert.equal(sparkIdeas("", { count: 3, random: seeded() }).length, 3);
// Nothing left to suggest: an empty list, never a throw or a duplicate.
assert.equal(sparkIdeas("Reduce my stress", { count: 200, random: seeded() }).length < 200, true);

console.log("focus-map: all checks passed");
