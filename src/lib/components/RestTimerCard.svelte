<script>
  import { nudgeRest, restProgress, restState, stopRest } from '$lib/stores/rest.js';

  // 'bar' = the sticky bottom bar on a phone, 'rail' = the same controls as a
  // compact card in the desktop sidebar. Same store either way: this component
  // has no clock of its own, so both can be mounted at once.
  export let variant = 'bar';

  function mmss(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  }
</script>

{#if $restState.status !== 'idle'}
  <div class="rest" class:rail={variant === 'rail'}>
    <div class="rest-bar"><div class="rest-fill" style="width: {$restProgress * 100}%"></div></div>
    <div class="rest-row">
      <span class="rest-time">{mmss($restState.remaining)}<span class="rest-label">rest</span></span>
      <span class="rest-tools">
        <button class="mini" on:click={() => nudgeRest(-30)}>−30s</button>
        <button class="mini" on:click={() => nudgeRest(30)}>+30s</button>
        <button class="mini" on:click={stopRest}>✕</button>
      </span>
    </div>
  </div>
{/if}

<style>
  .rest {
    position: sticky;
    bottom: 0;
    background: #1e1e2e;
    border: 1px solid #363a4f;
    border-radius: 12px;
    padding: 8px 10px;
    margin-top: 10px;
  }

  .rest.rail {
    position: static;
    margin-top: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--c-panel, #1e1e2e);
    border-color: var(--c-line2, #363a4f);
    border-radius: 16px;
    padding: 12px 14px;
  }

  .rail .rest-time {
    color: var(--c-ink, #e6e9f5);
  }

  .rail .mini {
    flex: 1;
    background: var(--c-panel2, #2a2e3f);
    border-color: var(--c-line, #363a4f);
    color: var(--c-ink2, #cdd6f4);
  }

  .rest-bar {
    height: 4px;
    background: #2a2e3f;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 6px;
  }

  .rail .rest-bar {
    margin-bottom: 0;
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

  .rail .rest-row {
    align-items: stretch;
    gap: 8px;
  }

  .rest-time {
    color: #e6e9f5;
    font-size: 18px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .rail .rest-time {
    font-size: 20px;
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

  .rail .rest-tools {
    flex: 1;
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

  .rail .mini {
    flex: 1;
  }
</style>
