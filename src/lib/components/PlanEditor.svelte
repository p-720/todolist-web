<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import { notifyWorkoutsChanged } from '$lib/stores/sync.js';

  // Seeded from the plan the Plans sheet is already showing rather than fetched again:
  // the sheet read it from the same endpoint a moment ago, and the editor writes the
  // whole structure back on Save.
  export let template = null;

  const dispatch = createEventDispatcher();

  let name = '';
  // Working copy of the plan's blocks. `find` travels with the block it belongs to so the
  // search input has somewhere to bind without a second object keyed on block id.
  let rows = [];
  let saving = false;
  let dirty = false;
  let error = '';
  let seq = 0;
  let timers = {};

  // Same guard as ExerciseEditor: a save repaints the sheet, which hands us a new object
  // for the same plan, and re-seeding on that would undo whatever is typed since.
  let seededFor = null;
  $: if (template && seededFor !== template.id) reseed();

  function reseed() {
    seededFor = template.id;
    name = template.name || '';
    rows = (template.groups || []).map((g) => ({
      key: `g${g.id}`,
      name: g.name || '',
      color: g.color ?? null,
      exercises: (g.exercises || []).map((e) => ({
        key: `e${e.id}`,
        id: e.id,
        name: e.name,
        category_color: e.category_color,
      })),
      find: { q: '', results: [], loading: false, error: '' },
    }));
    dirty = false;
    error = '';
  }

  function uid() {
    seq += 1;
    return `n${seq}`;
  }

  function patch(group, p) {
    rows = rows.map((g) => (g.key === group.key ? { ...g, ...p } : g));
  }

  function touch(group, p) {
    dirty = true;
    patch(group, p);
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;
  }

  // What to do once the user confirms, rather than a promise around the dialog: the
  // alternative makes every caller async for no reason the reader benefits from.
  let pending = null;

  function ask({ title, body, confirmLabel, run }) {
    pending = { title, body, confirmLabel, run };
  }

  function confirmPending() {
    const job = pending;
    pending = null;
    job?.run();
  }

  // --- exercises -----------------------------------------------------------

  // Same endpoint and shape the day's own picker uses, so the plan editor and the day
  // cannot offer different lists. Exercises already in this plan are dropped: the day only
  // ever holds an exercise once, so a second listing could only ever be silently ignored.
  function search(group, q) {
    // not a change to the plan, so it must not set dirty
    patch(group, { find: { q, results: [], loading: true, error: '' } });
    clearTimeout(timers[group.key]);
    timers[group.key] = setTimeout(async () => {
      let results;
      let message = '';
      try {
        const res = await fetch(
          `${base}/api/workout/exercises?includeAll=1&orderBy=recent${q ? `&q=${encodeURIComponent(q)}` : ''}`,
        );
        if (!res.ok) throw new Error(String(res.status));
        results = (await res.json()).filter((e) => !inPlan(e.id));
      } catch {
        // Distinct from "no matches": an unreachable server must not read as an empty plan.
        message = 'Could not load your exercises.';
        results = [];
      }
      const current = rows.find((g) => g.key === group.key);
      if (!current) return;
      patch(current, { find: { q: current.find.q, results: results.slice(0, 40), loading: false, error: message } });
    }, 200);
  }

  function inPlan(exerciseId) {
    return rows.some((g) => g.exercises.some((e) => e.id === exerciseId));
  }

  function add(group, ex) {
    touch(group, {
      exercises: [...group.exercises, { key: uid(), id: ex.id, name: ex.name, category_color: ex.category_color }],
      find: { q: '', results: [], loading: false, error: '' },
    });
  }

  // Removing from a plan takes nothing off any day — a plan is a recipe, not a log — so
  // this needs no confirm, not even when the exercise has sets behind it.
  function removeExercise(group, row) {
    touch(group, { exercises: group.exercises.filter((e) => e.key !== row.key) });
  }

  function move(group, i, delta) {
    const j = i + delta;
    if (j < 0 || j >= group.exercises.length) return;
    const list = group.exercises.slice();
    const [row] = list.splice(i, 1);
    list.splice(j, 0, row);
    touch(group, { exercises: list });
  }

  // --- blocks --------------------------------------------------------------

  function addBlock() {
    let n = rows.length + 1;
    while (rows.some((g) => g.name === `Block ${n}`)) n += 1;
    dirty = true;
    rows = [
      ...rows,
      { key: uid(), name: `Block ${n}`, color: null, exercises: [], find: { q: '', results: [], loading: false, error: '' } },
    ];
  }

  function removeBlock(group) {
    dirty = true;
    rows = rows.filter((g) => g.key !== group.key);
  }

  // Blocks are the plan's shape, so losing one loses what sits under it. That is worth a
  // question when the block is not already empty.
  function askRemoveBlock(group) {
    const count = group.exercises.length;
    if (!count) {
      removeBlock(group);
      return;
    }
    ask({
      title: `Remove ${group.name || 'this block'}?`,
      body: `The block and the ${plural(count, 'exercise')} under it come off the plan. Your logged days keep every set.`,
      confirmLabel: 'Remove block',
      run: () => removeBlock(group),
    });
  }

  function askRemovePlan() {
    ask({
      title: `Delete ${name.trim() || 'this plan'}?`,
      body: 'The plan goes for good. The days you logged with it keep every exercise and every set, and there is no undo.',
      confirmLabel: 'Delete plan',
      run: removePlan,
    });
  }

  // --- save / delete -------------------------------------------------------

  async function save() {
    saving = true;
    error = '';
    try {
      const res = await fetch(`${base}/api/workout/templates/${template.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          // Whole structure, every time, in the order shown. The server rewrites
          // order_index to match, which is the only way a reorder can survive.
          groups: rows.map((g) => ({
            name: g.name.trim(),
            color: g.color,
            exercises: g.exercises.map((e) => ({ exerciseId: e.id })),
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        error = data.error || 'Could not save that plan.';
        dispatch('error', error);
        return;
      }
      dirty = false;
      // Reconciled from the server's own answer, not from what we sent: block names the
      // server defaulted and ids it minted should come back, not be invented here.
      dispatch('changed', data.template);
      notifyWorkoutsChanged();
      dispatch('close');
    } catch {
      error = 'Could not reach the server.';
      dispatch('error', error);
    } finally {
      saving = false;
    }
  }

  async function removePlan() {
    try {
      const res = await fetch(`${base}/api/workout/templates/${template.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        error = data.error || 'Could not delete that plan.';
        dispatch('error', error);
        return;
      }
      dispatch('gone', template.id);
      notifyWorkoutsChanged();
      dispatch('close');
    } catch {
      error = 'Could not reach the server.';
      dispatch('error', error);
    }
  }

  onDestroy(() => {
    Object.values(timers).forEach(clearTimeout);
  });
</script>

<div class="scrim" role="presentation" on:click={() => dispatch('close')}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Edit plan" on:click|stopPropagation>
    <p class="sheet-title">Edit plan</p>

    <form on:submit|preventDefault={save}>
      <label>
        Plan name
        <input type="text" bind:value={name} on:input={() => (dirty = true)} placeholder="Plan name" autofocus />
      </label>

      {#if !rows.length}
        <p class="note">No blocks yet. Add one below.</p>
      {/if}

      {#each rows as group, gi (group.key)}
        <section class="block">
          <header class="block-head">
            <input
              class="block-name"
              bind:value={group.name}
              on:input={() => (dirty = true)}
              placeholder="Block name"
              aria-label={`Block ${gi + 1} name`}
            />
            <span class="block-count">{group.exercises.length}</span>
            <button class="tool danger" type="button" aria-label={`Remove block ${group.name || gi + 1}`} on:click={() => askRemoveBlock(group)}>✕</button>
          </header>

          {#each group.exercises as row, i (row.key)}
            <div class="ex-row">
              <span class="dot" style="background: {row.category_color || '#6c7086'}"></span>
              <span class="ex-name">{row.name}</span>
              <button class="tool" type="button" aria-label={`Move ${row.name} up`} disabled={i === 0} on:click={() => move(group, i, -1)}>↑</button>
              <button
                class="tool"
                type="button"
                aria-label={`Move ${row.name} down`}
                disabled={i === group.exercises.length - 1}
                on:click={() => move(group, i, 1)}
              >↓</button>
              <button class="tool danger" type="button" aria-label={`Remove ${row.name} from plan`} on:click={() => removeExercise(group, row)}>✕</button>
            </div>
          {:else}
            <p class="empty">Nothing in this block yet.</p>
          {/each}

          <input
            class="search"
            placeholder="Search to add an exercise"
            bind:value={group.find.q}
            on:input={(e) => search(group, e.target.value)}
            on:keydown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (group.find.results[0]) add(group, group.find.results[0]);
            }}
          />
          {#if group.find.loading}
            <p class="note">Searching…</p>
          {:else if group.find.error}
            <p class="note">{group.find.error}</p>
          {:else if group.find.q && !group.find.results.length}
            <p class="note">Nothing to add — every match is already in this plan.</p>
          {/if}
          {#each group.find.results as ex (ex.id)}
            <button class="result" type="button" on:click={() => add(group, ex)}>
              <span class="dot" style="background: {ex.category_color || '#6c7086'}"></span>
              <span class="row-name">{ex.name}</span>
            </button>
          {/each}
        </section>

        <button class="add-block" type="button" on:click={addBlock}>＋ Block</button>
      {/each}

      {#if error}
        <p class="form-error">{error}</p>
      {/if}
      {#if dirty && !error}
        <p class="unsaved">Changes are not on the plan until you press Save.</p>
      {/if}

      <div class="actions">
        <button class="cancel-btn" type="button" on:click={() => dispatch('close')}>Cancel</button>
        <button class="submit-btn" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </form>

    <p class="section-title">Remove</p>
    <div class="danger-row">
      <button class="danger-btn" type="button" on:click={askRemovePlan}>Delete plan</button>
    </div>
    <p class="note">A plan is only a recipe. Deleting it changes no day you have logged, and there is no undo.</p>
  </div>
</div>

<ConfirmDialog
  open={pending != null}
  title={pending ? pending.title : ''}
  body={pending ? pending.body : ''}
  confirmLabel={pending ? pending.confirmLabel : 'Delete'}
  on:confirm={confirmPending}
  on:cancel={() => (pending = null)}
/>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    /* Under the bottom bar's 100, and under ConfirmDialog's 60, so this sheet can ask
       before it destroys anything. */
    z-index: 40;
  }

  .sheet {
    background: #232636;
    border: 1px solid #363a4f;
    border-bottom: none;
    border-radius: 14px 14px 0 0;
    width: 100%;
    max-height: 82vh;
    overflow-y: auto;
    padding: 14px;
    /* The fixed bottom bar paints over the last 64px of anything on screen, so the
       sheet leaves that band clear itself - same fill, so the reserve is invisible. */
    padding-bottom: calc(78px + env(safe-area-inset-bottom, 0px));
  }

  .sheet-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin: 0 0 12px;
  }

  .section-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin: 20px 0 8px;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 12px;
    color: #a6adc8;
    font-size: 12px;
    font-weight: 600;
  }

  input {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 10px 12px;
    color: #cdd6f4;
    font-size: 14px;
    font-family: inherit;
    min-height: 44px;
  }

  input:focus {
    outline: none;
    border-color: #b4befe;
  }

  .block {
    background: #20212e;
    border: 1px solid #2a2e3f;
    border-radius: 12px;
    padding: 10px;
    margin-bottom: 4px;
  }

  .block-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
  }

  /* Uppercase to match how the day view prints block headers, so a plan's blocks read
     like the day they are stamped onto. The value keeps whatever was typed. */
  .block-name {
    flex: 1;
    min-width: 0;
    background: none;
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 8px;
    color: #e6e9f5;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    min-height: 36px;
  }

  .block-name:hover,
  .block-name:focus {
    border-color: #454a60;
    background: #232636;
  }

  .block-count {
    font-size: 11px;
    color: #6c7086;
    font-variant-numeric: tabular-nums;
  }

  .ex-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    border-top: 1px solid #2a2e3f;
    color: #cdd6f4;
    font-size: 14px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex: none;
  }

  .ex-name,
  .row-name {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .empty {
    color: #6c7086;
    font-size: 12px;
    margin: 4px 0 8px;
  }

  .tool {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    background: none;
    border: 0;
    border-radius: 8px;
    color: #6c7086;
    font-size: 14px;
    cursor: pointer;
    flex: none;
  }

  .tool:hover:not(:disabled) {
    background: #2a2e3f;
    color: #cdd6f4;
  }

  .tool:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .tool.danger:hover:not(:disabled) {
    color: #f38ba8;
  }

  .search {
    width: 100%;
    min-width: 0;
    background: #1e1e2e;
    border: 1px solid #454a60;
    border-radius: 10px;
    color: #e6e9f5;
    font-size: 14px;
    margin-top: 8px;
  }

  .result {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 44px;
    background: none;
    border: 0;
    border-top: 1px solid #2a2e3f;
    color: #cdd6f4;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }

  .result:hover {
    background: #2a2e3f;
  }

  .add-block {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 40px;
    margin-bottom: 10px;
    background: none;
    border: 1px dashed #45475a;
    border-radius: 10px;
    color: #6c7086;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .add-block:hover {
    color: #cdd6f4;
    border-color: #585b70;
  }

  .form-error {
    color: #f38ba8;
    font-size: 12px;
    margin: 10px 0 0;
  }

  .unsaved {
    color: #f9e2af;
    font-size: 12px;
    margin: 10px 0 0;
  }

  .actions {
    display: flex;
    gap: 8px;
    margin-top: 16px;
  }

  .cancel-btn,
  .submit-btn {
    flex: 1;
    border: none;
    border-radius: 10px;
    min-height: 44px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .cancel-btn {
    background: #363a4f;
    color: #a6adc8;
  }

  .submit-btn {
    background: #b4befe;
    color: #1e1e2e;
  }

  .submit-btn:disabled {
    opacity: 0.6;
  }

  .danger-row {
    display: flex;
    gap: 8px;
  }

  .danger-btn {
    flex: 1;
    min-height: 44px;
    background: none;
    border: 1px solid #454a60;
    border-radius: 10px;
    color: #f38ba8;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .danger-btn:hover {
    border-color: #f38ba8;
  }

  .note {
    color: #6c7086;
    font-size: 12px;
    line-height: 1.45;
    margin: 8px 0 0;
  }

  @media (min-width: 900px) {
    .scrim {
      align-items: center;
      justify-content: center;
    }

    .sheet {
      max-width: 480px;
      margin: 0 auto;
      border-bottom: 1px solid #363a4f;
      border-radius: 14px;
      max-height: 74vh;
      /* no bottom bar above this width, so the reserve goes away with it */
      padding: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }

    .block {
      padding: 12px;
      border-radius: 18px;
    }
  }
</style>
