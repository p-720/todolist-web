import { json } from "@sveltejs/kit";
import { createTemplateFromDay, getTemplates } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function GET({ request }) {
	const user = await requireUser(request);
	return json({ templates: getTemplates(user.id) });
}

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const result = createTemplateFromDay(user.id, { date: localDate(body.date), name: body.name });
	if (result.error) return json({ error: result.error }, { status: result.status });
	return json(result, { status: 201 });
}
