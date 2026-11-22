<script>
  import { onMount, onDestroy } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import WorkoutGraph from '$lib/components/WorkoutGraph.svelte';
  import WorkoutBreakdown from '$lib/components/WorkoutBreakdown.svelte';
  import WorkoutRepMaxGrid from '$lib/components/WorkoutRepMaxGrid.svelte';
  import WorkoutDay from '$lib/components/WorkoutDay.svelte';
  import ExerciseEditor from '$lib/components/ExerciseEditor.svelte';
  import ExerciseCreate from '$lib/components/ExerciseCreate.svelte';
  import CategoryManager from '$lib/components/CategoryManager.svelte';
  import { grouped, kg } from '$lib/format.js';
  import { isRemoteWorkoutSync } from '$lib/stores/sync.js';

  let loading = true;
  let error = '';
  let view = 'day';
  // Empty until mounted: the day is a calendar date, and computing it during SSR would
  // pick the server's timezone and then flash a different day on hydration.
  let dayDate = '';
  let today = '';
  let summary = null;
  // The History tab's grid: `{ month, maxVolume, days }`. maxVolume is the all-time
  // daily maximum, which is what stops the colours reshuffling between months.
  let calendar = { month: null, maxVolume: 0, days: [] };
  let calMonth = '';
  let pbs = { events: [], leaders: [] };
  let exercises = [];
  let categories = [];
  // A category chip is a filter, not a label. The library is 114 rows deep, and
  // "show me chest" is the only way anyone finds anything in it.
  let categoryFilter = null;
  // How far into the library the list reaches: what you have trained, everything not
  // archived, or the rows you archived. Its own variable because "show me chest" and
  // "show me what I never trained" are different questions that have to combine.
  let libraryScope = 'trained';
  // `{ trained, defined, archived }` from the server, never counted off the rows on
  // screen — a chip would make that number lie.
  let libraryCounts = null;
  // The Records tab's rep-max grid keeps its own chips and its own logged/estimated
  // switch: library and grid are different screens, and sharing one filter would make
  // "show me chest" here rewrite the list over there.
  let repmax = [];
  let gridCategory = null;
  let gridEstimated = false;
  // The card's ladder runs to 30. It used to stop at 12, which hid lifts that are in the
  // file — 19 and 21 rep sets among them — for no reason except how many tiles fitted.
  const LADDER_CAP = 30;
  // The Records grid keeps a narrower cap of its own, and the two are deliberately not the
  // same number: the grid is a matrix with one column per rep count, and 30 columns is
  // unreadable on a phone. The card is a vertical ladder and has the room.
  const GRID_LADDER_CAP = 12;

  let openExerciseId = null;
  let overview = null;
  let editorOpen = false;
  let categoriesOpen = false;
  let createOpen = false;
  let range = 'all';
  let metric = 'volume';

  // Volume leads because it is what the month grid, the weekly bars and the donut already
  // measure - the drill-down used to open on max weight, which made the same exercise read
  // two different ways depending on which card you came in through.
  const METRICS = [
    { key: 'volume', label: 'Volume', suffix: ' kg', color: '#a6e3a1' },
    { key: 'maxWeight', label: 'Max weight', suffix: ' kg', color: '#b4befe' },
    { key: 'bestE1rm', label: 'Est. 1RM', suffix: ' kg', color: '#cba6f7' },
    { key: 'maxReps', label: 'Max reps', suffix: '', color: '#fab387' },
  ];
  const RANGES = ['1m', '3m', '6m', '1y', 'all'];

  // Volume wears the same green the month grid colours days with, so the two cards say
  // "how much did you lift" in one language.
  const ANALYSIS_METRICS = [
    { key: 'volume', label: 'Volume', suffix: ' kg', color: '#a6e3a1' },
    { key: 'sets', label: 'Sets', suffix: '', color: '#89b4fa' },
    { key: 'reps', label: 'Reps', suffix: '', color: '#fab387' },
  ];
  const BREAKDOWN_BY = [
    { key: 'category', label: 'Muscle' },
    { key: 'exercise', label: 'Exercise' },
  ];

  // The weekly graph and the donut share one metric and one range on purpose: two
  // controls per card would let you compare a 3-month curve against a year of slices.
  let aMetric = 'volume';
  let aRange = '3m';
  let aBy = 'category';
  let analysisWeeks = [];
  let analysisSlices = [];

  async function getJson(url) {
    const res = await fetch(`${base}/api/workout/${url}`);
    if (!res.ok) throw new Error(`${url} → ${res.status}`);
    return res.json();
  }

  async function loadAll() {
    try {
      error = '';
      const [summaryRes, pbRes, exerciseRes, categoryRes] = await Promise.all([
        getJson('stats?type=summary'),
        getJson('stats?type=pb'),
        // The library's own loader, not a bare fetch: onSync runs through here, and a
        // remote write must not snap the list back to the scope the user left.
        loadExercises(),
        getJson('categories'),
        loadCalendar(),
        loadAnalysis(),
        loadRepMaxGrid(),
      ]);
      summary = summaryRes;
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

  // Generation guard, same as the day view: fast arrow tapping fires these together and
  // an older month's answer would otherwise land last and repaint the grid you left.
  let calendarSeq = 0;

  async function loadCalendar() {
    const seq = ++calendarSeq;
    try {
      // `month` is left off on the first paint so the server can land the grid on the
      // newest month that has data. Afterwards it always echoes the month on screen.
      const res = await getJson(`stats?type=calendar${calMonth ? `&month=${calMonth}` : ''}`);
      if (seq !== calendarSeq) return;
      calendar = res;
      calMonth = res.month || '';
    } catch (e) {
      if (seq !== calendarSeq) return;
      error = 'Could not load that month.';
      console.error(e);
    }
  }

  function shiftMonth(delta) {
    calMonth = dayjs(`${calMonth}-01`).add(delta, 'month').format('YYYY-MM');
    loadCalendar();
  }

  // Same generation guard as the month arrows: the chips are tappable faster than the
  // network answers, and a late answer for the range you left would repaint the card.
  let analysisSeq = 0;

  async function loadAnalysis() {
    const seq = ++analysisSeq;
    try {
      const [weekRows, sliceRows] = await Promise.all([
        getJson(`stats?type=progress&metric=${aMetric}&range=${aRange}`),
        getJson(`stats?type=breakdown&by=${aBy}&metric=${aMetric}&range=${aRange}`),
      ]);
      if (seq !== analysisSeq) return;
      analysisWeeks = weekRows;
      analysisSlices = sliceRows;
    } catch (e) {
      if (seq !== analysisSeq) return;
      error = 'Could not load the analysis.';
      console.error(e);
    }
  }

  async function setAnalysis(next) {
    aMetric = next.metric ?? aMetric;
    aRange = next.range ?? aRange;
    aBy = next.by ?? aBy;
    await loadAnalysis();
  }

  // Generation guard again: the chips and the estimated toggle answer faster than the
  // user stops clicking them, and a late grid would repaint the screen the user left.
  let repmaxSeq = 0;

  async function loadRepMaxGrid() {
    const seq = ++repmaxSeq;
    try {
      const res = await getJson(
        `stats?type=repmax${gridCategory ? `&categoryId=${gridCategory}` : ''}${gridEstimated ? '&estimated=1' : ''}`,
      );
      if (seq !== repmaxSeq) return;
      repmax = res;
    } catch (e) {
      if (seq !== repmaxSeq) return;
      error = 'Could not load the rep max grid.';
      console.error(e);
    }
  }

  async function filterGridCategory(id) {
    gridCategory = gridCategory === id ? null : id;
    await loadRepMaxGrid();
  }

  async function setGridEstimated(next) {
    if (gridEstimated === next) return;
    gridEstimated = next;
    await loadRepMaxGrid();
  }

  // Weeks the bar chart is drawn from. Every bucket carries all three metrics, so
  // switching metric is a repaint and not a second request.
  $: weekPoints = analysisWeeks.map((w) => ({ date: w.week_start, value: w[aMetric] || 0 }));
  $: activeAnalysis = ANALYSIS_METRICS.find((m) => m.key === aMetric) || ANALYSIS_METRICS[0];

  // The archived scope wants every archived row whatever it has been trained with, so it
  // switches both server flags on; Trained is today's behaviour and stays the default.
  const SCOPE_QUERY = {
    trained: '',
    all: '&includeAll=1',
    archived: '&includeAll=1&archivedOnly=1',
  };

  async function loadExercises() {
    const res = await getJson(
      `exercises?orderBy=recent&counts=1${SCOPE_QUERY[libraryScope]}${categoryFilter ? `&categoryId=${categoryFilter}` : ''}`,
    );
    libraryCounts = res.counts;
    return res.exercises;
  }

  async function setScope(next) {
    if (libraryScope === next) return;
    libraryScope = next;
    try {
      exercises = await loadExercises();
    } catch (e) {
      error = 'Could not switch scope.';
      console.error(e);
    }
  }

  // Quiet by design: one line that cannot drift, rather than a badge on each chip.
  $: countsLine = libraryCounts
    ? `${libraryCounts.trained} trained · ${libraryCounts.defined} defined${
        libraryCounts.archived ? ` · ${libraryCounts.archived} archived` : ''
      }`
    : '';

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
      // A rename or a recolour moves the donut's labels and slices, so the analysis cards
      // refresh with the library rather than going stale under a card that did not move.
      [exercises, categories] = await Promise.all([loadExercises(), loadCategories(), loadAnalysis(), loadRepMaxGrid()]);
      // A chip filtering on a category that has just been deleted would list nothing.
      if (categoryFilter && !categories.some((c) => c.id === categoryFilter)) {
        categoryFilter = null;
        exercises = await loadExercises();
      }
      if (gridCategory && !categories.some((c) => c.id === gridCategory)) {
        gridCategory = null;
        await loadRepMaxGrid();
      }
      await reloadExercise();
    } catch (e) {
      error = 'Could not refresh the library.';
      console.error(e);
    }
  }

  // The day's picker can mint a row this tab's library has never fetched, and a write from
  // this same tab never comes back over the socket, so it has to be asked for directly.
  // Quiet on purpose: it runs while the user is looking at the day, where the library's
  // error line would blame a screen they are not on.
  async function refreshLibrary() {
    try {
      exercises = await loadExercises();
    } catch (e) {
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

  function cellTitle(day) {
    return `${dayjs(day.date).format('D MMM YYYY')} — ${grouped(day.volume)} kg · ${plural(day.set_count, 'set')} · ${plural(day.exercise_count, 'exercise')}`;
  }

  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // Five steps over the all-time maximum, compressed by a cube root: the daily volumes
  // run 8 → 2310 kg, so a linear step leaves three quarters of days in the palest band.
  function level(volume, maxVolume) {
    if (!(maxVolume > 0)) return 1;
    return Math.min(5, Math.max(1, Math.ceil(Math.pow(volume / maxVolume, 1 / 3) * 5)));
  }

  // Monday first, everywhere this app starts a week (the importer seeds
  // workout_week_start=monday). Days with nothing to open get no button at all, so the
  // grid only holds the tab stops it can act on.
  function monthCells(month, days, todayStr) {
    if (!month) return [];
    const first = dayjs(`${month}-01`);
    const lead = (first.day() + 6) % 7;
    const length = first.daysInMonth();
    const byDate = new Map(days.map((d) => [d.date, d]));
    const out = [];
    for (let i = 0; i < lead + length; i++) {
      const n = i + 1 - lead;
      if (n < 1) {
        out.push({ key: `lead-${i}`, n: '', inMonth: false, entry: null });
        continue;
      }
      const date = `${month}-${String(n).padStart(2, '0')}`;
      // A future day's row stays out of the grid: there is nothing there to open yet.
      out.push({ key: date, n, inMonth: true, entry: date <= todayStr ? byDate.get(date) ?? null : null });
    }
    return out;
  }

  $: cells = monthCells(calMonth, calendar.days, today);
  $: monthTitle = calMonth ? dayjs(`${calMonth}-01`).format('MMMM YYYY') : '';
  // The history is the floor, today is the ceiling: an arrow into an empty month you have
  // not reached yet would just be a grid with nothing to tap.
  $: canPrev = !!calMonth && (!summary?.first_date || calMonth > String(summary.first_date).substring(0, 7));
  $: canNext = !!calMonth && !!today && calMonth < today.substring(0, 7);

  function dayLabel(date) {
    return dayjs(date).format('ddd D MMM YYYY');
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;
  }

  $: activeMetric = METRICS.find((m) => m.key === metric) || METRICS[0];

  // The tile ladder and the bests list are cut at the same rep count; the note under each
  // names what is left off screen rather than hiding it.
  $: ladderRows = (overview?.repMax.rows ?? []).slice(0, LADDER_CAP);
  $: ladderCapped = (overview?.repMax.maxReps ?? 0) > LADDER_CAP;
  // Same cut as the ladder, so the two lists below the graph end at the same rep count.
  $: bestRows = (overview?.prs ?? []).slice(0, LADDER_CAP);
  $: bestCapped = (overview?.prs?.length ?? 0) > LADDER_CAP;

  // Three things raise sync:workouts: this tab's own write (already on screen, and
  // sync.js's predicate filters it out), another device's write, and layout's tab-return
  // ping. A remote write refreshes only what this screen is showing — the Day tab owns its
  // own reload because only it can defer one past a focused input. The tab-return ping is
  // still "you may have been away": it refetches the lot, as it always did. A burst is
  // one repaint, not one per message.
  let syncTimer = null;
  const SYNC_QUIET = 400;

  function onSync(e) {
    if (!isRemoteWorkoutSync(e.detail)) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      if (view === 'day' && e.detail) {
        // At most the drill-down card, and only if one is open.
        reloadExercise();
        return;
      }
      loadAll();
      reloadExercise();
    }, SYNC_QUIET);
  }

  onDestroy(() => clearTimeout(syncTimer));

  onMount(() => {
    dayDate = dayjs().format('YYYY-MM-DD');
    today = dayDate;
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
            {#each ladderRows as row (row.reps)}
              <div class="repmax-cell" class:faded={row.superseded} title={row.date}>
                <span class="repmax-reps">{row.reps}RM</span>
                <span class="repmax-weight">{Math.round(row.weight * 100) / 100}</span>
              </div>
            {/each}
          </div>
          <p class="note">
            {kg(overview.repMax.bestE1rm)} best estimated 1RM · heaviest observed {overview.repMax.maxReps} reps
            {#if ladderCapped}· 1RM–{LADDER_CAP}RM shown{/if}
          </p>
        {/if}

        {#if bestRows.length}
          <p class="section-title">Weight personal bests</p>
          <ul class="pr-list">
            {#each bestRows as pr (pr.reps)}
              <li class:faded={pr.superseded} title={`${pr.date}${pr.superseded ? ' — a higher rep count has already lifted this much' : ''}`}>
                <span class="pr-reps">{pr.reps}RM</span>
                <span class="pr-body">
                  {kg(pr.weight)}
                  {#if pr.heldReps !== pr.reps}
                    <span class="pr-held">× {pr.heldReps}</span>
                  {/if}
                </span>
                <span class="pr-date">{dayLabel(pr.date)}</span>
              </li>
            {/each}
          </ul>
          <p class="note">
            Faded where a higher rep count has already lifted as much
            {#if bestCapped}· {LADDER_CAP} rep counts shown, {overview.prs.length - LADDER_CAP} above that{/if}
          </p>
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
        <WorkoutDay bind:date={dayDate} onOpenExercise={openExercise} onExerciseCreated={refreshLibrary} />
      {/if}
    {:else if view === 'history'}
      <section class="card month">
        <div class="month-head">
          <button class="arrow" on:click={() => shiftMonth(-1)} disabled={!canPrev} aria-label="Previous month">‹</button>
          <h2 class="month-title">{monthTitle}</h2>
          <button class="arrow" on:click={() => shiftMonth(1)} disabled={!canNext} aria-label="Next month">›</button>
        </div>
        <div class="week-days">
          {#each WEEKDAYS as label}
            <span>{label}</span>
          {/each}
        </div>
        <div class="cells">
          {#each cells as cell (cell.key)}
            {#if cell.entry}
              <button
                class="cell trained l{level(cell.entry.volume, calendar.maxVolume)}"
                data-date={cell.entry.date}
                title={cellTitle(cell.entry)}
                on:click={() => openDay(cell.entry.date)}
              >{cell.n}</button>
            {:else}
              <span class="cell" class:pad={!cell.inMonth}>{cell.n}</span>
            {/if}
          {/each}
        </div>
      </section>
      {#if !calendar.days.length}
        <p class="note">Nothing logged in this month.</p>
      {:else}
        <div class="card-grid cols">
        {#each calendar.days as day (day.date)}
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
      {/if}

      <div class="analysis-grid">
        <section class="card analysis">
          <p class="section-title">Analysis</p>
          <div class="controls">
            <div class="seg">
              {#each ANALYSIS_METRICS as m}
                <button class="seg-btn" class:active={aMetric === m.key} on:click={() => setAnalysis({ metric: m.key })}>{m.label}</button>
              {/each}
            </div>
            <div class="seg">
              {#each RANGES as r}
                <button class="seg-btn small" class:active={aRange === r} on:click={() => setAnalysis({ range: r })}>{r}</button>
              {/each}
            </div>
          </div>
          <WorkoutGraph
            points={weekPoints}
            color={activeAnalysis.color}
            valueSuffix={activeAnalysis.suffix}
            seriesLabel={activeAnalysis.label}
            bars={true}
            hint="week"
            height={176}
          />
        </section>

        <section class="card breakdown">
          <div class="bd-head">
            <p class="section-title">Breakdown</p>
            <div class="seg">
              {#each BREAKDOWN_BY as b}
                <button class="seg-btn small" class:active={aBy === b.key} on:click={() => setAnalysis({ by: b.key })}>{b.label}</button>
              {/each}
            </div>
          </div>
          <!-- an exercise slice opens the same drill-down the library rows open; a muscle
               slice is the donut already, so there is nothing below it to go to -->
          <WorkoutBreakdown
            slices={analysisSlices}
            valueSuffix={activeAnalysis.suffix}
            seriesLabel={activeAnalysis.label}
            openRow={aBy === 'exercise' ? (key) => openExercise(Number(key)) : null}
          />
        </section>
      </div>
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

      <p class="section-title">Rep max grid</p>
      <div class="grid-tools">
        {#if categories.length}
          <div class="chips">
            <button class="chip ghost" class:active={!gridCategory} on:click={() => filterGridCategory(null)}>All</button>
            {#each categories as cat (cat.id)}
              <button
                class="chip"
                class:active={gridCategory === cat.id}
                style="background: {cat.color}{gridCategory === cat.id ? '4d' : '26'}; color: {cat.color}"
                on:click={() => filterGridCategory(cat.id)}>{cat.name}</button>
            {/each}
          </div>
        {/if}
        <div class="seg grid-estimate">
          <button class="seg-btn small" class:active={!gridEstimated} on:click={() => setGridEstimated(false)}>Logged</button>
          <button class="seg-btn small" class:active={gridEstimated} on:click={() => setGridEstimated(true)}>Estimated</button>
        </div>
      </div>
      <WorkoutRepMaxGrid
        rows={repmax}
        estimated={gridEstimated}
        cap={GRID_LADDER_CAP}
        on:open={(e) => openExercise(e.detail)}
      />
    {:else}
      <div class="lib-bar">
        <p class="note lib-counts">{countsLine}</p>
        <div class="lib-actions">
          <button class="ghost-btn" on:click={() => (createOpen = true)}>＋ Exercise</button>
          <button class="ghost-btn" on:click={() => (categoriesOpen = true)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 5h7l9 9-7 7-9-9V5Z"></path>
              <path d="M6.5 8.5h.01"></path>
            </svg>
            Categories
          </button>
        </div>
      </div>
      <div class="seg lib-scope">
        <button class="seg-btn small" class:active={libraryScope === 'trained'} on:click={() => setScope('trained')}>Trained</button>
        <button class="seg-btn small" class:active={libraryScope === 'all'} on:click={() => setScope('all')}>All</button>
        <button class="seg-btn small" class:active={libraryScope === 'archived'} on:click={() => setScope('archived')}>Archived</button>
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
          <button class="row" class:archived={ex.archived_at} on:click={() => openExercise(ex.id)}>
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
        <p class="note">{libraryScope === 'archived' ? 'Nothing archived.' : libraryScope === 'all' ? 'Nothing defined yet.' : 'Nothing logged yet.'}</p>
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

{#if createOpen}
  <!-- The same refresh the editor already does: the new row belongs in the list, the
       counts line under it, and every category chip that might now have one more. -->
  <ExerciseCreate
    {categories}
    on:close={() => (createOpen = false)}
    on:created={afterWorkoutEdit}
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
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 2px;
  }

  .lib-counts {
    /* .note's padding belongs to a line of its own, not to a bar shared with a button. */
    padding: 0;
  }

  /* The two ghost buttons group on the right so the counts line keeps the whole left:
     three siblings in a space-between bar would spread them apart and move the line.
     flex:none lets the counts line take the wrap at 320px instead of the buttons. */
  .lib-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-right: -10px;
    flex: none;
  }

  .lib-scope {
    margin-bottom: 8px;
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

  /* Chips and the logged/estimated switch share one toolbar: the switch changes the
     numbers, so splitting them onto two rows puts the cause a scroll away from the
     effect. Chips take the room left over and wrap on a phone. */
  .grid-tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 2px;
  }

  .grid-tools .chips {
    flex: 1;
    min-width: 0;
    margin-bottom: 0;
  }

  /* The switch keeps its labels readable while the chips shrink and wrap around them. */
  .grid-estimate {
    flex: none;
  }

  .grid-estimate .seg-btn {
    padding: 0 12px;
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

  /* the exercise card's bests list: rep count, then the weight, then when */
  .pr-list li > .pr-reps {
    min-width: 36px;
    color: #6c7086;
    font-size: 11px;
    font-weight: 600;
  }

  .pr-list li > .pr-date {
    margin-left: auto;
  }

  /* a rep count a higher-rep set already covers is a projection of a lift, not a lift.
     Softer than the grid's 0.45: these are rows of text, and at 0.45 the date stops
     being readable under indoor light. */
  .pr-list li.faded {
    opacity: 0.6;
  }

  .pr-held {
    color: #6c7086;
    font-size: 11px;
    font-weight: 400;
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

  /* The graph and the donut answer the same question, so they stack on a phone and go
     side by side where there is room to read both at once. */
  .analysis-grid {
    margin-top: 4px;
  }

  .analysis > .section-title:first-child {
    margin: 0 4px 4px;
  }

  .bd-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }

  .bd-head .section-title {
    margin: 0 4px;
  }

  /* Chips here shrink to their labels instead of stretching across a full-width row, so
     without their own padding they sit on top of each other. */
  .bd-head .seg-btn {
    padding: 0 12px;
  }

  .month-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 10px;
  }

  /* The day view's arrows, from the same palette: the two cards are navigating the same
     calendar and should not look like two different controls. */
  .arrow {
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    color: #cdd6f4;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .arrow:hover:not(:disabled) {
    color: #b4befe;
    border-color: #45475a;
  }

  /* Muted rather than hidden, so the end of your history is visible where you hit it. */
  .arrow:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .month-title {
    flex: 1;
    min-width: 0;
    text-align: center;
    color: #e6e9f5;
    font-size: 15px;
    font-weight: 600;
  }

  .week-days,
  .cells {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 4px;
  }

  .week-days {
    margin-bottom: 4px;
  }

  .week-days span {
    text-align: center;
    color: #6c7086;
    font-size: 11px;
    font-weight: 600;
  }

  .cell {
    min-height: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 8px;
    /* A day with nothing logged is still a square of the grid, so it gets the panel fill
       every other in-app tile uses; without it the grid reads as a list of green blobs. */
    background: #2a2e3f;
    color: #6c7086;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }

  /* Days belonging to a neighbouring month have no number and no square at all. */
  .cell.pad {
    background: transparent;
  }

  .cell.trained {
    color: #cdd6f4;
    font-weight: 600;
    cursor: pointer;
    transition: filter 150ms;
  }

  .cell.trained:hover {
    filter: brightness(1.25);
  }

  /* A pale fill over a pale number makes the focus ring hard to see, so the ring is drawn
     in the app's own accent instead of the browser default. */
  .cell.trained:focus-visible {
    outline: 2px solid #b4befe;
    outline-offset: 2px;
  }

  /* Text goes dark over the top steps: the fills are light enough there that #cdd6f4
     numbers stop reading. */
  .cell.l1 { background: #a6e3a12e; }
  .cell.l2 { background: #a6e3a147; }
  .cell.l3 { background: #a6e3a161; }
  .cell.l4 { background: #a6e3a17a; color: #1e1e2e; }
  .cell.l5 { background: #a6e3a1a8; color: #1e1e2e; }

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

  /* Still a row you can open — it just stops shouting: the sheet's own darker fill and
     the greys the rest of the app mutes things with. No second row style. */
  .row.archived {
    background: #232636;
    border-color: #363a4f;
  }

  .row.archived .row-name,
  .row.archived .row-num,
  .row.archived .row-sub {
    color: #6c7086;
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

    .month-head {
      margin-bottom: 12px;
    }

    .arrow {
      width: 38px;
      height: 38px;
      border-radius: 12px;
    }

    /* Cells keep the same 7 columns but get room to be read as tiles rather than as a
       dense table of numbers. */
    .week-days,
    .cells {
      gap: 6px;
    }

    .cell {
      min-height: 46px;
      font-size: 14px;
    }

    .analysis-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
    }

    /* In a grid the card's own bottom margin would stack on the gap and pull the pair off
       the month card's flush edge. */
    .analysis-grid > .card {
      margin-bottom: 0;
    }

    /* Only the first seg stretches in the drill-down's control row; here both do, or the
       range chips get pushed to text width and overlap each other. */
    .analysis .controls .seg {
      flex: 1;
      min-width: 0;
    }
  }
</style>
