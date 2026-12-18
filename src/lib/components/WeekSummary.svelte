<script>
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import dayjs from 'dayjs';
  import { weekDataStore } from '$lib/stores/timer.js';

  export let habitsStore;

  let summary = '';
  let totalDone = 0;
  let perfectDays = 0;
  let rate = 0;
  let days = [];
  let weekLabel = '';

  function isDone(habit, row) {
    if (!row) return false;
    if (habit.habit_type === 'timer') return (row.duration_seconds || 0) > 0;
    if (habit.habit_type === 'boolean') return true;
    if (habit.habit_type === 'number') return (row.value ?? 0) >= (habit.min_value || 0);
    return false;
  }

  function computeSummary() {
    const allRows = get(weekDataStore);
    const habits = get(habitsStore);
    const totalHabits = habits.length;

    const today = dayjs();
    const monday = today.subtract((today.day() + 6) % 7, 'day');
    const todayIndex = (today.day() + 6) % 7;
    weekLabel = `${monday.format('D MMM')} – ${monday.add(6, 'day').format('D MMM')}`;

    const byDate = new Map();
    for (const row of allRows) {
      if (!byDate.has(row.date)) byDate.set(row.date, []);
      byDate.get(row.date).push(row);
    }

    const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const nextDays = [];
    let doneTotal = 0;
    let perfect = 0;

    for (let i = 0; i < 7; i++) {
      const date = monday.add(i, 'day').format('YYYY-MM-DD');
      const rows = byDate.get(date) || [];
      let count = 0;
      for (const habit of habits) {
        const row = rows.find((r) => r.habit_id === habit.id);
        if (isDone(habit, row)) count++;
      }

      doneTotal += count;
      if (totalHabits > 0 && count === totalHabits) perfect++;

      const height = totalHabits > 0 ? Math.round((count / totalHabits) * 100) : 0;
      const doneText = count === totalHabits && totalHabits > 0
        ? `all ${totalHabits} habits done`
        : `${count} of ${totalHabits} habits done`;

      nextDays.push({
        letter: ['M', 'T', 'W', 'T', 'F', 'S', 'S'][i],
        name: names[i],
        count,
        height: count > 0 ? Math.max(8, height) : 0,
        title: `${names[i]}: ${doneText}`,
        today: i === todayIndex,
      });
    }

    days = nextDays;
    totalDone = doneTotal;
    perfectDays = perfect;
    const elapsedDays = todayIndex + 1;
    rate = totalHabits > 0 ? Math.round((doneTotal / (totalHabits * elapsedDays)) * 100) : 0;
    summary = `${doneTotal} habits done, ${perfect} perfect ${perfect === 1 ? 'day' : 'days'}, ${rate}% completion`;
  }

  $: if ($habitsStore.length > 0) computeSummary();

  onMount(() => {
    return weekDataStore.subscribe(() => {
      if ($habitsStore.length > 0) computeSummary();
    });
  });
</script>

{#if summary}
  <div class="week-summary">{summary}</div>

  <div class="week-card">
    <div class="week-card-head">
      <span class="week-label">This week</span>
      <span class="week-range">{weekLabel}</span>
    </div>
    <div class="week-body">
      <div class="week-copy">
        <div class="week-pct">{rate}<small>%</small></div>
        <p><b>{totalDone} done</b> · {perfectDays} perfect {perfectDays === 1 ? 'day' : 'days'}</p>
      </div>
      <div class="week-bars" aria-hidden="true">
        {#each days as day}
          <div class="week-bar" title={day.title}>
            <div class="week-bar-col">
              <div
                class="week-bar-fill"
                class:is-today={day.today}
                class:is-empty={day.height === 0}
                style="height: {day.height}%"
              ></div>
            </div>
            <span class:is-today={day.today}>{day.letter}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .week-summary {
    font-size: 11px;
    color: var(--c-muted, #6c7086);
    padding: 6px 12px;
    text-align: center;
  }

  .week-card {
    display: none;
  }

  @media (min-width: 900px) {
    .week-summary {
      display: none;
    }

    .week-card {
      display: block;
      height: 132px;
      padding: 14px 15px 13px;
      background: var(--c-panel, #232636);
      border: 1px solid var(--c-line2, #2f3347);
      border-radius: 16px;
      box-shadow: 0 10px 24px rgba(4, 6, 12, 0.18);
      overflow: hidden;
      min-width: 0;
    }

    .week-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 9px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.15em;
      text-transform: uppercase;
      color: var(--c-muted, #6c7086);
      white-space: nowrap;
    }

    .week-range {
      letter-spacing: 0.04em;
      font-weight: 600;
      font-size: 9.5px;
      text-transform: none;
      color: var(--c-faint, #5f6579);
    }

    .week-body {
      display: flex;
      align-items: flex-end;
      gap: 12px;
      height: 80px;
    }

    .week-copy {
      flex: none;
      width: 106px;
    }

    .week-pct {
      font-family: 'IBM Plex Serif', Georgia, serif;
      font-size: 29px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: -0.04em;
      color: var(--c-ink, #e6e9f2);
      font-variant-numeric: tabular-nums;
    }

    .week-pct small {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 11px;
      font-weight: 600;
      color: var(--c-muted, #70778d);
      letter-spacing: 0;
      margin-left: 2px;
    }

    .week-copy p {
      margin: 7px 0 0;
      font-size: 9.5px;
      line-height: 1.45;
      color: var(--c-muted, #70778d);
    }

    .week-copy p b {
      color: var(--c-ink2, #a7adc0);
      font-weight: 650;
    }

    .week-bars {
      flex: 1;
      min-width: 0;
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 5px;
      height: 80px;
      align-items: end;
    }

    .week-bar {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
      gap: 5px;
      min-width: 0;
      height: 100%;
    }

    .week-bar-col {
      flex: 1;
      width: 100%;
      display: flex;
      align-items: flex-end;
    }

    .week-bar-fill {
      width: 100%;
      min-height: 4px;
      border-radius: 4px 4px 2px 2px;
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--c-mint, #a6e3a1) 85%, white 15%),
        var(--c-mint-deep, #8ed58a)
      );
      transition: height 300ms ease;
    }

    .week-bar-fill.is-empty {
      background: var(--c-line2, #232736);
    }

    .week-bar-fill.is-today {
      background: var(--c-accent, #cba6f7);
    }

    .week-bar span {
      font-size: 8.5px;
      font-weight: 650;
      color: var(--c-muted, #70778d);
      line-height: 1;
    }

    .week-bar span.is-today {
      color: color-mix(in srgb, var(--c-accent, #cba6f7) 75%, var(--c-ink, #e6e9f2));
      font-weight: 750;
    }
  }
</style>
