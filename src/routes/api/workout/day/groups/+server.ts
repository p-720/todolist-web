import { json } from "@sveltejs/kit";
import { addGroup } from "$lib/server/workouts";
import { localDate } from "$lib/server/dates";
import { requireUser } from "$lib/server/auth";

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const id = addGroup(user.id, localDate(body.date), body.name);
	return json({ id }, { status: 201 });
}
