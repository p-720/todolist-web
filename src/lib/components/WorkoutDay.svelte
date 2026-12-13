<script>
  import { onMount, onDestroy } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { restActive, restProgress, configureRest, startRest, stopRest } from '$lib/stores/rest.js';
  import { configureRestNotify } from '$lib/rest-notify.js';
  import { notifyWorkoutsChanged, isRemoteWorkoutSync } from '$lib/stores/sync.js';
  import { bestRepsForWeight, totalVolume } from '$lib/workout-math.js';
  import { grouped } from '$lib/format.js';
  import RestTimerCard from '$lib/components/RestTimerCard.svelte';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import PlanEditor from '$lib/components/PlanEditor.svelte';
  import WorkoutSettings from '$lib/components/WorkoutSettings.svelte';

  export let date;
  export let onOpenExercise = null;
  // Lets the library re-read a row it has never fetched. The day reloads itself, the
  // library does not, and this tab's own write never reaches it over the socket.
  export let onExerciseCreated = null;

  let loading = true;
  let error = '';
  let day = { groups: [], exercises: [] };
  let settings = { restSeconds: 180, restAutoStart: true, restVibrate: true, restSound: true, restNotify: false, weightIncrement: 1, markComplete: true };
  let draft = {};
  // set.id -> { weight, reps } as strings, because a number input fights you while
  // you type "22.". Committed on change; the server's answer overwrites it then.
  let rowDraft = {};
  let busy = false;
  let flash = null;
  let picker = { open: false, q: '', results: [], groupId: null, loading: false, error: '', formError: '', creating: false };
  let plans = { open: false, items: [] };
  // The plan the editor sheet has open, or null. Held as the sheet's own row so the
  // editor seeds from data the list already has.
  let editingPlan = null;
  let renaming = null;
  let renameDraft = '';
  let planSaving = false;
  let planName = '';
  let settingsOpen = false;
  let searchTimer = null;
  // What to do once the user confirms. The alternative is a promise around the dialog, and
  // that makes every caller async for no reason the reader benefits from.
  let pending = null;

  function ask({ title, body, confirmLabel = 'Delete', run }) {
    pending = { title, body, confirmLabel, run };
  }

  function confirmPending() {
    const job = pending;
    pending = null;
    job?.run();
  }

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
    if (!res.ok) {
      // The message is the server's sentence, which is all most callers need. `detail`
      // carries the rest of the body so a caller can act on a clash, not just quote it.
      const err = new Error(data.error || `${method} ${url} → ${res.status}`);
      err.detail = data;
      throw err;
    }
    return data;
  }

  // Every workout write ends here. The row is already saved by the time this runs, so a
  // dead socket is a "your other devices will not see this yet" seam, not a failure.
  function broadcast() {
    if (!notifyWorkoutsChanged()) say('Saved here, but not live on your other devices.', 'warn');
  }

  // The three reorder calls and the block rename are the same shape: flash on failure,
  // tell the other devices on success, then repaint from the server. Spelled once so a
  // write cannot half-do it.
  async function patch(url, body, fail) {
    try {
      await send('PATCH', url, body);
    } catch {
      say(fail, 'warn');
      return;
    }
    broadcast();
    await loadDay();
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
    const rows = { ...rowDraft };
    for (const ex of day.exercises) {
      if (!next[ex.id]) {
        const last = ex.last?.sets?.slice(-1)[0];
        next[ex.id] = { weight: last ? last.weight : 0, reps: last ? last.reps : 0 };
      }
      // Only missing rows get seeded: an existing entry may be mid-typing, and a
      // reload from a neighbour's action would otherwise eat what you typed.
      for (const s of ex.sets || []) if (!rows[s.id]) rows[s.id] = { weight: String(s.weight), reps: String(s.reps) };
    }
    draft = next;
    rowDraft = rows;
  }

  // --- another device's change ------------------------------------------------
  // The day view is the one screen where a refetch costs the user digits: every logged
  // set is a live input. So a remote change waits for the focused field to be left, and a
  // burst (a phone logging five sets back to back) collapses to one repaint. loadDay's
  // generation guard is what stops a late answer painting over a day you have left.
  let remoteQueued = false;
  let remoteTimer = null;
  const REMOTE_QUIET = 400;

  // Any text field counts, not just the set rows: the picker's search box, the block
  // rename and the plan-name box are all things a rebuild would wipe.
  function typingInView() {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type);
  }

  function flushRemote() {
    clearTimeout(remoteTimer);
    remoteTimer = null;
    if (!remoteQueued) return;
    // Mid-typing: the timer or a focusout just tried too early, so stay queued and let
    // the next blur take it rather than dropping the refresh.
    if (typingInView()) return;
    remoteQueued = false;
    loadDay();
    // Rest length and the switches are per-user rows like the sets are, so they drift
    // the same way; the day's ⏱ chips read them straight off `settings`.
    getJson('settings').then(
      (fresh) => {
        settings = fresh;
        syncRestSettings();
      },
      () => {},
    );
  }

  function onRemoteWorkouts(e) {
    // Our own write is already on screen. Refetching it is exactly how a self-echo
    // rebuilds the rows under someone who is typing in them.
    if (!isRemoteWorkoutSync(e.detail)) return;
    remoteQueued = true;
    clearTimeout(remoteTimer);
    remoteTimer = setTimeout(flushRemote, REMOTE_QUIET);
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
      if (res.prSetIds) {
        const ids = new Set(res.prSetIds);
        for (const s of sets) s.isRecord = ids.has(s.id);
      }
      if (res.bestRepsByWeight) ex.bestRepsByWeight = res.bestRepsByWeight;
      if (typeof res.bestVolume === 'number') ex.bestVolume = res.bestVolume;
      ex.sets = sets;
      rowDraft = { ...rowDraft, [res.id]: { weight: String(weight), reps: String(reps) } };
      // The next row should offer what you just lifted, not what the previous session
      // ended on - that is the whole point of the prefill while you are mid-workout.
      draft = { ...draft, [ex.id]: { weight, reps } };
      day.exercises = [...day.exercises];
      day = { ...day };
      broadcast();
      if (res.prLabel) say(res.prLabel);
      // "I logged it" is not "the set is done" when you log ahead of yourself: the
      // auto-start switch decides whether a log is what arms the break.
      if (settings.restAutoStart) restFor(ex);
    } catch (e) {
      say(`Could not log that set: ${e.message}`, 'warn');
    } finally {
      busy = false;
    }
  }

  // The stepper buttons edit the same strings the inputs are bound to, so they go
  // through the same rounding the server does instead of accumulating float dust.
  function stepBy(value, delta, whole = false) {
    const n = Number(value);
    const base = Number.isFinite(n) ? n : 0;
    const next = Math.max(0, base + delta);
    return String(whole ? Math.round(next) : Math.round(next * 100) / 100);
  }

  function weightStep(ex) {
    const own = Number(ex.weight_increment);
    const step = Number.isFinite(own) && own > 0 ? own : Number(settings.weightIncrement);
    return Number.isFinite(step) && step > 0 ? step : 1;
  }

  // A tap is deliberate, so a logged row commits straight away - which is also what
  // makes the star and hint move in front of you. The entry row has no set yet, so
  // its arrows only change the draft until Log.
  function nudgeSet(ex, set, field, direction) {
    const d = rowDraft[set.id] || { weight: String(set.weight), reps: String(set.reps) };
    const delta = direction * (field === 'weight' ? weightStep(ex) : 1);
    rowDraft = { ...rowDraft, [set.id]: { ...d, [field]: stepBy(d[field], delta, field === 'reps') } };
    saveSet(ex, set);
  }

  function nudgeDraft(ex, field, direction) {
    const d = draft[ex.id] || { weight: 0, reps: 0 };
    const delta = direction * (field === 'weight' ? weightStep(ex) : 1);
    draft = { ...draft, [ex.id]: { ...d, [field]: stepBy(d[field], delta, field === 'reps') } };
  }

  // Every logged set is an editable row now, so a change to either number commits on
  // blur/Enter. Committed optimistically from the PATCH response instead of reloading
  // the day: a reload rebuilt the rows and stole focus the instant you tabbed out of
  // the weight box, which makes fixing a typo miserable. A fast run of arrow taps can
  // overlap, so only the newest answer is allowed to paint the row.
  let saveSeq = {};
  async function saveSet(ex, set) {
    const d = rowDraft[set.id];
    if (!d) return;
    const weight = Number(d.weight);
    const reps = Number(d.reps);
    if (!Number.isFinite(weight) || !Number.isFinite(reps) || weight < 0 || reps <= 0) {
      say('Weight and reps have to be numbers.', 'warn');
      rowDraft = { ...rowDraft, [set.id]: { weight: String(set.weight), reps: String(set.reps) } };
      return;
    }
    if (weight === set.weight && reps === set.reps) return;
    const seq = (saveSeq[set.id] || 0) + 1;
    saveSeq[set.id] = seq;
    try {
      const res = await send('PATCH', `sets/${set.id}`, { weight, reps });
      if (seq !== saveSeq[set.id]) return;
      const wasRecord = set.isRecord;
      set.weight = Math.round(res.set.weight_kg * 100) / 100;
      set.reps = res.set.reps;
      set.isComplete = !!res.set.is_complete;
      if (res.prSetIds) {
        const ids = new Set(res.prSetIds);
        for (const s of ex.sets || []) s.isRecord = ids.has(s.id);
      }
      if (res.bestRepsByWeight) ex.bestRepsByWeight = res.bestRepsByWeight;
      if (typeof res.bestVolume === 'number') ex.bestVolume = res.bestVolume;
      day = { ...day };
      broadcast();
      if (!wasRecord && set.isRecord && res.prLabel) say(res.prLabel);
    } catch {
      if (seq !== saveSeq[set.id]) return;
      say('Could not save that set.', 'warn');
      rowDraft = { ...rowDraft, [set.id]: { weight: String(set.weight), reps: String(set.reps) } };
    }
  }

  async function toggleComplete(ex, set) {
    const next = !set.isComplete;
    try {
      await send('PATCH', `sets/${set.id}`, { isComplete: next });
      set.isComplete = next;
      day = { ...day };
      broadcast();
      // Ticking a set IS finishing it, so the break is the whole reason the tick exists:
      // ticking again (un-ticking a mistake, then the real thing) has to restart the clock.
      if (next && settings.restAutoStart) restFor(ex);
    } catch (e) {
      say('Could not tick that set.', 'warn');
    }
  }

  async function deleteSet(set) {
    try {
      await send('DELETE', `sets/${set.id}`);
      broadcast();
      await loadDay();
    } catch (e) {
      say('Could not delete that set.', 'warn');
    }
  }

  async function moveSet(set, direction) {
    await patch(`sets/${set.id}`, { action: 'move', direction }, 'Could not reorder that set.');
  }

  async function moveExercise(ex, direction) {
    await patch(`day/exercises/${ex.id}`, { direction }, 'Could not reorder that exercise.');
  }

  async function removeExercise(ex) {
    const count = ex.sets?.length || 0;
    if (!count) {
      await dropExercise(ex);
      return;
    }
    ask({
      title: `Remove ${ex.name}`,
      body: `That takes its ${count} logged ${count === 1 ? 'set' : 'sets'} off this day.`,
      confirmLabel: 'Remove',
      run: () => dropExercise(ex),
    });
  }

  async function dropExercise(ex) {
    try {
      await send('DELETE', `day/exercises/${ex.id}`);
      broadcast();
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
      broadcast();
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
    await patch(`day/groups/${group.id}`, { name }, 'Could not rename that block.');
  }

  async function moveGroup(group, direction) {
    await patch(`day/groups/${group.id}`, { direction }, 'Could not reorder that block.');
  }

  async function removeGroup(group) {
    ask({
      title: `Delete ${group.name || 'Exercises'}`,
      body: 'The block goes; its exercises stay on the day.',
      confirmLabel: 'Delete',
      run: async () => {
        try {
          await send('DELETE', `day/groups/${group.id}`);
          broadcast();
          await loadDay();
        } catch (e) {
          say('Could not delete that block.', 'warn');
        }
      },
    });
  }

  // --- exercise picker ------------------------------------------------------

  function openPicker(groupId) {
    picker = { open: true, q: '', results: [], groupId, loading: true, error: '', formError: '', creating: false };
    search('');
  }

  // The name the Create row would offer, and the row that would make it a lie. Matched
  // case-insensitively because the server's UNIQUE is case-*sensitive*: a name this list
  // already shows must never be offered a second time under another capitalisation.
  // Archived rows are invisible here, so only the server can catch those.
  $: createName = picker.q.trim();
  $: createClash = createName
    ? picker.results
        .concat((day.exercises || []).map((e) => ({ id: e.exercise_id, name: e.name })))
        .find((e) => e.name.trim().toLowerCase() === createName.toLowerCase()) ?? null
    : null;

  async function search(q) {
    picker.q = q;
    clearTimeout(searchTimer);
    picker.loading = true;
    picker.error = '';
    // A fresh query is the user's answer to the last one's refusal.
    picker.formError = '';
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

  // A new exercise takes exactly the path an existing one does: mint the row, then hand
  // its id to pickExercise, so it lands in whatever block the picker was opened for and
  // nothing about picking behaves differently for a row that did not exist a second ago.
  async function createExercise() {
    if (picker.creating || !createName) return;
    picker.creating = true;
    picker.formError = '';
    let created;
    try {
      created = await send('POST', 'exercises', { name: createName });
    } catch (e) {
      // Inline, not a flash: the sentence is about the name still sitting in the box.
      const clash = e.detail?.existing;
      picker.formError = clash ? `${e.message} — “${clash.name}”${clash.archived ? ' (archived)' : ''}` : e.message;
      picker.creating = false;
      return;
    }
    picker.creating = false;
    // The row exists now, so its write gets the same broadcast the day-add below will get.
    // Debounced on the receiving side, so the second one is not a second reload.
    broadcast();
    onExerciseCreated?.(created.id);
    await pickExercise(created);
  }

  async function pickExercise(ex) {
    try {
      await send('POST', 'day/exercises', { date, exerciseId: ex.id, groupId: picker.groupId });
      picker.open = false;
      broadcast();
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

  // A plan opens in place and shows its own exercises with a tick box each, so the sheet
  // is the whole decision: what to put on the day, and what is already on it.
  // Unfolded by default - a tap per plan to reach the boxes is the extra step again. This
  // tracks what you folded away rather than what you opened, so folding is remembered
  // while the sheet is up and everything else stays open.
  let collapsed = new Set();
  $: onDay = new Set((day.exercises || []).map((e) => e.exercise_id));

  function planItems(template) {
    const items = [];
    const seen = new Set();
    for (const g of template.groups || []) {
      for (const e of g.exercises || []) {
        // A plan can list the same exercise under two blocks; the day only holds it once,
        // so it keeps the first listing - and the block that listing sits under, which is
        // what makes the tick land in the plan's own block instead of the day's last one.
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        items.push({ ...e, block: { name: g.name, color: g.color } });
      }
    }
    return items;
  }

  function togglePlan(id) {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    collapsed = next;
  }

  function toggleExercise(ex) {
    const existing = (day.exercises || []).find((e) => e.exercise_id === ex.id);
    // Un-ticking is the same removal as the exercise's own ✕, so a box over logged sets
    // still asks before deleting them.
    if (existing) {
      removeExercise(existing);
      return;
    }
    addFromPlan(ex);
  }

  async function addFromPlan(ex) {
    busy = true;
    try {
      // The plan's block travels with the exercise, and the day reuses a block of that name
      // or makes one - so a plan ticked in from nothing reproduces its own shape.
      await send('POST', 'day/exercises', { date, exerciseId: ex.id, group: ex.block });
      broadcast();
      await loadDay();
    } catch {
      say(`Could not add ${ex.name}.`, 'warn');
    }
    busy = false;
  }

  async function saveAsPlan() {
    if (!day.exercises.length) {
      say('Nothing logged on this day to save.', 'warn');
      return;
    }
    try {
      const res = await send('POST', 'templates', { date, name: planName || undefined });
      broadcast();
      planSaving = false;
      planName = '';
      say(`Saved as "${res.name}"`);
    } catch (e) {
      say('Could not save that day as a plan.', 'warn');
    }
  }

  // --- rest timer ----------------------------------------------------------
  // The clock lives in $lib/stores/rest.js so it survives this view unmounting; only
  // the length belongs here, because it is per exercise.

  // Every path that learns the settings (first load, a save, another device's write) hands
  // them over the same way, so an expiry can never read one path's older copy of a switch.
  function syncRestSettings() {
    // `notify` goes to the store as well as to the notifier: it is the switch for the
    // Android app's native break countdown too, and one switch should mean one behaviour.
    configureRest({ duration: settings.restSeconds, sound: settings.restSound, vibrate: settings.restVibrate, notify: settings.restNotify });
    configureRestNotify(settings.restNotify);
  }

  // The fallback is passed in rather than read from `settings` inside: Svelte 4 only
  // re-runs a DOM update when a variable the expression itself names goes dirty, so a
  // function that quietly reads `settings` would keep the old ⏱ chip after a settings save.
  // The JS callers omit it and get the current value anyway.
  function restSecondsFor(ex, fallback = settings.restSeconds) {
    return ex?.default_rest_seconds || fallback || 0;
  }

  // "0.8m" is what a 45s rest used to render as, and it is a number nobody can read while
  // mid-set - the same reading the settings sheet shows, so chip and sheet agree.
  function restLabel(seconds) {
    if (seconds < 60) return `${seconds}s`;
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return s ? `${m}m ${s}s` : `${m}m`;
  }

  function restFor(ex) {
    const seconds = restSecondsFor(ex);
    // The name rides along: at the end of a break the notification has to say what the
    // next set is for, and by then the day view that armed the clock may be gone.
    if (seconds) startRest(seconds, ex.name);
  }

  // Best reps ever done at this load, so "is 9 reps good for 22.5 kg?" is answerable
  // without leaving the screen. null when you have never touched that weight.
  function bestAt(ex, weight) {
    return bestRepsForWeight(ex.bestRepsByWeight || [], Number(weight));
  }

  function hintFor(ex, weight) {
    const best = bestAt(ex, weight);
    if (!best) return '';
    return best.exact ? `best ever at ${best.weight} kg: ${best.reps} reps` : `never logged this heavy - ${best.reps} reps at ${best.weight} kg`;
  }

  function say(text, tone = 'good') {
    flash = { text, tone };
    setTimeout(() => {
      if (flash?.text === text) flash = null;
    }, 3200);
  }

  // The sheet answers with the rows the server just wrote, so the day view repaints from
  // the DB instead of from what was typed into it. A rest already counting keeps its clock;
  // only the switches (read when it expires) and the next start take the new values.
  function settingsSaved(e) {
    settings = e.detail;
    syncRestSettings();
    say('Settings saved.');
  }

  function settingsFailed(e) {
    say(e.detail || 'Could not save those settings.', 'warn');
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
    // Only the length and the switches go up here. The expiry sound and buzz are
    // registered once by the page, because the countdown outlives this component.
    syncRestSettings();

    // The day tab does its own remote refresh because this component is what owns the
    // drafts, the live inputs and the generation guard. WorkoutView deliberately leaves
    // the day tab alone rather than firing a reload it cannot defer.
    window.addEventListener('sync:workouts', onRemoteWorkouts);
    document.addEventListener('focusout', flushRemote);
  });

  onDestroy(() => {
    // Deliberately not stopping the rest: switching tabs mid-break is normal, and the
    // clock now lives in a store so the bar and the rail can keep showing it.
    clearTimeout(searchTimer);
    clearTimeout(remoteTimer);
    window.removeEventListener('sync:workouts', onRemoteWorkouts);
    document.removeEventListener('focusout', flushRemote);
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
    <button class="gear" on:click={() => (settingsOpen = true)} aria-label="Workout settings" title="Workout settings">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3"></circle>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
      </svg>
    </button>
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
    <p class="note">Nothing on this day yet. Add an exercise, or tick some in from a plan.</p>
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
        {@const rest = restSecondsFor(ex, settings.restSeconds)}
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

          {#if ex.sets.length}
            <div class="set-list">
              {#each ex.sets as set, i (set.id)}
                {#if rowDraft[set.id]}
                  {@const hint = hintFor(ex, rowDraft[set.id].weight)}
                  <div class="set-row" class:done={set.isComplete} class:record={set.isRecord}>
                    <span class="set-n">{i + 1}</span>
                    <span class="field">
                      <input
                        class="num"
                        inputmode="decimal"
                        bind:value={rowDraft[set.id].weight}
                        on:change={() => saveSet(ex, set)}
                        on:keydown={(e) => e.key === 'Enter' && e.target.blur()}
                        aria-label="Set {i + 1} weight"
                      />
                      <span class="stepper">
                        <button class="step" on:click={() => nudgeSet(ex, set, 'weight', 1)} aria-label="Increase set {i + 1} weight">▲</button>
                        <button class="step" on:click={() => nudgeSet(ex, set, 'weight', -1)} aria-label="Decrease set {i + 1} weight">▼</button>
                      </span>
                    </span>
                    <span class="unit">kg</span>
                    <span class="field">
                      <input
                        class="num num-reps"
                        inputmode="numeric"
                        bind:value={rowDraft[set.id].reps}
                        on:change={() => saveSet(ex, set)}
                        on:keydown={(e) => e.key === 'Enter' && e.target.blur()}
                        aria-label="Set {i + 1} reps"
                      />
                      <span class="stepper">
                        <button class="step" on:click={() => nudgeSet(ex, set, 'reps', 1)} aria-label="Increase set {i + 1} reps">▲</button>
                        <button class="step" on:click={() => nudgeSet(ex, set, 'reps', -1)} aria-label="Decrease set {i + 1} reps">▼</button>
                      </span>
                    </span>
                    <span class="unit">reps</span>
                    {#if set.isRecord}<span class="star" title="Personal record">★</span>{/if}
                    <span class="set-tools">
                      <button
                        class="tool tick"
                        class:on={set.isComplete}
                        on:click={() => toggleComplete(ex, set)}
                        title="Tick when the set is done - it starts the rest"
                        aria-label="Mark set {i + 1} {set.isComplete ? 'not done' : 'done'}">✓</button>
                      <button class="tool" on:click={() => moveSet(set, 'up')} aria-label="Move set up">↑</button>
                      <button class="tool" on:click={() => moveSet(set, 'down')} aria-label="Move set down">↓</button>
                      <button class="tool danger" on:click={() => deleteSet(set)} aria-label="Delete set">✕</button>
                    </span>
                  </div>
                  {#if hint}
                    <p class="set-hint">{hint}</p>
                  {/if}
                {/if}
              {/each}
            </div>
          {/if}

          {#if ex.sets.length}
            {@const dayVolume = totalVolume(ex.sets)}
            {@const best = Number(ex.bestVolume) || 0}
            <p class="ex-volume" class:is-best={dayVolume > 0 && dayVolume >= best}>
              Volume <strong>{grouped(dayVolume)}</strong> · best {grouped(best)} kg
              {#if dayVolume > 0 && dayVolume >= best}<span class="best-tag">best day</span>{/if}
            </p>
          {/if}

          <div class="entry">
            <span class="field">
              <input
                class="num"
                inputmode="decimal"
                bind:value={draft[ex.id].weight}
                on:keydown={(e) => e.key === 'Enter' && addSet(ex)}
                aria-label="Weight"
              />
              <span class="stepper">
                <button class="step" on:click={() => nudgeDraft(ex, 'weight', 1)} aria-label="Increase weight">▲</button>
                <button class="step" on:click={() => nudgeDraft(ex, 'weight', -1)} aria-label="Decrease weight">▼</button>
              </span>
            </span>
            <span class="unit">kg</span>
            <span class="field">
              <input
                class="num"
                inputmode="numeric"
                bind:value={draft[ex.id].reps}
                on:keydown={(e) => e.key === 'Enter' && addSet(ex)}
                aria-label="Reps"
              />
              <span class="stepper">
                <button class="step" on:click={() => nudgeDraft(ex, 'reps', 1)} aria-label="Increase reps">▲</button>
                <button class="step" on:click={() => nudgeDraft(ex, 'reps', -1)} aria-label="Decrease reps">▼</button>
              </span>
            </span>
            <span class="unit">reps</span>
            <button class="log" on:click={() => addSet(ex)} disabled={busy}>Log</button>
            <button class="rest-set" on:click={() => restFor(ex)} title="Rest {rest}s">⏱ {restLabel(rest)}</button>
          </div>
          {#if hintFor(ex, draft[ex.id].weight)}
            <p class="set-hint next">{hintFor(ex, draft[ex.id].weight)}</p>
          {/if}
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
        {:else}
          {#if picker.formError}
            <p class="form-error">{picker.formError}</p>
          {/if}
          {@const offerCreate = createName && !createClash}
          <div class="list">
            {#if offerCreate}
              <!-- interpolation, not {@html}: the query is whatever someone typed, quotes included -->
              <button class="row create" disabled={picker.creating} on:click={createExercise}>
                <span class="plus">＋</span>
                <span class="row-name">Create “{createName}”</span>
              </button>
            {/if}
            {#each picker.results as ex (ex.id)}
              <button class="row" on:click={() => pickExercise(ex)}>
                <span class="dot" style="background: {ex.category_color || '#6c7086'}"></span>
                <span class="row-name">{ex.name}</span>
                {#if ex.last_weight != null}<span class="row-num">{ex.last_weight} × {ex.last_reps}</span>{/if}
              </button>
            {/each}
          </div>
          {#if !picker.results.length && !offerCreate}
            <p class="note">Nothing to add — every match is already on this day.</p>
          {/if}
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
              {@const items = planItems(t)}
              {@const open = !collapsed.has(t.id)}
              <div class="plan">
                <div class="plan-head">
                  <button class="row" class:open on:click={() => togglePlan(t.id)}>
                    <span class="row-name">{t.name}</span>
                    <span class="row-num">{`${items.filter((e) => onDay.has(e.id)).length}/${items.length}`}</span>
                    <span class="caret">{open ? '▾' : '▸'}</span>
                  </button>
                  <button
                    class="pencil"
                    type="button"
                    aria-label={`Edit ${t.name}`}
                    title="Edit plan"
                    on:click|stopPropagation={() => (editingPlan = t)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 20h9"></path>
                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                    </svg>
                  </button>
                </div>
                {#if open}
                  <div class="picks">
                    {#each items as e (e.id)}
                      {@const ticked = onDay.has(e.id)}
                      <button
                        class="pick"
                        class:ticked
                        role="checkbox"
                        aria-checked={ticked}
                        disabled={busy}
                        on:click={() => toggleExercise(e)}
                      >
                        <span class="box">{ticked ? '✓' : ''}</span>
                        <span class="pick-name">{e.name}</span>
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  {#if editingPlan}
    <PlanEditor
      template={editingPlan}
      on:close={() => (editingPlan = null)}
      on:changed={(e) => {
        // Repainted from the saved plan the server sent back, so the sheet shows what the
        // rows actually became (a block name the server defaulted, new block ids) and not
        // what we guessed.
        const saved = e.detail;
        plans.items = plans.items.map((t) => (t.id === saved.id ? saved : t));
        editingPlan = null;
        say(`Saved "${saved.name}"`);
      }}
      on:gone={(e) => {
        plans.items = plans.items.filter((t) => t.id !== e.detail);
        editingPlan = null;
        say('Plan deleted.');
      }}
      on:error={(e) => say(e.detail, 'warn')}
    />
  {/if}

  {#if settingsOpen}
    <WorkoutSettings
      {settings}
      on:close={() => (settingsOpen = false)}
      on:saved={settingsSaved}
      on:error={settingsFailed}
    />
  {/if}

  <div class="rest-slot">
    <RestTimerCard variant="bar" progress={$restProgress} />
  </div>
{/if}

<ConfirmDialog
  open={pending != null}
  title={pending ? pending.title : ''}
  body={pending ? pending.body : ''}
  confirmLabel={pending ? pending.confirmLabel : 'Delete'}
  on:confirm={confirmPending}
  on:cancel={() => (pending = null)}
/>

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

  /* Beside the date, not in the action row: measured at 390, that row wants 386px of buttons
     against the 374px it is given, so a fifth control wrapped it. Same box as the day arrows
     so the header reads as one strip of controls. */
  .gear {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    color: #94e2d5;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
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


  /* Logged sets are rows with live inputs (FitNotes' log screen), not chips you have
     to tap into an edit mode. Two columns stay aligned because the number boxes share
     one width. */
  .set-list {
    margin: 0 0 8px 16px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .set-row {
    display: flex;
    align-items: center;
    gap: 5px;
    /* The two stepper stacks do not fit a narrow phone beside the existing
       tools; let the tools drop to a second line instead of overflowing. */
    flex-wrap: wrap;
    border: 1px solid transparent;
    border-radius: 10px;
    padding: 2px 4px 2px 0;
  }

  .set-row.done {
    opacity: 0.55;
  }

  .set-row.record {
    border-color: #3d3a4a;
    background: #232231;
  }

  .set-n {
    width: 16px;
    color: #6c7086;
    font-size: 11px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .num-reps {
    width: 46px;
  }

  /* No `margin-left: auto` here: it pinned the tick and the reorder buttons to the far
     edge, so on a wide screen they sat 900px from the reps box they act on. */
  .set-tools {
    display: flex;
    gap: 2px;
  }

  .tool.tick {
    color: #6c7086;
  }

  .tool.tick.on {
    color: #a6e3a1;
  }

  .set-hint {
    color: #6c7086;
    font-size: 11px;
    margin: 0 0 2px 40px;
  }

  .set-hint.next {
    margin-top: 4px;
  }

  .ex-volume {
    margin: 2px 0 2px 40px;
    font-size: 11px;
    color: #6c7086;
  }

  .ex-volume strong {
    color: #cdd6f4;
    font-weight: 600;
  }

  /* Your best day is a number you beat, so it earns the one colour that means "record"
     in this tab — the same green the volume metric uses everywhere else. */
  .ex-volume.is-best strong {
    color: #a6e3a1;
  }

  .best-tag {
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 6px;
    background: rgba(166, 227, 161, 0.16);
    color: #a6e3a1;
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .star {
    color: #f9e2af;
    margin-left: 4px;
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

  .field {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .stepper {
    display: flex;
    flex-direction: column;
    gap: 1px;
    /* Stretches to the input it sits beside, so the buttons below are half the
       input by construction. A hardcoded height here drifted the first time the
       input's padding changed. */
    align-self: stretch;
  }

  .step {
    flex: 1 1 0;
    min-height: 0;
    width: 18px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #1e1e2e;
    border: 1px solid #45475a;
    border-radius: 4px;
    color: #a6adc8;
    font-size: 8px;
    line-height: 1;
    cursor: pointer;
  }

  .step:hover {
    border-color: #b4befe;
    color: #cdd6f4;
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
    /* The fixed bottom bar paints over the last 64px of anything on screen, so the sheet
       leaves that band clear itself. Without it a short picker list - one match, or just
       the Create row - sits under the nav and cannot be tapped at all. */
    padding-bottom: calc(78px + env(safe-area-inset-bottom, 0px));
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

  .plan.open {
    background: #20212e;
  }

  /* The pencil is a sibling of the header, never inside it: the header tap is the fold,
     and a nested button is not even valid HTML. */
  .plan-head {
    display: flex;
    align-items: center;
  }

  .plan-head .row {
    flex: 1;
    min-width: 0;
  }

  .pencil {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    margin-right: -2px;
    background: none;
    border: 0;
    border-radius: 8px;
    color: #6c7086;
    cursor: pointer;
    flex: none;
  }

  .pencil:hover {
    color: #b4befe;
    background: #2a2e3f;
  }

  .caret {
    color: #6c7086;
    font-size: 11px;
    width: 12px;
    text-align: right;
  }

  .picks {
    border-top: 1px solid #2a2e3f;
  }

  .pick {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 12px 9px 14px;
    background: none;
    border: 0;
    border-bottom: 1px solid #2a2e3f;
    color: #cdd6f4;
    font-size: 14px;
    text-align: left;
  }

  .pick:disabled {
    opacity: 0.55;
  }

  .box {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    flex: 0 0 auto;
    border: 1px solid #454a60;
    border-radius: 5px;
    color: #a6e3a1;
    font-size: 12px;
  }

  .pick.ticked .box {
    background: #a6e3a11a;
    border-color: #a6e3a1;
  }

  .pick.ticked .pick-name {
    color: #6c7086;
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

  /* The one picker row that does not come from the server, so it borrows the blue the
     app uses for "this is the thing you do next" and keeps the dot's 8px so its name
     lines up with the rows under it. */
  .row.create {
    color: #b4befe;
  }

  .row.create .plus {
    flex: none;
    width: 8px;
    font-size: 12px;
    text-align: center;
  }

  .row.create:disabled {
    opacity: 0.55;
  }

  /* Inline, not a flash: the refusal is about the name still sitting in the box above. */
  .form-error {
    color: #f38ba8;
    font-size: 12px;
    margin: 0 0 6px;
  }

  /* Below 1360px the countdown is this sticky bar; from 1360px the page shows it in the
     right sidebar instead, and one rest must not appear twice. */
  .rest-slot {
    position: sticky;
    bottom: 0;
    z-index: 5;
  }

  @media (min-width: 1360px) {
    .rest-slot {
      display: none;
    }
  }

  @media (min-width: 900px) {
    .sheet {
      max-width: 480px;
      margin: 0 auto;
      border-radius: 14px;
      max-height: 70vh;
      /* no bottom bar above this width, so the reserve goes away with it */
      padding: 18px;
    }

    .scrim {
      align-items: center;
      justify-content: center;
    }
  }
</style>
