<script>
  import { createEventDispatcher } from 'svelte';
  import { base } from '$app/paths';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import { notifyWorkoutsChanged } from '$lib/stores/sync.js';

  export let categories = [];

  const dispatch = createEventDispatcher();

  // HabitList already paints group dots with these, so a category dot and a habit dot
  // of the same hex mean the same thing to the eye. Its "no colour" entry is dropped:
  // a category colour tints the library dot and the exercise chip, so it has to exist.
  const COLORS = [
    '#f38ba8',
    '#fab387',
    '#f9e2af',
    '#a6e3a1',
    '#94e2d5',
    '#89dceb',
    '#74c7ec',
    '#b4befe',
    '#cba6f7',
    '#eba0ac',
  ];

  let editing = null;
  let creating = null;
  let error = '';
  let busy = false;
  let confirmDelete = null;

  // Categories imported from FitNotes carry colours outside the palette. Showing the
  // current one even when it is not in the list is what keeps the selected swatch true.
  function swatches(current) {
    return COLORS.includes(current) ? COLORS : [current, ...COLORS];
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;
  }

  // The bucket deleteExerciseCategory moves a deleted category's exercises into. It is
  // not deletable: the server would hand its exercises back to itself and archive it.
  function isFallback(cat) {
    return cat.name === 'Uncategorised';
  }

  async function post(url, body, method) {
    busy = true;
    error = '';
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        error = data.error || 'Could not make that change.';
        return false;
      }
      dispatch('changed');
      // Every write in this sheet comes through here, so no add / rename / delete path can
      // forget to tell the other devices.
      notifyWorkoutsChanged();
      return true;
    } catch (e) {
      error = 'Could not reach the server.';
      return false;
    } finally {
      busy = false;
    }
  }

  async function create() {
    if (!creating?.name.trim()) return;
    const ok = await post(`${base}/api/workout/categories`, {
      name: creating.name.trim(),
      color: creating.color,
    }, 'POST');
    if (!ok) return;
    // The sheet stays open on a fresh form: people label several categories at once.
    creating = { name: '', color: COLORS[0] };
  }

  async function saveEdit() {
    if (!editing?.name.trim()) return;
    const ok = await post(
      `${base}/api/workout/categories/${editing.id}`,
      { name: editing.name.trim(), color: editing.color },
      'PATCH',
    );
    if (ok) editing = null;
  }

  async function remove() {
    const cat = confirmDelete;
    confirmDelete = null;
    if (!cat) return;
    if (!await post(`${base}/api/workout/categories/${cat.id}`, {}, 'DELETE')) return;
    // A rename draft for the row that just went must not stay on screen as a ghost form.
    if (editing?.id === cat.id) editing = null;
  }
</script>

<div class="scrim" role="presentation" on:click={() => dispatch('close')}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Categories" on:click|stopPropagation>
    <p class="sheet-title">Categories</p>

    {#if !categories.length}
      <p class="note">No categories yet. Add one below, or move an exercise into it from its editor.</p>
    {:else}
      <div class="list">
        {#each categories as cat (cat.id)}
          {#if editing?.id === cat.id}
            <div class="edit-row">
              <input class="name" bind:value={editing.name} placeholder="Category name" autofocus />
              <div class="swatches">
                {#each swatches(editing.color) as color (color)}
                  <button
                    class="swatch"
                    class:on={editing.color === color}
                    type="button"
                    aria-label={`Colour ${color}`}
                    on:click={() => (editing = { ...editing, color })}
                  >
                    <span class="dot" style="background: {color}"></span>
                  </button>
                {/each}
              </div>
              <div class="edit-actions">
                <button class="mini" type="button" disabled={busy} on:click={saveEdit}>Save</button>
                <button class="mini ghost" type="button" on:click={() => (editing = null)}>Cancel</button>
              </div>
            </div>
          {:else}
            <div class="row">
              <span class="dot big" style="background: {cat.color}"></span>
              <span class="row-name">
                {cat.name}
                {#if isFallback(cat)}<span class="row-sub">where a deleted category's exercises go</span>{/if}
              </span>
              <span class="row-num">{cat.exercise_count ? plural(cat.exercise_count, 'exercise') : 'none'}</span>
              <button class="tool" type="button" aria-label={`Edit ${cat.name}`} on:click={() => (editing = { id: cat.id, name: cat.name, color: cat.color })}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9"></path>
                  <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                </svg>
              </button>
              {#if !isFallback(cat)}
                <button class="tool danger" type="button" aria-label={`Delete ${cat.name}`} on:click={() => (confirmDelete = cat)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 6h18"></path>
                    <path d="M8 6V4h8v2"></path>
                    <path d="M19 6v14H5V6"></path>
                    <path d="M10 11v6"></path>
                    <path d="M14 11v6"></path>
                  </svg>
                </button>
              {/if}
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#if creating}
      <div class="new">
        <input class="name" bind:value={creating.name} placeholder="New category name" />
        <div class="swatches">
          {#each swatches(creating.color) as color (color)}
            <button
              class="swatch"
              class:on={creating.color === color}
              type="button"
              aria-label={`Colour ${color}`}
              on:click={() => (creating = { ...creating, color })}
            >
              <span class="dot" style="background: {color}"></span>
            </button>
          {/each}
        </div>
        <div class="edit-actions">
          <button class="mini" type="button" disabled={busy || !creating.name.trim()} on:click={create}>Add</button>
          <button class="mini ghost" type="button" on:click={() => (creating = null)}>Cancel</button>
        </div>
      </div>
    {:else}
      <button class="add-here" type="button" on:click={() => (creating = { name: '', color: COLORS[0] })}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M12 5v14"></path>
          <path d="M5 12h14"></path>
        </svg>
        New category
      </button>
    {/if}

    {#if error}
      <p class="form-error">{error}</p>
    {/if}

    <p class="note">Renaming and recolouring never touch an exercise. Deleting the category moves its exercises to Uncategorised.</p>
  </div>
</div>

<ConfirmDialog
  open={!!confirmDelete}
  title={confirmDelete ? `Delete ${confirmDelete.name}?` : ''}
  body={
    confirmDelete
      ? `Only the category goes. ${
          confirmDelete.exercise_count
            ? `Its ${plural(confirmDelete.exercise_count, 'exercise')} move${confirmDelete.exercise_count === 1 ? 's' : ''} to Uncategorised`
            : 'Nothing is using it yet'
        }, so no logged set disappears.`
      : ''
  }
  confirmLabel="Delete category"
  on:cancel={() => (confirmDelete = null)}
  on:confirm={remove}
/>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    /* Below the bottom bar's 100 and below ConfirmDialog's 60: this sheet asks before
       it deletes, and the question has to be the thing on top. */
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
    /* the fixed bottom bar covers the last 64px of the screen, so the sheet's own last
       row is reserved from it; same fill, so the gap is invisible */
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

  .list {
    display: flex;
    flex-direction: column;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    border-top: 1px solid #2a2e3f;
    color: #cdd6f4;
    font-size: 14px;
  }

  .list .row:first-child {
    border-top: 0;
  }

  .row-name {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow-wrap: anywhere;
  }

  .row-sub {
    color: #6c7086;
    font-size: 11px;
  }

  .row-num {
    color: #6c7086;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .dot {
    width: 12px;
    height: 12px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .dot.big {
    width: 14px;
    height: 14px;
  }

  .tool {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: 0 -4px;
    background: none;
    border: none;
    border-radius: 10px;
    color: #6c7086;
    cursor: pointer;
    transition: color 150ms, background 150ms;
  }

  .tool:hover {
    color: #cdd6f4;
    background: #2a2e3f;
  }

  .tool.danger:hover {
    color: #f38ba8;
  }

  .edit-row,
  .new {
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: #20212e;
    border-radius: 10px;
    padding: 12px;
    margin: 6px 0;
  }

  .new {
    border: 1px dashed #45475a;
  }

  .name {
    width: 100%;
    min-width: 0;
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    color: #cdd6f4;
    font-size: 15px;
    padding: 10px 12px;
    min-height: 44px;
  }

  .name:focus {
    outline: none;
    border-color: #b4befe;
  }

  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
  }

  .swatch {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    background: none;
    border: none;
    cursor: pointer;
  }

  .swatch .dot {
    width: 16px;
    height: 16px;
    border: 2px solid transparent;
    transition: transform 150ms, border-color 150ms;
  }

  .swatch:hover .dot {
    transform: scale(1.2);
  }

  .swatch.on .dot {
    border-color: #cdd6f4;
    transform: scale(1.2);
  }

  .edit-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .mini {
    min-height: 44px;
    padding: 0 16px;
    border: none;
    border-radius: 10px;
    background: #b4befe;
    color: #1e1e2e;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .mini:disabled {
    opacity: 0.55;
  }

  .mini.ghost {
    background: none;
    border: 1px solid #454a60;
    color: #a6adc8;
  }

  .add-here {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    margin-top: 10px;
    background: none;
    border: 1px dashed #45475a;
    border-radius: 10px;
    color: #6c7086;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .add-here:hover {
    color: #cdd6f4;
    border-color: #585b70;
  }

  .form-error {
    color: #f38ba8;
    font-size: 12px;
    margin: 10px 0 0;
  }

  .note {
    color: #6c7086;
    font-size: 12px;
    line-height: 1.45;
    margin: 14px 0 0;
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
      /* no bottom bar above this width */
      padding: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
  }
</style>
