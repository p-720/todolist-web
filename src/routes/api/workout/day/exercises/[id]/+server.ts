import { json } from "@sveltejs/kit";
import { moveSessionExercise, removeExerciseFromDay } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const ok = moveSessionExercise(user.id, Number(params.id), {
		direction: body.direction === "up" || body.direction === "down" ? body.direction : undefined,
		groupId: body.groupId,
	});
	if (!ok) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	if (!removeExerciseFromDay(user.id, Number(params.id))) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true });
}
