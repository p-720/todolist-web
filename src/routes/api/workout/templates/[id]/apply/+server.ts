import { json } from "@sveltejs/kit";
import { applyTemplate } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function POST({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const result = applyTemplate(user.id, Number(params.id), localDate(body.date));
	if (result.error) return json({ error: result.error }, { status: result.status });
	return json(result);
}
