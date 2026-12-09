<script>
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { send } from '$lib/stores/sync.js';
  import { isRaise } from '$lib/celebration/tier.js';
  import { anchorFor, celebrate } from '$lib/stores/celebration.js';

  export let habitId;
  export let date;
  export let description;
  export let durationSeconds; // initial seconds from server
  export let habit = null;
  export let onSaved;
  export let onClosed;

  let dialogEl = null;

  let minutes = Math.floor(durationSeconds / 60);
  let seconds = durationSeconds % 60;
  let hasData = durationSeconds > 0;

  onMount(() => {
    window._dialogCount = (window._dialogCount || 0) + 1;
    document.querySelectorAll('[draggable="true"]').forEach(el => {
      el.dataset.wasDraggable = el.draggable;
      el.draggable = false;
    });
  });
  onDestroy(() => {
    window._dialogCount--;
    if (!window._dialogCount) {
      document.querySelectorAll('[data-was-draggable="true"]').forEach(el => {
        el.draggable = true;
        delete el.dataset.wasDraggable;
      });
    }
  });

  async function save() {
    const total = minutes * 60 + seconds;
    if (total === 0) {
      remove();
      return;
    }

    // Replace existing sessions for this date instead of accumulating
    if (hasData) {
      await fetch(`${base}/api/sessions?date=${date}&habitId=${habitId}`, { method: 'DELETE' });
    }

    await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ habitId, date, durationSeconds: total }),
    });
    send({ type: 'sessions:update' });
    window.dispatchEvent(new CustomEvent('sync:sessions'));

    // Hand-entered time is a completion like a stopped run: same ladder, same floor.
    if (isRaise(durationSeconds, total)) {
      celebrate({ habit: habit || { id: habitId, habit_type: 'timer' }, change: { seconds: total, date }, anchor: anchorFor(dialogEl) });
    }

    onSaved();
    onClosed();
  }

  async function remove() {
    await fetch(`${base}/api/sessions?date=${date}&habitId=${habitId}`, { method: 'DELETE' });
    send({ type: 'sessions:update' });
    window.dispatchEvent(new CustomEvent('sync:sessions'));
    onSaved();
    onClosed();
  }
</script>

<div class="overlay" on:click={onClosed} on:keydown={(e) => { if (e.key === 'Escape') onClosed(); if (e.key === 'Enter') { e.preventDefault(); save(); } }}>
  <div class="dialog" bind:this={dialogEl} on:click|stopPropagation>
    <div class="title">{description} — {date}</div>
    {#if hasData}
      <div class="current">Current: {Math.floor(durationSeconds / 60)}m {durationSeconds % 60}s</div>
    {/if}
    <div class="inputs">
      <label>
        Minutes
        <input type="number" bind:value={minutes} min="0" max="999" autofocus on:focus={(e) => e.target.scrollIntoView({ block: 'center' })} />
      </label>
      <label>
        Seconds
        <input type="number" bind:value={seconds} min="0" max="59" />
      </label>
    </div>
    <div class="buttons">
      {#if hasData}
        <button class="btn-remove" on:click={remove}>Remove</button>
      {/if}
      <button class="btn-save" on:click={save}>Save</button>
    </div>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
    pointer-events: auto;
  }

  @media (max-width: 768px) {
    .overlay {
      align-items: flex-start;
      padding-top: 15vh;
    }
  }

  .dialog {
    background: #2a2e3f;
    border-radius: 12px;
    padding: 20px;
    min-width: 280px;
    border: 1px solid #363a4f;
    pointer-events: auto;
  }

  .title {
    font-size: 14px;
    font-weight: 600;
    color: #cdd6f4;
    margin-bottom: 12px;
  }

  .current {
    font-size: 12px;
    color: #a6adc8;
    margin-bottom: 12px;
  }

  .inputs {
    display: flex;
    gap: 12px;
    margin-bottom: 16px;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
    color: #6c7086;
    flex: 1;
  }

  input {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 6px;
    padding: 8px;
    color: #cdd6f4;
    font-size: 14px;
    width: 100%;
  }

  input:focus {
    outline: none;
    border-color: #b4befe;
  }

  .buttons {
    display: flex;
    gap: 8px;
  }

  .btn-save {
    flex: 1;
    background: #a6e3a1;
    color: #1e1e2e;
    border: none;
    border-radius: 8px;
    padding: 10px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-remove {
    background: #f38ba8;
    color: #1e1e2e;
    border: none;
    border-radius: 8px;
    padding: 10px;
    font-weight: 600;
    cursor: pointer;
  }
</style>
