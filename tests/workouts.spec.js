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

test.describe("Workout tab", () => {
	test.beforeEach(async ({ page, request }) => {
		await signIn(page, request);
	});

	test("history shows the imported totals and day rows", async ({ page, request }) => {
		const summary = await (await request.get(api("stats?type=summary"), { headers: { Authorization: `Bearer ${await mintToken()}` } })).json();
		expect(summary.sets).toBeGreaterThan(0);

		await page.goto(BASE_URL);
		const nav = page.getByText("Workout", { exact: true });
		for (let i = 0; i < (await nav.count()); i++) {
			if (await nav.nth(i).isVisible()) {
				await nav.nth(i).click();
				break;
			}
		}

		await expect(page.getByText(String(summary.sets), { exact: true })).toBeVisible();
		await expect(page.getByText(String(summary.days), { exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "History" })).toBeVisible();

		const firstDay = summary.first_date;
		await expect(page.locator(".day-row").first()).toContainText(/sets?/);
		// Older sessions pages in on demand, and the cursor must not re-show what is already listed.
		const before = await page.locator(".day-row").count();
		await page.getByRole("button", { name: "Older sessions" }).click();
		await expect.poll(() => page.locator(".day-row").count()).toBeGreaterThan(before);
		expect(firstDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	test("records list derived PRs, exercise detail renders graph + rep maxes", async ({ page }) => {
		await page.goto(BASE_URL);
		const nav = page.getByText("Workout", { exact: true });
		for (let i = 0; i < (await nav.count()); i++) {
			if (await nav.nth(i).isVisible()) {
				await nav.nth(i).click();
				break;
			}
		}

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

			await page.goto(BASE_URL);
			const nav = page.getByText("Workout", { exact: true });
			for (let i = 0; i < (await nav.count()); i++) {
				if (await nav.nth(i).isVisible()) {
					await nav.nth(i).click();
					break;
				}
			}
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
});
