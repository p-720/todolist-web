<script>
  import { onMount } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { groupsStore, habitsStore, weekDataStore } from '$lib/stores/timer.js';
  import { send } from '$lib/stores/sync.js';
  import TimerBanner from '$lib/components/TimerBanner.svelte';
  import HabitList from '$lib/components/HabitList.svelte';
  import WeekSummary from '$lib/components/WeekSummary.svelte';
  import AddHabitDialog from '$lib/components/AddHabitDialog.svelte';
  import AddGoalDialog from '$lib/components/AddGoalDialog.svelte';
  import BottomNav from '$lib/components/BottomNav.svelte';
  import SideNav from '$lib/components/SideNav.svelte';
  import FabButton from '$lib/components/FabButton.svelte';
  import StatsView from '$lib/components/StatsView.svelte';
  import GoalsView from '$lib/components/GoalsView.svelte';
  import NoteEditor from '$lib/components/NoteEditor.svelte';
  import QuoteBanner from '$lib/components/QuoteBanner.svelte';
  import GoalsMini from '$lib/components/GoalsMini.svelte';
  import WorkoutView from '$lib/components/WorkoutView.svelte';
  import FocusMapView from '$lib/components/FocusMapView.svelte';
  import RestTimerCard from '$lib/components/RestTimerCard.svelte';
  import { dayState } from '$lib/habit-state.js';
  import { isNarrow } from '$lib/stores/viewport.js';
  import { configureRest, restActive, restProgress, adoptNativeRest } from '$lib/stores/rest.js';
  import { celebrationStore, setCelebrationSound, loadCelebration } from '$lib/stores/celebration.js';
  import { beep, buzz } from '$lib/sfx.js';
  import { notifyRestEnd } from '$lib/rest-notify.js';

  let showAddDialog = false;
  let editingHabit = null;
  let activeTab = 'main';
  let showNoteEditor = false;
  let noteDate = '';
  let noteInitialContent = '';
  let showGoalDialog = false;
  let editingGoal = null;
  let goalsBadge = 0;
  let habitList = null;
  let showArchived = false;
  let hideCompleted = false;

  $: pageTitle =
    activeTab === 'goals'
      ? 'Goals'
      : activeTab === 'stats'
        ? 'Statistics'
        : activeTab === 'workouts'
          ? 'Workout'
          : activeTab === 'focus'
            ? 'Focus Map'
            : 'Today';
  $: todayLabel = dayjs().format('dddd, D MMMM');

  function isoWeek(date = new Date()) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  }

  $: weekNumber = isoWeek();
  $: todayKey = dayjs().format('YYYY-MM-DD');
  $: todayRows = $weekDataStore.filter((r) => r.date === todayKey);
  $: doneTotal = $habitsStore.length;
  $: doneCount = $habitsStore.reduce((count, habit) => {
    const rows = todayRows.filter((r) => r.habit_id === habit.id);
    return count + (dayState(habit, rows).state === 'complete' ? 1 : 0);
  }, 0);
  $: donePct = doneTotal > 0 ? Math.round((doneCount / doneTotal) * 100) : 0;

  function getWeekRange() {
    const today = dayjs();
    const dayOfWeek = today.day();
    const monday = today.subtract((dayOfWeek + 6) % 7, 'day');
    const sunday = monday.add(6, 'day');
    return { startDate: monday.format('YYYY-MM-DD'), endDate: sunday.format('YYYY-MM-DD') };
  }

  let loadAttempts = 0;
  async function loadData() {
    const { startDate, endDate } = getWeekRange();
    try {
      const [tree, week] = await Promise.all([
        fetch(`${base}/api/habits`).then(r => r.ok ? r.json() : Promise.reject(new Error('habits ' + r.status))),
        fetch(`${base}/api/sessions?type=weekdata&startDate=${startDate}&endDate=${endDate}`).then(r => r.ok ? r.json() : Promise.reject(new Error('sessions ' + r.status))),
      ]);
      loadAttempts = 0;
      weekDataStore.set(week.rows);
      groupsStore.set(tree);
    } catch (err) {
      // The server may be restarting (deploy, boot-time migration) right
      // after login: retry with backoff instead of leaving the tab gray
      // until a manual refresh. Previous good data stays put on failure.
      loadAttempts = Math.min(loadAttempts + 1, 3);
      console.error(`loadData failed (attempt ${loadAttempts}):`, err);
      if (loadAttempts < 3) setTimeout(loadData, [2000, 5000, 10000][loadAttempts - 1]);
    }
  }

  function openAdd() {
    if (activeTab === 'goals') openAddGoalDialog();
    else openAddDialog();
  }

  function openAddDialog() {
    editingHabit = null;
    showAddDialog = true;
  }

  function openEditDialog(habit) {
    editingHabit = habit;
    showAddDialog = true;
  }

  function openAddGoalDialog() {
    editingGoal = null;
    showGoalDialog = true;
  }

  function openEditGoalDialog(goal) {
    editingGoal = goal;
    showGoalDialog = true;
  }

  async function afterAddGoal() {
    showGoalDialog = false;
  }

  async function archiveHabit(habit) {
    if (!confirm(`Archive ${habit.description}?`)) return;
    await fetch(`${base}/api/habits/${habit.id}/archive`, { method: 'POST' });
    send({ type: 'habits:update' });
    await loadData();
  }

  async function unarchiveHabit(habit) {
    await fetch(`${base}/api/habits/${habit.id}/unarchive`, { method: 'POST' });
    send({ type: 'habits:update' });
    await loadData();
  }

  async function permanentlyDeleteHabit(habit) {
    if (!confirm(`Permanently delete ${habit.description}? This cannot be undone.`)) return;
    await fetch(`${base}/api/habits/${habit.id}`, { method: 'DELETE' });
    send({ type: 'habits:update' });
    await loadData();
  }

  async function afterAddHabit() {
    showAddDialog = false;
    await loadData();
  }

  async function openNoteEditor(date) {
    const targetDate = date || dayjs().format('YYYY-MM-DD');
    noteDate = targetDate;
    try {
      const res = await fetch(`${base}/api/notes?date=${targetDate}`);
      const data = await res.json();
      noteInitialContent = data.note?.content || '';
    } catch (e) {
      noteInitialContent = '';
    }
    showNoteEditor = true;
  }

  function closeNoteEditor() {
    showNoteEditor = false;
    noteInitialContent = '';
  }

  onMount(() => {
    // Registered here, not in the day view: the rest keeps counting when you leave the
    // Workout tab, and a hook owned by that view dies with it.
    configureRest({
      onExpire: (_state, { sound, vibrate, label, native }) => {
        // In the Android build the break was counted by the app's own service, which has
        // already alerted (sound, buzz, tray notification) however long the app was hidden.
        // Beeping on top of it would be two alarms for one break.
        if (native) return;
        if (vibrate) buzz();
        if (sound) beep();
        // Not a flag from the store like the two above: that store only mirrors
        // FitNotes' sound/vibrate pair, and the notify module owns its own switch.
        notifyRestEnd(label);
      },
    });
    loadData();
    // Parallel on purpose: a tap must never wait on this to know how loud to be.
    loadCelebration();
    const onSync = () => loadData();
    window.addEventListener('sync:habits', onSync);
    window.addEventListener('sync:sessions', onSync);

    // Notification tap → open the goal editor for that goal
    navigator.serviceWorker?.addEventListener('message', async (e) => {
      if (e.data?.type === 'goals:open') {
        activeTab = 'goals';
        if (e.data.goalId) {
          const res = await fetch(`${base}/api/goals/${e.data.goalId}`);
          if (res.ok) openEditGoalDialog(await res.json());
        }
      }
    });

    // A nudge tapped on the Android break notification cannot reach this page, and its
    // own countdown was frozen while the app was hidden — so on the way back the page
    // asks the service what it is counting to and follows it. See $lib/rest-native.js.
    const adopt = () => {
      if (document.visibilityState === 'visible') adoptNativeRest();
    };
    document.addEventListener('visibilitychange', adopt);

    return () => {
      window.removeEventListener('sync:habits', onSync);
      window.removeEventListener('sync:sessions', onSync);
      document.removeEventListener('visibilitychange', adopt);
    };
  });

  function onGoalsOverdue(e) {
    goalsBadge = e.detail.count;
  }
</script>

<div class="app-container">
  <SideNav bind:activeTab {goalsBadge}>
    <svelte:fragment slot="cards">
      {#if activeTab === 'main' && !$isNarrow}
        <QuoteBanner />
        <WeekSummary {habitsStore} />
        <GoalsMini onOpen={() => activeTab = 'goals'} />
      {/if}
    </svelte:fragment>
  </SideNav>

  <div class="main-panel" class:today-scroll={activeTab === 'main'}>
    <!-- Phone: the rail is hidden, so the quote and the timer move here — quote first,
         because it is the one thing that must stay on screen whatever the list does. -->
    {#if activeTab === 'main' && $isNarrow}
      <div class="mobile-quote">
        <QuoteBanner />
      </div>
    {/if}

    {#if activeTab === 'main' && $isNarrow}
      <div class="mobile-timer">
        <TimerBanner {habitsStore} />
      </div>
    {/if}

    {#if !$isNarrow}
      <header class="topbar">
        <div class="top-title">
          <h1>{pageTitle}</h1>
          {#if activeTab === 'main'}
            <span class="eyebrow">{todayLabel} <span>· Week {weekNumber}</span></span>
          {/if}
        </div>

        {#if activeTab === 'main'}
          {#if !showArchived}
            <span class="top-sep"></span>
            <button class="top-chip" on:click={() => habitList?.openNewGroup()}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14"></path>
              </svg>
              Group
            </button>
            <button class="top-chip" on:click={() => openNoteEditor()}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 5h16M4 12h16M4 19h10"></path>
              </svg>
              Note
            </button>
            <span class="spacer"></span>
            <button
              class="top-chip subtle"
              class:muted={!$celebrationStore.sound}
              on:click={() => setCelebrationSound(!$celebrationStore.sound)}
              aria-label={$celebrationStore.sound ? 'Mute check-off sounds' : 'Unmute check-off sounds'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M11 5L6 9H3v6h3l5 4z"></path>
                <path d="M15.5 8.5a5 5 0 0 1 0 7"></path>
              </svg>
              {$celebrationStore.sound ? 'Sound on' : 'Sound off'}
            </button>
            <button
              class="top-chip subtle"
              class:active={hideCompleted}
              on:click={() => habitList?.toggleHide()}
              aria-label={hideCompleted ? 'Show all' : 'Hide done'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
              {hideCompleted ? 'Show all' : 'Hide done'}
            </button>
            <button class="top-chip subtle" on:click={() => habitList?.toggleArchived()} aria-label="Show archived">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="5" rx="1.5"></rect>
                <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"></path>
              </svg>
              Archived
            </button>
          {:else}
            <span class="spacer"></span>
            <button class="top-chip subtle" on:click={() => habitList?.toggleArchived()}>Back to active</button>
          {/if}

          <span class="top-sep"></span>
          {#if doneTotal > 0 && !showArchived}
            <span class="done-pill" title={`${doneCount} of ${doneTotal} habits done today`}>
              <span
                class="done-ring"
                style="background: conic-gradient(var(--c-mint, #a6e3a1) 0 {donePct}%, var(--c-line, #2a2f3f) {donePct}% 100%)"
              ></span>
              <span><b>{doneCount}</b> of {doneTotal} done</span>
            </span>
          {/if}
          <TimerBanner {habitsStore} />
          <button class="page-action" on:click={openAdd}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14"></path>
            </svg>
            New habit
          </button>
        {:else if activeTab !== 'stats' && activeTab !== 'workouts' && activeTab !== 'focus'}
          <span class="spacer"></span>
          <button class="page-action" on:click={openAdd}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14"></path>
            </svg>
            New goal
          </button>
        {/if}
      </header>
    {/if}

    {#if activeTab === 'main'}
      <HabitList
        bind:this={habitList}
        bind:showArchived
        bind:hideCompleted
        {groupsStore}
        scroll={!$isNarrow}
        externalHeader={!$isNarrow}
        onEdit={openEditDialog}
        onArchive={archiveHabit}
        onUnarchive={unarchiveHabit}
        onPermanentDelete={permanentlyDeleteHabit}
        onOpenNote={() => openNoteEditor()}
      >
        <svelte:fragment slot="footer">
          <WeekSummary {habitsStore} />
        </svelte:fragment>
      </HabitList>
    {:else if activeTab === 'goals'}
      <GoalsView on:overdue={onGoalsOverdue} on:edit={(e) => openEditGoalDialog(e.detail.goal)} />
    {:else if activeTab === 'workouts'}
      <div class="workout-scroll">
        <WorkoutView />
      </div>
    {:else if activeTab === 'focus'}
      <FocusMapView />
    {:else}
      <StatsView on:editnote={(e) => openNoteEditor(e.detail.date)} />
    {/if}
  </div>

  {#if $restActive}
    <aside class="rail-rest" aria-label="Rest timer">
      <RestTimerCard variant="rail" progress={$restProgress} />
    </aside>
  {/if}

  <BottomNav bind:activeTab showFab={activeTab === 'main' || activeTab === 'goals'} {goalsBadge}>
    <svelte:fragment slot="fab">
      <FabButton onClick={activeTab === 'goals' ? openAddGoalDialog : openAddDialog} />
    </svelte:fragment>
  </BottomNav>

  {#if showAddDialog}
    <AddHabitDialog {editingHabit} on:close={() => showAddDialog = false} on:added={afterAddHabit} />
  {/if}

  {#if showGoalDialog}
    <AddGoalDialog {editingGoal} on:close={() => showGoalDialog = false} on:added={afterAddGoal} />
  {/if}

  {#if showNoteEditor}
    <NoteEditor date={noteDate} initialContent={noteInitialContent} on:saved={closeNoteEditor} on:close={closeNoteEditor} />
  {/if}
</div>

<style>
  .app-container {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    padding: 8px;
    /* Exactly the bar's height: any extra leaves a strip of page colour under the
       list that reads as a shelf edge rather than the end of the view. */
    padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px));
    box-sizing: border-box;
    overflow: hidden;
    overflow-x: hidden;
    min-width: 0;
  }

  /* Phone layout: quote first so it stays readable, timer collapses to a strip,
     week line drops to the end of the list. */
  .mobile-quote {
    flex-shrink: 0;
  }

  .mobile-quote :global(.quote-block) {
    margin: 0;
    padding: 5px 9px;
    text-align: left;
    border: none;
    border-left: 2px solid var(--c-accent, #cba6f7);
    border-radius: 6px;
    background: var(--c-panel2, #232636);
    font-size: 12px;
    line-height: 1.45;
  }

  .mobile-quote :global(.quote-text) {
    white-space: pre-line;
  }

  .mobile-timer {
    flex-shrink: 0;
    padding: 6px 0;
  }

  .mobile-timer :global(.timer-banner) {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    margin: 0;
    border-radius: 12px;
  }

  .mobile-timer :global(.timer-label),
  .mobile-timer :global(.timer-habit) {
    display: none;
  }

  .mobile-timer :global(.timer-display) {
    flex: 1;
    justify-content: flex-start;
    padding: 0;
    min-width: 0;
  }

  .mobile-timer :global(.timer-text) {
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .mobile-timer :global(.timer-controls) {
    margin: 0;
    padding: 0;
    border: none;
    gap: 4px;
    flex-shrink: 0;
  }

  .mobile-timer :global(.mode-btn),
  .mobile-timer :global(.notif-btn) {
    padding: 4px 7px;
    font-size: 11px;
    line-height: 1.3;
  }

  .main-panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* .app-container is height-capped (100dvh, overflow hidden) so every view owns its
     scroll region - Goals and Stats do. The workout view had none, so History, Records
     and a busy Day were simply clipped below the fold with nothing to scroll. */
  .workout-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-bottom: 74px;
  }

  .topbar {
    display: none;
  }

  .rail-rest {
    display: none;
  }

  @media (min-width: 1360px) {
    .rail-rest {
      display: block;
      position: fixed;
      right: 24px;
      bottom: 24px;
      width: 300px;
      z-index: 30;
    }
  }

  @media (min-width: 900px) {
    .app-container {
      display: grid;
      grid-template-columns: 240px minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
      gap: 20px;
      height: 100vh;
      height: 100dvh;
      width: 100%;
      max-width: none;
      margin: 0;
      padding: 20px 16px;
      overflow: hidden;
    }

    :global(.side-nav) {
      grid-column: 1;
      grid-row: 1;
      min-height: 0;
    }

    .main-panel {
      grid-column: 2;
      grid-row: 1;
      min-height: 0;
      overflow: hidden;
    }

    /* The Today header and summary band are in normal flow with the board: they scroll
       away instead of staying pinned while only the habit list moves. */
    .main-panel.today-scroll {
      overflow-y: auto;
      overscroll-behavior: contain;
      padding-right: 2px;
    }

    .mobile-timer,
    .mobile-quote {
      display: none;
    }

    .topbar {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 40px;
      margin-bottom: 12px;
      flex-shrink: 0;
      white-space: nowrap;
    }

    .top-title {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
    }

    .top-title h1 {
      font-family: 'IBM Plex Serif', Georgia, serif;
      font-size: 27px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: -0.035em;
      color: var(--c-ink, #e6e9f2);
      white-space: nowrap;
    }

    .top-title .eyebrow {
      font-size: 9.5px;
      font-weight: 650;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--c-muted, #737a90);
      white-space: nowrap;
    }

    .top-title .eyebrow span {
      color: var(--c-faint, #5f6579);
      margin-left: 3px;
    }

    .top-sep {
      width: 1px;
      height: 20px;
      background: var(--c-line2, #232736);
      margin: 0 4px;
      flex: none;
    }

    .topbar .spacer {
      flex: 1;
    }

    .top-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 30px;
      padding: 0 9px;
      border: 1px solid var(--c-line2, #232736);
      border-radius: 8px;
      background: var(--c-panel, #1b1e29);
      color: var(--c-ink2, #a7adc0);
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 560;
      cursor: pointer;
      flex: none;
    }

    .top-chip svg {
      width: 13px;
      height: 13px;
      color: var(--c-muted, #70778d);
      flex: none;
    }

    .top-chip:hover {
      background: var(--c-panel2, #202431);
      color: var(--c-ink, #e6e9f2);
    }

    .top-chip.subtle {
      background: transparent;
      border-color: transparent;
      color: var(--c-muted, #70778d);
      padding: 0 7px;
    }

    .top-chip.subtle:hover {
      background: var(--c-panel2, #202431);
      color: var(--c-ink2, #a7adc0);
    }

    .top-chip.active {
      color: var(--c-accent, #cba6f7);
    }

    .top-chip.muted {
      color: #f38ba8;
    }

    .done-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11px;
      font-weight: 560;
      color: var(--c-ink2, #a7adc0);
      white-space: nowrap;
    }

    .done-pill b {
      font-family: 'IBM Plex Serif', Georgia, serif;
      font-size: 14px;
      font-weight: 600;
      color: var(--c-mint, #a6e3a1);
    }

    .done-ring {
      width: 21px;
      height: 21px;
      border-radius: 50%;
      display: inline-grid;
      place-items: center;
      flex: none;
    }

    .done-ring::after {
      content: "";
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--c-bg, #11131a);
    }

    .page-action {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 36px;
      padding: 0 14px;
      border: none;
      border-radius: 10px;
      background: var(--c-accent, #cba6f7);
      color: var(--c-accent-ink, #191622);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms, transform 140ms;
      flex-shrink: 0;
    }

    .page-action:hover {
      background: color-mix(in srgb, var(--c-accent, #cba6f7) 82%, white 18%);
    }

    .page-action:active {
      transform: scale(0.97);
    }

    .page-action svg {
      width: 13px;
      height: 13px;
    }
  }

  @media (min-width: 1360px) {
    .app-container {
      grid-template-columns: 264px minmax(0, 1fr);
      gap: 24px;
      padding: 22px 16px;
    }
  }

  @media (min-width: 1600px) {
    .app-container {
      grid-template-columns: 296px minmax(0, 1fr);
      gap: 22px;
      padding: 20px 24px 20px 20px;
    }
  }
</style>
