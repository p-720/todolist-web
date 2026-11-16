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

	test("day view: plans tick in from the sheet, sets log as editable rows", async ({ page, request }) => {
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

			// Tapping a plan opens it in the sheet with a tick box per exercise: the sheet
			// is the decision, no second step. Counted from the API rather than the sheet, so
			// a plan that lists one exercise twice still expects one box.
			// `exact` because "Save as plan" also contains "Plan".
			const headers = { Authorization: `Bearer ${await mintToken()}` };
			const plan = (await (await request.get(api("templates"), { headers })).json()).templates[0];
			const planExercises = [...new Set(plan.groups.flatMap((g) => g.exercises.map((e) => e.id)))];
			expect(planExercises.length).toBeGreaterThan(1);

						// Every plan is unfolded, so the boxes have to be scoped to the one plan this
			// test is about - and one exercise can legitimately sit in two plans' lists.
			const planBlock = page.locator(".sheet .plan").first();
			const picks = planBlock.locator(".pick");
			const planRow = planBlock.locator(".row");
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await expect(planRow).toBeVisible();
			await expect(planRow).toContainText(`0/${planExercises.length}`);
			await expect(picks).toHaveCount(planExercises.length);

			// The header folds a plan away and back - it is the only thing on the row now.
			await planRow.click();
			await expect(picks).toHaveCount(0);
			await planRow.click();
			await expect(picks).toHaveCount(planExercises.length);

			await picks.first().click();
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);
			await expect(planRow).toContainText(`1/${planExercises.length}`);

			// The sheet stays open so a session can be assembled one box at a time.
			await picks.nth(1).click();
			await expect(page.locator(".ex")).toHaveCount(2);

			// Un-ticking removes the exercise, and since adding it stamped in sets from
			// its last session, that removal asks first - in the app's own dialog now.
			await planBlock.locator(".pick.ticked").first().click();
			await expect(page.getByRole("alertdialog")).toContainText("Remove");
			await page.getByRole("button", { name: "Remove", exact: true }).click();
			await expect(page.locator(".ex")).toHaveCount(1);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);

			// The ticks follow the day, not the trip through the sheet: reopen and they are
			// still where the day actually left them.
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });
			await page.getByRole("button", { name: "Plan", exact: true }).click();
			await expect(picks).toHaveCount(planExercises.length);
			await expect(planBlock.locator(".pick.ticked")).toHaveCount(1);
			await expect(planRow).toContainText(`1/${planExercises.length}`);
			await page.locator(".scrim").click({ position: { x: 5, y: 5 } });

			const first = page.locator(".ex").first();
			await expect(first).toBeVisible();

			// Adding an exercise stamps in the sets from your last session for it, so
			// everything below counts relative to what the add seeded instead of assuming
			// an empty exercise. Read from the API: the day view is the thing under test.
			const seededBody = await (await request.get(api(`day?date=${scratch}`), { headers })).json();
			const seededFrom = seededBody.exercises[0].last.sets;
			expect(seededFrom.length).toBeGreaterThan(0);
			await expect(first.locator(".set-row")).toHaveCount(seededFrom.length);
			await expect(first.locator(".set-row").first().locator("input").first()).toHaveValue(String(seededFrom[0].weight));
			await expect(first.locator(".set-row").first().locator("input").nth(1)).toHaveValue(String(seededFrom[0].reps));
			// The copies come in unticked: a day should only look as done as it is.
			await expect(first.locator(".set-row.done")).toHaveCount(0);

			// The draft row is still there for the set after these.
			await expect(first.locator(".entry .num").first()).not.toHaveValue("0");

			await first.locator(".entry .num").first().fill("22.5");
			await first.locator(".entry .num").nth(1).fill("9");
			await first.locator(".log").click();

			// The set landed as a row, and the row is the editor: no tap-into-edit-mode.
			await expect(first.locator(".set-row")).toHaveCount(seededFrom.length + 1);
			const logged = first.locator(".set-row").nth(seededFrom.length);
			await expect(logged.locator("input").first()).toHaveValue("22.5");
			await expect(logged.locator("input").nth(1)).toHaveValue("9");

			// Two rest cards exist at once (mobile bar, desktop sidebar card) and CSS
			// picks one, so the spec has to name the one its viewport shows.
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
			await expect(page.locator(".rail-rest")).not.toBeVisible();
			await page.locator(".rest-slot .mini").last().click();
			await expect(page.locator(".rest-slot .rest")).toHaveCount(0);

			// Editing a logged set is just typing in it and leaving the field.
			await logged.locator("input").nth(1).fill("5");
			await logged.locator("input").nth(1).blur();
			await expect.poll(async () => {
				const res = await request.get(api(`day?date=${scratch}`), { headers: { Authorization: `Bearer ${await mintToken()}` } });
				const body = await res.json();
				return body.exercises[0].sets.at(-1).reps;
			}).toBe(5);

			// Ticking a set is "that one is done", which is what arms the break. A set
			// logged with markComplete on arrives already ticked, so un-tick and re-tick:
			// the re-tick is the "I fixed a mistake, give me my break back" case.
			await logged.locator(".tool.tick").click();
			await expect(logged).not.toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toHaveCount(0);

			await logged.locator(".tool.tick").click();
			await expect(logged).toHaveClass(/done/);
			await expect(page.locator(".rest-slot .rest")).toBeVisible();
			await page.locator(".rest-slot .mini").last().click();

			const withPlan = await page.locator(".ex").count();
			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Curl");
			await expect(page.locator(".sheet .row").first()).toBeVisible();
			await page.locator(".sheet .row").first().click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan + 1);

			// The exercise's own ✕, not one of the per-set ✕ that now sit in the rows.
			await page.locator(".ex").last().getByLabel("Remove exercise").click();
			await page.getByRole("button", { name: "Remove", exact: true }).click();
			await expect.poll(() => page.locator(".ex").count()).toBe(withPlan);
		} finally {
			await wipeDay(scratch);
		}
	});

	test("category chips filter the exercise library", async ({ page }) => {
		await openWorkout(page);
		await page.locator(".seg-btn", { hasText: "Exercises" }).first().click();
		await expect(page.locator(".table .row").first()).toBeVisible();
		const everything = await page.locator(".table .row").count();

		const chip = page.locator(".chips button.chip", { hasText: "Chest" }).first();
		await chip.click();
		await expect.poll(() => page.locator(".table .row").count()).toBeLessThan(everything);
		await expect(chip).toHaveClass(/active/);

		// The chip is a toggle, so tapping it again is the way back - no separate clear.
		await chip.click();
		await expect.poll(() => page.locator(".table .row").count()).toBe(everything);
	});

	test("from 1360px up the rest moves to the right sidebar", async ({ page }) => {
		const scratch = localDate(2);
		await wipeDay(scratch);
		try {
			await page.setViewportSize({ width: 1440, height: 900 });
			await openWorkout(page);
			await page.locator(".day-head .arrow").nth(1).click();
			await expect(page.locator(".day-head .arrow")).toHaveCount(2);

			await page.getByRole("button", { name: "＋ Exercise" }).click();
			await page.locator(".sheet .search").fill("Lat Pulldown");
			await page.locator(".sheet .row").first().click();
			await expect(page.locator(".ex")).toHaveCount(1);

			const first = page.locator(".ex").first();
			await first.locator(".entry .num").first().fill("20");
			await first.locator(".entry .num").nth(1).fill("10");
			await first.locator(".log").click();

			// The hint under the row quotes what this lifter has actually done at this
			// weight across all history - it is the reason to type a weight at all.
			await expect(first.locator(".set-hint").first()).toHaveText(
				/^best ever at [\d.]+ kg: \d+ reps$|never logged this heavy - \d+ reps at [\d.]+ kg$/,
			);

			// The sticky bar is for phones; on a desktop width the same countdown belongs
			// in the sidebar rail, and exactly one of the two is on screen.
			await expect(page.locator(".rail-rest")).toBeVisible();
			await expect(page.locator(".rail-rest .rest-time")).toBeVisible();
			await expect(page.locator(".rest-slot .rest")).not.toBeVisible();

			await page.locator(".rail-rest .mini").last().click();
			await expect(page.locator(".rail-rest")).toHaveCount(0);
		} finally {
			await wipeDay(scratch);
		}
	});
});
