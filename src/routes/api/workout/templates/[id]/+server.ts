import { json } from "@sveltejs/kit";
import { deleteTemplate, updateTemplate } from "$lib/server/workouts";
import { requireUser } from "$lib/server/auth";

// Whole-structure replace: the editor sends the plan back as it now stands, blocks in
// array order with their exercises in array order.
export async function PATCH({ params, request }) {
	const user = await requireUser(request);
	const body = await request.json();
	const result = updateTemplate(user.id, Number(params.id), {
		name: body.name,
		groups: body.groups,
	});
	if (result?.error) return json({ error: result.error }, { status: result.status });
	return json({ template: result });
}

export async function DELETE({ params, request }) {
	const user = await requireUser(request);
	if (!deleteTemplate(user.id, Number(params.id))) return json({ error: "unknown plan" }, { status: 404 });
	return json({ ok: true });
}
