// The app's number voice, in one place: a month-grid tooltip and a donut legend that
// disagree about how to write 128600 read like two different apps.

// Grouped with a thin space, unlike kg(): six-digit volumes are unreadable unspaced.
export function grouped(value) {
	return String(Math.round(value || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function kg(value) {
	return `${Math.round((value || 0) * 100) / 100} kg`;
}
