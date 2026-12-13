import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import path from "node:path";
import { signUserToken } from "../auth-server.js";

// Same token trick as workflows.spec.js: the login password is only ever a scrypt
// hash in the repo, so the spec mints the cookie the login endpoint would set.
const BASE_URL = process.env.APP_URL || "http://localhost:5173/pomotask";
const DB_PATH = process.env.POMOTASK_DB || path.resolve("data/pomotasker.db");
const TEST_USER = process.env.POMOTASK_TEST_USER || "p720";
const MARKER = "Zz Spec Prompt";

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

async function apiHabits() {
	const res = await fetch(`${BASE_URL}/api/habits`, {
		headers: { Cookie: `pomo_token=${await mintToken()}` },
	});
	return res.json();
}

/** Delete every habit this spec created, prompts and all. */
async function cleanup() {
	const tree = await apiHabits();
	for (const group of tree) {
		for (const habit of group.habits) {
			if (habit.description.startsWith(MARKER)) {
				await fetch(`${BASE_URL}/api/habits/${habit.id}`, {
					method: "DELETE",
					headers: { Cookie: `pomo_token=${await mintToken()}` },
				});
			}
		}
	}
}

test.describe("habit prompts", () => {
	// Phone shape on purpose: the FAB is the only "Add habit" at this width (the side
	// rail's button is hidden), and this is the viewport where prompts could crowd the
	// day circles out of the row.
	test.use({ viewport: { width: 390, height: 844 } });

	test.beforeEach(async ({ page }) => {
		await cleanup();
		await page.context().addCookies([
			{ name: "pomo_token", value: await mintToken(), url: BASE_URL },
		]);
		await page.goto(BASE_URL);
	});

	test.afterEach(async () => {
		await cleanup();
	});

	test("an anchor and a pearl render as typed and survive a reload", async ({ page }) => {
		const name = `${MARKER} bike`;
		await page.getByRole("button", { name: "Add habit" }).click();

		await page.getByRole("textbox", { name: "Name" }).fill(name);
		await page.getByRole("combobox", { name: "Type" }).selectOption("boolean");

		// Pearl first: "If …" is the one that reads as a trigger.
		await page.getByRole("button", { name: "Add prompt" }).click();
		await page.getByRole("combobox", { name: "Prompt kind" }).selectOption("pearl");
		await page
			.getByRole("textbox", { name: "Prompt text" })
			.fill("If I read a negative comment → 5 min intense bike (before 19:00)");

		await page.getByRole("button", { name: "Add prompt" }).click();
		await page.getByRole("combobox", { name: "Prompt kind" }).nth(1).selectOption("anchor");
		// typed without its glue on purpose: the row supplies "After I" itself
		await page.getByRole("textbox", { name: "Prompt text" }).nth(1).fill("open my laptop");

		await page.getByRole("button", { name: "Add prompt" }).click();
		await page.getByRole("combobox", { name: "Prompt kind" }).nth(2).selectOption("while");
		await page.getByRole("textbox", { name: "Prompt text" }).nth(2).fill("I cook dinner");

		await page.getByRole("button", { name: "Add", exact: true }).click();

		const row = page.locator(".habit-row", { hasText: name });
		// the pearl was typed with its own "If", so it must not read "If If …"
		await expect(row.locator(".prompt-pearl")).toContainText(
			"If I read a negative comment → 5 min intense bike (before 19:00)",
		);
		await expect(row.locator(".prompt-anchor")).toContainText("After I open my laptop");
		await expect(row.locator(".prompt-while")).toContainText("While I cook dinner");
		// the connector that ties the prompts to the day squares
		await expect(row.locator(".prompt-arrow")).toHaveCount(3);
		await expect(row.locator(".prompt-arrow").first()).toHaveText("⤵");

		// Both live in the DB, not just the optimistic row.
		await page.reload();
		const after = page.locator(".habit-row", { hasText: name });
		await expect(after.locator(".prompt-pearl")).toContainText(
			"If I read a negative comment → 5 min intense bike (before 19:00)",
		);
		await expect(after.locator(".prompt-anchor")).toContainText("After I open my laptop");
		await expect(after.locator(".prompt-while")).toContainText("While I cook dinner");
	});

	test("editing rewrites a prompt and drops one that is cleared", async ({ page }) => {
		const name = `${MARKER} edit`;
		const created = await fetch(`${BASE_URL}/api/habits`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Cookie: `pomo_token=${await mintToken()}`,
			},
			body: JSON.stringify({
				description: name,
				habitType: "boolean",
				prompts: [
					{ kind: "pearl", text: "If I get a bad review" },
					{ kind: "anchor", text: "After I check email" },
				],
			}),
		});
		expect(created.ok).toBeTruthy();
		const { id: createdId } = await created.json();
		await page.reload();

		const row = page.locator(".habit-row", { hasText: name });
		await row.getByRole("button", { name: "Edit habit" }).click();

		// Both rows are in the sheet; rewrite the pearl and clear the anchor.
		await expect(page.getByRole("textbox", { name: "Prompt text" })).toHaveCount(2);
		await page.getByRole("textbox", { name: "Prompt text" }).first().fill("If the demo goes badly");
		await page.getByRole("textbox", { name: "Prompt text" }).nth(1).fill("");
		await page.getByRole("button", { name: "Save" }).click();

		await expect(row.locator(".prompt-pearl")).toContainText("If the demo goes badly");
		await expect(row.locator(".prompt-anchor")).toHaveCount(0);

		// "I" typed in front of the trigger still reads as "After I …", not "After I I …"
		await fetch(`${BASE_URL}/api/habits/${createdId}`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Cookie: `pomo_token=${await mintToken()}`,
			},
			body: JSON.stringify({
				description: name,
				habitType: "boolean",
				prompts: [{ kind: "anchor", text: "I close my laptop" }],
			}),
		});
		await page.reload();
		await expect(page.locator(".habit-row", { hasText: name }).locator(".prompt-anchor")).toContainText(
			"After I close my laptop",
		);
	});

	test("a while prompt opens its editor as while, not anchor", async ({ page }) => {
		const name = `${MARKER} while`;
		const created = await fetch(`${BASE_URL}/api/habits`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Cookie: `pomo_token=${await mintToken()}`,
			},
			body: JSON.stringify({
				description: name,
				habitType: "boolean",
				prompts: [
					{ kind: "while", text: "I cook dinner" },
					{ kind: "pearl", text: "If I feel stuck" },
				],
			}),
		});
		expect(created.ok).toBeTruthy();
		await page.reload();

		const row = page.locator(".habit-row", { hasText: name });
		await expect(row.locator(".prompt-while")).toContainText("While I cook dinner");
		await row.getByRole("button", { name: "Edit habit" }).click();

		// The sheet used to collapse every non-pearl kind to anchor, so opening an edit
		// flipped a while to "After I" and saving made that stick.
		await expect(page.getByRole("combobox", { name: "Prompt kind" }).first()).toHaveValue("while");
		await expect(page.getByRole("combobox", { name: "Prompt kind" }).nth(1)).toHaveValue("pearl");
		await page.getByRole("button", { name: "Save" }).click();

		await expect(row.locator(".prompt-while")).toContainText("While I cook dinner");
		await expect(row.locator(".prompt-anchor")).toHaveCount(0);
	});

	test("the habit still checks off with prompts attached", async ({ page }) => {
		const name = `${MARKER} checkoff`;
		await fetch(`${BASE_URL}/api/habits`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Cookie: `pomo_token=${await mintToken()}`,
			},
			body: JSON.stringify({
				description: name,
				habitType: "boolean",
				prompts: [{ kind: "pearl", text: "If I feel stuck" }],
			}),
		});
		await page.reload();

		const row = page.locator(".habit-row", { hasText: name });
		await expect(row.locator(".prompt-pearl")).toBeVisible();

		const today = row.locator(".circle-today");
		await expect(today).not.toHaveClass(/circle-complete/);
		await today.click();
		await expect(today).toHaveClass(/circle-complete/);
	});
});
