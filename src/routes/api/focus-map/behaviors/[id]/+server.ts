import { json } from "@sveltejs/kit";
import { deleteBehavior, updateBehavior } from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

// Field-level patch: the grid sends only the axis it moved, so a drag never
// writes back a stale copy of the fields it didn't touch.
export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const ok = updateBehavior(Number(params.id), user.id, body);
	if (!ok) return json({ error: "nothing to change" }, { status: 400 });
	return json({ ok: true });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	deleteBehavior(Number(params.id), user.id);
	return json({ ok: true });
}
