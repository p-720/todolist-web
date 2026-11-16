<script>
  import { createEventDispatcher } from 'svelte';
  import { base } from '$app/paths';
  import { notifyWorkoutsChanged } from '$lib/stores/sync.js';

  export let categories = [];

  const dispatch = createEventDispatcher();

  let name = '';
  let notes = '';
  let categoryId = '';
  let restSeconds = '';
  let saving = false;
  let error = '';

  function num(value) {
    if (value === '' || value === null) return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  async function create() {
    if (!name.trim()) {
      error = 'An exercise needs a name.';
      return;
    }
    saving = true;
    error = '';
    try {
      const res = await fetch(`${base}/api/workout/exercises`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          categoryId: categoryId === '' ? null : Number(categoryId),
          notes: notes.trim() || null,
          defaultRestSeconds: num(restSeconds),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The server's own sentence plus the row it means: a bare "already exists" reads
        // as a bug when that row is archived, and so is not on the screen you are on.
        error = data.existing
          ? `${data.error} — “${data.existing.name}”${data.existing.archived ? ' (archived)' : ''}`
          : data.error || 'Could not create that.';
        // Deliberately no field clearing: what you typed is exactly the thing to fix.
        return;
      }
      notifyWorkoutsChanged();
      dispatch('created', { id: data.id, name: name.trim() });
      dispatch('close');
    } catch (e) {
      error = 'Could not reach the server.';
    } finally {
      saving = false;
    }
  }
</script>

<div class="scrim" role="presentation" on:click={() => dispatch('close')}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="New exercise" on:click|stopPropagation>
    <p class="sheet-title">New exercise</p>

    <form on:submit|preventDefault={create}>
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

      <label>
        Rest (s)
        <input type="number" min="0" step="5" bind:value={restSeconds} placeholder="settings" />
      </label>

      {#if error}
        <p class="form-error">{error}</p>
      {/if}

      <div class="actions">
        <button class="cancel-btn" type="button" on:click={() => dispatch('close')}>Cancel</button>
        <button class="submit-btn" type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create'}</button>
      </div>
    </form>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    /* Under the bottom bar's 100, same layer any other workout sheet asks from. */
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
