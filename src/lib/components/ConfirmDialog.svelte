<script>
  import { createEventDispatcher } from 'svelte';

  // Native confirm() is browser chrome: it cannot say which set count it means, cannot
  // match the app, and cannot survive being embedded. One dialog so the wording and the
  // button label stay with the thing being destroyed.
  export let open = false;
  export let title = '';
  export let body = '';
  export let confirmLabel = 'Delete';

  const dispatch = createEventDispatcher();
</script>

{#if open}
  <div class="scrim" role="presentation" on:click={() => dispatch('cancel')}>
    <div class="dialog" role="alertdialog" aria-modal="true" aria-label={title}>
      <p class="title">{title}</p>
      {#if body}<p class="body">{body}</p>{/if}
      <div class="actions">
        <button class="ghost" on:click={() => dispatch('cancel')}>Cancel</button>
        <button class="danger" data-testid="confirm-yes" on:click={() => dispatch('confirm')}>{confirmLabel}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgba(17, 18, 27, 0.72);
  }

  .dialog {
    width: min(380px, 100%);
    padding: 18px;
    background: #20212e;
    border: 1px solid #454a60;
    border-radius: 14px;
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.45);
  }

  .title {
    margin: 0;
    color: #e6e9f5;
    font-size: 16px;
    font-weight: 600;
  }

  .body {
    margin: 8px 0 0;
    color: #a6adc8;
    font-size: 13px;
    line-height: 1.45;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 18px;
  }

  .actions button {
    min-width: 84px;
    padding: 9px 14px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .ghost {
    background: none;
    border: 1px solid #454a60;
    color: #a6adc8;
  }

  .danger {
    background: #f38ba8;
    border: 1px solid #f38ba8;
    color: #1e1e2e;
  }
</style>
