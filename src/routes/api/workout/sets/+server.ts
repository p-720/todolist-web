import { json } from "@sveltejs/kit";
import { addSet, prSnapshot } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || "")
		? body.date
		: new Date().toISOString().substring(0, 10);
	const weight = Number(body.weight);
	const reps = Number(body.reps);
	if (!Number.isFinite(weight) || !Number.isFinite(reps)) {
		return json({ error: "weight and reps must be numbers" }, { status: 400 });
	}
	if (weight < 0 || reps < 0) {
		return json({ error: "weight and reps must not be negative" }, { status: 400 });
	}
	if (!Number.isInteger(body.exerciseId)) {
		return json({ error: "missing exerciseId" }, { status: 400 });
	}
	const result = addSet(user.id, {
		exerciseId: body.exerciseId,
		date,
		weight,
		reps,
		isComplete: !!body.isComplete,
	});
	if (result.error) return json({ error: result.error }, { status: result.status });
	// The log screen's stars and "best ever" hint come from all-time history, so
	// logging a set has to hand back the refreshed answer as well as the new row.
	const snapshot = prSnapshot(user.id, body.exerciseId, result.id);
	return json(
		{
			...result,
			prSetIds: snapshot.prSetIds,
			bestRepsByWeight: snapshot.bestRepsByWeight,
			bestVolume: snapshot.bestVolume,
		},
		{ status: 201 },
	);
}
