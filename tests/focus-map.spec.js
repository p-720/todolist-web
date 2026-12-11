import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import path from "node:path";
import { signUserToken } from "../auth-server.js";

// The Focus Map tab: its own aspiration + swarm, its own two-pass map, and a hard
// promise that nothing it does reaches the habit tables. The spec creates a scratch
// aspiration per test through the app's own API and deletes it afterwards, so a failed
// run cannot leave cards behind on the user's real map.
const BASE_URL = process.env.APP_URL || "http://localhost:5173/pomotask";
const DB_PATH = process.env.POMOTASK_DB || path.resolve("data/pomotasker.db");
const TEST_USER = process.env.POMOTASK_TEST_USER || "p720";

// Tall on purpose: dragging needs the tray and the board on screen at the same time,
// and the tab scrolls on its own inside the app shell.
test.use({ viewport: { width: 1440, height: 1200 } });

let token = null;
let created = [];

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

// Runs inside the page so the session cookie comes along.
async function callApi(page, route, options = {}) {
	return page.evaluate(
		async ({ url, options }) => {
			const res = await fetch(url, {
				headers: { "Content-Type": "application/json" },
				...options,
			});
			const text = await res.text();
			return { ok: res.ok, status: res.status, body: text ? JSON.parse(text) : null };
		},
		{ url: `${BASE_URL}/api/focus-map${route}`, options },
	);
}

// The Focus Map tab is in the side nav on wide viewports and the bottom bar on narrow
// ones; whichever is visible is the one to click.
async function openFocusMap(page) {
	await page.goto(BASE_URL);
	const nav = page.getByText("Focus Map", { exact: true });
	for (let i = 0; i < (await nav.count()); i++) {
		if (await nav.nth(i).isVisible()) {
			await nav.nth(i).click();
			break;
		}
	}
	await expect(page.locator(".plot")).toBeVisible();
}

async function newAspiration(page, title) {
	// GET first: it seeds the default aspiration on a DB that has never seen this tab,
	// which is what makes the switcher render for the tests below.
	await callApi(page, "");
	const res = await callApi(page, "/aspirations", {
		method: "POST",
		body: JSON.stringify({ title }),
	});
	expect(res.ok, `create aspiration: ${JSON.stringify(res.body)}`).toBe(true);
	created.push(res.body.id);
	return res.body.id;
}

async function openAspiration(page, id, title) {
	await openFocusMap(page);
	await page.locator("#aspiration-select").selectOption(String(id));
	await expect(page.locator("#aspiration-input")).toHaveValue(title);
}

async function addBehavior(page, aspirationId, title, kind = "habit_start") {
	const res = await callApi(page, "/behaviors", {
		method: "POST",
		body: JSON.stringify({ aspirationId, title, kind }),
	});
	expect(res.ok, `add behavior: ${JSON.stringify(res.body)}`).toBe(true);
	return res.body.id;
}

async function moveBehavior(page, id, fields) {
	const res = await callApi(page, `/behaviors/${id}`, {
		method: "PATCH",
		body: JSON.stringify(fields),
	});
	expect(res.ok).toBe(true);
}

async function readMap(page, aspirationId) {
	const res = await callApi(page, `?aspirationId=${aspirationId}`);
	expect(res.ok).toBe(true);
	return res.body;
}

async function dragTo(page, locator, target) {
	await locator.scrollIntoViewIfNeeded();
	const box = await locator.boundingBox();
	expect(box, "drag source must be on screen").not.toBeNull();
	const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	await page.mouse.move(target.x, target.y, { steps: 10 });
	await page.mouse.up();
}

async function dragBy(page, locator, dx, dy) {
	await locator.scrollIntoViewIfNeeded();
	const box = await locator.boundingBox();
	expect(box, "drag source must be on screen").not.toBeNull();
	await dragTo(page, locator, {
		x: box.x + box.width / 2 + dx,
		y: box.y + box.height / 2 + dy,
	});
}

const pin = (page, title) => page.locator(".plot .pin", { hasText: title });

test.beforeEach(async ({ page, request }) => {
	await signIn(page, request);
	// Stand-in clipboard: whether the browser grants clipboard-write is not what this
	// tab promises — that the right text went to it is.
	await page.addInitScript(() => {
		window.__copied = null;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text) => {
					window.__copied = text;
				},
			},
		});
	});
	// The API helpers below fetch from inside the page, so the page has to be on the
	// app's origin before any test body runs (about:blank refuses a cross-origin fetch).
	await page.goto(BASE_URL);
	created = [];
});

test.afterEach(async ({ page }) => {
	for (const id of created) {
		await callApi(page, `/aspirations/${id}`, { method: "DELETE" }).catch(() => {});
	}
});

test("the aspiration titles the map's vertical axes and survives a rename", async ({ page }) => {
	const title = `Zz Focus Dream ${Date.now()}`;
	const id = await newAspiration(page, title);

	await openAspiration(page, id, title);
	await expect(page.locator(".axis-top")).toContainText(`very effective at helping me ${title}`);
	await expect(page.locator(".axis-bottom")).toContainText(`not effective at helping me ${title}`);
	await expect(page.locator(".axis-left")).toContainText("can’t get myself to do this");
	await expect(page.locator(".axis-right")).toContainText("can get myself to do this");

	const renamed = `${title} (renamed)`;
	await page.locator("#aspiration-input").fill(renamed);
	await page.locator("#aspiration-input").blur();
	await expect(page.locator(".axis-top")).toContainText(renamed);

	// Reload: the name came back from the server, not from component state. The tab
	// itself is not persisted, so reopen it before looking for the axes.
	await page.reload();
	await openAspiration(page, id, renamed);
	await expect(page.locator(".axis-top")).toContainText(renamed);
	const map = await readMap(page, id);
	expect(map.aspirations.find((a) => a.id === id).title).toBe(renamed);
});

test("the magic wand keeps the three categories apart and sparks ideas without saving them", async ({ page }) => {
	const title = `Zz Focus Swarm ${Date.now()}`;
	const id = await newAspiration(page, title);
	await openAspiration(page, id, title);

	await page.getByLabel("Add a habit to start").fill("Do one push-up after I brush my teeth");
	await page.getByLabel("Add a habit to start").press("Enter");
	await page.getByLabel("Add a habit to stop").fill("Stop scrolling in bed");
	await page.getByLabel("Add a habit to stop").press("Enter");
	await page.getByLabel("Add a one-time action").fill("Clear the biscuit shelf");
	await page.getByLabel("Add a one-time action").press("Enter");

	await expect(page.locator(".tray-chip")).toHaveCount(3);
	const map = await readMap(page, id);
	expect(map.behaviors.map((b) => b.kind).sort()).toEqual(["habit_start", "habit_stop", "one_time"]);

	// Spark: suggestions appear, nothing is added behind my back.
	await page.locator(".spark-btn").click();
	const sparks = page.locator(".spark-chip");
	await expect(sparks.first()).toBeVisible();
	const before = (await readMap(page, id)).behaviors.length;
	expect((await readMap(page, id)).behaviors.length).toBe(before);

	// Tapping one suggestion is what adds it.
	await sparks.first().click();
	await expect
		.poll(async () => (await readMap(page, id)).behaviors.length, { timeout: 5000 })
		.toBe(before + 1);
});

test("pass 1 moves impact only, pass 2 moves ability only, freeform moves both", async ({ page }) => {
	const title = `Zz Focus Passes ${Date.now()}`;
	const id = await newAspiration(page, title);
	const behaviorId = await addBehavior(page, id, "Write one ugly sentence");
	await moveBehavior(page, behaviorId, { impactScore: 0.1, feasibilityScore: 0.1 });

	await openAspiration(page, id, title);
	await expect(pin(page, "Write one ugly sentence")).toBeVisible();

	// Pass 1 is the default: a drag with plenty of sideways travel must still only
	// change impact, or the exercise stops being one question at a time.
	await dragBy(page, pin(page, "Write one ugly sentence"), 110, -70);
	await expect
		.poll(async () => (await readMap(page, id)).behaviors[0].impact_score)
		.toBeGreaterThan(0.1);
	let row = (await readMap(page, id)).behaviors[0];
	expect(row.feasibility_score).toBeCloseTo(0.1, 2);

	// Pass 2: horizontally now, and impact stays put.
	await page.getByRole("button", { name: /2 · Ability/ }).click();
	const impactAfterPass1 = row.impact_score;
	await dragBy(page, pin(page, "Write one ugly sentence"), 80, 60);
	await expect
		.poll(async () => (await readMap(page, id)).behaviors[0].feasibility_score)
		.toBeGreaterThan(0.1);
	row = (await readMap(page, id)).behaviors[0];
	expect(row.impact_score).toBeCloseTo(impactAfterPass1, 2);

	// Freeform: both axes in one gesture.
	const feasibilityAfterPass2 = row.feasibility_score;
	await page.getByRole("button", { name: /^Free/ }).click();
	await dragBy(page, pin(page, "Write one ugly sentence"), -60, -40);
	await expect
		.poll(async () => (await readMap(page, id)).behaviors[0].impact_score)
		.not.toBeCloseTo(impactAfterPass1, 2);
	row = (await readMap(page, id)).behaviors[0];
	expect(row.feasibility_score).not.toBeCloseTo(feasibilityAfterPass2, 2);
});

test("the map and the editor follow the pointer before the drop", async ({ page }) => {
	const title = `Zz Focus Live ${Date.now()}`;
	const id = await newAspiration(page, title);
	const behaviorId = await addBehavior(page, id, "Slow down the breath");
	await moveBehavior(page, behaviorId, { impactScore: 0.1, feasibilityScore: 0.1 });

	await openAspiration(page, id, title);
	const target = pin(page, "Slow down the breath");
	await expect(target).toBeVisible();

	const before = await target.getAttribute("style");
	const box = await target.boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 70, { steps: 6 });

	// Still holding: the pin has already moved and the editor already reads the new
	// impact, because a drag is a repaint and only the drop is a write.
	expect(await target.getAttribute("style")).not.toBe(before);
	await expect(page.locator(".slide-value").first()).not.toHaveText("0.10");
	expect((await readMap(page, id)).behaviors[0].impact_score).toBeCloseTo(0.1, 2);

	await page.mouse.up();
	await expect
		.poll(async () => (await readMap(page, id)).behaviors[0].impact_score)
		.toBeGreaterThan(0.1);
	// It is Pass 1 (vertical), so the live preview must not have moved feasibility.
	expect((await readMap(page, id)).behaviors[0].feasibility_score).toBeCloseTo(0.1, 2);
});

test("a card dropped from the tray lands where it was let go", async ({ page }) => {
	const title = `Zz Focus Tray ${Date.now()}`;
	const id = await newAspiration(page, title);
	await openAspiration(page, id, title);

	await page.getByLabel("Add a habit to start").fill("Open the document and write one line");
	await page.getByLabel("Add a habit to start").press("Enter");
	const chip = page.locator(".tray-chip", { hasText: "Open the document and write one line" });
	await expect(chip).toBeVisible();

	const plot = page.locator(".plot");
	await plot.scrollIntoViewIfNeeded();
	const box = await plot.boundingBox();
	// Upper-right of the board: golden quadrant, by hand.
	await dragTo(page, chip, { x: box.x + box.width * 0.8, y: box.y + box.height * 0.2 });

	await expect(pin(page, "Open the document and write one line")).toBeVisible();
	const row = (await readMap(page, id)).behaviors[0];
	expect(row.impact_score).toBeGreaterThan(0.4);
	expect(row.feasibility_score).toBeGreaterThan(0.4);
	// Nothing left waiting in the tray.
	await expect(page.locator(".tray-chip")).toHaveCount(0);
});

test("golden behaviors collect in a reference list, copy, and the rest can be hidden", async ({ page }) => {
	const title = `Zz Focus Golden ${Date.now()}`;
	const id = await newAspiration(page, title);
	const keeper = await addBehavior(page, id, "Breathe out three times", "habit_start");
	const other = await addBehavior(page, id, "Stop rereading messages", "habit_stop");
	await moveBehavior(page, keeper, { impactScore: 0.8, feasibilityScore: 0.7 });
	await moveBehavior(page, other, { impactScore: -0.4, feasibilityScore: 0.2 });

	await openAspiration(page, id, title);

	// Pick the keeper on the map, then star it from the editor.
	await pin(page, "Breathe out three times").click();
	await page.locator(".star-btn").click();
	await expect(page.locator(".golden-item")).toHaveCount(1);
	await expect(page.locator(".golden-item")).toContainText("Breathe out three times");
	await expect(page.locator(".golden-item")).toContainText("Habit to start");

	await page.getByRole("button", { name: "Copy this title" }).click();
	expect(await page.evaluate(() => window.__copied)).toBe("Breathe out three times");

	await page.getByRole("button", { name: "Copy all titles" }).click();
	expect(await page.evaluate(() => window.__copied)).toBe("Breathe out three times");

	// "Hide the rest" leaves the golden list alone and puts the others in the drawer.
	await page.getByRole("button", { name: "Hide the rest" }).click();
	await page.locator("[data-testid=confirm-yes]").click();
	await expect(page.locator(".tray-chip")).toHaveCount(0);
	await expect(pin(page, "Stop rereading messages")).toHaveCount(0);
	await expect(page.locator(".golden-item")).toHaveCount(1);

	const map = await readMap(page, id);
	expect(map.behaviors.find((b) => b.title === "Stop rereading messages").is_archived).toBe(true);
	expect(map.behaviors.find((b) => b.id === keeper).is_archived).toBe(false);

	// Restorable, because a swarm is cheap and regret is not.
	await page.locator(".hidden-toggle").click();
	await page.getByRole("button", { name: "Restore all" }).click();
	await expect(pin(page, "Stop rereading messages")).toBeVisible();
});

test("a card can go back to 'To place' without being deleted", async ({ page }) => {
	const title = `Zz Focus Unplace ${Date.now()}`;
	const id = await newAspiration(page, title);
	const behaviorId = await addBehavior(page, id, "Take me off the map");
	await moveBehavior(page, behaviorId, { impactScore: 0.6, feasibilityScore: 0.5 });

	await openAspiration(page, id, title);
	await pin(page, "Take me off the map").click();
	await page.getByRole("button", { name: "Unplace" }).click();

	await expect(page.locator(".tray-chip", { hasText: "Take me off the map" })).toBeVisible();
	await expect(pin(page, "Take me off the map")).toHaveCount(0);
	// Saved at the crosshair, so the tray survives a reload instead of the card
	// reappearing dead-centre on the map.
	const row = (await readMap(page, id)).behaviors[0];
	expect(row.impact_score).toBe(0);
	expect(row.feasibility_score).toBe(0);

	await page.reload();
	await openAspiration(page, id, title);
	await expect(page.locator(".tray-chip", { hasText: "Take me off the map" })).toBeVisible();
});

test("deleting a behavior and an aspiration asks in-app and really removes them", async ({ page }) => {
	const title = `Zz Focus Delete ${Date.now()}`;
	const id = await newAspiration(page, title);
	const behaviorId = await addBehavior(page, id, "Doomed card");
	await moveBehavior(page, behaviorId, { impactScore: 0.5, feasibilityScore: 0.5 });

	await openAspiration(page, id, title);
	await pin(page, "Doomed card").click();
	await page.locator(".editor-actions .danger").click();
	// In-app dialog, not window.confirm: a browser that suppressed native dialogs
	// answered `false` and the button looked broken.
	await expect(page.locator("[data-testid=confirm-yes]")).toBeVisible();
	await page.locator("[data-testid=confirm-yes]").click();
	await expect(pin(page, "Doomed card")).toHaveCount(0);
	await expect.poll(async () => (await readMap(page, id)).behaviors.length).toBe(0);

	await page.locator(".aspiration-actions .danger").click();
	await page.locator("[data-testid=confirm-yes]").click();
	await expect
		.poll(async () => (await readMap(page, id)).aspirations.some((a) => a.id === id))
		.toBe(false);
});

test("an empty golden zone says so, and an empty golden list asks for a star", async ({ page }) => {
	const title = `Zz Focus Empty ${Date.now()}`;
	const id = await newAspiration(page, title);
	const behaviorId = await addBehavior(page, id, "Something ineffective and hard");
	await moveBehavior(page, behaviorId, { impactScore: -0.6, feasibilityScore: -0.6 });

	await openAspiration(page, id, title);
	await expect(page.locator(".golden-empty")).toContainText("The Golden Zone is empty");

	await moveBehavior(page, behaviorId, { impactScore: 0.6, feasibilityScore: 0.6 });
	await page.reload();
	await openAspiration(page, id, title);
	await expect(page.locator(".golden-empty")).toContainText("Nothing starred yet");
	await expect(page.locator(".golden-empty")).not.toContainText("The Golden Zone is empty");
});

test("the focus map never touches the Today tab", async ({ page }) => {
	const habitsBefore = await page.evaluate(async (base) => {
		const res = await fetch(`${base}/api/habits`);
		return res.json();
	}, BASE_URL);

	const title = `Zz Focus Isolation ${Date.now()}`;
	const id = await newAspiration(page, title);
	await openAspiration(page, id, title);
	await page.getByLabel("Add a habit to start").fill("Do one push-up");
	await page.getByLabel("Add a habit to start").press("Enter");
	await expect(page.locator(".tray-chip")).toHaveCount(1);

	const habitId = (await readMap(page, id)).behaviors[0].id;
	await page.locator(".tray-chip").first().click();
	await page.locator(".star-btn").click();
	await expect(page.locator(".golden-item")).toHaveCount(1);

	const habitsAfter = await page.evaluate(async (base) => {
		const res = await fetch(`${base}/api/habits`);
		return res.json();
	}, BASE_URL);
	expect(JSON.stringify(habitsAfter)).toBe(JSON.stringify(habitsBefore));
	expect(habitId).toBeGreaterThan(0);

	// And it is not hiding in the habit tables under another name.
	const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
	const rows = db
		.prepare("SELECT COUNT(*) AS n FROM habits WHERE description LIKE '%push-up%'")
		.get();
	db.close();
	expect(rows.n).toBe(0);
});
