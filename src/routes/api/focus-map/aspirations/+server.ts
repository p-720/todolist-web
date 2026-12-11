import { json } from "@sveltejs/kit";
import { addAspiration } from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const id = addAspiration(user.id, body.title);
	if (!id) return json({ error: "title required" }, { status: 400 });
	return json({ id });
}
