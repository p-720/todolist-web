// M2 screenshot pass: Day view, exercise picker, plan sheet, live rest timer.
// Anything logged here goes on a scratch date that the script wipes at the end.
import { firefox } from "playwright-core";
import Database from "better-sqlite3";
import { signUserToken } from "../auth-server.js";

const BASE = "http://localhost:5173/pomotask";
const DB = "data/pomotasker.db";
const SHOT = "/tmp/m2";
const db = new Database(DB);
const user = db.prepare("SELECT id FROM users WHERE username = 'p720'").get();
const token = await signUserToken({ id: user.id, username: user.username });

const localDate = (days) => {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const scratch = localDate(3);
const wipe = (date) => {
	const sids = db.prepare("SELECT id FROM workout_sessions WHERE user_id = ? AND date = ?").all(user.id, date).map((r) => r.id);
	if (!sids.length) return;
	const q = sids.map(() => "?").join(",");
	db.prepare(`DELETE FROM workout_sets WHERE session_exercise_id IN (SELECT id FROM session_exercises WHERE session_id IN (${q}))`).run(...sids);
	db.prepare(`DELETE FROM session_exercises WHERE session_id IN (${q})`).run(...sids);
	db.prepare(`DELETE FROM session_groups WHERE session_id IN (${q})`).run(...sids);
	db.prepare(`DELETE FROM workout_sessions WHERE id IN (${q})`).run(...sids);
};
wipe(scratch);

const browser = await firefox.launch({ headless: true });
const views = [
	["phone", 390, 844],
	["tablet", 900, 1200],
	["desktop", 1440, 900],
];

for (const [name, width, height] of views) {
	const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
	await ctx.addCookies([{ name: "pomo_token", value: token, url: BASE }]);
	const page = await ctx.newPage();
	await page.goto(BASE + "/", { waitUntil: "networkidle" });
	const nav = page.getByText("Workout", { exact: true });
	for (let i = 0; i < (await nav.count()); i++) if (await nav.nth(i).isVisible()) { await nav.nth(i).click(); break; }
	await page.waitForSelector(".day-head .date", { timeout: 15000 });
	await page.waitForTimeout(700);
	await page.screenshot({ path: `${SHOT}-day-${name}.png`, fullPage: false });

	// exercise picker
	await page.getByRole("button", { name: "＋ Exercise" }).click();
	await page.waitForSelector(".sheet .row", { timeout: 10000 });
	if (width <= 500) await page.waitForTimeout(200);
	await page.screenshot({ path: `${SHOT}-picker-${name}.png` });
	await page.locator(".scrim").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
	await page.waitForTimeout(400);

	// plan sheet
	await page.getByRole("button", { name: "Plan", exact: true }).click();
	await page.waitForSelector(".sheet .row", { timeout: 10000 });
	await page.waitForTimeout(300);
	await page.screenshot({ path: `${SHOT}-plans-${name}.png` });
	await page.locator(".scrim").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
	await page.waitForTimeout(400);

	// rest timer: stamp a plan on an empty future day, log one set, shoot the bar
	wipe(scratch); // per viewport, else the second run logs "already on this day"
	// Nudge forward to the scratch date ("next day" is the second arrow).
	for (let i = 0; i < 3; i++) { await page.locator(".day-head .arrow").nth(1).click(); await page.waitForTimeout(400); }
	await page.getByRole("button", { name: "Plan", exact: true }).click();
	await page.waitForSelector(".sheet .row", { timeout: 10000 });
	await page.locator(".sheet .row").first().click();
	await page.waitForSelector(".ex .entry", { timeout: 10000 });
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${SHOT}-plan-applied-${name}.png` });
	const first = page.locator(".ex").first();
	await first.locator(".entry .num").first().fill("22.5");
	await first.locator(".entry .num").nth(1).fill("9");
	await first.locator(".log").click();
	await page.waitForSelector(".rest", { timeout: 10000 });
	await page.waitForTimeout(2200);
	await page.screenshot({ path: `${SHOT}-rest-${name}.png` });
	await ctx.close();
}

await browser.close();
wipe(scratch);
db.close();
console.log("shots written");
