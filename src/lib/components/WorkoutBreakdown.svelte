<script>
  import { grouped } from '$lib/format.js';

  // One SVG donut: the repo has no chart dependency and the slice geometry here is six
  // lines of dasharray, so nothing gets installed for it.
  export let slices = [];
  export let valueSuffix = '';
  export let seriesLabel = 'volume';
  // Set by the caller when a slice has somewhere to go (an exercise's drill-down).
  export let openRow = null;

  const SIZE = 132;
  const MID = SIZE / 2;
  const R = 52;
  const STROKE = 18;
  const C = 2 * Math.PI * R;
  // Two exercises in one category wear one colour, so the wedges need a hairline between
  // them or the donut reads as fewer slices than it has.
  const GAP = 2;

  let hovered = -1;
  // A tap has to do something, or the row would only answer to a mouse: with nothing to
  // open it pins the highlight instead, which is how you find your wedge on a phone.
  let pinned = -1;
  $: shown = hovered >= 0 ? hovered : pinned;

  function toggle(i) {
    pinned = pinned === i ? -1 : i;
  }

  // One circle per slice: a dash exactly as long as its share of the circumference,
  // pushed round to where the last slice ended. The start of the pattern is 3 o'clock,
  // hence the rotate(-90) — a donut should start at 12, not at 3.
  $: ring = buildRing(slices);

  function buildRing(slices) {
    let offset = 0;
    return slices.map((s) => {
      const span = Math.max(0, Math.min(1, s.share)) * C;
      const len = Math.max(0, span - GAP);
      // dash + rest sums to exactly one circumference, or the pattern's period stops
      // being the ring and every offset after the first slice lands in the wrong place.
      const seg = { ...s, len, rest: C - len, offsetDash: (((C - offset - GAP / 2) % C) + C) % C };
      offset += span;
      return seg;
    });
  }

  $: total = slices.reduce((sum, s) => sum + s.value, 0);

  const fmt = (value) => `${grouped(value)}${valueSuffix}`;
  // Rounded for reading, not for adding: eight slices can display 99% or 101% and still
  // be the true shares next to each other.
  const sharePct = (share) => Math.round(share * 100);
</script>

{#if ring.length}
  <div class="donut-wrap">
    <svg viewBox="0 0 {SIZE} {SIZE}" width={SIZE} height={SIZE} class="donut" role="img" aria-label="{seriesLabel} breakdown">
      <circle cx={MID} cy={MID} r={R} fill="none" stroke="#2a2e3f" stroke-width={STROKE} />
      {#each ring as s, i}
        <!-- svelte-ignore a11y-click-events-have-key-events -->
        <!-- svelte-ignore a11y-no-static-element-interactions -->
        <!-- a slice is only a pointer to its legend row, which carries the same number -->
        <circle
          class="slice"
          class:dim={shown >= 0 && shown !== i}
          cx={MID}
          cy={MID}
          r={R}
          fill="none"
          stroke={s.color}
          stroke-width={shown === i ? STROKE + 4 : STROKE}
          stroke-dasharray="{s.len} {s.rest}"
          stroke-dashoffset={s.offsetDash}
          transform="rotate(-90 {MID} {MID})"
          on:mouseenter={() => (hovered = i)}
          on:mouseleave={() => (hovered = -1)}
          on:click={() => toggle(i)}
        ><title>{s.label}: {fmt(s.value)} ({sharePct(s.share)}%)</title></circle>
      {/each}
      <text class="c-num" x={MID} y={MID - 1} text-anchor="middle">{fmt(total)}</text>
      <text class="c-cap" x={MID} y={MID + 15} text-anchor="middle">{seriesLabel}</text>
    </svg>

    <!-- the row is a button because it always does something: with a drill-down under it
         it opens that, and without one it pins the highlight for a screen with no hover -->
    <ul class="legend">
      {#each ring as s, i}
        <li>
          <button
            class="lg"
            class:active={shown === i}
            title={`${s.label} — ${fmt(s.value)} (${sharePct(s.share)}%)`}
            on:mouseenter={() => (hovered = i)}
            on:mouseleave={() => (hovered = -1)}
            on:focus={() => (hovered = i)}
            on:blur={() => (hovered = -1)}
            on:click={() => (openRow ? openRow(s.key) : toggle(i))}
          >
            <span class="dot" style="background: {s.color}"></span>
            <span class="lg-label">{s.label}</span>
            <span class="lg-value">{fmt(s.value)}</span>
            <span class="lg-share">{sharePct(s.share)}%</span>
          </button>
        </li>
      {/each}
    </ul>
  </div>
{:else}
  <div class="empty">Nothing logged in this range yet.</div>
{/if}

<style>
  .donut-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .donut {
    flex: none;
    /* The ring is 132px of SVG; the hover that thickens a slice by 4px needs the room. */
    overflow: visible;
  }

  .slice {
    transition: stroke-width 150ms, opacity 150ms;
  }

  .slice.dim {
    opacity: 0.4;
  }

  .c-num {
    fill: #e6e9f5;
    font-size: 15px;
    font-weight: 600;
  }

  .c-cap {
    fill: #6c7086;
    font-size: 9px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .legend {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
  }

  .lg {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 150ms;
  }

  .lg.active {
    background: #2a2e3f;
  }

  .lg:focus-visible {
    outline: 2px solid #b4befe;
    outline-offset: 2px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex: none;
  }

  .lg-label {
    color: #cdd6f4;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lg-value {
    color: #e6e9f5;
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .lg-share {
    color: #6c7086;
    font-size: 11px;
    min-width: 30px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .empty {
    padding: 22px 12px;
    text-align: center;
    color: #6c7086;
    font-size: 13px;
  }

  @media (min-width: 900px) {
    .lg {
      padding: 7px 9px;
    }

    .lg-label {
      font-size: 14px;
    }

    .lg-value {
      font-size: 13px;
    }

    .c-num {
      font-size: 16px;
    }
  }
</style>
