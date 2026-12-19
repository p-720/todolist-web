<script>
  import { onMount } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { daysText, daysUntil, progress } from '$lib/goal-math.js';

  export let onOpen = null;

  let goals = [];
  const today = dayjs().format('YYYY-MM-DD');

  async function load() {
    try {
      const res = await fetch(`${base}/api/goals`);
      const all = await res.json();
      goals = all
        .filter((g) => g.status === 'active')
        .sort((a, b) => {
          const aOver = a.due_date < today;
          const bOver = b.due_date < today;
          if (aOver !== bOver) return aOver ? -1 : 1;
          return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
        });
    } catch {
      goals = [];
    }
  }

  $: next = goals[0] ?? null;
  $: moreCount = Math.max(0, goals.length - 1);
  $: pct =
    next?.type === 'numbered'
      ? Math.round(progress(next.current_value, next.start_value ?? next.current_value, next.target_value) * 100)
      : 0;

  onMount(() => {
    load();
    const onSync = () => load();
    window.addEventListener('sync:goals', onSync);
    return () => window.removeEventListener('sync:goals', onSync);
  });
</script>

<div class="goals-mini">
  {#if next}
    <div class="g-label">
      <span>Next goal</span>
      <span class="fine" class:overdue={next.due_date < today}>
        {daysText(daysUntil(today, next.due_date))}
      </span>
    </div>
    <div class="g-title">{next.title}</div>
    {#if next.type === 'numbered'}
      <div class="g-bar"><i style="width: {pct}%"></i></div>
      <div class="g-meta"><b>{pct}%</b><span>{next.current_value} of {next.target_value}</span></div>
    {:else}
      <div class="g-meta"><span class="g-note">{next.description || 'No numeric target'}</span></div>
    {/if}
    <button class="g-foot" on:click={() => onOpen?.()}>
      {#if moreCount > 0}
        {moreCount} more active {moreCount === 1 ? 'goal' : 'goals'}
      {:else}
        View all goals
      {/if}
    </button>
  {:else}
    <div class="g-label"><span>Next goal</span></div>
    <div class="g-title g-empty">No active goals</div>
    <button class="g-foot" on:click={() => onOpen?.()}>Open goals</button>
  {/if}
</div>

<style>
  .goals-mini {
    display: flex;
    flex-direction: column;
    height: 112px;
    padding: 11px 12px;
    background: var(--c-panel, #232636);
    border: 1px solid var(--c-line2, #2f3347);
    border-radius: 14px;
    box-shadow: 0 8px 20px rgba(4, 6, 12, 0.15);
    overflow: hidden;
    min-width: 0;
  }

  .g-label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    flex: none;
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.15em;
    text-transform: uppercase;
    color: var(--c-muted, #70778d);
    white-space: nowrap;
  }

  .g-label .fine {
    letter-spacing: 0.04em;
    font-weight: 600;
    color: var(--c-faint, #5f6579);
    text-transform: none;
    font-size: 9px;
  }

  .g-label .fine.overdue {
    color: #f38ba8;
  }

  .g-title {
    flex: none;
    font-family: 'IBM Plex Serif', Georgia, serif;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.25;
    letter-spacing: -0.02em;
    color: var(--c-ink, #e6e9f2);
    margin: 0 0 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .g-title.g-empty {
    color: var(--c-muted, #70778d);
    font-size: 12.5px;
  }

  .g-bar {
    height: 5px;
    border-radius: 99px;
    background: var(--c-line2, #232736);
    overflow: hidden;
    flex: none;
  }

  .g-bar i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, var(--c-accent, #cba6f7), var(--c-mint, #a6e3a1));
  }

  .g-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    margin-top: 6px;
    flex: none;
    font-size: 9px;
    color: var(--c-muted, #70778d);
  }

  .g-meta b {
    font-family: 'IBM Plex Serif', Georgia, serif;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.03em;
    color: var(--c-mint, #a6e3a1);
  }

  .g-meta span {
    white-space: nowrap;
  }

  .g-meta .g-note {
    white-space: normal;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .g-foot {
    margin-top: auto;
    padding: 5px 0 0;
    border: none;
    border-top: 1px solid var(--c-line2, #232736);
    background: none;
    width: 100%;
    text-align: left;
    font-family: inherit;
    font-size: 8.5px;
    font-weight: 600;
    color: var(--c-muted, #70778d);
    cursor: pointer;
    flex: none;
  }

  .g-foot:hover {
    color: var(--c-accent, #cba6f7);
  }
</style>
