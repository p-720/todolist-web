import { WebSocketServer } from "ws";
import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "fs";
import path from "path";
import { authenticateFromRequest } from "./auth-server.js";

// Standalone module: runs outside the SvelteKit bundle, so NO imports from
// src/ (the flake ships this file without src/). Own sqlite connection; habit
// lookups are hand-mirrored from src/lib/server/db.ts — keep in sync.
const dbPath = path.join(process.cwd(), "data", "pomotasker.db");
let db;

function getDb() {
	if (!db) {
		const dir = path.dirname(dbPath);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		db = new Database(dbPath);
		db.pragma("journal_mode = WAL");
	}
	return db;
}

function getHabitRow(id) {
	return getDb().prepare("SELECT id, name, goal_id FROM habits WHERE id = ?").get(id);
}
function getHabitByGoalId(goalId) {
	return getDb()
		.prepare("SELECT id, name, goal_id FROM habits WHERE goal_id = ? ORDER BY id LIMIT 1")
		.get(goalId);
}

// Per-user live state. A user's clients (browser PWA, Android WebView,
// desktop PWA) all share one logical timer, keyed by user id.
const STOPPED = {
	activeHabitId: null,
	name: null,
	mode: "stopwatch",
	elapsed: 0,
	running: false,
	startTime: null,
	elapsedBefore: 0,
	serverStartMs: null,
	runKey: null,
};

// The timer run is timed by THIS clock. Clients used to time it with
// `Date.now() - startTime` where startTime was a wall clock written by whoever
// started (desktop / phone / rofi) and read by whoever stopped — clock skew,
// suspend, or a stale start leaked straight into the session duration (a 5 min
// run landing as 6665s). Hand-mirrored caps with src/lib/stores/timer.js.
const MAX_SESSION_SECONDS = 6 * 60 * 60;
const GHOST_TTL_MS = MAX_SESSION_SECONDS * 1000;
// keys only ever set by us; a client echoes our stamped state back in its next
// update, and letting that poison serverStartMs would re-open the same bug
const SERVER_ONLY_KEYS = ["serverNow", "serverElapsed", "serverStartMs", "runKey"];
// How far back a re-announcing client may push the run's start. Only a run started
// in this page session can be re-announced (a reload loses the local state), and
// such a start is lost for seconds — the socket handshake, at worst. Anything
// larger is stale state, and trusting it is the original bug wearing a new hat: a
// client claiming 6665 here back-dates the run and the stop books 6665s.
const REANNOUNCE_GRACE_SECONDS = 30;

// One send that cannot take the rest of the message down with it: a backpressured
// or half-closed socket throwing here would leave the user's other clients holding
// a running timer nobody stopped — exactly the ghost this file exists to prevent.
function sendSafe(ws, text) {
	try {
		if (ws?.readyState === 1 /* OPEN */) ws.send(text);
	} catch (e) {
		console.log(`[ws] send dropped: ${e?.message ?? e}`);
	}
}

function clampSeconds(s) {
	if (!Number.isFinite(s)) return 0;
	return Math.max(0, Math.min(MAX_SESSION_SECONDS, Math.floor(s)));
}

function sessionDateOrToday(value) {
	if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
		const parsed = new Date(`${value}T00:00:00.000Z`);
		if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) {
			return value;
		}
	}
	const today = new Date();
	return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
		today.getDate(),
	).padStart(2, "0")}`;
}

// Same identity formula as runKeyOf() in src/lib/stores/timer.js — both must
// derive it from state every client shares, so N clients stopping one run
// collide on one sessions.run_key instead of writing N sessions.
function runKeyOf(d) {
	if (!d?.running) return null;
	const who = d.activeHabitId ?? d.name ?? "none";
	return `${who}:${d.startTime ?? "none"}:${d.elapsedBefore ?? 0}`;
}

function clientFields(d) {
	const out = {};
	for (const [k, v] of Object.entries(d || {})) {
		if (!SERVER_ONLY_KEYS.includes(k)) out[k] = v;
	}
	return out;
}

function liveRun(state) {
	return state.run
		? { runKey: state.run.key, serverStartMs: state.run.startServerMs }
		: { runKey: null, serverStartMs: null };
}

function openRun(state, d) {
	const key = runKeyOf(d);
	if (!key) return;
	if (state.run?.key === key) return;
	// A client re-announcing a run we never saw (it started while its socket was
	// down) claims how long it has been running. That claim is unverifiable, so it is
	// bounded to the window a start can actually be lost in.
	const claimed = Number.isFinite(d.elapsed)
		? Math.min(REANNOUNCE_GRACE_SECONDS, clampSeconds(d.elapsed))
		: 0;
	state.run = { key, startServerMs: Date.now() - claimed * 1000 };
}

function closeRun(state) {
	const run = state.run;
	state.run = null;
	return run
		? { runKey: run.key, elapsed: clampSeconds((Date.now() - run.startServerMs) / 1000) }
		: null;
}

// A stop relayed by a phone / rofi / a frozen browser tab never reaches a web
// client able to POST it. The server already knows the habit and the elapsed,
// so save it here; the web clients' POST then collides on run_key and is a no-op.
function saveRunSession(user, habitId, elapsed, runKey, date) {
	if (!habitId || !runKey || !(elapsed > 0)) return false;
	try {
		const db = getDb();
		if (!db.prepare("SELECT id FROM habits WHERE id = ? AND user_id = ?").get(habitId, user.id)) {
			return false;
		}
		const now = new Date().toISOString().replace("T", " ").substring(0, 19);
		db.prepare(
			"INSERT OR IGNORE INTO sessions (habit_id, date, duration_seconds, completed_at, value, run_key) VALUES (?, ?, ?, ?, NULL, ?)",
		).run(habitId, date, elapsed, now, runKey);
		return true;
	} catch (e) {
		console.error(`[ws] session save failed: ${e?.message ?? e}`);
		return false;
	}
}

const stateByUser = new Map(); // userId -> { user, timer, lastHabitId, lastSessionId, snapshot }
// userId -> Set<WebSocket>
const connections = new Map();

function getState(user) {
	let st = stateByUser.get(user.id);
	if (!st) {
		st = {
			user,
			timer: null,
			lastHabitId: null,
			lastSessionId: null,
			run: null,
			snapshot: { ...STOPPED },
		};
		stateByUser.set(user.id, st);
	}
	return st;
}

// A run older than the TTL, or one we cannot time at all, is a ghost: a stop
// nobody relayed, whose age would become the next session's duration. Decided
// once per message rather than inside the snapshot builder, so a ghostly update
// cannot hand the sender STOPPED and its peers `running:true` in the same round.
function expireGhost(state) {
	if (!state || !state.snapshot.running) return false;
	const ageMs = state.run ? Date.now() - state.run.startServerMs : Infinity;
	if (ageMs <= GHOST_TTL_MS) return false;
	console.log(
		`[ws] expired ghost timer for ${state.user.username} (age ${Number.isFinite(ageMs) ? Math.floor(ageMs / 1000) + "s" : "unknown"})`,
	);
	state.run = null;
	state.timer = null;
	state.snapshot = { ...STOPPED };
	return true;
}

// Full running state for a client that just connected, or an echo back to the
// sender (its own broadcast is filtered out by clientId, so the stamps never
// reach it otherwise).
function syncSnapshot(user) {
	const state = stateByUser.get(user.id);
	const snap = state ? { ...state.snapshot } : { ...STOPPED };
	return {
		...snap,
		serverNow: Date.now(),
		serverElapsed:
			state?.run && snap.running ? clampSeconds((Date.now() - state.run.startServerMs) / 1000) : undefined,
	};
}


function broadcastToUser(userId, message) {
	const clients = connections.get(userId);
	if (!clients) return;
	const text = JSON.stringify(message);
	for (const c of clients) sendSafe(c, text);
}

function handleMessage(ws, user, msg) {
	const state = getState(user);
	if (msg.type === "ping") {
		ws.send(JSON.stringify({ type: "pong", user: user.username }));
		return;
	}

	// Keep the persistent snapshot (like the pre-auth server did): a client
	// that reconnects later (tab refresh, app backgrounded) is synced this
	// state on connect, so a running timer survives reloads.
	if (msg.type === "timer:update") {
		const d = msg.data || {};
		const fromClient = clientFields(d);
		const wasActiveHabitId = state.snapshot?.activeHabitId ?? state.timer?.habitId ?? null;
		// Expire before anything is built: if this update landed on a ghost, the
		// answer the user's other clients get has to be the stopped state too.
		const ghosted = expireGhost(state);
		const running = d.running && !ghosted;
		let outData = { ...fromClient };
		let saved = false;
		if (running) {
			openRun(state, d);
		} else {
			const closed = closeRun(state);
			if (closed != null) {
				outData.serverElapsed = closed.elapsed;
				saved = saveRunSession(
					user,
					wasActiveHabitId,
					closed.elapsed,
					closed.runKey,
					sessionDateOrToday(msg.sessionDate),
				);
			}
		}
		// a non-running update IS the stopped state: fold over STOPPED so a client
		// that omits fields can't leave the snapshot half-running
		state.snapshot = running
			? { ...state.snapshot, ...fromClient, ...liveRun(state) }
			: { ...STOPPED, ...fromClient, ...liveRun(state) };
		state.timer = running && d.activeHabitId ? { running: true, habitId: d.activeHabitId } : null;
		state.lastHabitId = d.activeHabitId ?? null;
		outData = ghosted
			? { ...STOPPED, serverNow: Date.now(), runKey: null, serverStartMs: null }
			: { ...outData, serverNow: Date.now(), ...liveRun(state) };
		// Peers before the sender: the echo used to go out first, so a throw on the
		// sender's socket aborted the broadcast and left every other client holding a
		// running timer nobody had stopped.
		broadcastToUser(user.id, { ...msg, data: outData, user: user.username });
		if (saved) broadcastToUser(user.id, { type: "sessions:update", user: user.username });
		// its own broadcast is filtered by clientId — without this echo the client
		// that just started/stopped never sees the stamps for its own run
		sendSafe(ws, JSON.stringify({ type: "timer:sync", data: syncSnapshot(user), user: user.username }));
		return;
	} else if (msg.type === "timer:stop") {
		// A bare `timer:stop` (rofi / polybar / phone picker) carries no data.
		// Normalize to a full stopped state: otherwise the snapshot stays
		// "running" forever when no web client is connected to echo the stop, and
		// every new client is synced a stale running timer.
		const wasActiveHabitId = state.snapshot?.activeHabitId ?? state.timer?.habitId ?? null;
		const closed = closeRun(state);
		state.snapshot = { ...STOPPED, ...clientFields(msg.data), ...liveRun(state) };
		state.timer = null;
		msg = {
			...msg,
			data: {
				...(msg.data || {}),
				...(closed != null ? { serverElapsed: closed.elapsed } : {}),
				...liveRun(state),
				serverNow: Date.now(),
			},
		};
		// Raw router: broadcast to the user's other clients (same shape the
		// pre-auth server used; `user` tells each client whose state this is).
		broadcastToUser(user.id, { ...msg, user: user.username });
		if (
			closed &&
			saveRunSession(
				user,
				wasActiveHabitId,
				closed.elapsed,
				closed.runKey,
				sessionDateOrToday(msg.sessionDate),
			)
		) {
			broadcastToUser(user.id, { type: "sessions:update", user: user.username });
		}
		return;
	}

	// Raw router: broadcast to the user's other clients (same shape the
	// pre-auth server used; `user` tells each client whose state this is).
	broadcastToUser(user.id, { ...msg, user: user.username });
}

export function initWebSocket(
	server,
	basePath = "/pomotask",
	{ passive = false } = {},
) {
	const wss = new WebSocketServer({ noServer: true });

	server.on("upgrade", (req, socket, head) => {
		const url = new URL(req.url ?? "", "http://localhost");
		const path_ = `${basePath}/ws`;
		if (url.pathname !== path_) {
			// passive = shared server (vite dev): other upgrade consumers exist
			// (vite's HMR ws) — never touch sockets that aren't ours.
			if (!passive) socket.destroy();
			return;
		}

		// Authenticate BEFORE upgrading: cookie (browsers), ?token=<jwt> or
		// ?key=<api key> (native clients / scripts).
		const cookieHeader = req.headers["cookie"];
		const authHeader = req.headers["authorization"];
		const search = url.searchParams.get("token")
			? `?token=${url.searchParams.get("token")}`
			: url.searchParams.get("key")
				? `?key=${url.searchParams.get("key")}`
				: "";

		authenticateFromRequest({ cookieHeader, authHeader, search })
			.then((user) => {
				if (!user) {
					try {
						req.socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
					} catch {}
					socket.destroy();
					return;
				}
				wss.handleUpgrade(req, socket, head, (ws) => {
					wss.emit("connection", ws, req, user);
				});
			})
			.catch(() => socket.destroy());
	});

	wss.on("connection", (ws, req, user) => {
		console.log(`[ws] ${user.username} connected`);

		if (!connections.has(user.id)) connections.set(user.id, new Set());
		connections.get(user.id).add(ws);

		// Sync the new client with this user's current timer (the frontend
		// restores its store from timer:sync).
		ws.send(
			JSON.stringify({
				type: "timer:sync",
				data: syncSnapshot(user),
				user: user.username,
			}),
		);

		ws.on("message", (data) => {
			try {
				const msg = JSON.parse(data.toString());
				handleMessage(ws, user, msg);
			} catch (e) {
				console.error("[ws] bad message:", e.message);
			}
		});

		ws.on("close", () => {
			const set = connections.get(user.id);
			if (set) {
				set.delete(ws);
				if (set.size === 0) connections.delete(user.id);
			}
			console.log(`[ws] ${user.username} disconnected`);
		});
	});

	return wss;
}

/**
 * Goal reminder notifications: relay to connected clients. Sent to the owner
 * of the active timer when resolvable, otherwise to all connected users
 * (clients filter by the `user` field).
 */
export function sendNotifications(notifications) {
	if (!notifications.length) return;
	const d = getDb();

	for (const n of notifications) {
		let habit = null;
		let owner = null;
		let sessionId = null;
		if (n.kind === "goal_expired" || n.kind === "goal_due_soon") {
			habit = getHabitByGoalId(n.goal.id);
		} else if (n.habitId) {
			habit = getHabitRow(n.habitId);
		}
		if (habit) {
			for (const [uid, st] of stateByUser) {
				if (st.timer && st.timer.habitId === habit.id) {
					owner = uid;
					sessionId = st.lastSessionId;
					break;
				}
			}
		}

		const targets =
			owner != null && connections.has(owner) ? [owner] : [...connections.keys()];

		for (const uid of targets) {
			const u = d.prepare("SELECT username FROM users WHERE id = ?").get(uid);
			if (!u) continue;
			broadcastToUser(uid, {
				type: "notification",
				kind: n.kind,
				title: n.title,
				body: n.body,
				habitId: habit?.id ?? null,
				sessionId: sessionId ?? null,
				user: u.username,
			});
		}
	}
}
