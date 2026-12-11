import { json } from "@sveltejs/kit";
import { addBehavior } from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const aspirationId = Number(body.aspirationId);
	if (!Number.isInteger(aspirationId)) {
		return json({ error: "aspirationId required" }, { status: 400 });
	}
	const id = addBehavior(user.id, aspirationId, body.title, body.kind);
	if (!id) return json({ error: "title required, or unknown aspiration" }, { status: 400 });
	return json({ id });
}
