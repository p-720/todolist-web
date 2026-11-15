import { json } from "@sveltejs/kit";
import { getWorkoutDay } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function GET({ url, request }) {
	const user = await requireUser(request);
	return json(getWorkoutDay(user.id, localDate(url.searchParams.get("date"))));
}
