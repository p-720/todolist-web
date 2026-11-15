import { json } from "@sveltejs/kit";
import { getWorkoutDay } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

function localDate(raw) {
	// Dates are calendar days, not instants: the client sends dayjs().format('YYYY-MM-DD')
	// and the whole app compares them as strings.
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw || "")) return raw;
	return new Date().toISOString().substring(0, 10);
}

export async function GET({ url, request }) {
	const user = await requireUser(request);
	return json(getWorkoutDay(user.id, localDate(url.searchParams.get("date"))));
}
