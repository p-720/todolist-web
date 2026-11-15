// Dates are calendar days, not instants: the client sends dayjs().format('YYYY-MM-DD')
// and the whole app compares them as strings. Anything else means a missing or broken
// parameter, and "today" is the only sane fallback.
export function localDate(raw) {
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw || "")) return raw;
	return new Date().toISOString().substring(0, 10);
}
