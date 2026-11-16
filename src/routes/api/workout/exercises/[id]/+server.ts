import { json } from "@sveltejs/kit";
import {
	archiveExercise,
	deleteExercise,
	getExercise,
	setExerciseFavourite,
	unarchiveExercise,
	updateExercise,
} from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ params, request }) {
	const user = await requireUser(request);
	const exercise = getExercise(user.id, Number(params.id));
	if (!exercise) return json({ error: "not found" }, { status: 404 });
	return json(exercise);
}

export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const id = Number(params.id);
	if (!getExercise(user.id, id)) return json({ error: "not found" }, { status: 404 });
	const body = await request.json();

	if (body.action === "archive") {
		archiveExercise(user.id, id);
		return json({ ok: true });
	}
	if (body.action === "unarchive") {
		// The fresh row is the caller's proof the row is back in the library; it also
		// makes this answer the same shape a plain field save already returns.
		unarchiveExercise(user.id, id);
		return json({ ok: true, exercise: getExercise(user.id, id) });
	}
	if (body.action === "favourite") {
		setExerciseFavourite(user.id, id, !!body.isFavourite);
		return json({ ok: true });
	}

	updateExercise(user.id, id, {
		name: body.name,
		categoryId: body.categoryId,
		kind: body.kind,
		notes: body.notes,
		weightIncrement: body.weightIncrement,
		defaultRestSeconds: body.defaultRestSeconds,
		isFavourite: body.isFavourite,
		orderIndex: body.orderIndex,
	});
	return json({ ok: true, exercise: getExercise(user.id, id) });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	const result = deleteExercise(user.id, Number(params.id));
	if (!result.deleted) {
		return json(
			{ error: "exercise has logged sets — archive it instead", sets: result.sets },
			{ status: 409 },
		);
	}
	return json({ ok: true });
}
