import { json } from "@sveltejs/kit";
import { addExercise, getExerciseCounts, getExercises } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

export async function GET({ url, request }) {
	const user = await requireUser(request);
	const rows = getExercises(user.id, {
		categoryId: Number(url.searchParams.get("categoryId")) || undefined,
		q: url.searchParams.get("q") || undefined,
		// The picker asks for everything you've ever logged; the library view
		// passes includeAll=1 to also surface the exercises never touched.
		includeAll: url.searchParams.get("includeAll") === "1",
		includeArchived: url.searchParams.get("includeArchived") === "1",
		archivedOnly: url.searchParams.get("archivedOnly") === "1",
		orderBy: url.searchParams.get("orderBy") === "recent" ? "recent" : "name",
	});
	// The library's "29 trained · 114 defined" line counts the whole library, so it cannot
	// drift under a chip. Opt-in keeps the bare array every other caller reads.
	if (url.searchParams.get("counts") === "1") {
		return json({ exercises: rows, counts: getExerciseCounts(user.id) });
	}
	return json(rows);
}

export async function POST({ request }) {
	const user = await requireUser(request);
	const body = await request.json();
	if (!body.name || !String(body.name).trim()) {
		return json({ error: "missing name" }, { status: 400 });
	}
	try {
		const id = addExercise(user.id, {
			name: String(body.name).trim(),
			categoryId: body.categoryId ?? null,
			kind: body.kind,
			notes: body.notes,
			weightIncrement: body.weightIncrement,
			defaultRestSeconds: body.defaultRestSeconds,
		});
		return json({ id });
	} catch (e) {
		if (e?.message?.includes("UNIQUE constraint failed")) {
			return json({ error: "an exercise with that name already exists" }, { status: 409 });
		}
		throw e;
	}
}
