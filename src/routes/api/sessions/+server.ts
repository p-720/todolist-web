import type { RequestHandler } from "@sveltejs/kit";
import { json } from "@sveltejs/kit";
import {
	addSession,
	deleteSession,
	deleteSessionsForDate,
	getSessionForDate,
	getSessions,
	getTotalSeconds,
	getValueForDate,
	getWeekDataForAllHabits,
	hasSession,
	incrementHabitForDate,
	setValueForDate,
} from "$lib/server/db";
import { requireUser } from "$lib/server/auth";

export const GET = (async ({ url, request }) => {
	const user = await requireUser(request);
	const habitId = Number(url.searchParams.get("habitId"));
	const startDate = url.searchParams.get("startDate");
	const endDate = url.searchParams.get("endDate");
	const date = url.searchParams.get("date");
	const type = url.searchParams.get("type");

	if (type === "weekdata") {
		const rows = getWeekDataForAllHabits(user.id, startDate, endDate);
		return json({ rows });
	}

	if (type === "value") {
		const val = getValueForDate(habitId, user.id, date);
		return json({ value: val });
	}

	if (type === "seconds") {
		const secs = getTotalSeconds(habitId, user.id, date);
		return json({ durationSeconds: secs });
	}

	if (type === "has") {
		const has = hasSession(habitId, user.id, date);
		return json({ has });
	}

	if (date) {
		const sessions = getSessionForDate(habitId, user.id, date);
		return json(sessions);
	}

	if (startDate && endDate) {
		const sessions = getSessions(habitId, user.id, startDate, endDate);
		return json(sessions);
	}

	// Return all sessions for habit
	const sessions = getSessions(habitId, user.id, "0000-01-01", "9999-12-31");
	return json(sessions);
}) satisfies RequestHandler;

export const POST = (async ({ url, request }) => {
	const user = await requireUser(request);
	const body = await request.json();
	const type = url.searchParams.get("type");

	if (type === "value") {
		setValueForDate(body.habitId, user.id, body.date, body.value);
		return json({ success: true });
	}

	if (type === "increment") {
		const result = incrementHabitForDate(body.habitId, user.id, body.date);
		if (!result) return json({ error: "Habit not found" }, { status: 404 });
		return json(result);
	}

	// identifies the timer run that produced this row, so the same stop relayed by
	// several clients can't write several sessions; manual/value rows have none
	const runKey = typeof body.runKey === "string" && body.runKey.length <= 200 ? body.runKey : null;

	const id = addSession(
		body.habitId,
		user.id,
		body.date,
		body.durationSeconds,
		body.value ?? null,
		runKey,
	);
	return json({ id });
}) satisfies RequestHandler;

export const DELETE = (async ({ url, request }) => {
	const user = await requireUser(request);
	const date = url.searchParams.get("date");
	const habitId = Number(url.searchParams.get("habitId"));
	const sessionId = Number(url.searchParams.get("sessionId"));

	if (sessionId) {
		deleteSession(sessionId, user.id);
	} else if (date) {
		deleteSessionsForDate(habitId, user.id, date);
	}

	return json({ success: true });
}) satisfies RequestHandler;
