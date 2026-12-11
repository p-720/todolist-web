<script>
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { send } from '$lib/stores/sync.js';
  import FocusMapGrid from '$lib/components/FocusMapGrid.svelte';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import { sparkIdeas } from '$lib/focus-map-spark.js';
  import {
    KINDS,
    KIND_LABELS,
    KIND_SHORT,
    goldenBehaviors,
    isGoldenCandidate,
  } from '$lib/focus-map.js';

  const LANES = [
    {
      kind: 'habit_start',
      label: 'Habit to start',
      hint: 'Something I do again and again.',
      placeholder: 'e.g. One push-up after I brush my teeth',
    },
    {
      kind: 'habit_stop',
      label: 'Habit to stop',
      hint: 'Something I already do, that I want to drop.',
      placeholder: 'e.g. Stop scrolling in bed',
    },
    {
      kind: 'one_time',
      label: 'One-time action',
      hint: 'Something I do once and it is done.',
      placeholder: 'e.g. Clear the biscuit shelf',
    },
  ];

  const PASSES = [
    { id: 'impact', label: '1 · Impact', hint: 'up / down' },
    { id: 'feasibility', label: '2 · Ability', hint: 'left / right' },
    { id: 'free', label: 'Free', hint: 'anywhere' },
  ];

  let loading = true;
  let error = '';
  let aspirations = [];
  let aspirationId = null;
  let aspirationTitle = '';
  let behaviors = [];
  let selectedId = null;
  let pass = 'impact';
  let movedThisPass = 0;
  let adding = { habit_start: '', habit_stop: '', one_time: '' };
  let busy = false;
  let sparks = [];
  let showHidden = false;
  let showNewAspiration = false;
  let newAspirationTitle = '';
  let copied = null;
  let copyTimer = null;
  // Cards that have been moved since this map loaded. Not stored: a card is "unplaced"
  // when it still sits exactly on the crosshair, and this keeps a deliberate 0.00
  // placement from sliding back into the pile until the next load.
  let touched = new Set();

  let draftTitle = '';
  let draftKind = 'one_time';
  let draftId = null;
  // Destructive steps ask in-app, not with window.confirm(): a browser that has been
  // told to stop showing dialogs silently answers `false`, and the button looks dead.
  let pending = null;

  $: current = aspirations.find((a) => a.id === aspirationId) ?? null;
  $: visible = behaviors.filter((b) => !b.is_archived);
  $: hidden = behaviors.filter((b) => b.is_archived);
  $: golden = goldenBehaviors(visible);
  $: goldenZoneEmpty = !visible.some(isGoldenCandidate);
  $: tray = visible.filter(
    (b) => !touched.has(b.id) && b.impact_score === 0 && b.feasibility_score === 0,
  );
  $: selected = behaviors.find((b) => b.id === selectedId) ?? null;
  $: if (selected && selected.id !== draftId) {
    draftId = selected.id;
    draftTitle = selected.title;
    draftKind = selected.kind;
  }
  $: if (!selected) draftId = null;
  $: laneCounts = KINDS.reduce((acc, kind) => {
    acc[kind] = visible.filter((b) => b.kind === kind).length;
    return acc;
  }, {});
  $: progressLabel =
    pass === 'free' || !visible.length
      ? ''
      : `${Math.min(movedThisPass, visible.length)} of ${visible.length} moved this pass`;

  function api(path, options = {}) {
    return fetch(`${base}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    }).then((res) => {
      if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${path} failed (${res.status})`);
      return res.json();
    });
  }

  async function load(id = aspirationId) {
    try {
      const data = await api(`/api/focus-map${id ? `?aspirationId=${id}` : ''}`);
      aspirations = data.aspirations;
      aspirationId = data.aspirationId;
      behaviors = data.behaviors;
      aspirationTitle = aspirations.find((a) => a.id === aspirationId)?.title ?? '';
      touched = new Set();
      movedThisPass = 0;
      // Drop the draft fingerprint so the editor picks up the reloaded row instead of
      // keeping a title/kind that a remote change has since replaced.
      draftId = null;
      selectedId = behaviors.some((b) => b.id === selectedId) ? selectedId : null;
      error = '';
    } catch (e) {
      error = `Could not load the focus map — ${e.message}`;
    } finally {
      loading = false;
    }
  }

  function applyFields(behavior, fields) {
    const next = { ...behavior };
    if (fields.title !== undefined) next.title = fields.title;
    if (fields.kind !== undefined) next.kind = fields.kind;
    if (fields.impactScore !== undefined) next.impact_score = fields.impactScore;
    if (fields.feasibilityScore !== undefined) next.feasibility_score = fields.feasibilityScore;
    if (fields.isGolden !== undefined) next.is_golden = fields.isGolden;
    if (fields.isArchived !== undefined) next.is_archived = fields.isArchived;
    return next;
  }

  // `moved` is what takes a card out of the tray. Renaming or starring an unplaced
  // card must not silently "place" it at the crosshair.
  function setLocal(id, fields, { moved = false } = {}) {
    if (moved) touched = new Set(touched).add(id);
    behaviors = behaviors.map((b) => (b.id === id ? applyFields(b, fields) : b));
  }

  async function persist(id, fields) {
    try {
      await api(`/api/focus-map/behaviors/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(fields),
      });
      send({ type: 'focus:update' });
    } catch (e) {
      error = `Could not save that change — ${e.message}`;
      await load(aspirationId);
    }
  }

  // Every pointermove of a plot drag: repaint the editor and the Golden Zone from the
  // same numbers the pin is using. Deliberately no PATCH — the drop does that once.
  function onPreview(event) {
    const { id, impactScore, feasibilityScore } = event.detail;
    setLocal(id, { impactScore, feasibilityScore }, { moved: true });
  }

  // A cancelled gesture (system swipe, lost pointer) never reaches the drop, so the
  // local copy has a position the DB does not. Re-read instead of drifting.
  function onDragCancel() {
    load(aspirationId);
  }

  // Pointer release and slider release: update the row locally now, write once.
  async function onMove(event) {
    const { id, impactScore, feasibilityScore } = event.detail;
    setLocal(id, { impactScore, feasibilityScore }, { moved: true });
    selectedId = id;
    movedThisPass += 1;
    await persist(id, { impactScore, feasibilityScore });
  }

  async function toggleGolden(id) {
    const behavior = behaviors.find((b) => b.id === id);
    if (!behavior) return;
    const isGolden = !behavior.is_golden;
    setLocal(id, { isGolden });
    await persist(id, { isGolden });
  }

  async function onStar(event) {
    await toggleGolden(event.detail.id);
  }

  async function addBehavior(title, kind) {
    const clean = String(title ?? '').trim();
    if (!clean || busy || !aspirationId) return;
    busy = true;
    try {
      await api('/api/focus-map/behaviors', {
        method: 'POST',
        body: JSON.stringify({ aspirationId, title: clean, kind }),
      });
      send({ type: 'focus:update' });
      // The new row's id is all the POST returns; one read keeps ordering and flags honest.
      await load(aspirationId);
      sparks = sparks.filter((idea) => idea.title !== clean);
    } catch (e) {
      error = `Could not add that behavior — ${e.message}`;
    } finally {
      busy = false;
    }
  }

  async function addFromLane(kind) {
    const title = adding[kind];
    if (!String(title).trim()) return;
    adding[kind] = '';
    await addBehavior(title, kind);
  }

  function ask({ title, body, confirmLabel = 'Delete', run }) {
    pending = { title, body, confirmLabel, run };
  }

  async function confirmPending() {
    const action = pending?.run;
    pending = null;
    if (action) await action();
  }

  function removeBehavior(id) {
    const behavior = behaviors.find((b) => b.id === id);
    if (!behavior) return;
    ask({
      title: 'Delete this behavior?',
      body: behavior.title,
      run: async () => {
        try {
          await api(`/api/focus-map/behaviors/${id}`, { method: 'DELETE' });
          send({ type: 'focus:update' });
          behaviors = behaviors.filter((b) => b.id !== id);
          if (selectedId === id) selectedId = null;
        } catch (e) {
          error = `Could not delete that behavior — ${e.message}`;
        }
      },
    });
  }

  // Back to the "To place" pile: the row is saved at the crosshair, so a reload puts
  // it in the tray rather than on the map at the middle.
  async function unplaceBehavior(id) {
    touched = new Set([...touched].filter((t) => t !== id));
    behaviors = behaviors.map((b) =>
      b.id === id ? { ...b, impact_score: 0, feasibility_score: 0 } : b,
    );
    await persist(id, { impactScore: 0, feasibilityScore: 0 });
  }

  async function setArchived(id, isArchived) {
    setLocal(id, { isArchived });
    await persist(id, { isArchived });
    if (isArchived && selectedId === id) selectedId = null;
  }

  function archiveNonGolden() {
    if (!aspirationId) return;
    const rest = visible.length - golden.length;
    if (!rest) return;
    ask({
      title: `Hide ${rest} other card${rest === 1 ? '' : 's'}?`,
      body: "Everything that isn't a Golden Behavior goes into the hidden drawer. You can bring it back.",
      confirmLabel: 'Hide',
      run: async () => {
        try {
          await api('/api/focus-map/prune', {
            method: 'POST',
            body: JSON.stringify({ aspirationId, archived: true }),
          });
          send({ type: 'focus:update' });
          await load(aspirationId);
        } catch (e) {
          error = `Could not hide those cards — ${e.message}`;
        }
      },
    });
  }

  async function restoreHidden() {
    if (!aspirationId) return;
    try {
      await api('/api/focus-map/prune', {
        method: 'POST',
        body: JSON.stringify({ aspirationId, archived: false }),
      });
      send({ type: 'focus:update' });
      await load(aspirationId);
    } catch (e) {
      error = `Could not restore those cards — ${e.message}`;
    }
  }

  async function commitTitle() {
    if (!selected) return;
    const clean = draftTitle.trim();
    if (!clean) {
      draftTitle = selected.title;
      return;
    }
    if (clean === selected.title) return;
    setLocal(selected.id, { title: clean });
    await persist(selected.id, { title: clean });
  }

  async function commitKind() {
    if (!selected || draftKind === selected.kind) return;
    setLocal(selected.id, { kind: draftKind });
    await persist(selected.id, { kind: draftKind });
  }

  function slide(field, value, commit) {
    if (!selected) return;
    const fields =
      field === 'impact'
        ? { impactScore: Number(value) }
        : { feasibilityScore: Number(value) };
    setLocal(selected.id, fields, { moved: true });
    if (commit) persist(selected.id, fields);
  }

  async function saveAspirationTitle() {
    if (!current) return;
    const clean = aspirationTitle.trim();
    if (!clean) {
      aspirationTitle = current.title;
      return;
    }
    if (clean === current.title) return;
    try {
      await api(`/api/focus-map/aspirations/${current.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: clean }),
      });
      aspirations = aspirations.map((a) => (a.id === current.id ? { ...a, title: clean } : a));
      send({ type: 'focus:update' });
    } catch (e) {
      error = `Could not rename that aspiration — ${e.message}`;
    }
  }

  async function switchAspiration(id) {
    if (id === aspirationId) return;
    sparks = [];
    selectedId = null;
    await load(id);
  }

  async function createAspiration() {
    const clean = newAspirationTitle.trim();
    if (!clean) return;
    try {
      const { id } = await api('/api/focus-map/aspirations', {
        method: 'POST',
        body: JSON.stringify({ title: clean }),
      });
      newAspirationTitle = '';
      showNewAspiration = false;
      send({ type: 'focus:update' });
      sparks = [];
      selectedId = null;
      await load(id);
    } catch (e) {
      error = `Could not create that aspiration — ${e.message}`;
    }
  }

  function deleteAspiration() {
    if (!current) return;
    ask({
      title: 'Delete this aspiration?',
      body: `“${current.title}” and every behavior on its map go with it. This cannot be undone.`,
      run: async () => {
        try {
          await api(`/api/focus-map/aspirations/${current.id}`, { method: 'DELETE' });
          send({ type: 'focus:update' });
          selectedId = null;
          sparks = [];
          await load(null);
        } catch (e) {
          error = `Could not delete that aspiration — ${e.message}`;
        }
      },
    });
  }

  function spark() {
    sparks = sparkIdeas(aspirationTitle, {
      count: 6,
      exclude: behaviors.map((b) => b.title),
    });
  }

  async function copy(text, key) {
    try {
      await navigator.clipboard.writeText(text);
      copied = key;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (copied = null), 1400);
    } catch (e) {
      error = 'Could not copy — the clipboard is blocked in this browser.';
    }
  }

  function setPass(next) {
    if (pass === next) return;
    pass = next;
    movedThisPass = 0;
  }

  onMount(() => {
    load();
    const onSync = (event) => {
      // Our own send() echoes back with remote:false; the mutation already reloaded.
      if (event.detail?.remote === false) return;
      load(aspirationId);
    };
    window.addEventListener('sync:focus', onSync);
    return () => {
      window.removeEventListener('sync:focus', onSync);
      clearTimeout(copyTimer);
    };
  });
</script>

<div class="focus-map">
  {#if error}
    <div class="error-bar" role="alert">
      <span>{error}</span>
      <button on:click={() => (error = '')} aria-label="Dismiss">✕</button>
    </div>
  {/if}

  <header class="aspiration-card">
    <div class="aspiration-main">
      <label class="field-label" for="aspiration-input">My aspiration</label>
      <input
        id="aspiration-input"
        class="aspiration-input"
        type="text"
        bind:value={aspirationTitle}
        on:blur={saveAspirationTitle}
        on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        placeholder="What do you want? e.g. Reduce my stress"
        disabled={loading}
      />
      <p class="aspiration-note">
        An aspiration is a direction, not a goal with a finish line. The map measures behaviors
        against it — nothing is created in Today.
      </p>
    </div>

    <div class="aspiration-side">
      {#if aspirations.length > 1}
        <label class="field-label" for="aspiration-select">Switch</label>
        <select
          id="aspiration-select"
          class="aspiration-select"
          value={aspirationId}
          on:change={(e) => switchAspiration(Number(e.target.value))}
        >
          {#each aspirations as a (a.id)}
            <option value={a.id}>{a.title}</option>
          {/each}
        </select>
      {/if}

      <div class="aspiration-actions">
        <button class="ghost-btn" on:click={() => (showNewAspiration = !showNewAspiration)}>
          + New aspiration
        </button>
        {#if current}
          <button class="ghost-btn danger" on:click={deleteAspiration}>Delete</button>
        {/if}
      </div>

      {#if showNewAspiration}
        <form
          class="new-aspiration"
          on:submit|preventDefault={createAspiration}
        >
          <input
            type="text"
            bind:value={newAspirationTitle}
            placeholder="e.g. Master Tiny Habits"
            aria-label="New aspiration title"
          />
          <button class="primary-btn" type="submit" disabled={!newAspirationTitle.trim()}>
            Create
          </button>
        </form>
      {/if}
    </div>
  </header>

  <section class="card wand">
      <div class="card-head">
        <div>
          <h2>Magic wand — what else?</h2>
          <p class="card-sub">
            Magic means <strong>you can get yourself to do any behavior</strong> —
            <strong>no effort, no judgement</strong>. What could you do to help yourself
            with “{aspirationTitle || 'this aspiration'}”?
          </p>
        </div>
        <button class="spark-btn" on:click={spark} disabled={loading}>
          <span aria-hidden="true">✦</span> {sparks.length ? 'More ideas' : 'Spark ideas'}
        </button>
      </div>

      <div class="lanes">
        {#each LANES as lane (lane.kind)}
          <div class="lane kind-{lane.kind}">
            <div class="lane-head">
              <span class="lane-dot" aria-hidden="true"></span>
              <span class="lane-name">{lane.label}</span>
              <span class="lane-count">{laneCounts[lane.kind] ?? 0}</span>
            </div>
            <p class="lane-hint">{lane.hint}</p>
            <form class="lane-add" on:submit|preventDefault={() => addFromLane(lane.kind)}>
              <input
                type="text"
                bind:value={adding[lane.kind]}
                placeholder={lane.placeholder}
                aria-label={`Add a ${lane.label.toLowerCase()}`}
              />
              <button type="submit" disabled={busy || !adding[lane.kind].trim()}>Add</button>
            </form>
          </div>
        {/each}
      </div>

      {#if sparks.length}
        <div class="sparks">
          <p class="sparks-head">Ideas — tap the ones you want to keep:</p>
          <div class="spark-chips">
            {#each sparks as idea (idea.title)}
              <button
                class="spark-chip kind-{idea.kind}"
                on:click={() => addBehavior(idea.title, idea.kind)}
                disabled={busy}
              >
                <span class="lane-dot" aria-hidden="true"></span>
                <span class="spark-title">{idea.title}</span>
                <span class="spark-kind">{KIND_SHORT[idea.kind]}</span>
                <span class="spark-plus" aria-hidden="true">+</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <p class="wand-foot">
        {visible.length} card{visible.length === 1 ? '' : 's'} in the swarm · nothing here touches
        your habits — pick the keepers on the map, then copy them over yourself.
      </p>
  </section>

  <div class="columns">
    <div class="column">
      <section class="card map-card">
        <div class="card-head">
          <div>
            <h2>Focus map</h2>
            <p class="card-sub">Two passes: impact first, then whether the real you could do it.</p>
          </div>
        </div>

        <div class="pass-bar">
          <div class="passes" role="group" aria-label="Which pass am I on">
            {#each PASSES as p (p.id)}
              <button
                class="pass-btn"
                class:active={pass === p.id}
                aria-pressed={pass === p.id}
                on:click={() => setPass(p.id)}
              >
                {p.label}
                <span class="pass-axis">{p.hint}</span>
              </button>
            {/each}
          </div>
          <div class="pass-meta">
            {#if progressLabel}
              <span class="pass-progress">{progressLabel}</span>
            {/if}
            {#if pass === 'impact'}
              <button class="pass-next" on:click={() => setPass('feasibility')}>
                Next: ability →
              </button>
            {:else if pass === 'feasibility'}
              <button class="pass-next subtle" on:click={() => setPass('impact')}>
                ← Back to impact
              </button>
            {/if}
          </div>
        </div>

        {#if loading}
          <p class="loading">Loading…</p>
        {:else}
          <FocusMapGrid
            behaviors={visible}
            tray={tray}
            aspiration={aspirationTitle || 'my aspiration'}
            mode={pass}
            {selectedId}
            on:move={onMove}
            on:preview={onPreview}
            on:cancel={onDragCancel}
            on:star={onStar}
            on:select={(e) => (selectedId = e.detail.id)}
          />
        {/if}
      </section>
    </div>

    <div class="column side">
      <section class="card editor">
        <div class="card-head">
          <div>
            <h2>Selected behavior</h2>
            <p class="card-sub">Precise numbers, if dragging is not enough.</p>
          </div>
        </div>

        {#if selected}
          <div class="editor-body">
            <label class="field-label" for="behavior-title">Behavior</label>
            <div class="title-row">
              <input
                id="behavior-title"
                class="editor-title"
                type="text"
                bind:value={draftTitle}
                on:blur={commitTitle}
                on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <button
                class="star-btn"
                class:on={selected.is_golden}
                title={selected.is_golden ? 'Unstar' : 'Star as Golden Behavior'}
                aria-label={selected.is_golden ? 'Unstar' : 'Star as Golden Behavior'}
                on:click={() => toggleGolden(selected.id)}
              >
                ★
              </button>
            </div>

            <label class="field-label" for="behavior-kind">Kind</label>
            <select
              id="behavior-kind"
              class="editor-kind"
              bind:value={draftKind}
              on:change={commitKind}
            >
              {#each KINDS as kind (kind)}
                <option value={kind}>{KIND_LABELS[kind]}</option>
              {/each}
            </select>

            <div class="slide-group">
              <div class="slide-head">
                <span>Impact</span>
                <span class="slide-value">{selected.impact_score.toFixed(2)}</span>
              </div>
              <input
                class="slider"
                type="range"
                min="-1"
                max="1"
                step="0.05"
                value={selected.impact_score}
                aria-label="Impact score"
                on:input={(e) => slide('impact', e.currentTarget.value, false)}
                on:change={(e) => slide('impact', e.currentTarget.value, true)}
              />
              <div class="slide-ends"><span>not effective</span><span>very effective</span></div>
            </div>

            <div class="slide-group">
              <div class="slide-head">
                <span>Can I get myself to do it?</span>
                <span class="slide-value">{selected.feasibility_score.toFixed(2)}</span>
              </div>
              <input
                class="slider"
                type="range"
                min="-1"
                max="1"
                step="0.05"
                value={selected.feasibility_score}
                aria-label="Feasibility score"
                on:input={(e) => slide('feasibility', e.currentTarget.value, false)}
                on:change={(e) => slide('feasibility', e.currentTarget.value, true)}
              />
              <div class="slide-ends"><span>no</span><span>yes</span></div>
            </div>

            <div class="editor-actions">
              <button
                class="ghost-btn"
                title="Take this card off the map and back to “To place”"
                on:click={() => unplaceBehavior(selected.id)}
              >
                Unplace
              </button>
              <button class="ghost-btn" on:click={() => setArchived(selected.id, true)}>Hide</button>
              <button class="ghost-btn danger" on:click={() => removeBehavior(selected.id)}>
                Delete
              </button>
            </div>
          </div>
        {:else}
          <p class="editor-empty">
            Tap a card on the map (or a chip in the pile) to edit its title, kind and exact
            position. Arrow keys nudge the focused card; G stars it.
          </p>
        {/if}
      </section>

      <section class="card golden-card">
        <div class="card-head">
          <div>
            <h2>Golden behaviors</h2>
            <p class="card-sub">Two or three is plenty. This is a reference list, not a habit.</p>
          </div>
          <span class="golden-count" class:over={golden.length > 3}>{golden.length}</span>
        </div>

        {#if golden.length}
          <ul class="golden-list">
            {#each golden as b (b.id)}
              <li class="golden-item kind-{b.kind}">
                <span class="lane-dot" aria-hidden="true"></span>
                <div class="golden-copy">
                  <span class="golden-title">{b.title}</span>
                  <span class="golden-kind">{KIND_LABELS[b.kind]}</span>
                </div>
                <button
                  class="copy-btn"
                  class:copied={copied === b.id}
                  title="Copy this title"
                  aria-label="Copy this title"
                  on:click={() => copy(b.title, b.id)}
                >
                  {copied === b.id ? 'Copied' : 'Copy'}
                </button>
                <button
                  class="ghost-icon"
                  title="Unstar"
                  aria-label="Unstar {b.title}"
                  on:click={() => toggleGolden(b.id)}
                >
                  ★
                </button>
              </li>
            {/each}
          </ul>
          <div class="golden-actions">
            <button
              class="primary-btn"
              on:click={() => copy(golden.map((b) => b.title).join('\n'), 'all')}
            >
              {copied === 'all' ? 'Copied all' : 'Copy all titles'}
            </button>
            <button class="ghost-btn" on:click={archiveNonGolden}>
              Hide the rest
            </button>
          </div>
          {#if golden.length > 3}
            <p class="golden-note">
              More than three golden behaviors usually means none of them get the attention they
              need. Star the ones you would actually do this week.
            </p>
          {/if}
        {:else if goldenZoneEmpty}
          <div class="golden-empty">
            <p class="golden-empty-title">The Golden Zone is empty.</p>
            <p>
              Nothing on the map is both effective and doable yet. Two ways out: add more swarm
              ideas, or shrink one behavior until the real you could do it.
            </p>
            <div class="golden-empty-actions">
              <button class="primary-btn" on:click={spark}>Spark ideas</button>
              <button class="ghost-btn" on:click={() => setPass('impact')}>Back to the map</button>
            </div>
          </div>
        {:else}
          <div class="golden-empty">
            <p class="golden-empty-title">Nothing starred yet.</p>
            <p>
              Tap ★ on a card in the upper-right quadrant — effective and doable — to make it a
              Golden Behavior.
            </p>
          </div>
        {/if}

        {#if hidden.length}
          <div class="hidden-block">
            <button class="hidden-toggle" on:click={() => (showHidden = !showHidden)}>
              {showHidden ? '▾' : '▸'} Hidden ({hidden.length})
            </button>
            {#if showHidden}
              <ul class="hidden-list">
                {#each hidden as b (b.id)}
                  <li class="hidden-item kind-{b.kind}">
                    <span class="lane-dot" aria-hidden="true"></span>
                    <span class="hidden-title">{b.title}</span>
                    <button class="ghost-btn small" on:click={() => setArchived(b.id, false)}>
                      Restore
                    </button>
                  </li>
                {/each}
              </ul>
              <button class="ghost-btn small" on:click={restoreHidden}>Restore all</button>
            {/if}
          </div>
        {/if}
      </section>
    </div>
  </div>

  <ConfirmDialog
    open={!!pending}
    title={pending?.title ?? ''}
    body={pending?.body ?? ''}
    confirmLabel={pending?.confirmLabel ?? 'Delete'}
    on:confirm={confirmPending}
    on:cancel={() => (pending = null)}
  />
</div>

<style>
  .focus-map {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 4px 0 24px;
  }

  .card {
    background: #232636;
    border: 1px solid #2f3347;
    border-radius: 14px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .card-head h2 {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: #e6e9f5;
    margin: 0 0 4px;
  }

  .card-sub {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: #8b90a7;
  }

  .card-sub strong {
    color: #dcc9fb;
    font-weight: 700;
  }

  .aspiration-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
    background: linear-gradient(160deg, #2a2a45, #232636 60%);
    border: 1px solid #3a3e55;
    border-radius: 14px;
    padding: 14px;
  }

  .field-label {
    display: block;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin-bottom: 6px;
  }

  .aspiration-input {
    width: 100%;
    box-sizing: border-box;
    background: #1e1e2e;
    border: 1px solid #3a3e55;
    border-radius: 10px;
    padding: 10px 12px;
    color: #e6e9f5;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }

  .aspiration-input:focus {
    outline: none;
    border-color: #cba6f7;
    box-shadow: 0 0 0 3px rgba(203, 166, 247, 0.15);
  }

  .aspiration-note {
    margin: 7px 0 0;
    font-size: 11px;
    line-height: 1.45;
    color: #6c7086;
  }

  .aspiration-side {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .aspiration-select,
  .editor-kind {
    background: #1e1e2e;
    border: 1px solid #3a3e55;
    border-radius: 9px;
    padding: 8px 10px;
    color: #cdd6f4;
    font-size: 12px;
    font-weight: 600;
  }

  .aspiration-select:focus,
  .editor-kind:focus {
    outline: none;
    border-color: #b4befe;
  }

  .aspiration-actions {
    display: flex;
    gap: 8px;
  }

  .new-aspiration {
    display: flex;
    gap: 6px;
  }

  .new-aspiration input {
    flex: 1;
    min-width: 0;
    background: #1e1e2e;
    border: 1px solid #3a3e55;
    border-radius: 9px;
    padding: 8px 10px;
    color: #cdd6f4;
    font-size: 12px;
  }

  .new-aspiration input:focus {
    outline: none;
    border-color: #b4befe;
  }

  .ghost-btn,
  .primary-btn,
  .spark-btn,
  .copy-btn,
  .ghost-icon {
    border: none;
    border-radius: 9px;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
    transition: background 140ms, color 140ms, border-color 140ms;
  }

  .ghost-btn {
    background: #2b2f42;
    border: 1px solid #3a3e55;
    color: #a6adc8;
    padding: 7px 11px;
  }

  .ghost-btn:hover {
    color: #e6e9f5;
    border-color: #4b5068;
  }

  .ghost-btn.danger {
    color: #f38ba8;
  }

  .ghost-btn.small {
    padding: 5px 9px;
    font-size: 10.5px;
  }

  .primary-btn {
    background: #cba6f7;
    color: #1e1e2e;
    padding: 8px 13px;
  }

  .primary-btn:hover {
    background: #dcc9fb;
  }

  .primary-btn:disabled,
  .lane-add button:disabled,
  .spark-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .spark-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: #2d2a4a;
    border: 1px solid #4a4270;
    color: #dcc9fb;
    padding: 8px 12px;
    flex-shrink: 0;
  }

  .spark-btn:hover {
    background: #383357;
  }

  .lanes {
    display: grid;
    gap: 10px;
  }

  .lane {
    border: 1px solid #2f3347;
    border-radius: 12px;
    padding: 10px;
    background: #1f2130;
  }

  .lane-head {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .lane-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--kind-color, #89b4fa);
    flex-shrink: 0;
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

  .lane-name {
    font-size: 11.5px;
    font-weight: 700;
    color: #cdd6f4;
  }

  .lane-count {
    margin-left: auto;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: #2b2f42;
    color: #8b90a7;
    font-size: 10px;
    font-weight: 700;
    display: grid;
    place-items: center;
  }

  .lane-hint {
    margin: 5px 0 8px;
    font-size: 10.5px;
    color: #6c7086;
  }

  .lane-add {
    display: flex;
    gap: 6px;
  }

  .lane-add input {
    flex: 1;
    min-width: 0;
    background: #16161f;
    border: 1px solid #2f3347;
    border-radius: 9px;
    padding: 8px 10px;
    color: #cdd6f4;
    font-size: 12px;
  }

  .lane-add input::placeholder {
    color: #4b5068;
  }

  .lane-add input:focus {
    outline: none;
    border-color: var(--kind-color, #b4befe);
  }

  .lane-add button {
    border: none;
    border-radius: 9px;
    padding: 0 12px;
    background: #2b2f42;
    border: 1px solid #3a3e55;
    color: #cdd6f4;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }

  .lane-add button:hover:not(:disabled) {
    border-color: var(--kind-color, #b4befe);
    color: #e6e9f5;
  }

  .sparks {
    border-top: 1px dashed #2f3347;
    padding-top: 12px;
  }

  .sparks-head {
    margin: 0 0 8px;
    font-size: 11px;
    font-weight: 600;
    color: #8b90a7;
  }

  .spark-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .spark-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    max-width: 100%;
    padding: 6px 10px;
    border-radius: 999px;
    border: 1px dashed #3a3e55;
    background: #1f2130;
    color: #a6adc8;
    font-size: 11px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .spark-chip:hover:not(:disabled) {
    border-style: solid;
    border-color: var(--kind-color, #b4befe);
    color: #e6e9f5;
  }

  .spark-title {
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
    line-height: 1.35;
    max-width: 340px;
  }

  .spark-kind {
    font-size: 9px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #6c7086;
  }

  .spark-plus {
    color: var(--kind-color, #b4befe);
    font-weight: 700;
  }

  .wand-foot {
    margin: 0;
    font-size: 10.5px;
    color: #565b75;
  }

  .pass-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-bottom: 1px solid #2f3347;
    padding-bottom: 12px;
  }

  .passes {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .pass-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    padding: 7px 11px;
    border-radius: 9px;
    border: 1px solid #2f3347;
    background: #1f2130;
    color: #8b90a7;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }

  .pass-btn.active {
    background: #2d2a4a;
    border-color: #4a4270;
    color: #dcc9fb;
  }

  .pass-axis {
    font-size: 9.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    opacity: 0.7;
  }

  .pass-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .pass-progress {
    font-size: 10.5px;
    color: #6c7086;
    font-weight: 600;
    white-space: nowrap;
  }

  .pass-next {
    margin-left: auto;
    flex-shrink: 0;
    white-space: nowrap;
    border: none;
    border-radius: 9px;
    padding: 7px 12px;
    background: #a6e3a1;
    color: #1e1e2e;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }

  .pass-next.subtle {
    background: transparent;
    border: 1px solid #3a3e55;
    color: #a6adc8;
  }

  .pass-next.subtle:hover {
    border-color: #4b5068;
    color: #e6e9f5;
  }

  .loading {
    padding: 24px;
    text-align: center;
    color: #6c7086;
    font-size: 12px;
  }

  .editor-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .title-row {
    display: flex;
    gap: 6px;
  }

  .editor-title {
    flex: 1;
    min-width: 0;
    background: #1e1e2e;
    border: 1px solid #3a3e55;
    border-radius: 9px;
    padding: 8px 10px;
    color: #cdd6f4;
    font-size: 12.5px;
    font-weight: 600;
  }

  .editor-title:focus {
    outline: none;
    border-color: #b4befe;
  }

  .star-btn {
    width: 36px;
    border-radius: 9px;
    border: 1px solid #3a3e55;
    background: #2b2f42;
    color: #565b75;
    font-size: 15px;
    cursor: pointer;
  }

  .star-btn.on {
    background: #2d2a4a;
    border-color: #cba6f7;
    color: #cba6f7;
  }

  .slide-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .slide-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 600;
    color: #8b90a7;
  }

  .slide-value {
    font-variant-numeric: tabular-nums;
    font-size: 11.5px;
    font-weight: 700;
    color: #cdd6f4;
  }

  .slider {
    width: 100%;
    accent-color: #cba6f7;
    height: 22px;
  }

  .slide-ends {
    display: flex;
    justify-content: space-between;
    font-size: 9.5px;
    color: #565b75;
  }

  .editor-actions {
    display: flex;
    gap: 6px;
    margin-top: 2px;
  }

  .editor-empty {
    margin: 0;
    font-size: 11px;
    line-height: 1.5;
    color: #6c7086;
  }

  .golden-count {
    min-width: 24px;
    height: 24px;
    padding: 0 7px;
    border-radius: 999px;
    background: #2d2a4a;
    color: #cba6f7;
    font-size: 11px;
    font-weight: 700;
    display: grid;
    place-items: center;
  }

  .golden-count.over {
    background: #3b2c2c;
    color: #fab387;
  }

  .golden-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .golden-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: #1f2130;
    border: 1px solid #2f3347;
    border-left: 2px solid var(--kind-color, #cba6f7);
  }

  .golden-copy {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .golden-title {
    font-size: 12px;
    font-weight: 600;
    color: #e6e9f5;
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.35;
  }

  .golden-kind {
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #6c7086;
  }

  .copy-btn {
    background: #2b2f42;
    border: 1px solid #3a3e55;
    color: #a6adc8;
    padding: 5px 9px;
  }

  .copy-btn.copied {
    background: #a6e3a1;
    border-color: #a6e3a1;
    color: #1e1e2e;
  }

  .ghost-icon {
    background: transparent;
    color: #cba6f7;
    font-size: 12px;
    padding: 4px 6px;
  }

  .golden-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .golden-note {
    margin: 0;
    font-size: 10.5px;
    line-height: 1.5;
    color: #fab387;
  }

  .golden-empty {
    border: 1px dashed #3a3e55;
    border-radius: 12px;
    padding: 12px;
    background: #1f2130;
  }

  .golden-empty-title {
    margin: 0 0 5px;
    font-size: 12px;
    font-weight: 700;
    color: #cdd6f4;
  }

  .golden-empty p {
    font-size: 11px;
    line-height: 1.5;
    color: #8b90a7;
  }

  .golden-empty p:last-of-type {
    margin-bottom: 10px;
  }

  .golden-empty-actions {
    display: flex;
    gap: 6px;
  }

  .hidden-block {
    border-top: 1px dashed #2f3347;
    padding-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-start;
  }

  .hidden-toggle {
    border: none;
    background: transparent;
    padding: 0;
    color: #6c7086;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
  }

  .hidden-toggle:hover {
    color: #a6adc8;
  }

  .hidden-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 100%;
  }

  .hidden-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 9px;
    background: #1c1e2b;
    border: 1px solid #2a2d3f;
  }

  .hidden-title {
    flex: 1;
    min-width: 0;
    font-size: 11px;
    color: #8b90a7;
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.35;
  }

  .error-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: #3b2c2c;
    border: 1px solid #5a3a3a;
    color: #f5c2c7;
    border-radius: 10px;
    padding: 9px 12px;
    font-size: 11.5px;
  }

  .error-bar button {
    border: none;
    background: transparent;
    color: #f5c2c7;
    cursor: pointer;
    font-size: 12px;
  }

  .columns {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  /* Under 480 the three passes and their axis hints do not fit on one line; the
     hint is repeated under the map anyway, so drop it rather than wrap the bar. */
  @media (max-width: 479px) {
    .pass-axis {
      display: none;
    }
  }

  @media (min-width: 640px) {
    .lanes {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .aspiration-card {
      flex-direction: row;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
    }

    .aspiration-main {
      flex: 1;
      min-width: 0;
    }

    .aspiration-side {
      width: 240px;
      flex-shrink: 0;
    }

    .card {
      padding: 16px;
    }
  }

  @media (min-width: 1200px) {
    .columns {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 340px;
      gap: 16px;
      align-items: start;
    }

    .pass-bar {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    .passes {
      flex-wrap: nowrap;
    }

    .pass-meta {
      flex: 1 1 auto;
      justify-content: flex-end;
      flex-wrap: nowrap;
    }
  }

  @media (min-width: 1500px) {
    .columns {
      grid-template-columns: minmax(0, 1fr) 380px;
    }
  }
</style>
