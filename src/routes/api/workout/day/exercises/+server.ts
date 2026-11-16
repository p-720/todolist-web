import { json } from "@sveltejs/kit";
import { addExerciseToDay } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	if (!Number.isInteger(body.exerciseId)) return json({ error: "missing exerciseId" }, { status: 400 });
	// `group` is how a plan's own block travels to the day: reuse the day's block with that
	// name, or make it. `groupId` (the day's own picker) still wins when both are sent.
	const group =
		body.group && typeof body.group === "object" && String(body.group.name ?? "").trim()
			? { name: String(body.group.name).trim(), color: body.group.color ?? null }
			: undefined;
	const result = addExerciseToDay(user.id, {
		date: localDate(body.date),
		exerciseId: body.exerciseId,
		groupId: Number.isInteger(body.groupId) ? body.groupId : undefined,
		group,
	});
	if (result.error) return json({ error: result.error }, { status: result.status });
	return json(result, { status: 201 });
}
