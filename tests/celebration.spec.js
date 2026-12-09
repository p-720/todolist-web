import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import path from "node:path";
import { signUserToken } from "../auth-server.js";

// Same trick as workouts.spec.js: mint the cookie the login endpoint would set, so this
// spec runs without the password. POMOTASK_TEST_PASSWORD still wins when set.
const BASE_URL = process.env.APP_URL || "http://localhost:5173/pomotask";
const DB_PATH = process.env.POMOTASK_DB || path.resolve("data/pomotasker.db");
const TEST_USER = process.env.POMOTASK_TEST_USER || "p720";
const PREFIX = "Zz Celebration";

let token = null;

async function mintToken() {
	if (token) return token;
	const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
	const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(TEST_USER);
	db.close();
	if (!user) throw new Error(`no user ${TEST_USER} in ${DB_PATH}`);
	token = await signUserToken({ id: user.id, username: user.username });
	return token;
}

// page.request, not the `request` fixture: only the browser context's copy carries the
// session cookie this spec just minted, and every /api/* route needs it.
async function allHabits(api) {
	const res = await api.get(`${BASE_URL}/api/habits`);
	return (await res.json()).flatMap((group) => group.habits ?? []);
}

async function addHabit(api, description, habitType, extra = {}) {
	const res = await api.post(`${BASE_URL}/api/habits`, {
		data: { description, habitType, minValue: null, groupId: null, ...extra },
	});
	if (!res.ok()) throw new Error(`add habit failed: ${res.status()} ${await res.text()}`);
	return (await res.json()).id;
}

async function removeScratch(api) {
	for (const habit of await allHabits(api)) {
		if (habit.description?.startsWith(PREFIX)) {
			await api.delete(`${BASE_URL}/api/habits/${habit.id}`);
		}
	}
}

function todayCircle(page, description) {
	return page.locator(".habit-row").filter({ hasText: description }).locator(".circle-today").first();
}

async function saveValue(page, description, value) {
	await todayCircle(page, description).click();
	await page.waitForSelector('.dialog input[aria-label="Value"]');
	await page.fill('.dialog input[aria-label="Value"]', String(value));
	await page.locator(".dialog .btn-save").click();
	await expect(page.locator(".dialog")).toHaveCount(0);
}

test.describe("check-off celebrations", () => {
	test.beforeEach(async ({ page }) => {
		await page.context().addCookies([
			{ name: "pomo_token", value: await mintToken(), url: BASE_URL },
		]);
		await removeScratch(page.request);
	});

	test.afterEach(async ({ page }) => {
		await removeScratch(page.request);
	});

	// Deliberately built from a fresh boolean habit and a record-beating number rather than
	// "the last habit of the day": this account has dozens of habits, so the day jackpot is
	// not reachable from a test, and a test that depends on the rest of the account being
	// idle is a test that fails on real data (it did).
	test("the floor draws nothing, a new record draws confetti and cleans it up", async ({ page }) => {
		const tag = Date.now();
		const boolName = `${PREFIX} A ${tag}`;
		const numName = `${PREFIX} N ${tag}`;
		await addHabit(page.request, boolName, "boolean");
		await addHabit(page.request, numName, "number", { minValue: 1 });

		await page.goto(BASE_URL);
		await page.waitForSelector(".habit-row");

		// Recorded with an observer rather than asserted after the fact: the pop class lives
		// for half a second, and "did the square animate" is exactly the thing that broke
		// once (a value saved from a sheet chimed and left the square still).
		await page.evaluate(() => {
			window.__pops = [];
			new MutationObserver((records) => {
				for (const r of records) {
					if (!r.target.classList) continue;
					for (const c of r.target.classList) {
						if (c.startsWith("circle-pop-")) window.__pops.push(c);
					}
				}
			}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
		});

		// First-ever check: the floor. The pop classes are deliberately not asserted — they
		// live for half a second and asserting a transient class is the flakiest thing a
		// browser test can do; the ladder itself is pinned in celebration-tier.test.mjs.
		await todayCircle(page, boolName).click();
		await expect(page.locator(".habit-row").filter({ hasText: boolName }).locator(".circle-complete")).toHaveCount(1);
		await expect(page.locator("canvas")).toHaveCount(0);

		// Cold-start value: nice, not confetti — but the square still has to move.
		await saveValue(page, numName, 5);
		await expect(page.locator("canvas")).toHaveCount(0);
		expect(await page.evaluate(() => window.__pops)).toContain("circle-pop-2");

		// Beating the only value on record is the top tier, and the only one that draws.
		await saveValue(page, numName, 9);
		await expect(page.locator("canvas")).toHaveCount(1);

		// The canvas is a transient layer: it must leave the DOM with its last particle.
		await expect(page.locator("canvas")).toHaveCount(0, { timeout: 4000 });
	});
});
