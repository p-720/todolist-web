// Screenshot pass for the day-log rework: editable set rows, the plan checklist, the
// category filter, and where the rest timer lives at each width.
// Anything logged here goes on a scratch date that the script wipes at the end.
import { firefox } from "playwright-core";
import Database from "better-sqlite3";
import { signUserToken } from "../auth-server.js";

const BASE = "http://localhost:5173/pomotask";
const SHOT = "/tmp/m3";
const db = new Database("data/pomotasker.db");
const user = db.prepare("SELECT id, username FROM users WHERE username = 'p720'").get();
const token = await signUserToken({ id: user.id, username: user.username });

const localDate = (days) => {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const scratch = localDate(4);
const wipe = (date) => {
	const sids = db.prepare("SELECT id FROM workout_sessions WHERE user_id = ? AND date = ?").all(user.id, date).map((r) => r.id);
	if (!sids.length) return;
	const q = sids.map(() => "?").join(",");
	db.prepare(`DELETE FROM workout_sets WHERE session_exercise_id IN (SELECT id FROM session_exercises WHERE session_id IN (${q}))`).run(...sids);
	db.prepare(`DELETE FROM session_exercises WHERE session_id IN (${q})`).run(...sids);
	db.prepare(`DELETE FROM session_groups WHERE session_id IN (${q})`).run(...sids);
	db.prepare(`DELETE FROM workout_sessions WHERE id IN (${q})`).run(...sids);
};

const views = [
	["phone", 390, 844],
	["desktop", 1440, 900],
];

for (const [name, width, height] of views) {
	const browser = await firefox.launch({ headless: true });
	const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
	await ctx.addCookies([{ name: "pomo_token", value: token, url: BASE }]);
	const page = await ctx.newPage();
	await page.goto(BASE + "/", { waitUntil: "networkidle" });
	const nav = page.getByText("Workout", { exact: true });
	for (let i = 0; i < (await nav.count()); i++) if (await nav.nth(i).isVisible()) { await nav.nth(i).click(); break; }
	await page.waitForSelector(".seg.tabs", { timeout: 15000 });

	// A clean future day, so the shots show exactly what this script logged.
	wipe(scratch);
	for (let i = 0; i < 4; i++) { await page.locator(".day-head .arrow").nth(1).click(); await page.waitForTimeout(350); }

	// A plan opens in the sheet with a tick box per exercise; two get ticked in.
	await page.getByRole("button", { name: "Plan", exact: true }).click();
	await page.waitForSelector(".sheet .row", { timeout: 10000 });
	await page.locator(".sheet .row").first().click();
	await page.waitForSelector(".pick", { timeout: 8000 });
	await page.waitForTimeout(300);
	await page.screenshot({ path: `${SHOT}-sheet-${name}.png` });
	await page.locator(".pick").first().click();
	await page.waitForTimeout(600);
	await page.locator(".pick").nth(1).click();
	await page.waitForTimeout(800);
	await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
	await page.waitForTimeout(400);

	// One logged set per exercise, the second ticked so "done" and the star both show.
	const exs = page.locator(".ex");
	for (let i = 0; i < (await exs.count()); i++) {
		const ex = exs.nth(i);
		const w = ["22.5", "3"][i] ?? "10";
		await ex.locator(".entry .num").first().fill(w);
		await ex.locator(".entry .num").nth(1).fill(String(8 + i));
		await ex.locator(".log").click();
		await page.waitForTimeout(500);
	}
	await page.locator(".rest-slot .mini, .rail-rest .mini").last().click().catch(() => {});
	await page.waitForTimeout(300);

	// A second set on the first exercise, then tick it: that is the break-restart state.
	await exs.first().locator(".entry .num").first().fill("25");
	await exs.first().locator(".log").click();
	await page.waitForTimeout(600);
	await exs.first().locator(".set-row").nth(1).locator(".tool.tick").click();
	await page.waitForTimeout(2200); // let the countdown line have something to draw

	// A weight with real history behind it, so the max-reps hint is on screen.
	await page.getByRole("button", { name: "＋ Exercise" }).click();
	await page.waitForSelector(".sheet .search", { timeout: 8000 });
	await page.locator(".sheet .search").fill("Lat Pulldown");
	await page.locator(".sheet .row").first().click();
	await page.waitForTimeout(700);
	const lat = page.locator(".ex").last();
	await lat.locator(".entry .num").first().fill("20");
	await lat.locator(".entry .num").nth(1).fill("10");
	await lat.locator(".log").click();
	await page.waitForTimeout(500);
	await page.locator(".rest-slot .mini, .rail-rest .mini").last().click().catch(() => {});
	await page.waitForTimeout(200);

	await page.screenshot({ path: `${SHOT}-day-${name}.png`, fullPage: false });
	await page.screenshot({ path: `${SHOT}-rest-${name}.png`, fullPage: false });

	// Where did the countdown go at this width?
	const restIn = await page.evaluate(() => ({
		bar: !!document.querySelector(".rest-slot .rest")?.offsetParent,
		rail: !!document.querySelector(".rail-rest")?.offsetParent,
	}));
	console.log(`${name} (${width}px): rest in bar=${restIn.bar} rail=${restIn.rail}`);

	// Dismiss the rest, then the category filter on the library.
	await page.locator(".rest-slot .mini, .rail-rest .mini").last().click().catch(() => {});
	await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
	await page.waitForSelector(".table .row", { timeout: 10000 });
	await page.locator(".chips button.chip", { hasText: "Chest" }).first().click();
	await page.waitForTimeout(900);
	await page.screenshot({ path: `${SHOT}-filtered-${name}.png` });

	await ctx.close();
	await browser.close();
}

wipe(scratch);
db.close();
console.log("shots written");
