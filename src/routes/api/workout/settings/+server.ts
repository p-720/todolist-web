import { json } from "@sveltejs/kit";
import { getWorkoutSettings } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ request }) {
	const user = await requireUser(request);
	return json(getWorkoutSettings(user.id));
}
