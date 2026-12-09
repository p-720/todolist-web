// One answer to "did this habit count as done that day?". The week circles and the
// celebration tiers both ask it, and two copies would drift — a jackpot firing on a
// cell that still looks empty is the bug this avoids.

export function formatDuration(totalSeconds) {	const hrs = Math.floor(totalSeconds / 3600);
	const mins = Math.floor((totalSeconds % 3600) / 60);
	if (hrs > 0) return `${hrs}h`;
	if (mins > 0) return `${mins}m`;
	return `${totalSeconds}s`;
}

// `sessions` is whatever rows the caller has for that habit and day: the week feed
// aggregates them to one row per day, so nothing here may assume one row per run.
// Monday-first week containing `today`, as date strings. The circles and the celebration
// have to agree on which week is being talked about, or a 7/7 jackpot fires on a Sunday.
export function weekDates(today = new Date()) {
	const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	const dayOfWeek = d.getDay(); // 0 = Sunday
	d.setDate(d.getDate() - ((dayOfWeek + 6) % 7));
	const out = [];
	for (let i = 0; i < 7; i++) {
		const day = new Date(d);
		day.setDate(d.getDate() + i);
		out.push(
			`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`,
		);
	}
	return out;
}

export function dayState(habit, sessions) {
	const rows = sessions || [];

	if (habit.habit_type === "timer") {
		let totalSeconds = 0;
		for (const s of rows) totalSeconds += s.duration_seconds;
		if (totalSeconds > 0) return { label: formatDuration(totalSeconds), state: "complete" };
		return { label: "", state: "empty" };
	}

	if (habit.habit_type === "boolean") {
		if (rows.length > 0) return { label: "✓", state: "complete" };
		return { label: "", state: "empty" };
	}

	if (habit.habit_type === "number") {
		const val = rows[0]?.value;
		if (val !== null && val !== undefined) {
			if (habit.min_value !== null && habit.min_value !== undefined && val >= habit.min_value) {
				return { label: String(val), state: "complete" };
			}
			return { label: String(val), state: "partial" };
		}
		return { label: "", state: "empty" };
	}

	return { label: "", state: "empty" };
}
