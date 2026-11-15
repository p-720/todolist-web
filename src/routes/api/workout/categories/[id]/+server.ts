import { json } from "@sveltejs/kit";
import { deleteExerciseCategory, updateExerciseCategory } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	updateExerciseCategory(user.id, Number(params.id), {
		name: body.name,
		color: body.color,
		orderIndex: body.orderIndex,
	});
	return json({ ok: true });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	deleteExerciseCategory(user.id, Number(params.id));
	return json({ ok: true });
}
