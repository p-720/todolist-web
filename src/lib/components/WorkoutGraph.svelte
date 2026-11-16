<script>
  import dayjs from 'dayjs';
  import { createEventDispatcher } from 'svelte';

  // Hand-drawn SVG: the repo has no chart dependency and DEPLOY.md pins the
  // runtime to node 18 / no-ICU / armv7, so nothing gets installed for a graph.
  export let points = [];
  export let color = '#b4befe';
  export let height = 168;
  export let valueSuffix = '';
  export let seriesLabel = 'value';
  // Weekly buckets are discrete: a line between them would invent the weeks you skipped.
  // Opt-in so the exercise drill-down keeps drawing the exact curve it drew before.
  export let bars = false;
  export let hint = 'open day';

  const dispatch = createEventDispatcher();

  const PAD_L = 36;
  const PAD_R = 12;
  const PAD_T = 14;
  const PAD_B = 24;
  // Measured, not assumed: a stretched viewBox smears the axis labels.
  let boxW = 320;

  let hovered = -1;

  $: series = points.filter((p) => Number.isFinite(p.value));
  $: chart = buildChart(series, height, boxW, bars);

  function buildChart(points, height, width, bars) {
    if (points.length === 0) return null;

    const values = points.map((p) => p.value);
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    const span = rawMax - rawMin;
    // Padded floor rather than a hard zero: the interesting movement in a lift
    // history is in the top 20% of the range, and zero-flattening hides it.
    // Bars are exempt — a bar's height is the only thing saying "this week",
    // so a floating floor would make 400 kg read as 2000.
    const floor = bars ? 0 : span > 0 ? Math.max(0, rawMin - span * 0.18) : Math.max(0, rawMax * 0.8);
    const ceil = span > 0 ? rawMax + span * 0.12 : Math.max(1, rawMax * 1.2);

    const innerW = width - PAD_L - PAD_R;
    const innerH = height - PAD_T - PAD_B;
    // Each bar owns a band, so the first and last stand fully inside the plot instead of
    // hanging off its edges the way a line's end points are allowed to.
    const band = innerW / points.length;
    const x = (i) =>
      bars
        ? PAD_L + band * (i + 0.5)
        : points.length === 1
          ? PAD_L + innerW / 2
          : PAD_L + (i / (points.length - 1)) * innerW;
    const y = (v) => PAD_T + innerH - ((v - floor) / (ceil - floor || 1)) * innerH;

    const coords = points.map((p, i) => [x(i), y(p.value)]);
    const line = coords.map(([cx, cy], i) => `${i === 0 ? 'M' : 'L'}${cx.toFixed(1)},${cy.toFixed(1)}`).join(' ');
    const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${(PAD_T + innerH).toFixed(1)} L${coords[0][0].toFixed(1)},${(PAD_T + innerH).toFixed(1)} Z`;

    const barW = Math.max(2, Math.min(band * 0.72, 26));
    const rects = coords.map(([cx, cy], i) => {
      const h = PAD_T + innerH - cy;
      return { x: cx - barW / 2, y: cy, w: barW, h: points[i].value > 0 ? Math.max(2, h) : 0, value: points[i].value };
    });

    const grid = [0, 0.5, 1].map((t) => ({
      y: PAD_T + innerH * t,
      label: Math.round(ceil - (ceil - floor) * t),
    }));

    const tickIndexes = points.length <= 3
      ? points.map((_, i) => i)
      : [0, Math.floor((points.length - 1) / 2), points.length - 1];

    return {
      coords,
      line,
      area,
      rects,
      grid,
      floor,
      ceil,
      height,
      width,
      ticks: tickIndexes.map((i) => ({
        x: x(i),
        label: dayjs(points[i].date).format('D MMM'),
      })),
    };
  }

  function pickPoint(event) {
    const i = nearestIndex(event);
    if (i >= 0) hovered = i;
  }

  function nearestIndex(event) {
    if (!chart) return -1;
    const rect = event.currentTarget.getBoundingClientRect();
    const rel = ((event.clientX - rect.left) / rect.width) * chart.width;
    let best = 0;
    let bestDist = Infinity;
    chart.coords.forEach(([cx], i) => {
      const d = Math.abs(cx - rel);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  }

  // A point is a session, so tapping one is the shortest way from a curve back to the
  // day that produced it. Nothing here is reachable only through the pointer: the
  // rep-max table and PR list below carry the same numbers, and History lists the days.
  // A weekly bar belongs to seven days, not one, so it has no day to open.
  function selectPoint(event) {
    if (bars) return;
    pickPoint(event);
    const point = series[hovered];
    if (point) dispatch('select', { date: point.date, value: point.value, index: hovered });
  }

  function tipDate(point) {
    return bars
      ? `${dayjs(point.date).format('D MMM')} – ${dayjs(point.date).add(6, 'day').format('D MMM')}`
      : dayjs(point.date).format('D MMM YYYY');
  }
  function format(value) {
    const rounded = Math.round(value * 100) / 100;
    return `${rounded}${valueSuffix}`;
  }
</script>

{#if chart}
  <div class="chart" class:bars bind:clientWidth={boxW}>
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <!-- every number in this graph is also in the rep-max table / PR list -->
    <svg
      viewBox="0 0 {boxW} {height}"
      width="100%"
      height={height}
      role="img"
      aria-label="{seriesLabel} over time"
      on:mousemove={pickPoint}
      on:mouseleave={() => (hovered = -1)}
      on:click={selectPoint}
    >
      {#each chart.grid as g}
        <line x1={PAD_L} y1={g.y} x2={boxW - PAD_R} y2={g.y} stroke="#363a4f" stroke-width="1" />
        <text x={PAD_L - 6} y={g.y + 3} text-anchor="end" font-size="9" fill="#6c7086">{g.label}</text>
      {/each}

      {#if bars}
        {#each chart.rects as r, i}
          <!-- a zero week still gets its column of empty plot: the gap is the number -->
          {#if r.h > 0}
            <rect
              x={r.x}
              y={r.y}
              width={r.w}
              height={r.h}
              rx="1.5"
              fill={color}
              fill-opacity={hovered === i ? 1 : 0.75}
            >
              <title>{format(r.value)}{valueSuffix}</title>
            </rect>
          {/if}
        {/each}
      {:else}
        <path d={chart.area} fill={color} fill-opacity="0.12" />
        <path d={chart.line} fill="none" stroke={color} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />

        {#each chart.coords as [cx, cy], i}
          <circle
            cx={cx}
            cy={cy}
            r={hovered === i ? 4 : 2.5}
            fill={hovered === i ? color : '#1e1e2e'}
            stroke={color}
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
          />
        {/each}
      {/if}

      {#each chart.ticks as t}
        <text x={t.x} y={height - 7} text-anchor="middle" font-size="9" fill="#6c7086">{t.label}</text>
      {/each}
    </svg>

    {#if hovered >= 0 && series[hovered]}
      <div class="tip" style="left: {(chart.coords[hovered][0] / chart.width) * 100}%">
        <span class="tip-value">{format(series[hovered].value)}{valueSuffix}</span>
        <span class="tip-date">{tipDate(series[hovered])} · {hint}</span>
      </div>
    {/if}
  </div>
{:else}
  <div class="empty">Nothing logged in this range yet.</div>
{/if}

<style>
  .chart {
    position: relative;
    width: 100%;
  }

  svg {
    display: block;
    width: 100%;
    height: auto;
    touch-action: pan-y;
    /* The whole plot is a hit target for "open that day", so it should look like one. */
    cursor: pointer;
  }

  /* A bar has nothing to open, so it must not promise a pointer. */
  .chart.bars svg {
    cursor: default;
  }

  .tip {
    position: absolute;
    top: 4px;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 9px;
    background: #2a2e3f;
    border: 1px solid #454a60;
    border-radius: 8px;
    pointer-events: none;
    white-space: nowrap;
  }

  .tip-value {
    color: #e6e9f5;
    font-size: 14px;
    font-weight: 600;
  }

  .tip-date {
    color: #6c7086;
    font-size: 10px;
  }

  .empty {
    padding: 22px 12px;
    text-align: center;
    color: #6c7086;
    font-size: 13px;
  }

  @media (min-width: 900px) {
    .tip {
      top: 8px;
      padding: 7px 11px;
      border-radius: 10px;
    }
  }
</style>
