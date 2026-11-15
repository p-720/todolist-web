import { json } from "@sveltejs/kit";
import { deleteGroup, moveGroup, updateGroup } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	if (body.direction) {
		const moved = moveGroup(user.id, Number(params.id), body.direction === "up" ? "up" : "down");
		return json({ ok: moved });
	}
	const ok = updateGroup(user.id, Number(params.id), { name: body.name, color: body.color });
	if (!ok) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	if (!deleteGroup(user.id, Number(params.id))) return json({ error: "not found" }, { status: 404 });
	return json({ ok: true });
}
