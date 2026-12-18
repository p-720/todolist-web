// A stop that comes from a phone / rofi / a frozen tab must still be recorded:
// the server owns the run and the DB, so it cannot wait on a web client to POST.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import http from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { WebSocket } from "ws";

const dir = mkdtempSync(path.join(tmpdir(), "pomo-ws-save-"));
mkdirSync(path.join(dir, "data"));
process.chdir(dir);
const repo = path.resolve(import.meta.dirname, "..");
const auth = await import(pathToFileURL(path.join(repo, "auth-server.js")).href);
const { initWebSocket } = await import(pathToFileURL(path.join(repo, "ws-server.js")).href);

const db = new Database(path.join(dir, "data/pomotasker.db"));
db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, password_hash TEXT, created_at TEXT);
  CREATE TABLE habits (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, description TEXT, habit_type TEXT DEFAULT 'timer');
  CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, habit_id INTEGER, date TEXT, duration_seconds INTEGER DEFAULT 0, completed_at TEXT, value REAL, run_key TEXT);
  CREATE UNIQUE INDEX uidx_sessions_run_key ON sessions(habit_id, run_key) WHERE run_key IS NOT NULL;
`);
const user = auth.addUser("u", "pw");
db.prepare("INSERT INTO habits (id, user_id, description) VALUES (1, ?, 'Read')").run(user.id);
const token = await auth.signUserToken(user);

const server = http.createServer();
initWebSocket(server, "/pomotask");
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/pomotask/ws?token=${token}`);
await new Promise((res, rej) => {
	ws.on("open", res);
	ws.on("error", rej);
});
const syncs = [];
ws.on("message", (raw) => {
	const msg = JSON.parse(raw);
	if (msg.type === "timer:sync") syncs.push(msg.data);
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const start = (habitId, name = null) =>
	ws.send(
		JSON.stringify({
			type: "timer:update",
			data: {
				activeHabitId: habitId,
				name,
				mode: "stopwatch",
				elapsed: 0,
				running: true,
				startTime: Date.now(),
				elapsedBefore: 0,
			},
		}),
	);
const rows = () => db.prepare("SELECT habit_id, duration_seconds, run_key FROM sessions ORDER BY id").all();

after(() => {
	ws.close();
	server.close();
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

test("a bare stop with no web client still records the session", async () => {
	start(1);
	await wait(1100);
	ws.send(JSON.stringify({ type: "timer:stop" }));
	await wait(300);
	const all = rows();
	assert.equal(all.length, 1);
	assert.ok(all[0].duration_seconds >= 1);
});

test("a web-style stop is saved once even if the client POSTs the same run_key", async () => {
	start(1);
	await wait(1100);
	const live = syncs.at(-1);
	ws.send(
		JSON.stringify({
			type: "timer:update",
			data: {
				activeHabitId: null,
				name: null,
				mode: "stopwatch",
				elapsed: 0,
				running: false,
				startTime: null,
				elapsedBefore: 0,
				runKey: live.runKey,
				serverStartMs: live.serverStartMs,
			},
		}),
	);
	await wait(300);
	const saved = rows();
	assert.equal(saved.length, 2);
	// the web client's own POST is the same run_key: unique index ignores it
	db.prepare(
		"INSERT OR IGNORE INTO sessions (habit_id, date, duration_seconds, completed_at, value, run_key) VALUES (?, date('now'), ?, datetime('now'), NULL, ?)",
	).run(1, saved[1].duration_seconds, saved[1].run_key);
	assert.equal(rows().length, 2);
});

test("a quick task stop writes no session", async () => {
	start(null, "quick");
	await wait(300);
	ws.send(JSON.stringify({ type: "timer:stop" }));
	await wait(300);
	assert.equal(rows().length, 2);
});
