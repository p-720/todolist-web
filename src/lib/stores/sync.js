import { browser } from "$app/environment";
import { base } from "$app/paths";
import { get } from "svelte/store";
import { timerStore } from "./timer.js";
import { authStore } from "./auth.js";

let ws = null;
let reconnectTimer = null;
let pingTimer = null;
const RECONNECT_DELAY = 3000;
const PING_INTERVAL = 30000;
const CLIENT_ID = browser ? Math.random().toString(36).slice(2, 9) : "server";

export function initSync() {
	if (!browser) return;
	connect();
}

// Self-heal for restored pages (Android WebView state restore, tab return):
// onMount may never have run, so the socket can be dead with nothing to
// restart it. Reconnecting on focus is a no-op while OPEN/CONNECTING, and is
// gated on auth so the pre-login page doesn't 401-poll the server.
if (browser) {
	window.addEventListener("focus", () => {
		if (get(authStore).authenticated) connect();
	});
}

function startPing() {
	clearPing();
	pingTimer = setInterval(() => {
		if (ws?.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify({ type: "ping", clientId: CLIENT_ID }));
		}
	}, PING_INTERVAL);
}

function clearPing() {
	if (pingTimer) {
		clearInterval(pingTimer);
		pingTimer = null;
	}
}

function connect() {
	if (
		ws?.readyState === WebSocket.OPEN ||
		ws?.readyState === WebSocket.CONNECTING
	)
		return;

	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const wsUrl = `${protocol}//${window.location.host}${base}/ws`;

	ws = new WebSocket(wsUrl);

	ws.onopen = () => {
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
		startPing();
	};

	ws.onmessage = (event) => {
		try {
			const msg = JSON.parse(event.data);
			if (msg.clientId === CLIENT_ID) return; // Ignore own echo
			handleMessage(msg, { remote: true });
		} catch (e) {
			console.error("WS message error:", e);
		}
	};

	ws.onclose = (event) => {
		clearPing();
		// 1008 policy error = failed auth: stop hammering, go to login
		if (event?.code === 1008) {
			window.location.href = `${base}/login`;
			return;
		}
		reconnectTimer = setTimeout(connect, RECONNECT_DELAY);
	};

	ws.onerror = () => {
		if (ws) ws.close();
	};
}

export function reconnect() {
	if (ws) {
		ws.onclose = null; // Prevent scheduling old reconnect
		ws.close();
	}
	ws = null;
	clearPing();
	connect();
}

// `send()` runs this locally before the socket ever sees the message, so the tab that
// just made a change receives its own event. Habits/goals live with that (a refetch
// there costs nothing); workout rows are the first screen where it costs the user
// something, so the local copy is tagged and screens ask `isRemoteWorkoutSync`.
function handleMessage(msg, { remote = false } = {}) {
	switch (msg.type) {
		case "timer:sync":
		case "timer:update":
			applyTimerState(msg.data, { isSync: msg.type === "timer:sync", remote });
			break;
		case "timer:stop":
			// every client relays a network stop (rofi / polybar / phone picker do
			// not post sessions), but the elapsed comes from the server's stamp and
			// sessions.run_key makes the write idempotent across clients
			timerStore.stop({ serverElapsed: msg?.data?.serverElapsed });
			break;
		case "habits:update":
			window.dispatchEvent(new CustomEvent("sync:habits"));
			break;
		case "sessions:update":
			window.dispatchEvent(new CustomEvent("sync:sessions"));
			break;
		case "notes:update":
			window.dispatchEvent(new CustomEvent("sync:notes", { detail: msg.data }));
			break;
		case "goals:update":
			window.dispatchEvent(new CustomEvent("sync:goals"));
			break;
		case "focus:update":
			// Same remote flag as workouts: the tab that made the change already has
			// the row it wrote and must not refetch over it.
			window.dispatchEvent(new CustomEvent("sync:focus", { detail: { remote } }));
			break;
		case "workouts:update":
			// Detail is workout-only: every other feature still receives exactly what it
			// used to, which is what keeps habits and goals unaffected by this rule.
			window.dispatchEvent(
				new CustomEvent("sync:workouts", {
					detail: { remote, clientId: msg.clientId ?? null },
				}),
			);
			break;
		case "quote:update":
			window.dispatchEvent(new CustomEvent("sync:quote"));
			break;
	}
}

function applyTimerState(data, { isSync = false, remote = true } = {}) {
	if (timerStore.acceptRemote(data, { isSync, remote }) === "reannounce") announceLocalRun();
}

// Tell the server about a run we started while our socket was down. Directly on
// the wire: send() would dispatch through handleMessage and re-apply the very
// state we are refusing to accept.
function announceLocalRun() {
	if (ws?.readyState !== WebSocket.OPEN) return;
	const data = { ...get(timerStore), elapsed: timerStore.claimedElapsed() };
	ws.send(JSON.stringify({ type: "timer:update", data, clientId: CLIENT_ID }));
}

export function send(msg) {
	// Dispatch locally first so the current tab reacts
	handleMessage(msg);
	const open = ws?.readyState === WebSocket.OPEN;
	if (open) {
		ws.send(JSON.stringify({ ...msg, clientId: CLIENT_ID }));
	}
	// False means the row landed but no other device heard about it — the seam callers
	// are allowed to show. Additive: nothing could read this return value before.
	return open;
}

/**
 * Call after every workout write. One name on purpose: a mutation that forgets it is
 * invisible to the user's other devices, and that is the bug this exists to prevent.
 * The sending tab never hears it back as remote, so this never refetches its own work.
 * Returns false when the socket was down.
 */
export function notifyWorkoutsChanged() {
	return send({ type: "workouts:update" });
}

/**
 * Whether a `sync:workouts` event means "someone else changed the data, repaint".
 * Our own `send()` marks its local dispatch remote:false. A bare event — layout's
 * visibilitychange ping — predates this rule and still means refresh.
 */
export function isRemoteWorkoutSync(detail) {
	return detail?.remote !== false;
}
