import { json } from "@sveltejs/kit";
import {
	ensureAspiration,
	listAspirations,
	listBehaviors,
} from "$lib/server/focus-map";
import { requireUser } from "$lib/server/auth";

// Whole-tab read: aspirations for the switcher, behaviors for the selected one.
export async function GET({ url, request }) {
	const user = await requireUser(request);
	let aspirations = listAspirations(user.id);
	if (!aspirations.length) {
		ensureAspiration(user.id);
		aspirations = listAspirations(user.id);
	}
	const requested = Number(url.searchParams.get("aspirationId"));
	const current = aspirations.find((a) => a.id === requested) ?? aspirations[0];
	return json({
		aspirations,
		aspirationId: current.id,
		behaviors: listBehaviors(user.id, current.id),
	});
}
