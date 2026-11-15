import { json } from "@sveltejs/kit";
import { addExerciseCategory, getExerciseCategories } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ request }) {
	const user = await requireUser(request);
	return json(getExerciseCategories(user.id));
}

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	if (!body.name || !String(body.name).trim()) {
		return json({ error: "missing name" }, { status: 400 });
	}
	try {
		const id = addExerciseCategory(user.id, String(body.name).trim(), body.color);
		return json({ id });
	} catch (e) {
		if (e?.message?.includes("UNIQUE constraint failed")) {
			return json({ error: "a category with that name already exists" }, { status: 409 });
		}
		throw e;
	}
}
