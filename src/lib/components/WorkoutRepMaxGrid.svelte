<script>
  import { createEventDispatcher } from 'svelte';
  import { kg } from '$lib/format.js';

  export let rows = [];
  export let estimated = false;
  export let cap = 12;

  const dispatch = createEventDispatcher();

  // Columns run 1RM…capRM, but stop at the widest rep count anyone reached: twelve
  // columns with four blank ones at the end reads as missing data, not as a cap.
  $: reach = rows.reduce((m, r) => Math.max(m, r.max_reps || 0), 0);
  $: columns = Array.from({ length: Math.min(cap, reach) }, (_, i) => i + 1);
  $: over = columns.length;

  // One pass into render-ready rows, so the markup stays a single nested each over
  // columns and every cell knows which rep count it is.
  $: view = rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.category_color || '#6c7086',
    e1rm: r.best_e1rm,
    maxReps: r.max_reps || 0,
    // the cap is a screen constraint, so the row has to admit what it is hiding
    more: (r.max_reps || 0) > over,
    cells: columns.map((n) => r.rep_max?.[n] ?? null),
  }));

  // clamp() rather than a media query for the name column: the rail appears at 1360px
  // and takes width the viewport still counts, so a vw step would jump at the wrong place.
  $: template = `clamp(112px, 16vw, 190px) repeat(${columns.length}, minmax(38px, 1fr)) minmax(52px, 76px)`;
</script>

{#if rows.length}
  <div class="grid-scroll">
    <div class="grid" style="grid-template-columns: {template}">
      <span class="g-head g-name-head">Exercise</span>
      {#each columns as n (n)}
        <span class="g-head" data-reps={n}>{n}RM</span>
      {/each}
      <span class="g-head g-e1rm-head">e1RM</span>

      {#each view as row (row.id)}
        <button
          class="g-name"
          data-exercise={row.id}
          title={`${row.name} — open its history`}
          on:click={() => dispatch('open', row.id)}
        >
          <span class="dot" style="background: {row.color}"></span>
          <span class="g-name-text">{row.name}</span>
          <!-- the cap hides rep counts, so the row says how many it is holding back. A
               marker glyph alone would look like a number that got cut off. -->
          {#if row.more}
            <span class="g-badge" title={`${row.name} reaches ${row.maxReps} reps — open it for the rest`}>+{row.maxReps - over}</span>
          {/if}
        </button>

        {#each row.cells as cell, i (i)}
          {#if cell}
            <button
              class="g-cell"
              class:faded={cell.superseded}
              class:projected={estimated}
              data-exercise={row.id}
              data-reps={columns[i]}
              title={`${row.name} · ${columns[i]}RM · ${kg(cell.weight)}`}
              on:click={() => dispatch('open', row.id)}
            >{cell.weight}</button>
          {:else}
            <span class="g-cell empty" data-exercise={row.id} data-reps={columns[i]}>–</span>
          {/if}
        {/each}

        <!-- the anchor every row of the ladder is measured against, pinned to the right
             edge so it survives the phone's horizontal scroll -->
        <span class="g-e1rm" title={`${row.name} · ${kg(row.e1rm)} best estimated 1RM`}>{kg(row.e1rm)}</span>
      {/each}
    </div>
  </div>

  <p class="g-note">
    {#if estimated}
      Projected from your best estimated 1RM — none of these are weights you logged.
    {:else}
      Faded where a higher rep count has already lifted as much or more.
    {/if}
    {#if reach > over}
      +N on a row means its ladder runs N rep maxes past {over}RM — open it for the rest.
    {/if}
  </p>
{:else}
  <p class="g-note">Nothing logged in that category yet.</p>
{/if}

<style>
  .grid-scroll {
    /* the ladder is wider than a phone, so it scrolls sideways instead of shrinking the
       numbers below the point where 4.97 stops reading as a weight */
    overflow-x: auto;
    overscroll-behavior-x: contain;
    padding-bottom: 2px;
  }

  .grid {
    display: grid;
    gap: 4px;
    align-items: stretch;
  }

  .g-head {
    min-width: 0;
    text-align: center;
    color: #6c7086;
    font-size: 10px;
    font-weight: 600;
    padding: 2px 0 4px;
  }

  .g-name-head {
    position: sticky;
    left: 0;
    z-index: 3;
    background: #1e1e2e;
    text-align: left;
    padding-left: 2px;
  }

  .g-e1rm-head {
    position: sticky;
    right: 0;
    z-index: 3;
    background: #1e1e2e;
    color: #6c7086;
  }

  .g-name {
    position: sticky;
    left: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 0 8px 0 2px;
    background: #1e1e2e;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    /* the tiles slide under both sticky columns, so the edge of each has to be drawn */
    box-shadow: 6px 0 6px -6px #11131f;
  }

  .g-name-text {
    flex: 1;
    min-width: 0;
    color: #cdd6f4;
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Counted rather than a "⋯": next to a half-scrolled tile of numbers an ellipsis reads
     as a weight that got cut off, which is the one thing this screen cannot look like. */
  .g-badge {
    flex: none;
    color: #6c7086;
    font-size: 11px;
    font-weight: 600;
  }

  .g-name:hover .g-name-text {
    color: #b4befe;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  /* The same tile language as .repmax-cell in the exercise card: dark fill, 8px radius,
     faded when a higher rep count already lifted the same or more. */
  .g-cell {
    min-width: 0;
    min-height: 34px;
    padding: 0 3px;
    background: #2a2e3f;
    border: 1px solid #363a4f;
    border-radius: 8px;
    color: #e6e9f5;
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    white-space: nowrap;
    cursor: pointer;
    transition: border-color 150ms;
  }

  .g-cell:hover {
    border-color: #7f849c;
  }

  .g-cell.faded {
    opacity: 0.45;
  }

  /* A projection has to look different, not just sit in a caption: purple, dashed edge,
     so a number you never lifted cannot be read as one you did. The smaller face is for
     the two-decimal projections, which are wider than anything actually logged. */
  .g-cell.projected {
    color: #cba6f7;
    border-style: dashed;
    border-color: #cba6f755;
    font-size: 11px;
  }

  .g-cell.empty {
    background: transparent;
    border: 1px dashed #2f3347;
    color: #45475a;
    cursor: default;
  }

  .g-e1rm {
    position: sticky;
    right: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-height: 34px;
    padding: 0 2px;
    background: #1e1e2e;
    color: #cba6f7;
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    box-shadow: -6px 0 6px -6px #11131f;
  }

  .g-note {
    color: #6c7086;
    font-size: 12px;
    padding: 8px 2px 0;
  }

  @media (min-width: 900px) {
    .g-head {
      font-size: 11px;
      padding-bottom: 6px;
    }

    .g-name {
      min-height: 40px;
    }

    .g-cell {
      min-height: 40px;
      font-size: 13px;
      border-radius: 10px;
    }

    /* the projections keep the smaller face at every width: they are the widest numbers
       the grid ever draws, and a squeezed column must not clip "20.53" down to "20.5" */
    .g-cell.projected {
      font-size: 12px;
    }

    .g-e1rm {
      min-height: 40px;
      font-size: 13px;
    }

    .g-note {
      font-size: 13px;
    }
  }
</style>
