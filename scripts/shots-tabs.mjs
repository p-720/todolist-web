// Screenshots every tab at a few widths, for layout work. Read-only: it only navigates.
import { firefox } from "playwright-core";
import Database from "better-sqlite3";
import { signUserToken } from "../auth-server.js";

const BASE = "http://localhost:5173/pomotask";
const OUT = process.env.OUT || "/tmp/shots";
const widths = (process.env.WIDTHS || "471x861,390x844,1440x900").split(",").map((s) => s.split("x").map(Number));

const db = new Database("data/pomotasker.db");
const user = db.prepare("SELECT id, username FROM users WHERE id = (SELECT id FROM users ORDER BY id LIMIT 1)").get();
const token = await signUserToken({ id: user.id, username: user.username });
db.close();

const tabs = (process.env.TABS || "Main").split(",");

for (const [width, height] of widths) {
	const browser = await firefox.launch({ headless: true });
	const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
	await ctx.addCookies([{ name: "pomo_token", value: token, url: BASE }]);
	const page = await ctx.newPage();
	await page.goto(BASE + "/", { waitUntil: "networkidle" });
	await page.waitForTimeout(1200);

	for (const tab of tabs) {
		const btn = page.getByText(tab, { exact: true });
		for (let i = 0; i < (await btn.count()); i++) {
			if (await btn.nth(i).isVisible()) { await btn.nth(i).click(); break; }
		}
		await page.waitForTimeout(900);
		await page.screenshot({ path: `${OUT}/tab-${tab.toLowerCase()}-${width}.png` });
	}

	// Bottom of the list: the last card must clear the bar, not be sliced by it.
	await page.evaluate(() => {
		const el = document.querySelector(".habit-list-inner");
		if (el) el.scrollTop = el.scrollHeight;
	});
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${OUT}/tab-main-bottom-${width}.png` });

	// Where the vertical room goes on the main tab.
	const box = (sel) => page.evaluate((s) => {
		const el = document.querySelector(s);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) };
	}, sel);
	await page.evaluate(() => { const el = document.querySelector(".habit-list-inner"); if (el) el.scrollTop = 0; });
	await page.waitForTimeout(500);
	const rows = {};
	for (const sel of [".app-container", ".mobile-bar", ".focus-rail", ".rail-quote", ".rail-focus", ".rail-week", ".main-panel", ".habit-list", ".habit-list-header", ".habit-list-inner", ".bottom-nav", ".page-head", ".quote-block", ".quote-footer", ".group-section", ".habit-row"]) {
		rows[sel] = await box(sel);
	}
	console.log(width + "x" + height, JSON.stringify(rows, null, 1));

	await ctx.close();
	await browser.close();
}
