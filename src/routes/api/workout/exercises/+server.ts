import { json } from "@sveltejs/kit";
import { addExercise, findExerciseByName, getExerciseCounts, getExercises } from "$lib/server/workouts";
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
		const name = String(body.name).trim();
		// Checked before the insert because the UNIQUE index only catches the exact bytes:
		// `Lat pulldown` after `Lat Pulldown` would slip past it and split one exercise's
		// history in two. `existing` lets the client name the row it clashed with.
		const clash = findExerciseByName(user.id, name);
		if (clash) {
			return json(
				{ error: "an exercise with that name already exists", existing: { id: clash.id, name: clash.name, archived: !!clash.archived_at } },
				{ status: 409 },
			);
		}
		const id = addExercise(user.id, {
			name,
			categoryId: body.categoryId ?? null,
			kind: body.kind,
			notes: body.notes,
			weightIncrement: body.weightIncrement,
			defaultRestSeconds: body.defaultRestSeconds,
		});
		return json({ id });
	} catch (e) {
		// Still the backstop for two tabs creating at once: the pre-check above can both
		// pass, and only the index refuses the loser.
		if (e?.message?.includes("UNIQUE constraint failed")) {
			return json({ error: "an exercise with that name already exists" }, { status: 409 });
		}
		throw e;
	}
}
