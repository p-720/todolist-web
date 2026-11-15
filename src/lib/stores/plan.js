// A plan queued on the day as a checklist. FitNotes gives you the routine as a
// skeleton; the old behaviour here dumped every exercise onto the day at once, so a
// session you skipped half of still logged half of it. Queuing keeps the day honest:
// nothing is logged until you tick an exercise in.
//
// A module store rather than component state because WorkoutDay is destroyed when you
// switch to the History tab and back — a queue lost to a tab switch would be maddening
// mid-workout. It does not survive a page reload; that would need a column on
// workout_sessions, and a rest you re-queue in ten seconds is not worth a migration.
import { writable } from "svelte/store";

/** @type {{ id: number, name: string, items: { exerciseId: number, name: string, categoryColor: string|null }[] } | null} */
export const planQueue = writable(null);

export function queuePlan(template) {
	const items = (template.groups || []).flatMap((g) =>
		(g.exercises || []).map((e) => ({ exerciseId: e.id, name: e.name, categoryColor: e.category_color || null })),
	);
	// Re-queueing the same plan is how you undo a "clear" and get the checklist back,
	// so keep it idempotent rather than erroring on a repeat.
	planQueue.set(items.length ? { id: template.id, name: template.name, items } : null);
}

export function clearPlanQueue() {
	planQueue.set(null);
}
