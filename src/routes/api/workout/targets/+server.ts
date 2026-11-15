import { json } from "@sveltejs/kit";
import { addTarget, getTargets } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ request }) {
	const user = await requireUser(request);
	return json(getTargets(user.id));
}

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const target = Number(body.targetE1rmKg);
	if (!Number.isInteger(body.exerciseId)) {
		return json({ error: "missing exerciseId" }, { status: 400 });
	}
	if (!Number.isFinite(target) || target <= 0) {
		return json({ error: "targetE1rmKg must be a positive number" }, { status: 400 });
	}
	return json({ id: addTarget(user.id, body.exerciseId, target) });
}
