<script>
  import { createEventDispatcher, onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { send } from '$lib/stores/sync.js';

  const dispatch = createEventDispatcher();

  export let editingHabit = null;

  let description = editingHabit?.description || '';
  let habitType = editingHabit?.habit_type || 'timer';
  let minValue = editingHabit?.min_value?.toString() || '';
  let groupId = editingHabit?.group_id || '';
  let groups = [];
  // The select only knows three kinds, and a kind it doesn't match renders blank, so an
  // unknown one falls back to anchor rather than leaving the row with no wording.
  const KINDS = new Set(['anchor', 'pearl', 'while']);
  let prompts = (editingHabit?.prompts || []).map((p) => ({
    id: p.id ?? null,
    kind: KINDS.has(p.kind) ? p.kind : 'anchor',
    text: p.text || '',
  }));

  function addPrompt() {
    prompts = [...prompts, { id: null, kind: 'anchor', text: '' }];
  }

  function removePrompt(i) {
    prompts = prompts.filter((_, idx) => idx !== i);
  }

  onMount(async () => {
    window._dialogCount = (window._dialogCount || 0) + 1;
    document.querySelectorAll('[draggable="true"]').forEach(el => {
      el.dataset.wasDraggable = el.draggable;
      el.draggable = false;
    });
    const res = await fetch(`${base}/api/groups`);
    groups = await res.json();
    if (!groupId) {
      const general = groups.find(g => g.name === 'General');
      groupId = general?.id ?? (groups[0]?.id || '');
    }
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

  async function submit() {
    if (!description.trim()) return;

    const body = {
      description: description.trim(),
      habitType,
      minValue: minValue ? Number(minValue) : null,
      groupId: groupId ? Number(groupId) : null,
      // empty rows are dropped here rather than server-side: typing then clearing a
      // row is an ordinary way to change your mind, not a prompt to store
      prompts: prompts
        .filter((p) => p.text.trim())
        .map((p) => ({ id: p.id, kind: p.kind, text: p.text.trim() })),
    };

    const url = editingHabit ? `${base}/api/habits/${editingHabit.id}` : `${base}/api/habits`;
    const method = editingHabit ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      send({ type: 'habits:update' });
      dispatch('added');
    }
  }
</script>

<div class="overlay" on:click={() => dispatch('close')}></div>
<div class="dialog">
  <h2>{editingHabit ? 'Edit Habit' : 'Add Habit'}</h2>

  <label>
    Name
    <input type="text" bind:value={description} placeholder="e.g. Exercise, Read, Code..." />
  </label>

  <label>
    Type
    <select bind:value={habitType}>
      <option value="timer">Timer (Pomodoro)</option>
      <option value="boolean">Yes / No</option>
      <option value="number">Number</option>
    </select>
  </label>

  {#if habitType === 'number'}
    <label>
      Min value (target)
      <input type="number" bind:value={minValue} placeholder="optional" />
    </label>
  {/if}

  <label>
    Group
    <select bind:value={groupId}>
      {#each groups as group}
        <option value={group.id}>{group.name}</option>
      {/each}
    </select>
  </label>

  <div class="prompts">
    <div class="prompts-head">
      <span>Prompts</span>
      <span class="optional">optional</span>
    </div>
    {#each prompts as prompt, i}
      <div class="prompt-row">
        <select bind:value={prompt.kind} aria-label="Prompt kind">
          <option value="anchor">After I</option>
          <option value="pearl">If</option>
          <option value="while">While</option>
        </select>
        <input
          type="text"
          bind:value={prompt.text}
          placeholder={prompt.kind === 'pearl'
            ? 'I read a negative comment'
            : prompt.kind === 'while'
              ? 'I cook dinner'
              : 'open my laptop'}
          aria-label="Prompt text"
        />
        <button type="button" class="prompt-remove" on:click={() => removePrompt(i)} aria-label="Remove prompt">×</button>
      </div>
    {/each}
    <button type="button" class="add-prompt" on:click={addPrompt}>+ Add prompt</button>
  </div>

  <div class="actions">
    <button class="cancel-btn" on:click={() => dispatch('close')}>Cancel</button>
    <button class="submit-btn" on:click={submit}>{editingHabit ? 'Save' : 'Add'}</button>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    z-index: 200;
    pointer-events: auto;
  }

  .dialog {
    position: fixed;
    bottom: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 100%;
    max-width: 420px;
    background: #232636;
    border: 1px solid #363a4f;
    border-bottom: none;
    border-radius: 16px 16px 0 0;
    padding: 20px;
    padding-bottom: calc(20px + env(safe-area-inset-bottom, 0px));
    z-index: 201;
    pointer-events: auto;
    /* the sheet is fixed-position with no scroll of its own, so a few prompts on a
       390px phone would push the Add button past the keyboard */
    max-height: 88vh;
    overflow-y: auto;
  }

  h2 {
    font-size: 16px;
    color: #cdd6f4;
    margin-bottom: 16px;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 12px;
  }

  input, select {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 10px 12px;
    color: #cdd6f4;
    font-size: 14px;
  }

  input:focus, select:focus {
    outline: none;
    border-color: #b4befe;
  }

  .prompts {
    margin-bottom: 12px;
  }

  .prompts-head {
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: 13px;
    color: #cdd6f4;
    margin-bottom: 6px;
  }

  .optional {
    font-size: 11px;
    color: #6c7086;
  }

  .prompt-row {
    display: flex;
    gap: 6px;
    margin-bottom: 6px;
  }

  .prompt-row select {
    flex: 0 0 84px;
    padding: 8px 6px;
    font-size: 13px;
  }

  .prompt-row input {
    flex: 1;
    min-width: 0;
    padding: 8px 10px;
    font-size: 13px;
  }

  .prompt-remove {
    flex: 0 0 auto;
    background: transparent;
    border: none;
    color: #6c7086;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    padding: 0 4px;
  }

  .prompt-remove:hover {
    color: #f38ba8;
  }

  .add-prompt {
    background: transparent;
    border: 1px dashed #454a60;
    border-radius: 8px;
    color: #a6adc8;
    font-size: 12px;
    padding: 7px 10px;
    cursor: pointer;
    width: 100%;
  }

  .add-prompt:hover {
    border-color: #b4befe;
    color: #b4befe;
  }

  .actions {
    display: flex;
    gap: 8px;
    margin-top: 16px;
  }

  .cancel-btn, .submit-btn {
    flex: 1;
    border: none;
    border-radius: 10px;
    padding: 12px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .cancel-btn {
    background: #363a4f;
    color: #6c7086;
  }

  .submit-btn {
    background: #b4befe;
    color: #1e1e2e;
  }

  @media (min-width: 900px) {
    .dialog {
      top: 50%;
      bottom: auto;
      transform: translate(-50%, -50%);
      border-radius: 16px;
      border-bottom: 1px solid #363a4f;
      max-width: 460px;
      padding-bottom: 20px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
  }
</style>
