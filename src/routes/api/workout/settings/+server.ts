import { json } from "@sveltejs/kit";
import { getWorkoutSettings, updateWorkoutSettings } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ request }) {
	const user = await requireUser(request);
	return json(getWorkoutSettings(user.id));
}

export async function PATCH({ request }) {
	const user = await requireUser(request);
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: "Send the settings you want changed as a JSON object." }, { status: 400 });
	}
	const failure = updateWorkoutSettings(user.id, body);
	if (failure) return json({ error: failure.error }, { status: failure.status });
	// Always the stored rows, never an echo of the body: the sheet repaints from what the
	// DB actually holds, so client and server cannot drift after a save.
	return json(getWorkoutSettings(user.id));
}
