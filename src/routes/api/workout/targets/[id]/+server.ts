import { json } from "@sveltejs/kit";
import { deleteTarget } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	deleteTarget(user.id, Number(params.id));
	return json({ ok: true });
}
