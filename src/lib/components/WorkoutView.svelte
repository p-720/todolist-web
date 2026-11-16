<script>
  import { onMount, onDestroy } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import WorkoutGraph from '$lib/components/WorkoutGraph.svelte';
  import WorkoutDay from '$lib/components/WorkoutDay.svelte';
  import ExerciseEditor from '$lib/components/ExerciseEditor.svelte';
  import CategoryManager from '$lib/components/CategoryManager.svelte';

  let loading = true;
  let error = '';
  let view = 'day';
  // Empty until mounted: the day is a calendar date, and computing it during SSR would
  // pick the server's timezone and then flash a different day on hydration.
  let dayDate = '';
  let summary = null;
  let history = [];
  let historyCursor = null;
  let pbs = { events: [], leaders: [] };
  let exercises = [];
  let categories = [];
  // A category chip is a filter, not a label. The library is 114 rows deep, and
  // "show me chest" is the only way anyone finds anything in it.
  let categoryFilter = null;

  let openExerciseId = null;
  let overview = null;
  let editorOpen = false;
  let categoriesOpen = false;
  let range = 'all';
  let metric = 'maxWeight';

  const METRICS = [
    { key: 'maxWeight', label: 'Max weight', suffix: ' kg', color: '#b4befe' },
    { key: 'bestE1rm', label: 'Est. 1RM', suffix: ' kg', color: '#cba6f7' },
    { key: 'volume', label: 'Volume', suffix: ' kg', color: '#a6e3a1' },
    { key: 'maxReps', label: 'Max reps', suffix: '', color: '#fab387' },
  ];
  const RANGES = ['1m', '3m', '6m', '1y', 'all'];

  async function getJson(url) {
    const res = await fetch(`${base}/api/workout/${url}`);
    if (!res.ok) throw new Error(`${url} → ${res.status}`);
    return res.json();
  }

  async function loadAll() {
    try {
      error = '';
      const [summaryRes, historyRes, pbRes, exerciseRes, categoryRes] = await Promise.all([
        getJson('stats?type=summary'),
        getJson('stats?type=history&limit=30'),
        getJson('stats?type=pb'),
        getJson('exercises?orderBy=recent'),
        getJson('categories'),
      ]);
      summary = summaryRes;
      history = historyRes;
      historyCursor = historyRes.length ? historyRes[historyRes.length - 1].date : null;
      pbs = pbRes;
      exercises = exerciseRes;
      categories = categoryRes;
    } catch (e) {
      error = 'Could not load workout data.';
      console.error(e);
    } finally {
      loading = false;
    }
  }

  async function loadMore() {
    if (!historyCursor) return;
    const more = await getJson(`stats?type=history&limit=30&before=${historyCursor}`);
    if (more.length) {
      history = [...history, ...more];
      historyCursor = more[more.length - 1].date;
    } else {
      historyCursor = null;
    }
  }

  async function loadExercises() {
    return getJson(`exercises?orderBy=recent${categoryFilter ? `&categoryId=${categoryFilter}` : ''}`);
  }

  async function loadCategories() {
    return getJson('categories');
  }

  async function filterCategory(id) {
    categoryFilter = categoryFilter === id ? null : id;
    try {
      exercises = await loadExercises();
    } catch (e) {
      error = 'Could not filter by that category.';
      console.error(e);
    }
  }

  // The library rows, the chips and an open drill-down all draw from rows these sheets
  // change, so a save refreshes all three instead of only the one it touched.
  async function afterWorkoutEdit() {
    try {
      [exercises, categories] = await Promise.all([loadExercises(), loadCategories()]);
      // A chip filtering on a category that has just been deleted would list nothing.
      if (categoryFilter && !categories.some((c) => c.id === categoryFilter)) {
        categoryFilter = null;
        exercises = await loadExercises();
      }
      await reloadExercise();
    } catch (e) {
      error = 'Could not refresh the library.';
      console.error(e);
    }
  }

  // Archiving and deleting both take the exercise out of the library, so the card that
  // was open on it goes back to the list rather than sitting on a vanished row.
  function afterExerciseGone() {
    editorOpen = false;
    openExerciseId = null;
    overview = null;
    afterWorkoutEdit();
  }

  async function openExercise(id) {
    openExerciseId = id;
    overview = null;
    try {
      overview = await getJson(`stats?type=exercise&exerciseId=${id}&range=${range}`);
    } catch (e) {
      error = 'Could not load that exercise.';
      console.error(e);
    }
  }

  function openDay(date) {
    dayDate = date;
    view = 'day';
    // The detail card renders ahead of the tab switch, so a jump from a graph point to
    // its day would otherwise just re-render the exercise you were already looking at.
    openExerciseId = null;
  }

  async function changeRange(next) {
    range = next;
    if (openExerciseId) overview = await getJson(`stats?type=exercise&exerciseId=${openExerciseId}&range=${range}`);
  }

  async function reloadExercise() {
    if (openExerciseId) overview = await getJson(`stats?type=exercise&exerciseId=${openExerciseId}&range=${range}`);
  }

  function kg(value) {
    return `${Math.round((value || 0) * 100) / 100} kg`;
  }

  function dayLabel(date) {
    return dayjs(date).format('ddd D MMM YYYY');
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;
  }

  $: activeMetric = METRICS.find((m) => m.key === metric) || METRICS[0];

  function onSync() {
    loadAll();
    reloadExercise();
  }

  onMount(() => {
    dayDate = dayjs().format('YYYY-MM-DD');
    loadAll();
    window.addEventListener('sync:workouts', onSync);
    return () => window.removeEventListener('sync:workouts', onSync);
  });
</script>

{#if loading}
  <div class="loading">Loading workout data...</div>
{:else}
  {#if error}
    <div class="error-bar">{error}</div>
  {/if}

  {#if openExerciseId}
    <section class="card detail">
      <div class="detail-top">
        <button class="back" on:click={() => (openExerciseId = null)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5"></path><path d="M11 18l-6-6 6-6"></path>
          </svg>
          All exercises
        </button>
        <button class="edit-link" on:click={() => (editorOpen = true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
          </svg>
          Edit
        </button>
      </div>

      {#if overview}
        <div class="detail-head">
          <h2>{overview.exercise.name}</h2>
          {#if overview.exercise.category_name}
            <span class="chip" style="background: {overview.exercise.category_color}26; color: {overview.exercise.category_color}">{overview.exercise.category_name}</span>
          {/if}
        </div>
        {#if overview.exercise.notes}
          <p class="cue">{overview.exercise.notes}</p>
        {/if}

        {#if overview.target}
          <div class="target">
            <div class="target-row">
              <span>Target {kg(overview.target.target_e1rm_kg)} est. 1RM</span>
              <span class={overview.target.reached ? 'hit' : ''}>
                {overview.target.reached ? 'Reached' : `${kg(overview.target.current_e1rm)} now`}
              </span>
            </div>
            <div class="bar"><div class="bar-fill" style="width: {Math.min(100, (overview.target.current_e1rm / overview.target.target_e1rm_kg) * 100)}%"></div></div>
            <p class="target-note">At 10 reps that is {kg(overview.target.at_ten_reps)}.</p>
          </div>
        {/if}

        <div class="controls">
          <div class="seg">
            {#each METRICS as m}
              <button class="seg-btn" class:active={metric === m.key} on:click={() => (metric = m.key)}>{m.label}</button>
            {/each}
          </div>
          <div class="seg">
            {#each RANGES as r}
              <button class="seg-btn small" class:active={range === r} on:click={() => changeRange(r)}>{r}</button>
            {/each}
          </div>
        </div>

        <WorkoutGraph
          points={overview.graph.points.map((p) => ({ date: p.date, value: p[activeMetric.key] }))}
          color={activeMetric.color}
          valueSuffix={activeMetric.suffix}
          seriesLabel={activeMetric.label}
          on:select={(e) => openDay(e.detail.date)}
        />

        <div class="stats">
          <div><span>{overview.stats.sessions}</span><span class="stat-label">sessions</span></div>
          <div><span>{overview.stats.sets}</span><span class="stat-label">sets</span></div>
          <div><span>{overview.stats.reps}</span><span class="stat-label">reps</span></div>
          <div><span>{kg(overview.stats.volume)}</span><span class="stat-label">volume</span></div>
          <div><span>{kg(overview.stats.bestWeight)}</span><span class="stat-label">best weight</span></div>
          <div><span>{kg(overview.stats.averageWeight)}</span><span class="stat-label">avg weight</span></div>
        </div>

        {#if overview.repMax.rows.length}
          <p class="section-title">Rep maxes</p>
          <div class="repmax">
            {#each overview.repMax.rows as row}
              <div class="repmax-cell" class:faded={row.superseded} title={row.date}>
                <span class="repmax-reps">{row.reps}RM</span>
                <span class="repmax-weight">{Math.round(row.weight * 100) / 100}</span>
              </div>
            {/each}
          </div>
          <p class="note">{kg(overview.repMax.bestE1rm)} best estimated 1RM · heaviest observed {overview.repMax.maxReps} reps</p>
        {/if}

        {#if overview.prs.length}
          <p class="section-title">Personal records</p>
          <ul class="pr-list">
            {#each overview.prs as pr}
              <li>
                <span class="pr-date">{dayLabel(pr.date)}</span>
                <span class="pr-body">{kg(pr.weight)} × {pr.reps}</span>
                <span class="pr-e1rm">{kg(pr.e1rm)} e1RM</span>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <div class="loading">Loading...</div>
      {/if}
    </section>
  {:else}
    {#if view !== 'day'}
    <section class="card summary">
      <div class="stats">
        <div><span>{kg(summary.volume)}</span><span class="stat-label">total volume</span></div>
        <div><span>{summary.sets}</span><span class="stat-label">sets</span></div>
        <div><span>{summary.days}</span><span class="stat-label">days</span></div>
        <div><span>{summary.reps}</span><span class="stat-label">reps</span></div>
      </div>
      {#if summary.first_date}
        <p class="note">{dayjs(summary.first_date).format('D MMM YYYY')} → {dayjs(summary.last_date).format('D MMM YYYY')}</p>
      {/if}
    </section>
    {/if}

    <div class="seg tabs">
      <button class="seg-btn" class:active={view === 'day'} on:click={() => (view = 'day')}>Day</button>
      <button class="seg-btn" class:active={view === 'history'} on:click={() => (view = 'history')}>History</button>
      <button class="seg-btn" class:active={view === 'pbs'} on:click={() => (view = 'pbs')}>Records</button>
      <button class="seg-btn" class:active={view === 'exercises'} on:click={() => (view = 'exercises')}>Exercises</button>
    </div>

    {#if view === 'day'}
      {#if dayDate}
        <WorkoutDay bind:date={dayDate} onOpenExercise={openExercise} />
      {/if}
    {:else if view === 'history'}
      <div class="card-grid cols">
      {#each history as day}
        <article class="card day-row clickable" role="button" tabindex="0" on:click={() => openDay(day.date)} on:keydown={(e) => e.key === 'Enter' && openDay(day.date)}>
          <div class="day-top">
            <span class="day-date">{dayLabel(day.date)}</span>
            <span class="day-volume">{kg(day.volume)}</span>
          </div>
          <div class="day-meta">
            <span>{plural(day.set_count, 'set')}</span>
            <span>{plural(day.exercise_count, 'exercise')}</span>
            {#each day.categories as cat}
              <span class="dot" style="background: {cat.color}" title={`${cat.name}: ${cat.sets} sets`}></span>
            {/each}
          </div>
        </article>
      {/each}
      </div>
      {#if historyCursor}
        <button class="more" on:click={loadMore}>Older sessions</button>
      {/if}
    {:else if view === 'pbs'}
      <p class="section-title">Recent records</p>
      {#if pbs.events.length}
        <ul class="pr-list cols">
          {#each pbs.events as pr}
            <li>
              <span class="pr-date">{dayLabel(pr.date)}</span>
              <button class="pr-body link" on:click={() => openExercise(pr.exerciseId)}>{pr.exerciseName}</button>
              <span class="pr-set">{kg(pr.weight)} × {pr.reps}</span>
              <span class="pr-e1rm">{pr.reps}RM</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="note">No records derived yet.</p>
      {/if}

      <p class="section-title">Per exercise</p>
      <div class="table cols">
        {#each pbs.leaders as leader}
          <button class="row" on:click={() => openExercise(leader.exercise_id)}>
            <span class="dot" style="background: {leader.category_color}"></span>
            <span class="row-name">{leader.name}</span>
            <span class="row-num">{kg(leader.best_weight)}</span>
            <span class="row-num dim">{leader.days}d</span>
          </button>
        {/each}
      </div>
    {:else}
      <div class="lib-bar">
        <button class="ghost-btn" on:click={() => (categoriesOpen = true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 5h7l9 9-7 7-9-9V5Z"></path>
            <path d="M6.5 8.5h.01"></path>
          </svg>
          Categories
        </button>
      </div>
      {#if categories.length}
        <div class="chips">
          <button class="chip ghost" class:active={!categoryFilter} on:click={() => filterCategory(null)}>All</button>
          {#each categories as cat (cat.id)}
            <button
              class="chip"
              class:active={categoryFilter === cat.id}
              style="background: {cat.color}{categoryFilter === cat.id ? '4d' : '26'}; color: {cat.color}"
              on:click={() => filterCategory(cat.id)}>{cat.name}</button>
          {/each}
        </div>
      {/if}
      <div class="table cols">
        {#each exercises as ex}
          <button class="row" on:click={() => openExercise(ex.id)}>
            {#if ex.is_favourite}
              <svg class="star" style="color: {ex.category_color || '#6c7086'}" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 3 14.8 9 21.5 9.8 16.5 14.2 17.9 21 12 17.6 6.1 21 7.5 14.2 2.5 9.8 9.2 9"></polygon>
              </svg>
            {:else}
              <span class="dot" style="background: {ex.category_color || '#6c7086'}"></span>
            {/if}
            <span class="row-name">
              {ex.name}
              {#if ex.notes}<span class="row-sub">{ex.notes}</span>{/if}
            </span>
            <span class="row-num">
              {#if ex.last_weight != null}{ex.last_weight} × {ex.last_reps}{:else}—{/if}
            </span>
          </button>
        {/each}
      </div>
      {#if !exercises.length}
        <p class="note">Nothing logged yet.</p>
      {/if}
    {/if}
  {/if}
{/if}

{#if editorOpen && overview}
  <ExerciseEditor
    exercise={overview.exercise}
    {categories}
    on:close={() => (editorOpen = false)}
    on:changed={afterWorkoutEdit}
    on:gone={afterExerciseGone}
  />
{/if}

{#if categoriesOpen}
  <CategoryManager
    {categories}
    on:close={() => (categoriesOpen = false)}
    on:changed={afterWorkoutEdit}
  />
{/if}

<style>
  .loading, .note {
    color: #6c7086;
    font-size: 13px;
    padding: 12px 4px;
  }

  .error-bar {
    background: #2a2e3f;
    border: 1px solid #f38ba8;
    color: #f38ba8;
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 13px;
    margin-bottom: 12px;
  }

  .card {
    background: #232636;
    border: 1px solid #363a4f;
    border-radius: 12px;
    padding: 12px;
    margin-bottom: 12px;
  }

  .section-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin: 16px 4px 8px;
  }

  .stats {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px;
  }

  .stats > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .stats span {
    color: #e6e9f5;
    font-size: 18px;
    font-weight: 600;
  }

  .stats .stat-label {
    font-size: 11px;
    color: #6c7086;
  }

  .day-row.clickable {
    cursor: pointer;
  }

  .day-row.clickable:hover {
    border-color: #45475a;
  }

  .seg {
    display: flex;
    gap: 4px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 10px;
    padding: 3px;
    overflow-x: auto;
    /* .main-panel is a height-capped flex column; overflow-x:auto zeroes min-height:auto,
       so a shrinkable .seg collapses to 8px and clips its own buttons. */
    flex: none;
  }

  .tabs {
    margin-bottom: 12px;
    /* The scroller is inside .workout-scroll, so this sticks to that box and stays
       reachable while a long History or Records list scrolls under it. */
    position: sticky;
    top: 0;
    z-index: 3;
    background: var(--bg);
  }

  .seg-btn {
    flex: 1;
    min-height: 44px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: #6c7086;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: color 150ms, background 150ms;
  }

  .seg-btn.small {
    font-size: 12px;
  }

  .seg-btn:hover:not(.active) {
    color: #cdd6f4;
  }

  .seg-btn.active {
    background: #b4befe;
    color: #1e1e2e;
  }

  .controls {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 14px 0;
  }

  .detail-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .detail-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }

  .edit-link {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 12px;
    background: none;
    border: 1px solid #363a4f;
    border-radius: 10px;
    color: #a6adc8;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .edit-link:hover {
    color: #b4befe;
    border-color: #b4befe;
  }

  .lib-bar {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 2px;
  }

  .ghost-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 10px;
    background: none;
    border: none;
    border-radius: 10px;
    color: #6c7086;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    cursor: pointer;
    transition: color 150ms;
  }

  .ghost-btn:hover {
    color: #b4befe;
  }

  /* Favourite replaces the category dot rather than adding a column: the star is painted
     in the category colour, so it says both things in the same 14px. */
  .star {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .detail-head h2 {
    color: #e6e9f5;
    font-size: 20px;
    font-weight: 700;
  }

  .back {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    border: none;
    background: transparent;
    color: #6c7086;
    font-size: 13px;
    font-weight: 600;
    padding: 0;
    cursor: pointer;
  }

  .back:hover {
    color: #b4befe;
  }

  .cue {
    color: #fab387;
    font-size: 13px;
    margin-top: 4px;
  }

  .chip {
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 600;
  }

  /* The same pill is a label in the exercise header and a filter in the library, so the
     button-only affordances go here rather than on .chip itself. */
  button.chip {
    border: 1px solid transparent;
    cursor: pointer;
  }

  button.chip:hover {
    filter: brightness(1.2);
  }

  button.chip.active {
    border-color: currentColor;
  }

  .chip.ghost {
    background: #2a2e3f;
    color: #cdd6f4;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }

  .target {
    margin-top: 12px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 10px;
    padding: 10px 12px;
  }

  .target-row {
    display: flex;
    justify-content: space-between;
    color: #cdd6f4;
    font-size: 13px;
    font-weight: 600;
  }

  .target-row .hit {
    color: #a6e3a1;
  }

  .bar {
    height: 6px;
    background: #363a4f;
    border-radius: 999px;
    margin: 8px 0;
    overflow: hidden;
  }

  .bar-fill {
    height: 100%;
    background: #a6e3a1;
    border-radius: 999px;
  }

  .target-note {
    color: #6c7086;
    font-size: 12px;
  }

  .repmax {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 6px;
  }

  .repmax-cell {
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 8px;
    padding: 6px 4px;
    text-align: center;
    transition: transform 150ms;
  }

  .repmax-cell:hover {
    transform: translateY(-2px);
  }

  .repmax-cell.faded {
    opacity: 0.45;
  }

  .repmax-reps {
    display: block;
    font-size: 10px;
    color: #6c7086;
  }

  .repmax-weight {
    display: block;
    font-size: 15px;
    font-weight: 600;
    color: #e6e9f5;
  }

  .pr-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .pr-list li {
    display: flex;
    align-items: center;
    gap: 10px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 10px;
    padding: 9px 11px;
  }

  .pr-list li > .pr-body {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pr-list li > .pr-e1rm {
    margin-left: auto;
  }

  .pr-date {
    color: #6c7086;
    font-size: 11px;
  }

  .pr-body, .pr-set {
    color: #e6e9f5;
    font-size: 13px;
    font-weight: 600;
  }

  .pr-e1rm {
    color: #cba6f7;
    font-size: 11px;
  }

  .link {
    border: none;
    background: transparent;
    padding: 0;
    text-align: left;
    cursor: pointer;
    color: #b4befe;
  }

  .day-row {
    text-align: left;
  }

  .day-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
  }

  .day-date {
    color: #e6e9f5;
    font-size: 14px;
    font-weight: 600;
  }

  .day-volume {
    color: #a6e3a1;
    font-size: 13px;
    font-weight: 600;
  }

  .day-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 6px;
    color: #6c7086;
    font-size: 12px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .table {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  /* One long column reads fine on a phone and badly on a desktop, where a record you
     logged in 2024 sits a hundred scrolls below today. Two columns from 1100px, three
     from 1500 - the rail takes ~330px of the width, so 1100 is where a second column
     stops squeezing the row text. */
  @media (min-width: 1100px) {
    .table.cols,
    .pr-list.cols,
    .card-grid.cols {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 14px;
      align-items: start;
    }
  }

  @media (min-width: 1500px) {
    .table.cols,
    .pr-list.cols,
    .card-grid.cols {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  .row {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 10px;
    align-items: center;
    min-height: 48px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 10px;
    padding: 10px 12px;
    color: inherit;
    cursor: pointer;
    transition: transform 150ms, border-color 150ms;
  }

  .row:hover {
    transform: translateY(-2px);
    border-color: #454a60;
  }

  .row-name {
    display: flex;
    flex-direction: column;
    color: #e6e9f5;
    font-size: 14px;
    font-weight: 600;
  }

  .row-sub {
    color: #fab387;
    font-size: 11px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-num {
    color: #e6e9f5;
    font-size: 13px;
    font-weight: 600;
    text-align: right;
  }

  .row-num.dim {
    color: #6c7086;
    font-weight: 500;
  }

  .more {
    width: 100%;
    min-height: 44px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 10px;
    color: #b4befe;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .more:hover {
    border-color: #b4befe;
  }

  @media (min-width: 900px) {
    .card {
      border-color: #2f3347;
      border-radius: 18px;
      padding: 16px;
    }

    .stats {
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
    }

    .repmax {
      grid-template-columns: repeat(10, 1fr);
    }

    .controls {
      flex-direction: row;
      justify-content: space-between;
    }

    .controls .seg:first-child {
      flex: 1;
      /* without this the metrics bar refuses to shrink below its labels and pushes
         the range chips off the right edge of the card */
      min-width: 0;
    }
  }
</style>
