<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { timerStore, weekDataStore, postCalendarEvent } from '$lib/stores/timer.js';
  import { send } from '$lib/stores/sync.js';
  import TimeEditor from './TimeEditor.svelte';
  import NumberEditor from './NumberEditor.svelte';
  import { dayState, formatDuration, weekDates } from '$lib/habit-state.js';
  import { anchorFor, celebrate, uncelebrate } from '$lib/stores/celebration.js';

  export let habit;
  export let onEdit = null;
  export let onArchive = null;

  let circles = [];
  let activeTimer = null;
  let showTimeEditor = false;
  let editingCircle = null;
  let showNumberEditor = false;
  let editingNumber = null;
  let tick = 0;
  let longPressTimer = null;
  let wasLongPress = false;
  let touchMoved = false;
  let touchStartX = 0;
  let touchStartY = 0;
  let suppressNextClick = false;

  const unsub = timerStore.subscribe(v => activeTimer = v);
  const weekDataUnsub = weekDataStore.subscribe(() => updateCircleData());

  onMount(() => {
    buildCircles();
    const interval = setInterval(() => tick = tick + 1, 1000);
    const onPop = (e) => {
      if (e.detail?.habitId === habit.id) popCircle(e.detail.date, e.detail.tier);
    };
    window.addEventListener('celebrate:pop', onPop);
    return () => {
      unsub();
      weekDataUnsub();
      clearInterval(interval);
      window.removeEventListener('celebrate:pop', onPop);
    };
  });

  function buildCircles() {
    const dayOfWeek = dayjs().day(); // 0=Sun

    circles = weekDates(new Date()).map((date, i) => ({
      date,
      dayLetter: ['M', 'T', 'W', 'T', 'F', 'S', 'S'][i],
      isToday: i === ((dayOfWeek + 6) % 7),
      label: '',
      state: 'empty', // empty | partial | complete | active
      pop: 0,
    }));

    updateCircleData();
  }

  function updateCircleData() {
    const allRows = get(weekDataStore);
    const habitRows = allRows.filter(r => r.habit_id === habit.id);
    const sessionMap = {};
    for (const r of habitRows) {
      if (!sessionMap[r.date]) sessionMap[r.date] = [];
      sessionMap[r.date].push(r);
    }

    const newCircles = [];
    for (const circle of circles) {
      const daySessions = sessionMap[circle.date] || [];
      const data = dayState(habit, daySessions);
      newCircles.push({ ...circle, label: data.label, state: data.state });
    }
    circles = newCircles;
  }

  // Cleared on a timer so the same tier can replay: an animation class that is still
  // there does nothing the second time.
  function popCircle(date, tier) {
    const ms = tier >= 4 ? 1300 : tier >= 3 ? 850 : 520;
    circles = circles.map(c => c.date === date ? { ...c, pop: tier } : c);
    setTimeout(() => {
      circles = circles.map(c => c.date === date ? { ...c, pop: 0 } : c);
    }, ms);
  }

  function startLongPress(circle) {
    longPressTimer = setTimeout(async () => {
      wasLongPress = true;
      if (circle.isToday) {
        const res = await fetch(`${base}/api/sessions?type=seconds&habitId=${habit.id}&date=${circle.date}`);
        const data = await res.json();
        editingCircle = { ...circle, durationSeconds: data.durationSeconds };
        showTimeEditor = true;
      }
    }, 600);
  }

  function cancelLongPress() {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }

  function isCircleActive(circle) {
    return activeTimer?.activeHabitId === habit.id && activeTimer?.running && circle.isToday;
  }

  function onCircleClick(circle, el) {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    handleCircleClick(circle, el);
  }

  async function handleCircleClick(circle, el = null) {
    if (wasLongPress) { wasLongPress = false; return; }
    if (habit.habit_type === 'timer') {
      openTimeEditor(circle);
    } else if (habit.habit_type === 'boolean') {
      toggleBoolean(habit.id, circle.date, el);
    } else if (habit.habit_type === 'number') {
      openNumberInput(habit, circle.date);
    }
  }

  function startTimer(habit) {
    timerStore.begin({ activeHabitId: habit.id });
    // Timer habits: provisional end = their target duration. Others: 1-min
    // provisional (undefined) that the per-minute ticker extends, like quick tasks.
    postCalendarEvent({ id: habit.id, description: habit.description }, 'start', habit.habit_type === 'timer' ? habit.timer_duration_seconds : undefined);
    send({ type: 'timer:update', data: get(timerStore) });
  }

  async function stopTimer() {
    // the store owns the elapsed math, the session POST and the reset — doing it
    // here too used to mean a second tap posted a second session
    const res = await timerStore.stop();
    if (!res.saved || res.elapsed <= 0) return;

    const label = formatDuration(res.elapsed);
    const date = dayjs().format('YYYY-MM-DD');
    // Timer habits: their circle IS the session, mark it complete. Other types:
    // duration-only by design — the circle (check/value) stays as-is.
    if (habit.habit_type === 'timer') {
      circles = circles.map(c => c.date === date ? { ...c, state: 'complete', label } : c);
      celebrate({ habit, change: { seconds: res.elapsed, date } });
    }
  }

  function getElapsed() {
    return timerStore.elapsedSeconds(activeTimer);
  }

  async function openTimeEditor(circle) {
    const res = await fetch(`${base}/api/sessions?type=seconds&habitId=${habit.id}&date=${circle.date}`);
    const data = await res.json();
    editingCircle = { ...circle, durationSeconds: data.durationSeconds };
    showTimeEditor = true;
  }

  function closeTimeEditor() {
    showTimeEditor = false;
    editingCircle = null;
  }

  async function toggleBoolean(habitId, date, el = null) {
    const res = await fetch(`${base}/api/sessions?type=has&habitId=${habitId}&date=${date}`);
    const data = await res.json();

    if (data.has) {
      await fetch(`${base}/api/sessions?date=${date}&habitId=${habitId}`, { method: 'DELETE' });
    } else {
      await fetch(`${base}/api/sessions?type=value`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ habitId, date, value: 1 }),
      });
    }
    send({ type: 'sessions:update' });

    const isToday = circles.find(c => c.date === date)?.isToday !== false;
    if (data.has) {
      uncelebrate({ habit, change: { date }, anchor: anchorFor(el) });
    } else {
      celebrate({ habit, change: { isToday, date }, anchor: anchorFor(el) });
    }

    const newState = data.has ? 'empty' : 'complete';
    const newLabel = data.has ? '' : '✓';
    circles = circles.map(c => c.date === date ? { ...c, state: newState, label: newLabel } : c);
  }

  async function openNumberInput(habit, date) {
    const current = await (await fetch(`${base}/api/sessions?type=value&habitId=${habit.id}&date=${date}`)).json();
    editingNumber = { date, value: current.value };
    showNumberEditor = true;
  }

  function closeNumberEditor() {
    showNumberEditor = false;
    editingNumber = null;
  }

  // Quick logging: one tap (or right-click) adds the habit's unit. The server owns
  // the number-vs-timer rule and the read/write, so rapid clicks cannot lose an
  // increment; this queue keeps the returned values painting in order.
  let incrementQueue = Promise.resolve();

  function quickIncrement(circle, anchorEl = null) {
    if (!circle) return;
    incrementQueue = incrementQueue
      .catch(() => {})
      .then(() => incrementHabit(circle, anchorEl));
    return incrementQueue;
  }

  async function incrementHabit(circle, anchorEl) {
    const res = await fetch(`${base}/api/sessions?type=increment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ habitId: habit.id, date: circle.date }),
    });
    if (!res.ok) return;
    const data = await res.json();

    if (habit.habit_type === 'number') {
      const value = Number(data.value);
      if (!Number.isFinite(value)) return;
      const done = habit.min_value !== null && habit.min_value !== undefined && value >= habit.min_value;
      circles = circles.map(c => c.date === circle.date ? { ...c, label: String(value), state: done ? 'complete' : 'partial' } : c);
      celebrate({ habit, change: { value, date: circle.date }, anchor: anchorFor(anchorEl) });
    } else if (habit.habit_type === 'timer') {
      const total = Number(data.durationSeconds);
      if (!Number.isFinite(total)) return;
      circles = circles.map(c => c.date === circle.date ? { ...c, label: formatDuration(total), state: total > 0 ? 'complete' : 'empty' } : c);
      celebrate({ habit, change: { seconds: total, date: circle.date }, anchor: anchorFor(anchorEl) });
    }

    send({ type: 'sessions:update' });
  }

  function addOne(anchorEl = null) {
    quickIncrement(circles.find(c => c.isToday), anchorEl);
  }

  function handleRowContextMenu(e) {
    if (habit.habit_type !== 'number' && habit.habit_type !== 'timer') return;
    // Buttons keep their own behaviour, and the circles row has its own
    // right-click rules (number: +1 on that day, timer: time editor).
    if (e.target instanceof Element && e.target.closest('button, input, textarea, a, .circles-row')) return;
    e.preventDefault();
    addOne(e.currentTarget);
  }

  $: isActiveRow = activeTimer?.activeHabitId === habit.id && activeTimer?.running;
  $: rowClass = isActiveRow ? 'habit-row active' : 'habit-row';

  // One active timer at a time: while another (habit or quick task) runs, this row's start is blocked.
  $: otherTimerRunning = activeTimer?.running && activeTimer.activeHabitId !== habit.id;

  $: liveLabel = isActiveRow ? formatDuration(getElapsed()) : '';

  async function toggleTimerFromHeader() {
    if (activeTimer && activeTimer.activeHabitId === habit.id && activeTimer.running) {
      await stopTimer();
    } else if (otherTimerRunning) {
      return;
    } else {
      startTimer(habit);
    }
  }

  // The glue belongs to the kind, not to what the user typed: the box takes
  // "open my laptop" and this prints "After I open my laptop". Anyone who types the
  // whole sentence anyway keeps it as typed rather than reading "If If I …".
  function promptParts(prompt) {
    const text = (prompt.text || '').trim();
    if (/^(if|when|while|after)\b/i.test(text)) return { prefix: '', text };
    if (prompt.kind === 'pearl') return { prefix: 'If', text };
    if (prompt.kind === 'while') return { prefix: 'While', text };
    // "I open my laptop" would otherwise print "After I I open my laptop"
    return { prefix: 'After I', text: text.replace(/^i\s+/i, '') };
  }
</script>

<div class={rowClass} on:contextmenu={handleRowContextMenu}>
  <div class="habit-header">
    <span class="habit-desc">{habit.description}</span>
    <div class="habit-actions">
      {#if habit.habit_type === 'number' || habit.habit_type === 'timer'}
        <button
          class="edit-btn increment-btn"
          on:click={(e) => addOne(e.currentTarget)}
          aria-label={habit.habit_type === 'timer' ? 'Add 1 minute' : 'Add 1'}
          title={habit.habit_type === 'timer' ? 'Add 1 minute' : 'Add 1'}
        >+1</button>
      {/if}
      <button class="edit-btn" class:dimmed={otherTimerRunning} on:click={toggleTimerFromHeader} aria-label="Start/stop timer">
        <svg class="action-icon" viewBox="0 0 24 24" aria-hidden="true">
          {#if isActiveRow}
            <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
          {:else}
            <path d="M8.2 5.3v13.4a.8.8 0 0 0 1.2.7l10.8-6.7a.8.8 0 0 0 0-1.4L9.4 4.6a.8.8 0 0 0-1.2.7Z" fill="currentColor" />
          {/if}
        </svg>
      </button>
      <button class="edit-btn" on:click={() => onEdit?.(habit)} aria-label="Edit habit">
        <svg class="action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <g transform="rotate(45 12 12)">
            <path d="M9.5 3h5v13.5L12 21l-2.5-4.5Z" />
            <path d="M9.5 6.5h5" />
          </g>
        </svg>
      </button>
      <button class="edit-btn delete-btn" on:click={() => onArchive?.(habit)} aria-label="Delete habit">
        <svg class="action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 7h16" />
          <path d="M9.5 7V4h5v3" />
          <path d="M6.5 7l1 12.5h9l1-12.5" />
          <path d="M10 11v5M14 11v5" />
        </svg>
      </button>
    </div>
  </div>
  {#if habit.prompts?.length}
    <ul class="prompts">
      {#each habit.prompts as prompt (prompt.id)}
        {@const parts = promptParts(prompt)}
        <li class="prompt prompt-{prompt.kind}">{#if parts.prefix}<span class="prompt-kind">{parts.prefix}</span>{' '}{/if}{parts.text}{' '}<span class="prompt-arrow" aria-hidden="true">⤵</span></li>
      {/each}
    </ul>
  {/if}
  <div class="circles-row">
    {#each circles as circle (circle.date)}
      <button
        class="circle {circle.state ? 'circle-' + circle.state : ''} {circle.isToday ? 'circle-today' : ''} {circle.pop ? 'circle-pop-' + circle.pop : ''}"
        class:circle-active={isCircleActive(circle)}
        on:click={(e) => onCircleClick(circle, e.currentTarget)}
        on:contextmenu={(e) => {
        if (habit.habit_type === 'number') {
          e.preventDefault();
          e.stopPropagation();
          quickIncrement(circle, e.currentTarget);
          return;
        }
        if (habit.habit_type !== 'timer' || !circle.isToday) return;
        e.preventDefault();
        openTimeEditor(circle);
      }}
        on:mousedown={(e) => {
        if (habit.habit_type !== 'timer' || !circle.isToday) return;
        e.preventDefault();
        startLongPress(circle);
      }}
        on:mouseup={cancelLongPress}
        on:mouseleave={cancelLongPress}
        on:touchstart={(e) => {
        if (habit.habit_type !== 'timer' || !circle.isToday) return;
        e.preventDefault();
        const touch = e.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchMoved = false;
        suppressNextClick = false;
        startLongPress(circle);
      }}
        on:touchmove={(e) => {
        if (!longPressTimer) return;
        const touch = e.touches[0];
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - touchStartY;
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
          touchMoved = true;
          cancelLongPress();
        }
      }}
        on:touchend={() => {
        cancelLongPress();
        if (habit.habit_type !== 'timer' || !circle.isToday) return;
        if (!wasLongPress && !touchMoved) {
          handleCircleClick(circle, e.currentTarget);
        }
        suppressNextClick = true;
        wasLongPress = false;
        touchMoved = false;
      }}
        on:touchcancel={() => {
        cancelLongPress();
        wasLongPress = false;
        touchMoved = false;
        suppressNextClick = false;
      }}
      >
        {circle.label || (isCircleActive(circle) ? liveLabel : circle.dayLetter)}
      </button>
    {/each}
  </div>
  {#if showTimeEditor && editingCircle}
    <TimeEditor
      habit={habit}
      habitId={habit.id}
      date={editingCircle.date}
      description={habit.description}
      durationSeconds={editingCircle.durationSeconds}
      onSaved={updateCircleData}
      onClosed={closeTimeEditor}
    />
  {/if}
  {#if showNumberEditor && editingNumber}
    <NumberEditor
      habit={habit}
      habitId={habit.id}
      date={editingNumber.date}
      description={habit.description}
      value={editingNumber.value}
      onSaved={updateCircleData}
      onClosed={closeNumberEditor}
    />
  {/if}
</div>

<style>
  .habit-row {
    padding: 10px 12px 11px;
    margin: 0;
    background: transparent;
    border: none;
    border-radius: 0;
    transition: background 100ms, box-shadow 100ms;
  }

  .habit-row.active {
    background: var(--c-accent-soft, rgba(203, 166, 247, 0.11));
    border: none;
    box-shadow: inset 3px 0 0 var(--c-accent, #cba6f7);
  }

  .habit-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 9px;
  }

  .habit-desc {
    font-size: 13px;
    font-weight: 630;
    line-height: 1.35;
    color: var(--c-ink, #e6e9f2);
    letter-spacing: -0.005em;
    min-width: 0;
    flex: 1;
    /* Titles are user text and the row is narrow on a phone, so a long one takes a
       second line rather than disappearing behind an ellipsis. */
    overflow-wrap: break-word;
  }

  .habit-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
    /* Text sits about a pixel above the flex centre; optical, not geometric. */
    transform: translateY(-1px);
    opacity: 0.78;
    transition: opacity 120ms;
  }

  .habit-row:hover .habit-actions,
  .habit-row.active .habit-actions {
    opacity: 1;
  }

  .edit-btn {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: 7px;
    background: none;
    color: var(--c-muted, #6e758c);
    line-height: 1;
    cursor: pointer;
    flex: 0 0 auto;
  }

  .edit-btn:hover {
    color: var(--c-ink2, #cdd6f4);
    background: var(--c-panel2, #2a3040);
  }

  .action-icon {
    display: block;
    width: 16px;
    height: 16px;
    flex: 0 0 auto;
  }

  .increment-btn {
    width: auto;
    min-width: 30px;
    padding: 0 5px 2px;
    color: var(--c-mint, #a6e3a1);
    font-size: 11.5px;
    font-weight: 750;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
  }

  .increment-btn:hover {
    color: color-mix(in srgb, var(--c-mint, #a6e3a1) 80%, white 20%);
    background: var(--c-panel2, #2a3040);
  }

  .edit-btn.dimmed {
    opacity: 0.35;
    cursor: default;
  }

  .edit-btn.dimmed:hover {
    color: var(--c-muted, #6e758c);
    background: none;
  }

  .circles-row {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    padding: 2px 1px;
    min-width: 0;
  }

  /* Prompts sit between the name and the week so the trigger reads before the
     days. Two looks, because the two kinds are different things: an anchor is a
     moment that already happens, a pearl is an irritant the day throws at you. */
  .prompts {
    list-style: none;
    margin: -3px 0 8px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .prompt {
    font-size: 10.5px;
    line-height: 1.35;
    color: var(--c-ink2, #9aa1b7);
    overflow-wrap: anywhere;
    padding-left: 9px;
    border-left: 2px solid color-mix(in srgb, var(--c-accent, #cba6f7) 42%, transparent);
  }

  /* Carries the meaning ("After I" / "If"), so it leads: the brightest thing
     on the line. */
  .prompt-kind {
    color: var(--c-ink, #cdd6f4);
    font-weight: 600;
  }

  .prompt-anchor {
    font-style: italic;
  }

  .prompt-pearl {
    color: var(--c-accent, #cba6f7);
    border-left-color: color-mix(in srgb, var(--c-accent, #cba6f7) 42%, transparent);
  }

  /* "While" is neither a moment you pass through nor an irritant: it is a stretch of time
     you are already inside, so it gets its own hue rather than borrowing either. */
  .prompt-while {
    color: #94e2d5;
    border-left-style: dashed;
    border-left-color: color-mix(in srgb, #94e2d5 45%, transparent);
  }

  /* The connector: the prompts above are the trigger, the squares below are where it
     lands. Inline and unicode, so it costs the day circles no width. ⤵ is U+2935 — rare
     in Latin fonts, hence the symbol-family fallback list, which is what stops it turning
     into a tofu box the way ↳ (U+21B3) did on Windows. */
  .prompt-arrow {
    color: #7f849c;
    font-style: normal;
    font-family: "Segoe UI Symbol", "Noto Sans Symbols 2", "Noto Sans Symbols", "Apple Symbols",
      Symbola, sans-serif;
  }

  .circle {
    flex: 1 1 0;
    width: auto;
    height: auto;
    max-width: 44px;
    min-width: 0;
    aspect-ratio: 1 / 1;
    border-radius: 50%;
    border: none;
    padding: 0;
    display: grid;
    place-items: center;
    background: var(--c-panel2, #252a39);
    color: var(--c-muted, #646b82);
    box-shadow: inset 0 0 0 1px var(--c-line, #2f3446);
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 650;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    transition: background 150ms, box-shadow 150ms;
  }

  .circle:hover {
    background: var(--c-line, #2a3040);
    color: var(--c-ink2, #cdd6f4);
  }

  .circle-complete {
    background: var(--c-mint, #a6e3a1);
    color: var(--c-mint-ink, #142016);
    box-shadow: none;
  }

  .circle-partial {
    background: color-mix(in srgb, var(--c-amber, #f9e2af) 10%, var(--c-panel, #1b1e29));
    color: var(--c-amber, #f9e2af);
    box-shadow: inset 0 0 0 1.5px var(--c-amber-soft, rgba(249, 226, 175, 0.45));
  }

  .circle-today {
    box-shadow: inset 0 0 0 1px var(--c-line, #2f3446), 0 0 0 2px var(--c-accent, #cba6f7);
  }

  .circle-complete.circle-today {
    box-shadow: 0 0 0 2px var(--c-accent, #cba6f7),
      0 0 10px color-mix(in srgb, var(--c-accent, #cba6f7) 30%, transparent);
  }

  .circle-partial.circle-today {
    box-shadow: inset 0 0 0 1.5px var(--c-amber-soft, rgba(249, 226, 175, 0.45)),
      0 0 0 2px var(--c-accent, #cba6f7);
  }

  .circle-active {
    background: var(--c-accent, #cba6f7);
    color: var(--c-accent-ink, #191622);
    box-shadow: 0 0 0 2px var(--c-accent, #cba6f7),
      0 0 12px color-mix(in srgb, var(--c-accent, #cba6f7) 40%, transparent);
  }

  /* The ring is a box-shadow spread, not a pseudo-element: .circle clips its own
     overflow for the label ellipsis, which would cut an expanding child off. */
  .circle-pop-1 {
    --ring: rgba(166, 227, 161, 0.55);
    animation: circle-pop 340ms cubic-bezier(0.2, 0.9, 0.3, 1.35);
  }

  .circle-pop-2 {
    --ring: rgba(180, 190, 254, 0.6);
    animation: circle-pop 420ms cubic-bezier(0.2, 0.9, 0.3, 1.4), ring-burst 520ms ease-out;
  }

  .circle-pop-3 {
    --ring: rgba(203, 166, 247, 0.75);
    animation: circle-pop 480ms cubic-bezier(0.2, 0.9, 0.3, 1.45), ring-burst 620ms ease-out,
      pop-flash 480ms ease-out;
  }

  .circle-pop-4 {
    --ring: rgba(249, 226, 175, 0.85);
    animation: circle-pop 560ms cubic-bezier(0.2, 0.9, 0.3, 1.5), ring-burst 780ms ease-out,
      pop-flash 560ms ease-out;
  }

  @keyframes circle-pop {
    0% { transform: scale(1); }
    38% { transform: scale(1.22); }
    100% { transform: scale(1); }
  }

  @keyframes ring-burst {
    0% { box-shadow: 0 0 0 0 var(--ring), 0 0 18px var(--ring); }
    100% { box-shadow: 0 0 0 13px transparent, 0 0 34px transparent; }
  }

  @keyframes pop-flash {
    0% { filter: brightness(1.45); }
    100% { filter: brightness(1); }
  }

  /* Motion off is not feedback off: the colour and the ring stay, the movement goes. */
  @media (prefers-reduced-motion: reduce) {
    .circle-pop-1,
    .circle-pop-2,
    .circle-pop-3,
    .circle-pop-4 {
      animation: none;
      box-shadow: 0 0 0 3px var(--ring);
    }
  }

  @media (min-width: 900px) {
    .habit-row {
      padding: 12px 14px 13px;
      margin: 0;
      border-radius: 0;
      background: transparent;
      border: none;
    }

    .habit-row:hover {
      background: rgba(255, 255, 255, 0.018);
    }

    .habit-row.active {
      background: var(--c-accent-soft, rgba(203, 166, 247, 0.11));
      box-shadow: inset 3px 0 0 var(--c-accent, #cba6f7);
    }

    .habit-header {
      margin-bottom: 10px;
      gap: 6px;
    }

    .habit-desc {
      font-size: 13px;
      color: var(--c-ink, #e6e9f2);
    }

    .edit-btn {
      width: 26px;
      height: 26px;
    }

    .increment-btn {
      width: auto;
      min-width: 30px;
      padding-left: 5px;
      padding-right: 5px;
      font-size: 11.5px;
    }

    .circles-row {
      gap: 5px;
    }

    .circle {
      flex: 1 1 0;
      width: auto;
      height: auto;
      min-width: 0;
      max-width: 35px;
      aspect-ratio: 1 / 1;
      font-size: 9.5px;
    }
  }
</style>
