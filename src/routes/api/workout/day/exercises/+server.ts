import { json } from "@sveltejs/kit";
import { addExerciseToDay } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	if (!Number.isInteger(body.exerciseId)) return json({ error: "missing exerciseId" }, { status: 400 });
	const result = addExerciseToDay(user.id, {
		date: localDate(body.date),
		exerciseId: body.exerciseId,
		groupId: Number.isInteger(body.groupId) ? body.groupId : undefined,
	});
	if (result.error) return json({ error: result.error }, { status: result.status });
	return json(result, { status: 201 });
}
