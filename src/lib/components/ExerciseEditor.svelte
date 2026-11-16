<script>
  import { createEventDispatcher } from 'svelte';
  import { base } from '$app/paths';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import { notifyWorkoutsChanged } from '$lib/stores/sync.js';

  // Seeded from the drill-down's own exercise row rather than fetched again: the card is
  // already showing this exercise, and a second source of truth could disagree with it.
  export let exercise = null;
  export let categories = [];

  const dispatch = createEventDispatcher();

  let name = '';
  let notes = '';
  let categoryId = '';
  let weightIncrement = '';
  let restSeconds = '';
  let favourite = false;
  // Comes from the row's set_count, and from the server's 409 if that goes stale while
  // the sheet is open. It is what decides whether Delete is on offer at all.
  let setCount = 0;
  // From the row's archived_at: it is the only way into a row the library is hiding, so
  // it is also the only thing that decides whether Unarchive or Archive is the offer.
  let archived = false;
  let saving = false;
  let error = '';
  // 'archive' | 'delete' | null: which destructive step ConfirmDialog is asking about.
  let asking = null;

  // Only re-seed for a different exercise. Saving refreshes the drill-down, which hands
  // us a brand new object for the same row, and re-seeding on that would undo whatever
  // is typed since.
  let seededFor = null;
  $: if (exercise && seededFor !== exercise.id) reseed();

  function reseed() {
    seededFor = exercise.id;
    name = exercise.name || '';
    notes = exercise.notes || '';
    categoryId = exercise.category_id == null ? '' : String(exercise.category_id);
    weightIncrement = exercise.weight_increment == null ? '' : String(exercise.weight_increment);
    restSeconds = exercise.default_rest_seconds == null ? '' : String(exercise.default_rest_seconds);
    favourite = !!exercise.is_favourite;
    setCount = exercise.set_count || 0;
    archived = !!exercise.archived_at;
    error = '';
  }

  function num(value) {
    if (value === '' || value === null) return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;
  }

  async function save() {
    if (!name.trim()) {
      error = 'An exercise needs a name.';
      return;
    }
    saving = true;
    error = '';
    try {
      const res = await fetch(`${base}/api/workout/exercises/${exercise.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // Every field every time. The PATCH assigns notes and the two numbers straight
        // through (only name and favourite are COALESCEd), so leaving one out is the
        // same as clearing it.
        body: JSON.stringify({
          name: name.trim(),
          categoryId: categoryId === '' ? null : Number(categoryId),
          notes: notes.trim() || null,
          weightIncrement: num(weightIncrement),
          defaultRestSeconds: num(restSeconds),
          // 1/0, not true/false: updateExercise binds this straight to SQLite, which
          // refuses booleans, so a real boolean 500s the request.
          isFavourite: favourite ? 1 : 0,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        error = data.error || 'Could not save that.';
        return;
      }
      dispatch('changed');
      notifyWorkoutsChanged();
      dispatch('close');
    } catch (e) {
      error = 'Could not reach the server.';
    } finally {
      saving = false;
    }
  }

  async function remove(kind) {
    asking = null;
    try {
      const res = await fetch(
        `${base}/api/workout/exercises/${exercise.id}`,
        kind === 'delete'
          ? { method: 'DELETE' }
          : {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: kind === 'unarchive' ? 'unarchive' : 'archive' }),
            },
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        // Sets landed while this sheet was open, so the row is no longer deletable. The
        // server's own sentence is the useful one, so it goes up instead of a failure.
        setCount = data.sets ?? setCount;
        error = data.error || 'exercise has logged sets — archive it instead';
        return;
      }
      if (!res.ok) {
        error =
          data.error ||
          (kind === 'delete' ? 'Could not delete it.' : kind === 'unarchive' ? 'Could not bring it back.' : 'Could not archive it.');
        return;
      }
      // All three take this card out from under the user: archive and delete leave the
      // library, unarchive returns the row to a scope the list may not be showing. Either
      // way the caller closes the drill-down rather than leaving it on a vanished row.
      notifyWorkoutsChanged();
      dispatch('gone');
    } catch (e) {
      error = 'Could not reach the server.';
    }
  }
</script>

<div class="scrim" role="presentation" on:click={() => dispatch('close')}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Edit exercise" on:click|stopPropagation>
    <p class="sheet-title">Edit exercise</p>

    <form on:submit|preventDefault={save}>
      <label>
        Name
        <input type="text" bind:value={name} placeholder="Exercise name" autofocus />
      </label>

      <label>
        Category
        <select bind:value={categoryId}>
          <option value="">No category</option>
          {#each categories as cat (cat.id)}
            <option value={String(cat.id)}>{cat.name}</option>
          {/each}
        </select>
      </label>

      <label>
        Notes
        <textarea rows="3" bind:value={notes} placeholder="cue, setup, what to feel"></textarea>
      </label>

      <div class="row2">
        <label>
          Weight step
          <input type="number" min="0" step="0.5" bind:value={weightIncrement} placeholder="kg" />
        </label>
        <label>
          Rest (s)
          <input type="number" min="0" step="5" bind:value={restSeconds} placeholder="settings" />
        </label>
      </div>

      <button
        class="toggle"
        class:on={favourite}
        type="button"
        role="switch"
        aria-checked={favourite}
        on:click={() => (favourite = !favourite)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill={favourite ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="12 3 14.8 9 21.5 9.8 16.5 14.2 17.9 21 12 17.6 6.1 21 7.5 14.2 2.5 9.8 9.2 9"></polygon>
        </svg>
        Favourite
      </button>

      {#if error}
        <p class="form-error">{error}</p>
      {/if}

      <div class="actions">
        <button class="cancel-btn" type="button" on:click={() => dispatch('close')}>Cancel</button>
        <button class="submit-btn" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </form>

    <p class="section-title">{archived ? 'Archived' : 'Remove'}</p>
    <div class="danger-row">
      {#if archived}
        <!-- no confirm: it is idempotent, keeps every set, and Archive is the way back out
             of it, so a dialog here is only a tax on undoing the mistake -->
        <button class="restore-btn" type="button" on:click={() => remove('unarchive')}>Unarchive</button>
      {:else}
        <button class="danger-btn" type="button" on:click={() => (asking = 'archive')}>Archive</button>
      {/if}
      {#if !setCount}
        <button class="danger-btn" type="button" on:click={() => (asking = 'delete')}>Delete</button>
      {/if}
    </div>
    {#if archived}
      <p class="note">
        {setCount ? `${plural(setCount, 'set')} kept while it is out of the library. ` : 'Nothing has ever been logged with it. '}Unarchiving puts it back where it was.
      </p>
    {:else if setCount}
      <p class="note">{plural(setCount, 'set')} logged with it, so it can only be archived. The history stays either way.</p>
    {:else}
      <p class="note">Deleting erases the exercise and its target. Archiving keeps the sets and hides the row.</p>
    {/if}
  </div>
</div>

<ConfirmDialog
  open={asking === 'archive'}
  title="Archive this exercise?"
  body={
    `“${name.trim() || 'this exercise'}” leaves the library and the exercise picker. The sets you logged with it stay in your history.`
  }
  confirmLabel="Archive"
  on:cancel={() => (asking = null)}
  on:confirm={() => remove('archive')}
/>

<ConfirmDialog
  open={asking === 'delete'}
  title="Delete this exercise?"
  body={`“${name.trim() || 'this exercise'}” has no logged sets, so nothing is kept. This cannot be undone.`}
  confirmLabel="Delete"
  on:cancel={() => (asking = null)}
  on:confirm={() => remove('delete')}
/>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    /* Under the bottom bar's 100, and under ConfirmDialog's 60, so the sheet can ask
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

  input,
  textarea,
  select {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 10px 12px;
    color: #cdd6f4;
    font-size: 14px;
    font-family: inherit;
    min-height: 44px;
    resize: vertical;
  }

  textarea {
    min-height: 64px;
  }

  input:focus,
  textarea:focus,
  select:focus {
    outline: none;
    border-color: #b4befe;
  }

  .row2 {
    display: flex;
    gap: 8px;
  }

  .row2 label {
    flex: 1;
    min-width: 0; /* a number input will not shrink under its own digits otherwise */
  }

  .row2 input {
    width: 100%;
    min-width: 0;
  }

  .toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    background: #2a2e3f;
    border: 1px solid #454a60;
    border-radius: 10px;
    color: #6c7086;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .toggle.on {
    color: #f9e2af;
    border-color: #f9e2af;
  }

  .form-error {
    color: #f38ba8;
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

  /* Unarchive gives something back, so it borrows the blue the Save button already uses
     rather than inventing a third kind of button. */
  .restore-btn {
    flex: 1;
    min-height: 44px;
    background: none;
    border: 1px solid #454a60;
    border-radius: 10px;
    color: #b4befe;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .restore-btn:hover {
    border-color: #b4befe;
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
  }
</style>
