import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import path from "node:path";
import { signUserToken } from "../auth-server.js";

// The app's only login is a password whose hash is the sole copy of it in the repo, so
// the spec can't derive it. Instead it mints the same `pomo_token` cookie the login
// endpoint would set. POMOTASK_TEST_PASSWORD still wins when set, for runs against a
// remote APP_URL where the local DB isn't reachable.
const BASE_URL = process.env.APP_URL || "http://localhost:5173/pomotask";
const DB_PATH = process.env.POMOTASK_DB || path.resolve("data/pomotasker.db");
const TEST_USER = process.env.POMOTASK_TEST_USER || "p720";

/** Rows the spec writes, torn down by name so a failed run cannot pollute history. */
const SCRATCH_EXERCISE = "Zz Spec Scratch Curl";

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

async function signIn(page, request) {
	if (process.env.POMOTASK_TEST_PASSWORD) {
		const res = await request.post(`${BASE_URL}/api/auth`, {
			data: { action: "login", username: TEST_USER, password: process.env.POMOTASK_TEST_PASSWORD },
		});
		if (!res.ok()) throw new Error(`login as ${TEST_USER} failed: ${res.status()}`);
		const match = res.headers()["set-cookie"]?.match(/^([^=]+)=([^;]*)/);
		if (match) {
			await page.context().addCookies([
				{ name: match[1], value: match[2], domain: new URL(BASE_URL).hostname, path: "/", httpOnly: true },
			]);
			return;
		}
	}
	const jwt = await mintToken();
	await page.context().addCookies([{ name: "pomo_token", value: jwt, url: BASE_URL }]);
}

const api = (path) => `${BASE_URL}/api/workout/${path}`;

// The Workout tab is in the side nav on wide viewports and the bottom bar on narrow
// ones; whichever is visible is the one to click.
async function openWorkout(page) {
	await page.goto(BASE_URL);
	const nav = page.getByText("Workout", { exact: true });
	for (let i = 0; i < (await nav.count()); i++) {
		if (await nav.nth(i).isVisible()) {
			await nav.nth(i).click();
			break;
		}
	}
}

// Wipes a date the spec built in the UI, so the imported history stays the only data.
async function wipeDay(date) {
	const db = new Database(DB_PATH);
	const user = db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER);
	const session = db.prepare("SELECT id FROM workout_sessions WHERE user_id = ? AND date = ?").get(user.id, date);
	if (session) {
		db.prepare("DELETE FROM workout_sets WHERE session_exercise_id IN (SELECT id FROM session_exercises WHERE session_id = ?)").run(session.id);
		db.prepare("DELETE FROM session_exercises WHERE session_id = ?").run(session.id);
		db.prepare("DELETE FROM session_groups WHERE session_id = ?").run(session.id);
		db.prepare("DELETE FROM workout_sessions WHERE id = ?").run(session.id);
	}
	db.close();
}

// Local calendar date offset by days: the app treats dates as calendar days, so a UTC
// format here would drift a day for anyone east of Greenwich.
function localDate(days) {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test.describe("Workout tab", () => {
	test.beforeEach(async ({ page, request }) => {
		await signIn(page, request);
	});

	test("history shows the imported totals and day rows", async ({ page, request }) => {
		const summary = await (await request.get(api("stats?type=summary"), { headers: { Authorization: `Bearer ${await mintToken()}` } })).json();
		expect(summary.sets).toBeGreaterThan(0);

		await openWorkout(page);
		// Day is the landing view now (it is what you open the app to log), so the
		// totals card needs the History tab.
		await page.getByRole("button", { name: "History" }).click();

		await expect(page.getByText(String(summary.sets), { exact: true })).toBeVisible();
		await expect(page.getByText(String(summary.days), { exact: true })).toBeVisible();

		const firstDay = summary.first_date;
		await expect(page.locator(".day-row").first()).toContainText(/sets?/);
		// Older sessions pages in on demand, and the cursor must not re-show what is already listed.
		const before = await page.locator(".day-row").count();
		await page.getByRole("button", { name: "Older sessions" }).click();
		await expect.poll(() => page.locator(".day-row").count()).toBeGreaterThan(before);
		expect(firstDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	test("records list derived PRs, exercise detail renders graph + rep maxes", async ({ page }) => {
		await openWorkout(page);
		await page.getByRole("button", { name: "Records" }).click();
		await expect(page.getByText("Recent records")).toBeVisible();
		await expect(page.locator(".pr-list li").first()).toContainText(/RM/);

		await page.getByRole("button", { name: "Exercises" }).click();
		await page.locator("button.row").first().click();

		await expect(page.locator(".detail h2")).toBeVisible();
		// The graph is the only SVG in the detail card; an empty range draws nothing.
		await expect(page.locator(".card.detail svg path").first()).toBeVisible();
		await expect(page.getByText("best estimated 1RM")).toBeVisible();
		await expect(page.locator(".repmax-cell").first()).toContainText(/RM/);
	});

	test("logging a set reports the PR, and a lighter set after it does not", async ({ page, request }) => {
		const headers = { Authorization: `Bearer ${await mintToken()}` };
		const created = await (await request.post(api("exercises"), { headers, data: { name: SCRATCH_EXERCISE } })).json();
		expect(created.id).toBeTruthy();
		const date = new Date().toISOString().substring(0, 10);

		try {
			const first = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 20, reps: 10 } })).json();
			expect(first.isRepMax).toBe(true);
			expect(first.prLabel).toBe("New 10-rep max");

			// Heavier for fewer reps is a different rep max, so the 10RM stands as a PR.
			const second = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 25, reps: 5 } })).json();
			expect(second.isRepMax).toBe(true);
			expect(second.prLabel).toBe("New 5-rep max");

			// Same reps, lighter: the 20x10 above still owns the 10-rep max.
			const third = await (await request.post(api("sets"), { headers, data: { exerciseId: created.id, date, weight: 15, reps: 10 } })).json();
			expect(third.isRepMax).toBe(false);
			expect(third.prLabel).toBe(null);

			const detail = await (await request.get(api(`stats?type=exercise&exerciseId=${created.id}&range=all`), { headers })).json();
			expect(detail.stats.sets).toBe(3);
			expect(detail.prs.length).toBe(2);
			expect(detail.repMax.bestE1rm).toBeGreaterThan(0);

			await openWorkout(page);
			await page.getByRole("button", { name: "Exercises" }).click();
			await expect(page.getByText(SCRATCH_EXERCISE)).toBeVisible();
		} finally {
			// Archive alone would leave the row in the library forever, so the spec's own
			// rows are hard-deleted by the ids it minted.
			const db = new Database(DB_PATH);
			const sets = db.prepare("SELECT id FROM workout_sets WHERE user_id = ? AND exercise_id = ?").all((await db.prepare("SELECT id FROM users WHERE username = ?").get(TEST_USER)).id, created.id);
			const del = db.prepare("DELETE FROM workout_sets WHERE id = ?");
			for (const s of sets) del.run(s.id);
			db.prepare("DELETE FROM session_exercises WHERE exercise_id = ?").run(created.id);
			db.prepare("DELETE FROM exercise_targets WHERE exercise_id = ?").run(created.id);
			db.prepare("DELETE FROM exercises WHERE id = ?").run(created.id);
			db.close();
		}
	});

	test("day view logs a set, prefills, and stamps a plan onto an empty day", async ({ page }) => {
		// A date ahead of everything in the history, so the day starts empty and the
		// prefill still has something to reach back to.
		const scratch = localDate(1);
		// Wipe up front too, not just in `finally`: a probe or an interrupted run that
		// leaves the scratch date logged otherwise makes the "day starts empty" assertion
		// fail for reasons that have nothing to do with the app.
		await wipeDay(scratch);
		try {
			await openWorkout(page);
			await expect(page.locator(".day-head .date")).toBeVisible();
			// On today, so no "today" jump chip; what is logged today varies by the day the
			// user last trained, so nothing here asserts on today's contents.
			await expect(page.locator(".back-to-today")).toHaveCount(0);

			await page.locator(".day-head .arrow").nth(1).click();
			await expect(page.locator(".back-to-today")).toBeVisible();
			await expect(page.locator(".ex")).toHaveCount(0);

			// `exact` because "Save as plan" also contains "Plan".
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await expect(page.locator(".sheet .row").first()).toBeVisible();
			await page.locator(".sheet .row").first().click();

			const first = page.locator(".ex").first();
			await expect(first).toBeVisible();
			await expect(first.locator(".cue")).toContainText("last");
			// The prefilled inputs are the whole point of the day view: logging should be
			// two taps, not two numbers typed from memory.
			await expect(first.locator(".entry .num").first()).not.toHaveValue("0");

			await first.locator(".entry .num").first().fill("22.5");
			await first.locator(".entry .num").nth(1).fill("9");
			await first.locator(".log").click();
			await expect(first.locator(".chip").first()).toContainText("22.5");
			await expect(first.locator(".chip").first()).toContainText("9");

			await expect(page.locator(".rest")).toBeVisible();
			await page.locator(".rest .mini").last().click();
			await expect(page.locator(".rest")).toHaveCount(0);

			await first.locator(".chip").first().click();
			await page.locator(".edit .num").nth(1).fill("5");
			await page.locator(".edit .mini.ok").click();
			await expect(first.locator(".chip").first()).toContainText("5");

			const withPlan = await page.locator(".ex").count();
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Curl");
			await expect(page.locator(".sheet .row").first()).toBeVisible();
			await page.locator(".sheet .row").first().click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan + 1);

			await page.locator(".ex").last().locator(".tool.danger").click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan);
		} finally {
			await wipeDay(scratch);
		}
	});
});
