import { json } from "@sveltejs/kit";
import {
	getExerciseOverview,
	getRepMaxGrid,
	getWorkoutBreakdown,
	getWorkoutCalendar,
	getWorkoutHistory,
	getWorkoutPBs,
	getWorkoutProgress,
	getWorkoutSummary,
} from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

const METRICS = new Set(["volume", "sets", "reps"]);
const BREAKDOWN_BY = new Set(["category", "exercise"]);

// One route, `?type=` discriminators — the house idiom (sessions, calendar).
export async function GET({ url, request }) {
	const user = await requireUser(request);
	const type = url.searchParams.get("type") || "history";

	switch (type) {
		case "summary":
			return json(getWorkoutSummary(user.id));

		case "history":
			return json(
				getWorkoutHistory(user.id, {
					limit: Number(url.searchParams.get("limit")) || 30,
					before: url.searchParams.get("before") || undefined,
				}),
			);

		case "calendar": {
			const month = url.searchParams.get("month");
			// Absent means "whatever month has data in it"; a made-up one would come back
			// looking like an empty month, which reads as the user's history having gone.
			if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: "bad month" }, { status: 400 });
			return json(getWorkoutCalendar(user.id, { month: month || undefined }));
		}

		case "progress": {
			// Every row carries all three metrics, so `metric` only has to be a real one.
			const metric = url.searchParams.get("metric") || "volume";
			if (!METRICS.has(metric)) return json({ error: "bad metric" }, { status: 400 });
			return json(getWorkoutProgress(user.id, { range: url.searchParams.get("range") || "all" }));
		}

		case "breakdown": {
			const by = url.searchParams.get("by") || "category";
			const metric = url.searchParams.get("metric") || "volume";
			if (!BREAKDOWN_BY.has(by)) return json({ error: "bad by" }, { status: 400 });
			if (!METRICS.has(metric)) return json({ error: "bad metric" }, { status: 400 });
			return json(
				getWorkoutBreakdown(user.id, {
					by,
					metric,
					range: url.searchParams.get("range") || "all",
				}),
			);
		}

		case "pb":
			return json(getWorkoutPBs(user.id, { limit: Number(url.searchParams.get("limit")) || 40 }));

		case "repmax":
			return json(
				getRepMaxGrid(user.id, {
					categoryId: Number(url.searchParams.get("categoryId")) || undefined,
					estimated: url.searchParams.get("estimated") === "1",
				}),
			);

		case "exercise": {
			const exerciseId = Number(url.searchParams.get("exerciseId"));
			if (!exerciseId) return json({ error: "missing exerciseId" }, { status: 400 });
			const overview = getExerciseOverview(
				user.id,
				exerciseId,
				url.searchParams.get("range") || "all",
			);
			if (!overview) return json({ error: "not found" }, { status: 404 });
			return json(overview);
		}

		default:
			return json({ error: "unknown type" }, { status: 400 });
	}
}
