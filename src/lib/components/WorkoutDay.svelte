<script>
  import { onMount, onDestroy } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { createRestTimer } from '$lib/rest-timer.js';

  export let date;
  export let onOpenExercise = null;

  let loading = true;
  let error = '';
  let day = { groups: [], exercises: [] };
  let settings = { restSeconds: 180, restAutoStart: true, restVibrate: true, restSound: true, weightIncrement: 1, markComplete: true };
  let draft = {};
  let editing = null;
  let editDraft = { weight: '', reps: '' };
  let busy = false;
  let flash = null;
  let picker = { open: false, q: '', results: [], groupId: null, loading: false };
  let plans = { open: false, items: [] };
  let renaming = null;
  let renameDraft = '';
  let planSaving = false;
  let planName = '';
  let timer = null;
  let timerUi = null;
  let searchTimer = null;

  async function getJson(url) {
    const res = await fetch(`${base}/api/workout/${url}`);
    if (!res.ok) throw new Error(`${url} → ${res.status}`);
    return res.json();
  }

  async function send(method, url, body) {
    const res = await fetch(`${base}/api/workout/${url}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${method} ${url} → ${res.status}`);
    return data;
  }

  // Generation guard: switching days fast (or a reload racing a mutation's own reload)
  // would otherwise let an older GET land last and repaint rows that are already deleted.
  let loadSeq = 0;

  async function loadDay() {
    const seq = ++loadSeq;
    try {
      error = '';
      const fresh = await getJson(`day?date=${date}`);
      if (seq !== loadSeq) return;
      day = fresh;
      seedDrafts();
    } catch (e) {
      if (seq !== loadSeq) return;
      error = 'Could not load this day.';
      console.error(e);
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  // Prefill comes from the previous session of the same exercise (FitNotes does the
  // same, and it is the difference between logging in seconds or in minutes). Only
  // fills rows the user has not touched yet, so typing is never clobbered.
  function seedDrafts() {
    const next = { ...draft };
    for (const ex of day.exercises) {
      if (next[ex.id]) continue;
      const last = ex.last?.sets?.slice(-1)[0];
      next[ex.id] = { weight: last ? last.weight : 0, reps: last ? last.reps : 0 };
    }
    draft = next;
  }

  async function addSet(ex) {
    const values = draft[ex.id] || { weight: 0, reps: 0 };
    const weight = Number(values.weight);
    const reps = Number(values.reps);
    if (!Number.isFinite(weight) || !Number.isFinite(reps) || reps <= 0) {
      say('Enter a weight and reps above 0.', 'warn');
      return;
    }
    busy = true;
    try {
      const res = await send('POST', 'sets', {
        exerciseId: ex.exercise_id,
        date,
        weight,
        reps,
        isComplete: settings.markComplete,
      });
      const sets = (ex.sets || []).concat({ id: res.id, weight, reps, isComplete: !!settings.markComplete, orderIndex: (ex.sets?.length || 0), isRecord: !!res.isRepMax });
      ex.sets = sets;
      // The next row should offer what you just lifted, not what the previous session
      // ended on — that is the whole point of the prefill while you are mid-workout.
      draft = { ...draft, [ex.id]: { weight, reps } };
      day.exercises = [...day.exercises];
      day = { ...day };
      if (res.prLabel) say(res.prLabel);
      startRest(ex);
    } catch (e) {
      say(`Could not log that set: ${e.message}`, 'warn');
    } finally {
      busy = false;
    }
  }

  function startEdit(set) {
    editing = set.id;
    editDraft = { weight: String(set.weight), reps: String(set.reps) };
  }

  async function commitEdit(set) {
    const weight = Number(editDraft.weight);
    const reps = Number(editDraft.reps);
    if (!Number.isFinite(weight) || !Number.isFinite(reps)) {
      editing = null;
      return;
    }
    try {
      await send('PATCH', `sets/${set.id}`, { weight, reps });
      editing = null;
      await loadDay();
    } catch (e) {
      say(`Could not change that set: ${e.message}`, 'warn');
    }
  }

  async function toggleComplete(set) {
    try {
      await send('PATCH', `sets/${set.id}`, { isComplete: !set.isComplete });
      set.isComplete = !set.isComplete;
      day = { ...day };
    } catch (e) {
      say('Could not tick that set.', 'warn');
    }
  }

  async function deleteSet(set) {
    try {
      await send('DELETE', `sets/${set.id}`);
      editing = null;
      await loadDay();
    } catch (e) {
      say('Could not delete that set.', 'warn');
    }
  }

  async function moveSet(set, direction) {
    await send('PATCH', `sets/${set.id}`, { action: 'move', direction }).catch(() => say('Could not reorder that set.', 'warn'));
    await loadDay();
  }

  async function moveExercise(ex, direction) {
    await send('PATCH', `day/exercises/${ex.id}`, { direction }).catch(() => say('Could not reorder that exercise.', 'warn'));
    await loadDay();
  }

  async function removeExercise(ex) {
    const count = ex.sets?.length || 0;
    if (count && !confirm(`${ex.name}: remove it and its ${count} logged ${count === 1 ? 'set' : 'sets'} from this day?`)) return;
    try {
      await send('DELETE', `day/exercises/${ex.id}`);
      // Drop the draft row only once the reload has dropped the exercise: the prefill
      // inputs bind `draft[ex.id].weight` directly, so a render between the two would
      // read .weight off undefined and take the whole day view down with it.
      await loadDay();
      if (draft[ex.id]) {
        delete draft[ex.id];
        draft = { ...draft };
      }
    } catch (e) {
      say('Could not remove that exercise.', 'warn');
    }
  }

  async function addSuperset() {
    try {
      await send('POST', 'day/groups', { date, name: `Superset ${(day.groups.length || 0) + 1}` });
      await loadDay();
    } catch (e) {
      say('Could not add a superset.', 'warn');
    }
  }

  function startRename(group) {
    renaming = group.id;
    renameDraft = group.name || '';
  }

  async function commitRename(group) {
    renaming = null;
    const name = renameDraft.trim();
    if (!name || name === group.name) return;
    await send('PATCH', `day/groups/${group.id}`, { name }).catch(() => say('Could not rename that block.', 'warn'));
    await loadDay();
  }

  async function moveGroup(group, direction) {
    await send('PATCH', `day/groups/${group.id}`, { direction }).catch(() => say('Could not reorder that block.', 'warn'));
    await loadDay();
  }

  async function removeGroup(group) {
    if (!confirm(`Delete the block "${group.name || 'Exercises'}"? Its exercises stay on the day.`)) return;
    try {
      await send('DELETE', `day/groups/${group.id}`);
      await loadDay();
    } catch (e) {
      say('Could not delete that block.', 'warn');
    }
  }

  // --- exercise picker ------------------------------------------------------

  function openPicker(groupId) {
    picker = { open: true, q: '', results: [], groupId, loading: true, error: '' };
    search('');
  }

  async function search(q) {
    picker.q = q;
    clearTimeout(searchTimer);
    picker.loading = true;
    picker.error = '';
    searchTimer = setTimeout(async () => {
      try {
        const all = await getJson(`exercises?includeAll=1&orderBy=recent${q ? `&q=${encodeURIComponent(q)}` : ''}`);
        const inDay = new Set(day.exercises.map((e) => e.exercise_id));
        picker.results = all.filter((e) => !inDay.has(e.id)).slice(0, 60);
      } catch (e) {
        // Distinct from "no matches": an unreachable server used to render as
        // "every match is already on this day", which reads as a data bug.
        picker.results = [];
        picker.error = 'Could not load your exercises.';
      } finally {
        picker.loading = false;
      }
    }, 200);
  }

  async function pickExercise(ex) {
    try {
      await send('POST', 'day/exercises', { date, exerciseId: ex.id, groupId: picker.groupId });
      picker.open = false;
      await loadDay();
    } catch (e) {
      say('Could not add that exercise.', 'warn');
    }
  }

  // --- plans ---------------------------------------------------------------

  async function openPlans() {
    plans.open = true;
    try {
      plans.items = (await getJson('templates')).templates;
    } catch (e) {
      plans.items = [];
    }
  }

  async function applyPlan(template) {
    try {
      const res = await send('POST', `templates/${template.id}/apply`, { date });
      plans.open = false;
      say(res.added ? `${template.name}: added ${res.added} exercise${res.added === 1 ? '' : 's'}` : `${template.name} was already on this day`);
      await loadDay();
    } catch (e) {
      say('Could not apply that plan.', 'warn');
    }
  }

  async function saveAsPlan() {
    if (!day.exercises.length) {
      say('Nothing logged on this day to save.', 'warn');
      return;
    }
    try {
      const res = await send('POST', 'templates', { date, name: planName || undefined });
      planSaving = false;
      planName = '';
      say(`Saved as "${res.name}"`);
    } catch (e) {
      say('Could not save that day as a plan.', 'warn');
    }
  }

  // --- rest timer ----------------------------------------------------------

  function restSecondsFor(ex) {
    return ex?.default_rest_seconds || settings.restSeconds || 0;
  }

  function startRest(ex) {
    const seconds = restSecondsFor(ex);
    if (!timer || !seconds) return;
    timer.start(seconds);
  }

  function stopRest() {
    timer?.stop();
  }

  function beep() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
      osc.onended = () => ctx.close();
    } catch {
      /* autoplay policy can refuse until a gesture; the vibration still fires */
    }
  }

  function mmss(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  }

  function say(text, tone = 'good') {
    flash = { text, tone };
    setTimeout(() => {
      if (flash?.text === text) flash = null;
    }, 3200);
  }

  function shift(days) {
    date = dayjs(date).add(days, 'day').format('YYYY-MM-DD');
  }

  function goToday() {
    date = dayjs().format('YYYY-MM-DD');
  }

  function label(raw) {
    return dayjs(raw).format('ddd D MMM YYYY');
  }

  $: isToday = date === dayjs().format('YYYY-MM-DD');
  $: if (date && !loading) loadDay();

  onMount(async () => {
    try {
      settings = await getJson('settings');
    } catch {
      /* defaults are sane; a missing settings row must not block the day */
    }
    await loadDay();
    timer = createRestTimer({
      duration: settings.restSeconds,
      onChange: (state) => (timerUi = state),
      notify: ({ sound, vibrate }) => {
        if (vibrate && navigator.vibrate) navigator.vibrate([140, 60, 140]);
        if (sound) beep();
      },
    });
  });

  onDestroy(() => {
    timer?.stop();
    clearTimeout(searchTimer);
  });
</script>

{#if loading}
  <div class="loading">Loading day…</div>
{:else}
  {#if error}
    <div class="error-bar">{error}</div>
  {/if}

  <div class="day-head">
    <button class="arrow" on:click={() => shift(-1)} aria-label="Previous day">‹</button>
    <button class="date" on:click={goToday} title="Jump to today">
      {label(date)}
      {#if !isToday}<span class="back-to-today">today</span>{/if}
    </button>
    <button class="arrow" on:click={() => shift(1)} aria-label="Next day">›</button>
  </div>

  <div class="actions">
    <button class="act" on:click={openPlans}>Plan</button>
    {#if planSaving}
      <input class="plan-name" placeholder="Plan name" bind:value={planName} />
      <button class="act ok" on:click={saveAsPlan}>Save</button>
      <button class="act" on:click={() => (planSaving = false)}>Cancel</button>
    {:else}
      <button class="act" on:click={() => (planSaving = true)}>Save as plan</button>
    {/if}
    <button class="act" on:click={addSuperset}>＋ Superset</button>
    <button class="act primary" on:click={() => openPicker(null)}>＋ Exercise</button>
  </div>

  {#if flash}
    <div class="flash" class:warn={flash.tone === 'warn'}>{flash.text}</div>
  {/if}

  {#if !day.groups.length}
    <p class="note">Nothing on this day yet. Add an exercise, or stamp one of your plans onto it.</p>
  {/if}

  {#each day.groups as group (group.id ?? 'ungrouped')}
    <section class="block">
      <header class="block-head">
        {#if renaming === group.id}
          <input
            class="rename"
            bind:value={renameDraft}
            on:keydown={(e) => e.key === 'Enter' && commitRename(group)}
            on:blur={() => commitRename(group)}
          />
        {:else}
          <button class="block-name" on:click={() => startRename(group)} title="Rename">{group.name || 'Exercises'}</button>
        {/if}
        <span class="block-count">{group.exercises.length}</span>
        <span class="block-tools">
          <button class="tool" on:click={() => moveGroup(group, 'up')} aria-label="Move block up">↑</button>
          <button class="tool" on:click={() => moveGroup(group, 'down')} aria-label="Move block down">↓</button>
          <button class="tool danger" on:click={() => removeGroup(group)} aria-label="Delete block">✕</button>
        </span>
      </header>

      {#each group.exercises as ex (ex.id)}
        <article class="ex">
          <div class="ex-head">
            <span class="dot" style="background: {ex.category_color || '#6c7086'}"></span>
            <button class="ex-name" on:click={() => onOpenExercise?.(ex.exercise_id)}>{ex.name}</button>
            <span class="ex-tools">
              <button class="tool" on:click={() => moveExercise(ex, 'up')} aria-label="Move exercise up">↑</button>
              <button class="tool" on:click={() => moveExercise(ex, 'down')} aria-label="Move exercise down">↓</button>
              <button class="tool danger" on:click={() => removeExercise(ex)} aria-label="Remove exercise">✕</button>
            </span>
          </div>

          {#if ex.last}
            <p class="cue">
              last {dayjs(ex.last.date).format('D MMM')}:
              {ex.last.sets.map((s) => `${s.weight}×${s.reps}`).join(' ')}
            </p>
          {:else}
            <p class="cue">first time logging {ex.name}</p>
          {/if}

          {#if ex.sets.length}
            <div class="sets">
              {#each ex.sets as set (set.id)}
                {#if editing === set.id}
                  <div class="edit">
                    <input class="num" inputmode="decimal" bind:value={editDraft.weight} aria-label="Weight" />
                    <span class="unit">kg</span>
                    <input class="num" inputmode="numeric" bind:value={editDraft.reps} aria-label="Reps" />
                    <button class="mini ok" on:click={() => commitEdit(set)}>ok</button>
                    <button class="mini" on:click={() => (editing = null)}>✕</button>
                  </div>
                {:else}
                  <button
                    class="chip"
                    class:record={set.isRecord}
                    class:open={!set.isComplete}
                    on:click={() => startEdit(set)}
                    on:contextmenu|preventDefault={() => toggleComplete(set)}
                    title="Tap to edit · long-press/right-click to tick"
                  >
                    <span class="chip-w">{set.weight}</span><span class="chip-x">×</span><span class="chip-r">{set.reps}</span>
                    {#if set.isRecord}<span class="star">★</span>{/if}
                  </button>
                {/if}
              {/each}
            </div>
          {/if}

          <div class="entry">
            <input
              class="num"
              inputmode="decimal"
              bind:value={draft[ex.id].weight}
              on:keydown={(e) => e.key === 'Enter' && addSet(ex)}
              aria-label="Weight"
            />
            <span class="unit">kg</span>
            <input
              class="num"
              inputmode="numeric"
              bind:value={draft[ex.id].reps}
              on:keydown={(e) => e.key === 'Enter' && addSet(ex)}
              aria-label="Reps"
            />
            <span class="unit">reps</span>
            <button class="log" on:click={() => addSet(ex)} disabled={busy}>Log</button>
            <button class="rest-set" on:click={() => startRest(ex)} title="Rest {restSecondsFor(ex)}s">⏱ {Math.round(restSecondsFor(ex) / 60 * 10) / 10}m</button>
          </div>
        </article>
      {/each}

      <button class="add-here" on:click={() => openPicker(group.id)}>＋ Add exercise here</button>
    </section>
  {/each}

  {#if picker.open}
    <div class="scrim" on:click={() => (picker.open = false)} role="presentation">
      <div class="sheet" on:click|stopPropagation>
        <input class="search" placeholder="Search exercises" bind:value={picker.q} on:input={(e) => search(e.target.value)} autofocus />
        {#if picker.loading}
          <p class="note">Searching…</p>
        {:else if picker.error}
          <p class="note">{picker.error} <button class="mini" on:click={() => search(picker.q)}>Retry</button></p>
        {:else if !picker.results.length}
          <p class="note">Nothing to add — every match is already on this day.</p>
        {:else}
          <div class="list">
            {#each picker.results as ex (ex.id)}
              <button class="row" on:click={() => pickExercise(ex)}>
                <span class="dot" style="background: {ex.category_color || '#6c7086'}"></span>
                <span class="row-name">{ex.name}</span>
                {#if ex.last_weight != null}<span class="row-num">{ex.last_weight} × {ex.last_reps}</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  {#if plans.open}
    <div class="scrim" on:click={() => (plans.open = false)} role="presentation">
      <div class="sheet" on:click|stopPropagation>
        <p class="sheet-title">Plans</p>
        {#if !plans.items.length}
          <p class="note">No plans yet — log a day, then "Save as plan".</p>
        {:else}
          <div class="list">
            {#each plans.items as t (t.id)}
              {@const n = t.groups.reduce((a, g) => a + g.exercises.length, 0)}
              <button class="row" on:click={() => applyPlan(t)}>
                <span class="row-name">{t.name}</span>
                <span class="row-num">{n} exercise{n === 1 ? '' : 's'}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  {#if timerUi && timerUi.status !== 'idle'}
    <div class="rest">
      <div class="rest-bar"><div class="rest-fill" style="width: {timer.progress() * 100}%"></div></div>
      <div class="rest-row">
        <span class="rest-time">{mmss(timerUi.remaining)}<span class="rest-label">rest</span></span>
        <span class="rest-tools">
          <button class="mini" on:click={() => timer.add(-30)}>−30s</button>
          <button class="mini" on:click={() => timer.add(30)}>+30s</button>
          <button class="mini" on:click={stopRest}>✕</button>
        </span>
      </div>
    </div>
  {/if}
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

  .day-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 10px;
  }

  .arrow {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    color: #cdd6f4;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
  }

  .date {
    flex: 1;
    background: none;
    border: 0;
    color: #e6e9f5;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }

  .back-to-today {
    font-size: 11px;
    font-weight: 600;
    color: #b4befe;
    border: 1px solid #45475a;
    border-radius: 999px;
    padding: 2px 8px;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }

  .act {
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 999px;
    color: #cdd6f4;
    font-size: 12px;
    padding: 7px 12px;
    cursor: pointer;
  }

  .act.primary {
    background: #b4befe;
    border-color: #b4befe;
    color: #1e1e2e;
    font-weight: 600;
  }

  .act.ok {
    background: #a6e3a1;
    border-color: #a6e3a1;
    color: #1e1e2e;
    font-weight: 600;
  }

  .plan-name {
    background: #232636;
    border: 1px solid #45475a;
    border-radius: 999px;
    color: #e6e9f5;
    font-size: 12px;
    padding: 7px 10px;
    width: 140px;
  }

  .flash {
    background: #2a2e3f;
    border-left: 3px solid #a6e3a1;
    color: #cdd6f4;
    border-radius: 8px;
    padding: 9px 12px;
    font-size: 13px;
    margin-bottom: 12px;
  }

  .flash.warn {
    border-left-color: #f9e2af;
  }

  .block {
    background: #232636;
    border: 1px solid #363a4f;
    border-radius: 12px;
    padding: 10px;
    margin-bottom: 12px;
  }

  .block-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }

  .block-name {
    background: none;
    border: 0;
    color: #e6e9f5;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    cursor: pointer;
    padding: 2px 0;
    flex: 1;
    text-align: left;
  }

  .rename {
    flex: 1;
    background: #1e1e2e;
    border: 1px solid #b4befe;
    border-radius: 8px;
    color: #e6e9f5;
    font-size: 13px;
    padding: 5px 8px;
  }

  .block-count {
    font-size: 11px;
    color: #6c7086;
  }

  .block-tools, .ex-tools {
    display: flex;
    gap: 2px;
  }

  .tool {
    background: none;
    border: 0;
    color: #6c7086;
    font-size: 13px;
    padding: 4px 6px;
    cursor: pointer;
    border-radius: 6px;
  }

  .tool:hover {
    background: #2a2e3f;
    color: #cdd6f4;
  }

  .tool.danger:hover {
    color: #f38ba8;
  }

  .ex {
    border-top: 1px solid #2a2e3f;
    padding: 10px 0;
  }

  .block > .ex:first-of-type {
    border-top: 0;
  }

  .ex-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex: none;
  }

  .ex-name {
    flex: 1;
    background: none;
    border: 0;
    color: #e6e9f5;
    font-size: 15px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    padding: 0;
    overflow-wrap: anywhere;
  }

  .cue {
    color: #6c7086;
    font-size: 12px;
    margin: 4px 0 8px 16px;
  }

  .sets {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
    margin-left: 16px;
  }

  .chip {
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 8px;
    color: #cdd6f4;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
    padding: 6px 9px;
    cursor: pointer;
    display: inline-flex;
    align-items: baseline;
    gap: 1px;
  }

  .chip.open {
    opacity: 0.55;
  }

  .chip.record {
    border-color: #f9e2af;
    background: #322f3d;
  }

  .chip-w {
    font-weight: 600;
  }

  .chip-x {
    color: #6c7086;
  }

  .star {
    color: #f9e2af;
    margin-left: 4px;
  }

  .edit {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: #1e1e2e;
    border: 1px solid #45475a;
    border-radius: 8px;
    padding: 3px 6px;
  }

  .num {
    width: 54px;
    background: #1e1e2e;
    border: 1px solid #45475a;
    border-radius: 8px;
    color: #e6e9f5;
    font-size: 15px;
    font-variant-numeric: tabular-nums;
    padding: 7px 8px;
    text-align: right;
  }

  .num:focus {
    outline: none;
    border-color: #b4befe;
  }

  .unit {
    color: #6c7086;
    font-size: 12px;
  }

  .entry {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-left: 16px;
    flex-wrap: wrap;
  }

  .log {
    background: #b4befe;
    border: 0;
    border-radius: 8px;
    color: #1e1e2e;
    font-size: 13px;
    font-weight: 600;
    padding: 8px 12px;
    cursor: pointer;
  }

  .log:disabled {
    opacity: 0.6;
  }

  .rest-set {
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 8px;
    color: #94e2d5;
    font-size: 12px;
    padding: 7px 9px;
    cursor: pointer;
  }

  .mini {
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 6px;
    color: #cdd6f4;
    font-size: 12px;
    padding: 4px 8px;
    cursor: pointer;
  }

  .mini.ok {
    background: #a6e3a1;
    border-color: #a6e3a1;
    color: #1e1e2e;
  }

  .add-here {
    background: none;
    border: 1px dashed #45475a;
    border-radius: 10px;
    color: #6c7086;
    font-size: 12px;
    width: 100%;
    padding: 9px;
    cursor: pointer;
  }

  .add-here:hover {
    color: #cdd6f4;
    border-color: #585b70;
  }

  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    z-index: 40;
  }

  .sheet {
    background: #232636;
    border: 1px solid #363a4f;
    border-radius: 14px 14px 0 0;
    width: 100%;
    max-height: 78vh;
    overflow-y: auto;
    padding: 14px;
  }

  .sheet-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin: 0 0 10px;
  }

  .search {
    width: 100%;
    background: #1e1e2e;
    border: 1px solid #45475a;
    border-radius: 10px;
    color: #e6e9f5;
    font-size: 15px;
    padding: 10px 12px;
    margin-bottom: 10px;
  }

  .list {
    display: flex;
    flex-direction: column;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    background: none;
    border: 0;
    border-top: 1px solid #2a2e3f;
    color: #cdd6f4;
    font-size: 14px;
    padding: 11px 4px;
    cursor: pointer;
    text-align: left;
    width: 100%;
  }

  .row:first-child {
    border-top: 0;
  }

  .row-name {
    flex: 1;
    overflow-wrap: anywhere;
  }

  .row-num {
    color: #6c7086;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .rest {
    position: sticky;
    bottom: 0;
    background: #1e1e2e;
    border: 1px solid #363a4f;
    border-radius: 12px;
    padding: 8px 10px;
    margin-top: 10px;
  }

  .rest-bar {
    height: 4px;
    background: #2a2e3f;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 6px;
  }

  .rest-fill {
    height: 100%;
    background: #94e2d5;
    border-radius: 999px;
  }

  .rest-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .rest-time {
    color: #e6e9f5;
    font-size: 18px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .rest-label {
    color: #6c7086;
    font-size: 11px;
    margin-left: 6px;
    font-weight: 400;
  }

  .rest-tools {
    display: flex;
    gap: 4px;
  }

  @media (min-width: 900px) {
    .sheet {
      max-width: 480px;
      margin: 0 auto;
      border-radius: 14px;
      max-height: 70vh;
    }

    .scrim {
      align-items: center;
      justify-content: center;
    }
  }
</style>
