import { json } from "@sveltejs/kit";
import { deleteAspiration, renameAspiration } from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const ok = renameAspiration(Number(params.id), user.id, body.title);
	if (!ok) return json({ error: "title required" }, { status: 400 });
	return json({ ok: true });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	deleteAspiration(Number(params.id), user.id);
	return json({ ok: true });
}
