import { json } from "@sveltejs/kit";
import { deleteSet, moveSet, updateSet } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const id = Number(params.id);
	const body = await request.json();

	if (body.action === "move") {
		const moved = moveSet(user.id, id, body.direction === "up" ? "up" : "down");
		return json({ ok: moved });
	}

	const updated = updateSet(user.id, id, {
		weight: body.weight,
		reps: body.reps,
		isComplete: body.isComplete,
	});
	if (!updated) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true, set: updated });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	const deleted = deleteSet(user.id, Number(params.id));
	if (!deleted) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true });
}
