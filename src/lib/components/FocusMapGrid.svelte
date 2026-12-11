<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { clampScore, dragToScores, roundScore, toPercent, KIND_LABELS } from '$lib/focus-map.js';

  export let behaviors = [];
  export let tray = [];
  export let aspiration = '';
  export let mode = 'impact';
  export let selectedId = null;

  const dispatch = createEventDispatcher();

  let plot = null;
  let dragging = null;
  // Live scores while a pointer is down. The stored row only changes on release,
  // so a drag across the map is one write instead of one per pointermove.
  let preview = null;

  $: placed = behaviors.filter((b) => !tray.some((t) => t.id === b.id));
  // Past five cards the labels overlap into a pile of text, so the map shows dots
  // and names only the ones you can act on (or point at).
  $: crowded = placed.length > 5;
  // A tray card has no pin yet, so the pointer gets a ghost one to aim with.
  $: ghost =
    dragging?.origin === 'tray'
      ? behaviors.find((b) => b.id === dragging.id) ?? null
      : null;
  $: hint =
    mode === 'impact'
      ? 'Pass 1 — drag each card up or down. Impact only: would this help my aspiration at all? Ignore whether you would realistically do it.'
      : mode === 'feasibility'
        ? 'Pass 2 — now slide each card left or right. Could the real, tired, busy you get yourself to do this?'
        : 'Freeform — drag anywhere. Arrow keys nudge the selected card, Shift+Arrow moves further, G stars it.';

  function plotRect() {
    return plot?.getBoundingClientRect() ?? { left: 0, top: 0, width: 1, height: 1 };
  }

  function begin(event, behavior, origin) {
    // Right-click / middle-click on the map means something else to the browser.
    if (event.button !== undefined && event.button !== 0) return;
    const rect = plotRect();
    dragging = {
      id: behavior.id,
      origin,
      startX: event.clientX,
      startY: event.clientY,
      scores: {
        impact_score: behavior.impact_score,
        feasibility_score: behavior.feasibility_score,
      },
      size: { width: rect.width, height: rect.height },
      rect,
      moved: false,
    };
    preview = null;
    // Window listeners, not just pointer capture: the pin is 10px, so a drag that
    // leaves it would stop receiving moves, and capture is a no-op under some
    // browsers' emulated pointers.
    window.addEventListener('pointermove', track);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // capture is the nicety, the listeners above are the mechanism
    }
    event.preventDefault();
    dispatch('select', { id: behavior.id });
  }

  function listenOff() {
    window.removeEventListener('pointermove', track);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
  }

  function track(event) {
    if (!dragging) return;
    const dx = event.clientX - dragging.startX;
    const dy = event.clientY - dragging.startY;
    // A few pixels of tremor on a tap is a selection, not a 0.02 nudge.
    if (!dragging.moved && Math.hypot(dx, dy) < 5) return;
    dragging.moved = true;

    if (dragging.origin === 'tray') {
      // Dropping onto the map is an absolute placement: the point you let go of
      // is where the card lives. Axis lock only applies to cards already on the map.
      const rect = dragging.rect;
      const x = (event.clientX - rect.left) / Math.max(1, rect.width);
      const y = (event.clientY - rect.top) / Math.max(1, rect.height);
      preview = {
        id: dragging.id,
        impact: clampScore(1 - y * 2),
        feasibility: clampScore(x * 2 - 1),
      };
      return;
    }

    const next = dragToScores(dragging.scores, { dx, dy }, dragging.size, mode);
    preview = { id: dragging.id, impact: next.impact, feasibility: next.feasibility };
    // Plot drags also tell the parent, so the editor sliders, the numbers and the
    // Golden Zone read the card under the finger instead of only after the drop.
    // Tray drags stay local: the parent would place the card and the ghost would
    // then duplicate the real pin.
    dispatch('preview', {
      id: dragging.id,
      impactScore: roundScore(next.impact),
      feasibilityScore: roundScore(next.feasibility),
    });
  }

  function end(event) {
    if (!dragging) return;
    const drop = preview;
    const fromTray = dragging.origin === 'tray';
    const rect = dragging.rect;
    dragging = null;
    preview = null;
    listenOff();
    if (!drop) return;

    if (fromTray) {
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      // Released outside the map (or back on the tray): leave it unplaced.
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;
    }

    dispatch('move', {
      id: drop.id,
      impactScore: roundScore(drop.impact),
      feasibilityScore: roundScore(drop.feasibility),
    });
  }

  function cancel() {
    const wasLive = !!preview;
    dragging = null;
    preview = null;
    listenOff();
    // The parent already moved the card on preview, and a cancelled gesture must not
    // leave it at a position the DB never got.
    if (wasLive) dispatch('cancel');
  }

  // Leaving the tab mid-drag would otherwise keep window listeners alive forever.
  onDestroy(listenOff);

  function nudge(event, behavior, lockedMode = mode) {
    const step = event.shiftKey ? 0.25 : 0.1;
    const impactLocked = lockedMode === 'feasibility';
    const feasibilityLocked = lockedMode === 'impact';
    let impact = behavior.impact_score;
    let feasibility = behavior.feasibility_score;

    switch (event.key) {
      case 'ArrowUp':
        if (impactLocked) return;
        impact = clampScore(impact + step);
        break;
      case 'ArrowDown':
        if (impactLocked) return;
        impact = clampScore(impact - step);
        break;
      case 'ArrowRight':
        if (feasibilityLocked) return;
        feasibility = clampScore(feasibility + step);
        break;
      case 'ArrowLeft':
        if (feasibilityLocked) return;
        feasibility = clampScore(feasibility - step);
        break;
      case 'g':
      case 'G':
        dispatch('star', { id: behavior.id });
        return;
      case 'Enter':
      case ' ':
        dispatch('select', { id: behavior.id });
        return;
      default:
        return;
    }
    event.preventDefault();
    dispatch('move', {
      id: behavior.id,
      impactScore: roundScore(impact),
      feasibilityScore: roundScore(feasibility),
    });
  }

  // One shape for both cases: the live preview carries plain numbers, a stored row
  // carries the column names. Mixing them put every pin at the crosshair.
  function scoresOf(behavior) {
    if (preview?.id === behavior.id) {
      return { impact: preview.impact, feasibility: preview.feasibility };
    }
    return { impact: behavior.impact_score, feasibility: behavior.feasibility_score };
  }

  function labelled(behavior) {
    return !crowded || behavior.is_golden || selectedId === behavior.id || dragging?.id === behavior.id;
  }

  function sideFor(feasibility) {
    return toPercent(feasibility) > 50 ? 'pin-left' : 'pin-right';
  }

  function sideOf(behavior) {
    return sideFor(scoresOf(behavior).feasibility);
  }

  function posStyle(behavior) {
    const scores = scoresOf(behavior);
    return `left:${toPercent(scores.feasibility)}%;top:${100 - toPercent(scores.impact)}%`;
  }

  // A label centred on a dot at the very top would spill over the axis label above
  // the board; near an edge it hangs inward instead.
  function verticalOf(behavior) {
    return verticalFor(scoresOf(behavior).impact);
  }

  function verticalFor(impact) {
    const top = 100 - toPercent(impact);
    if (top < 16) return 'pin-below';
    if (top > 84) return 'pin-above';
    return '';
  }

  function posStyleOf(impact, feasibility) {
    return `left:${toPercent(feasibility)}%;top:${100 - toPercent(impact)}%`;
  }

  function label(behavior) {
    return `${behavior.title} — ${KIND_LABELS[behavior.kind]}. Impact ${behavior.impact_score.toFixed(2)}, ability ${behavior.feasibility_score.toFixed(2)}`;
  }

  function previewText(behavior) {
    const scores = scoresOf(behavior);
    const axis = mode === 'impact' ? '↑' : mode === 'feasibility' ? '→' : '·';
    const value = mode === 'impact' ? scores.impact : scores.feasibility;
    return `${axis} ${value > 0 ? '+' : ''}${value.toFixed(2)}`;
  }
</script>

<div class="map-wrap">
  {#if tray.length}
    <div class="tray">
      <div class="tray-head">
        <span class="tray-title">To place</span>
        <span class="tray-count">{tray.length}</span>
      </div>
      <div class="tray-chips">
        {#each tray as b (b.id)}
          <div
            class="tray-chip kind-{b.kind}"
            class:selected={selectedId === b.id}
            class:golden={b.is_golden}
            role="button"
            tabindex="0"
            aria-label={label(b)}
            title={b.title}
            on:pointerdown={(e) => begin(e, b, 'tray')}
            on:keydown={(e) => nudge(e, b, 'free')}
            on:focus={() => dispatch('select', { id: b.id })}
          >
            <span class="dot"></span>
            <span class="tray-label">{b.title}</span>
            {#if b.is_golden}<span class="star">★</span>{/if}
          </div>
        {/each}
      </div>
      <p class="tray-hint">Drag a card onto the map, or focus one and use the arrow keys.</p>
    </div>
  {/if}

  <div class="map" class:drop-target={dragging?.origin === 'tray'}>
    <p class="axis axis-top">High impact — “very effective at helping me {aspiration}”</p>
    <p class="axis axis-left">No — I can’t get myself to do this</p>

    <div class="plot" bind:this={plot}>
      <div class="zone" class:zone-hot={mode === 'feasibility'} aria-hidden="true"></div>
      <div class="crosshair crosshair-x" aria-hidden="true"></div>
      <div class="crosshair crosshair-y" aria-hidden="true"></div>
      <span class="zone-tag" aria-hidden="true">Golden Zone</span>
      <span class="axis-tag tag-y-plus" aria-hidden="true">high impact</span>
      <span class="axis-tag tag-y-minus" aria-hidden="true">low impact</span>

      {#each placed as b (b.id)}
        <div
          class="pin {sideOf(b)} {verticalOf(b)} kind-{b.kind}"
          class:golden={b.is_golden}
          class:selected={selectedId === b.id}
          class:dragging={dragging?.id === b.id}
          class:labelled={labelled(b)}
          style={posStyle(b)}
          role="button"
          tabindex="0"
          aria-label={label(b)}
          on:pointerdown={(e) => begin(e, b, 'plot')}
          on:keydown={(e) => nudge(e, b)}
          on:focus={() => dispatch('select', { id: b.id })}
        >
          <span class="dot"></span>
          <span class="pin-label" title={b.title}>{b.title}{#if b.is_golden} ★{/if}</span>
          {#if dragging?.id === b.id && preview}
            <span class="pin-preview">{previewText(b)}</span>
          {/if}
        </div>
      {/each}

      {#if !placed.length && !tray.length}
        <p class="plot-empty">Nothing on the map yet. Add behaviors with the magic wand, then drag them onto the board.</p>
      {/if}

      {#if ghost && preview}
        <div
          class="pin ghost labelled {sideFor(preview.feasibility)} {verticalFor(preview.impact)} kind-{ghost.kind}"
          style={posStyleOf(preview.impact, preview.feasibility)}
          aria-hidden="true"
        >
          <span class="dot"></span>
          <span class="pin-label">{ghost.title}</span>
        </div>
      {/if}
    </div>

    <p class="axis axis-right">Yes — I can get myself to do this</p>
    <p class="axis axis-bottom">Low impact — “not effective at helping me {aspiration}”</p>
  </div>

  <p class="mode-hint">{hint}</p>
</div>

<style>
  .map-wrap {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .map {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) 20px;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-areas:
      '. top .'
      'left plot right'
      '. bottom .';
    gap: 8px;
    width: 100%;
    max-width: 620px;
    margin: 0 auto;
  }

  .axis {
    margin: 0;
    font-size: 10.5px;
    line-height: 1.35;
    color: #8b90a7;
    text-align: center;
    font-weight: 600;
  }

  .axis-top {
    grid-area: top;
  }

  .axis-bottom {
    grid-area: bottom;
  }

  .axis-left,
  .axis-right {
    writing-mode: vertical-rl;
    text-align: center;
    align-self: center;
    justify-self: center;
    max-height: 100%;
    overflow: hidden;
  }

  .axis-left {
    grid-area: left;
    transform: rotate(180deg);
  }

  .axis-right {
    grid-area: right;
  }

  .plot {
    grid-area: plot;
    position: relative;
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 12px;
    background: #191927;
    border: 1px solid #2f3347;
    box-shadow: inset 0 0 60px rgba(0, 0, 0, 0.35);
    transition: border-color 160ms, box-shadow 160ms;
  }

  .drop-target .plot {
    border-color: #cba6f7;
    box-shadow: inset 0 0 60px rgba(203, 166, 247, 0.12);
  }

  .zone {
    position: absolute;
    inset: 0 0 50% 50%;
    background: linear-gradient(225deg, rgba(166, 227, 161, 0.22), rgba(166, 227, 161, 0.05));
    border-top-right-radius: 11px;
    transition: background 200ms;
  }

  .zone-hot {
    background: linear-gradient(225deg, rgba(166, 227, 161, 0.26), rgba(166, 227, 161, 0.06));
  }

  .crosshair {
    position: absolute;
    background: #3a3e55;
  }

  .crosshair-x {
    left: 0;
    right: 0;
    top: 50%;
    height: 1px;
  }

  .crosshair-y {
    top: 0;
    bottom: 0;
    left: 50%;
    width: 1px;
  }

  /* Bottom-left of the golden quadrant, not its far corner: that corner is exactly
     where the best behaviors pile up, and the tag was always behind a label. */
  .zone-tag {
    position: absolute;
    bottom: calc(50% + 8px);
    left: calc(50% + 10px);
    font-size: 9px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    font-weight: 700;
    color: #a6e3a1;
    opacity: 0.75;
    pointer-events: none;
  }

  .axis-tag {
    position: absolute;
    font-size: 8.5px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #4b5068;
    pointer-events: none;
    font-weight: 700;
  }

  .tag-y-plus {
    top: 8px;
    left: 10px;
  }

  .tag-y-minus {
    bottom: 8px;
    right: 10px;
  }

  .plot-empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 24px;
    text-align: center;
    font-size: 12px;
    color: #6c7086;
    pointer-events: none;
  }

  /* A 10px anchor box, not a 0x0 one: a zero-size element cannot be tapped or
     measured by a pointer, and the dot is exactly what marks the coordinate. */
  .pin {
    position: absolute;
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    z-index: 2;
  }

  .pin.selected,
  .pin.dragging,
  /* Two labelled pins close together: whichever you point at wins the stack, so a
     covered label can still be read in full. */
  .pin:hover,
  .pin:focus-visible {
    z-index: 6;
  }

  .pin.ghost {
    z-index: 7;
    opacity: 0.9;
    pointer-events: none;
  }

  .pin.ghost .pin-label {
    border-style: dashed;
    border-color: #cba6f7;
  }

  .pin .dot,
  .tray-chip .dot {
    background: var(--kind-color, #89b4fa);
  }

  .pin .dot {
    position: absolute;
    inset: 7px;
    border-radius: 50%;
    border: 2px solid #191927;
    box-sizing: border-box;
    transition: box-shadow 140ms;
  }

  .pin.golden .dot {
    background: #cba6f7;
    box-shadow: 0 0 0 3px rgba(203, 166, 247, 0.28);
  }

  .pin.golden .pin-label {
    border-color: #cba6f7;
    color: #e6e9f5;
  }

  .pin.selected .pin-label,
  .pin.dragging .pin-label {
    border-color: #b4befe;
    background: #2d3149;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  }

  .pin-label {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: max-content;
    max-width: 152px;
    opacity: 0;
    pointer-events: none;
    padding: 3px 7px;
    border-radius: 7px;
    border: 1px solid #363a4f;
    background: #262a3c;
    color: #cdd6f4;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1.25;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
    cursor: grab;
    touch-action: none;
    user-select: none;
    transition: opacity 120ms, border-color 140ms, background 140ms;
  }

  .pin.labelled .pin-label,
  .pin:hover .pin-label,
  .pin:focus-visible .pin-label {
    opacity: 1;
    pointer-events: auto;
  }

  .pin-right .pin-label {
    left: 18px;
  }

  .pin-left .pin-label {
    right: 18px;
  }

  .pin.pin-below .pin-label {
    top: 2px;
    transform: none;
  }

  .pin.pin-above .pin-label {
    top: auto;
    bottom: 2px;
    transform: none;
  }

  .pin.dragging .pin-label {
    cursor: grabbing;
  }

  .pin-preview {
    position: absolute;
    top: -20px;
    left: 8px;
    padding: 2px 6px;
    border-radius: 6px;
    background: #cba6f7;
    color: #1e1e2e;
    font-size: 10px;
    font-weight: 700;
    white-space: nowrap;
    pointer-events: none;
  }

  .pin-left .pin-preview {
    left: auto;
    right: 8px;
  }

  .kind-one_time {
    --kind-color: #89b4fa;
  }

  .kind-habit_start {
    --kind-color: #a6e3a1;
  }

  .kind-habit_stop {
    --kind-color: #ff4d4d;
  }

  .tray {
    border: 1px dashed #3c4057;
    border-radius: 12px;
    padding: 10px 12px;
    background: #1f2130;
  }

  .tray-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }

  .tray-title {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #8b90a7;
  }

  .tray-count {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: #363a4f;
    color: #cdd6f4;
    font-size: 10px;
    font-weight: 700;
    display: grid;
    place-items: center;
  }

  .tray-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .tray-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 5px 9px;
    border-radius: 999px;
    border: 1px solid #363a4f;
    background: #262a3c;
    color: #cdd6f4;
    font-size: 11px;
    font-weight: 600;
    cursor: grab;
    touch-action: none;
    user-select: none;
  }

  .tray-chip .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  /* Full titles, wrapped: a swarm is read, not skimmed, and a truncated idea is
     impossible to judge on the map. */
  .tray-label {
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
    line-height: 1.35;
    max-width: 300px;
  }

  .tray-chip.golden {
    border-color: #cba6f7;
  }

  .tray-chip.selected {
    border-color: #b4befe;
    background: #2d3149;
  }

  .star {
    color: #cba6f7;
    font-size: 10px;
  }

  .tray-hint,
  .mode-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: #6c7086;
  }

  .tray-hint {
    margin-top: 8px;
  }

  .mode-hint {
    text-align: center;
    padding: 0 6px;
  }

  .pin:focus-visible,
  .tray-chip:focus-visible {
    outline: none;
  }

  .pin:focus-visible .pin-label,
  .tray-chip:focus-visible {
    outline: 2px solid #b4befe;
    outline-offset: 2px;
  }

  @media (min-width: 900px) {
    .map {
      max-width: 560px;
    }

    .axis {
      font-size: 11px;
    }
  }
</style>
