// Seeds throwaway demo habits so layout shots show real rows, then wipes them.
// Every row is tagged "Zz Demo" so cleanup is exact; nothing else in the DB is touched.
import Database from "better-sqlite3";
import dayjs from "dayjs";

const db = new Database("data/pomotasker.db");
const user = db.prepare("SELECT id FROM users ORDER BY id LIMIT 1").get();

export function wipe() {
	const habits = db.prepare("SELECT id FROM habits WHERE description LIKE 'Zz Demo%'").all().map((r) => r.id);
	for (const id of habits) {
		db.prepare("DELETE FROM sessions WHERE habit_id = ?").run(id);
		db.prepare("DELETE FROM habit_prompts WHERE habit_id = ?").run(id);
		db.prepare("DELETE FROM habits WHERE id = ?").run(id);
	}
	db.prepare("SELECT id FROM groups WHERE name LIKE 'Zz Demo%'").all().forEach((g) => db.prepare("DELETE FROM groups WHERE id = ?").run(g.id));
	db.prepare("DELETE FROM settings WHERE key = 'quote'").run();
}

export function seed() {
	wipe();
	const groups = [
		{ name: "Zz Demo Morning", icon: "🌱", color: "#a6e3a1" },
		{ name: "Zz Demo Deep work", icon: "💼", color: "#b4befe" },
	];
	const groupIds = groups.map((g, i) =>
		db.prepare("INSERT INTO groups (user_id, name, icon, color, order_index, collapsed) VALUES (?,?,?,?,?,0)")
			.run(user.id, g.name, g.icon, g.color, i).lastInsertRowid,
	);

	const habits = [
		{ g: 0, desc: "Zz Demo Make the bed", type: "boolean", mode: "stopwatch" },
		{ g: 0, desc: "Zz Demo Stretch for ten minutes", type: "timer", mode: "timer", secs: 600 },
		{ g: 0, desc: "Zz Demo Water the plants", type: "boolean", mode: "stopwatch" },
		{ g: 1, desc: "Zz Demo Write the morning pages", type: "timer", mode: "stopwatch" },
		{ g: 1, desc: "Zz Demo Read twenty pages", type: "number", mode: "stopwatch", min: 20 },
		{ g: 1, desc: "Zz Demo Tidy the desk", type: "boolean", mode: "stopwatch" },
	];
	const today = dayjs();
	const monday = today.subtract((today.day() + 6) % 7, "day");
	habits.forEach((h, i) => {
		const id = db.prepare(
			"INSERT INTO habits (user_id, description, order_index, timer_duration_seconds, mode, habit_type, min_value, group_id) VALUES (?,?,?,?,?,?,?,?)",
		).run(user.id, h.desc, i, h.secs ?? 1500, h.mode, h.type, h.min ?? null, groupIds[h.g]).lastInsertRowid;
		// 5 of 7 days done for the first three, a scatter for the rest
		for (let d = 0; d <= Math.min(today.diff(monday, "day"), 6); d++) {
			const done = i < 3 ? d % 7 !== 5 : d % 2 === 0;
			if (!done) continue;
			const date = monday.add(d, "day").format("YYYY-MM-DD");
			const value = h.type === "number" ? h.min : h.type === "timer" ? (h.secs ?? 600) : 1;
			db.prepare("INSERT INTO sessions (habit_id, date, duration_seconds, completed_at, value) VALUES (?,?,?,?,?)")
				.run(id, date, h.type === "timer" ? (h.secs ?? 600) : 0, date + " 08:00:00", value);
		}
		if (i === 0) {
			db.prepare("INSERT INTO habit_prompts (user_id, habit_id, kind, text, order_index, created_at) VALUES (?,?,?,?,0,?)")
				.run(user.id, id, "pearl", "I put my phone down", "2026-01-01 08:00:00");
		}
	});
	db.prepare("INSERT OR REPLACE INTO settings (user_id, key, value, updated_at) VALUES (?,?,?,datetime('now'))")
		.run(user.id, "quote", "The work you do while you procrastinate is probably the work you should be doing for the rest of your life.");
}

if (process.argv[2] === "seed") { seed(); console.log("seeded"); }
else if (process.argv[2] === "wipe") { wipe(); console.log("wiped"); }
db.close();
