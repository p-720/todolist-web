import { json } from "@sveltejs/kit";
import { setNonGoldenArchived } from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

// Hide / restore every swarm card that isn't starred. Kept server-side so the
// map clears in one round trip instead of one PATCH per card.
export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const aspirationId = Number(body.aspirationId);
	if (!Number.isInteger(aspirationId)) {
		return json({ error: "aspirationId required" }, { status: 400 });
	}
	const changed = setNonGoldenArchived(user.id, aspirationId, body.archived !== false);
	return json({ changed });
}
