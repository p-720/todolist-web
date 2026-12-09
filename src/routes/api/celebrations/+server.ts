import { json } from "@sveltejs/kit";
import { getCelebrationContext, getSetting, setSetting } from "$lib/server/db";
import { requireUser } from "$lib/server/auth";

// Stored as a settings row rather than a column: the app already has a per-user
// key/value table, and a one-off boolean does not need a migration on the live DB.
const KEY = "celebrations_sound";

function soundOn(userId) {
	return getSetting(userId, KEY)?.value !== "0";
}

export async function GET({ url, request }) {
	const user = await requireUser(request);
	// The client sends its local today: habit days are local, and the server's UTC clock
	// is on the wrong day for part of every evening.
	const today = url.searchParams.get("date") || new Date().toISOString().slice(0, 10);
	return json({ sound: soundOn(user.id), context: getCelebrationContext(user.id, today) });
}

export async function PATCH({ request }) {
	const user = await requireUser(request);
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: "Send { sound } as a JSON object." }, { status: 400 });
	}
	if (typeof body?.sound !== "boolean") {
		return json({ error: "Sound has to be on or off." }, { status: 400 });
	}
	setSetting(user.id, KEY, body.sound ? "1" : "0");
	// The stored value, never an echo of the body: the toggle repaints from the row that
	// was actually written.
	return json({ sound: soundOn(user.id) });
}
