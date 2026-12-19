<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { base } from '$app/paths';
  import { goto } from '$app/navigation';
  import { timerStore } from '$lib/stores/timer.js';
  import { send } from '$lib/stores/sync.js';
  import QuickTaskDialog from './QuickTaskDialog.svelte';

  export let habitsStore;

  let activeTimer = null;
  let habits = [];
  let displayText = '0.0 pomodoros';
  let timerValue = '0.0';
  let timerDetail = 'pomodoros';
  let modeBtnText = 'S';
  let showQuickDialog = false;

  let calendarConnected = false;

  async function refreshCalendarStatus() {
    try {
      const res = await fetch(`${base}/api/calendar`);
      const s = await res.json();
      calendarConnected = !!(s.connected && s.calendarId);
    } catch (e) {
      calendarConnected = false;
    }
  }

  let timerInterval = null;
  let completing = false;

  // Notification
  let notifPermission = 'default';

  function requestNotifPermission() {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') {
      Notification.requestPermission().then(perm => {
        notifPermission = perm;
      });
    } else {
      notifPermission = Notification.permission;
    }
  }

  async function showNotif(title, opts) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      console.log('Notification skipped: permission=' + (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission));
      return;
    }

    try {
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(title, opts);
      } else {
        new Notification(title, opts);
      }
      console.log('Notification shown:', title);
    } catch (err) {
      console.error('Notification error:', err);
      try {
        new Notification(title, opts);
        console.log('Notification shown (fallback):', title);
      } catch (fallbackErr) {
        console.error('Notification fallback failed:', fallbackErr);
      }
    }
  }

  function showStopNotif(habit, elapsed) {
    const mins = Math.floor(elapsed / 60);
    const secs = elapsed % 60;
    showNotif('PomoTasker', {
      body: `Timer stopped: ${habit.description} (${mins}m ${secs}s)`,
      icon: `${base}/icons/icon-192.png`,
      tag: 'timer-stop',
      vibrate: [100, 50, 100],
      data: { type: 'timer-stop' },
    });
  }

  const tUnsub = timerStore.subscribe(v => {
    const wasRunning = activeTimer?.running;
    activeTimer = v;
    modeBtnText = v.mode === 'timed' ? 'P' : 'S';

    if (!wasRunning && v.running) {
      const habit = habits.find(h => h.id === v.activeHabitId);
      const label = habit ? habit.description : v.name;
      if (label) {
        showNotif('PomoTasker', {
          body: `Timer started: ${label}`,
          icon: `${base}/icons/icon-192.png`,
          tag: 'timer-start',
        });
      }
    }
  });

  const hUnsub = habitsStore.subscribe(v => habits = v);

  onMount(() => {
    timerInterval = setInterval(updateDisplay, 250);
    if (typeof Notification !== 'undefined') {
      notifPermission = Notification.permission;
    }
    refreshCalendarStatus();
    document.addEventListener('visibilitychange', refreshCalendarStatus);
    return () => {
      clearInterval(timerInterval);
      tUnsub();
      hUnsub();
      document.removeEventListener('visibilitychange', refreshCalendarStatus);
    };
  });

  function updateDisplay() {
    if (!activeTimer?.running) {
      displayText = '0.0 pomodoros';
      timerValue = '0.0';
      timerDetail = 'pomodoros';
      return;
    }

    const isQuick = activeTimer.activeHabitId == null && !!activeTimer.name;
    const habit = isQuick ? null : habits.find(h => h.id === activeTimer.activeHabitId);
    if (!habit && !isQuick) return;

    const elapsed = getElapsed();

    if (activeTimer.mode === 'timed') {
      const duration = 1500;
      const remaining = Math.max(0, duration - elapsed);
      const pomos = elapsed / duration;
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;

      timerValue = pomos.toFixed(1);
      if (remaining === 0) {
        displayText = `${pomos.toFixed(1)} pomodoros (complete!)`;
        timerDetail = 'pomodoros · complete';
        onPomodoroComplete();
      } else {
        const clock = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
        displayText = `${pomos.toFixed(1)} pomodoros (${clock} left)`;
        timerDetail = `pomodoros · ${clock} left`;
      }
    } else {
      const mins = Math.floor(elapsed / 60);
      const secs = elapsed % 60;
      displayText = `${mins}m ${secs}s elapsed`;
      timerValue = `${mins}m ${secs}s`;
      timerDetail = 'elapsed';
    }
  }

  function getElapsed() {
    return timerStore.elapsedSeconds(activeTimer);
  }

  async function stopTimer() {
    if (!activeTimer) return;
    const habit = activeTimer.activeHabitId != null ? habits.find(h => h.id === activeTimer.activeHabitId) : null;
    const quickName = activeTimer.activeHabitId == null ? activeTimer.name : null;
    const res = await timerStore.stop();
    if (!res.saved) {
      if (res.reason === 'too-long') {
        showNotif('PomoTasker', {
          body: `Timer reset without saving — it claimed ${Math.floor(res.elapsed / 60)}m, which can't be right`,
          icon: `${base}/icons/icon-192.png`,
          tag: 'timer-stop',
        });
      }
      return;
    }
    if (habit) {
      showStopNotif(habit, res.elapsed);
    } else if (quickName) {
      showStopNotif({ description: quickName }, res.elapsed);
    }
  }

  function openQuickDialog() {
    if (activeTimer?.running) return;
    showQuickDialog = true;
  }

  function startQuickTask(e) {
    showQuickDialog = false;
    timerStore.startQuick(e.detail?.name);
  }

  function toggleMode() {
    timerStore.update(v => ({
      ...v,
      mode: v.mode === 'timed' ? 'stopwatch' : 'timed',
    }));
    send({ type: 'timer:update', data: get(timerStore) });
  }

  async function onPomodoroComplete() {
    if (completing) return;
    completing = true;
    try {
      showNotif('Pomodoro complete!', {
        body: 'Pomodoro session finished!',
        icon: `${base}/icons/icon-192.png`,
        tag: 'pomodoro-done',
        vibrate: [200, 100, 200],
        data: { type: 'pomodoro-done' },
      });
      await stopTimer();
    } finally {
      completing = false;
    }
  }

  $: notifIcon = (() => {
    if (notifPermission === 'granted') return '🔔';
    if (notifPermission === 'denied') return '🔕';
    return '🔔?';
  })();
  $: isActive = activeTimer?.running;
  $: isQuickRunning = isActive && activeTimer?.activeHabitId == null && !!activeTimer.name;
  $: activeHabitName = activeTimer
    ? activeTimer.name || (activeTimer.activeHabitId ? habits.find(h => h.id === activeTimer.activeHabitId)?.description || '' : '')
    : '';
</script>

<div class="timer-banner {isActive ? 'active' : ''}">
  <div class="timer-label">
    <span class="live"><i></i>Focus timer</span>
    {#if activeHabitName}
      <span class="timer-habit">{activeHabitName}</span>
    {/if}
  </div>
  <div class="timer-display">
    <span class="timer-text">{displayText}</span>
    <span class="timer-big">
      <b>{timerValue}</b>
      <small>{timerDetail}</small>
    </span>
  </div>
  <div class="timer-controls">
    {#if isQuickRunning}
      <button class="mode-btn stop-btn" on:click={stopTimer}>⏹ stop</button>
    {/if}
    <button class="mode-btn" class:active={activeTimer?.mode === 'timed'} title="Switch timer mode" on:click={toggleMode}>
      <span class="mode-short">{modeBtnText}</span>
      <span class="mode-long">{activeTimer?.mode === 'timed' ? 'Pomodoro' : 'Stopwatch'}</span>
    </button>
    <button class="notif-btn" on:click={requestNotifPermission} title="Enable notifications" aria-label="Enable notifications">{notifIcon}</button>
    <button class="notif-btn quick-btn" class:dimmed={activeTimer?.running} on:click={openQuickDialog} title="Quick task timer — not added to habits" aria-label="Start quick task timer">
      ⚡
    </button>
    <button class="notif-btn" on:click={() => goto(`${base}/calendar`)} title="Calendar tracking" aria-label="Calendar tracking">
      <span class="cal-dot" class:cal-on={calendarConnected}>📅</span>
    </button>
  </div>
</div>

{#if showQuickDialog}
  <QuickTaskDialog on:close={() => showQuickDialog = false} on:started={startQuickTask} />
{/if}

<style>
  .timer-label {
    display: none;
  }

  .timer-banner {
    background: var(--c-panel2, #2a2e3f);
    border-radius: 12px;
    padding: 12px;
    margin: 4px 0;
    transition: border-color 150ms;
  }

  .timer-banner.active {
    border: 1px solid var(--c-accent, #cba6f7);
  }

  .timer-habit {
    font-size: 11px;
    color: var(--c-muted, #6c7086);
    margin-bottom: 4px;
  }

  .timer-display {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px 0;
  }

  .timer-text {
    font-size: 13px;
    font-weight: bold;
    color: #cdd6f4;
  }

  .timer-big {
    display: none;
  }

  .mode-long {
    display: none;
  }

  .timer-controls {
    display: flex;
    gap: 6px;
    margin-top: 6px;
  }

  .mode-btn {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 11px;
    font-weight: bold;
    color: #cdd6f4;
    cursor: pointer;
  }

  .mode-btn:hover {
    background: #454a60;
  }

  .notif-btn {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 6px 8px;
    font-size: 12px;
    cursor: pointer;
  }

  .notif-btn:hover {
    background: #454a60;
  }

  .notif-btn.dimmed {
    opacity: 0.35;
    cursor: default;
  }

  .stop-btn {
    background: #f38ba8;
    border: 1px solid #f38ba8;
    color: #1e1e2e;
  }

  .stop-btn:hover {
    background: #f5a3bb;
  }

  .cal-dot {
    filter: grayscale(1) opacity(0.5);
  }

  .cal-dot.cal-on {
    filter: none;
  }

  @media (min-width: 900px) {
    .timer-banner {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 7px;
      height: 38px;
      flex: none;
      box-sizing: border-box;
      background: var(--c-panel, #1b1e29);
      border: 1px solid var(--c-line2, #232736);
      border-radius: 11px;
      padding: 0 5px 0 10px;
      margin: 0;
      box-shadow: none;
      overflow: hidden;
      white-space: nowrap;
      transition: border-color 150ms, box-shadow 150ms;
    }

    .timer-banner.active {
      border-color: color-mix(in srgb, var(--c-accent, #cba6f7) 45%, var(--c-line2, #232736));
      box-shadow: 0 0 14px color-mix(in srgb, var(--c-accent, #cba6f7) 16%, transparent);
    }

    .timer-label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      margin: 0;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--c-muted, #70778d);
      white-space: nowrap;
      flex: none;
    }

    .timer-label .live {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .timer-label .live i {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--c-mint, #a6e3a1);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--c-mint, #a6e3a1) 18%, transparent);
    }

    .timer-habit {
      margin: 0;
      font-size: 8.5px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: none;
      color: var(--c-muted, #70778d);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 74px;
    }

    .timer-display {
      display: flex;
      justify-content: flex-start;
      gap: 5px;
      padding: 0;
      min-height: 0;
      flex: none;
    }

    .timer-text {
      display: none;
    }

    .timer-big {
      display: flex;
      flex-direction: row;
      align-items: baseline;
      gap: 4px;
      min-width: 0;
    }

    .timer-big b {
      font-family: 'IBM Plex Serif', Georgia, serif;
      font-size: 19px;
      line-height: 1;
      font-weight: 600;
      letter-spacing: -0.03em;
      color: var(--c-ink, #e6e9f2);
      font-variant-numeric: tabular-nums;
    }

    .timer-big small {
      font-size: 9.5px;
      color: var(--c-muted, #70778d);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 128px;
    }

    .timer-controls {
      display: flex;
      gap: 2px;
      margin: 0 0 0 auto;
      padding: 0 0 0 6px;
      border: none;
      border-left: 1px solid var(--c-line, #2a2f3f);
      flex-wrap: nowrap;
      align-items: center;
      flex: none;
    }

    .mode-btn {
      border: none;
      background: none;
      border-radius: 6px;
      padding: 3px 6px;
      font-size: 9px;
      font-weight: 600;
      color: var(--c-muted, #70778d);
      white-space: nowrap;
    }

    .mode-btn.active {
      background: var(--c-accent-soft, rgba(203, 166, 247, 0.11));
      color: color-mix(in srgb, var(--c-accent, #cba6f7) 75%, var(--c-ink, #e6e9f2));
    }

    .mode-btn:hover {
      background: var(--c-panel2, #202431);
      color: var(--c-ink2, #a7adc0);
    }

    .mode-btn.stop-btn {
      background: #f38ba8;
      color: #1e1e2e;
    }

    .mode-short {
      display: none;
    }

    .mode-long {
      display: inline;
    }

    .notif-btn {
      border: none;
      background: none;
      border-radius: 6px;
      padding: 3px 4px;
      font-size: 11px;
      line-height: 1;
      color: var(--c-muted, #70778d);
    }

    .notif-btn:hover {
      background: var(--c-panel2, #202431);
    }
  }

</style>
