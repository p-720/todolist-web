<script>
  import { createEventDispatcher } from 'svelte';
  import { base } from '$app/paths';
  import { notifyWorkoutsChanged } from '$lib/stores/sync.js';

  // Seeded from the day view's own copy of GET /api/workout/settings rather than fetched
  // again: this sheet is opened from the view that already holds those rows, and a second
  // source of truth could offer a save of values the rest clock is not using.
  export let settings = {};

  const dispatch = createEventDispatcher();

  // A number, not a string: Svelte's number binding only coerces on input, so seeding a
  // string here would send "180" and get refused by the endpoint's integer rule.
  let restSeconds = settings.restSeconds ?? 180;
  let restSound = !!settings.restSound;
  let restVibrate = !!settings.restVibrate;
  let restNotify = !!settings.restNotify;
  let markComplete = !!settings.markComplete;
  let restAutoStart = !!settings.restAutoStart;
  let saving = false;
  let error = '';

  // The number box shows the raw seconds the user is typing; this is the reading a set
  // between actually gets, so "150" does not have to be a maths exercise to trust.
  function human(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return 'no rest';
    if (n < 60) return `${n}s`;
    const m = Math.floor(n / 60);
    const s = n % 60;
    return s ? `${m}m ${s}s` : `${m}m`;
  }

  // Reading Notification.permission is free; asking is not. The ask needs a gesture, page
  // load is the worst moment for it, and this click is the only gesture the feature will
  // ever get — so the ask lives here and nowhere else.
  const UNSUPPORTED = 'This browser cannot show notifications.';
  const BLOCKED = 'Your browser is blocking notifications for this site. Allow them in its site settings, then switch this back on.';
  const NOT_ALLOWED = 'Notification permission was not allowed, so the break will only beep. Switch this on again and allow the prompt.';
  let askFail = '';

  function noteFor(on, failed) {
    if (typeof Notification === 'undefined') return UNSUPPORTED;
    if (failed) return failed;
    if (!on) return '';
    if (Notification.permission === 'granted') return '';
    if (Notification.permission === 'denied') return BLOCKED;
    return 'Your browser has not given permission yet — switch this on and allow the prompt it shows.';
  }

  // `askFail` is named in the expression, not just read inside the function: Svelte 4 only
  // re-runs a reactive statement when a variable the expression itself names goes dirty, and
  // a refused prompt dirties nothing else.
  $: notifNote = noteFor(restNotify, askFail);

  async function askPermission() {
    // requestPermission answers with a promise in Chrome and Firefox and a callback in
    // older Safari; whichever one answers wins.
    return new Promise((resolve) => {
      const outcome = Notification.requestPermission((result) => resolve(result));
      if (outcome && typeof outcome.then === 'function') outcome.then(resolve, () => resolve('denied'));
    });
  }

  // On only when it can actually fire. A switch that looks on while the browser refuses to
  // show anything is the silent failure this feature exists to remove, so a refused prompt
  // bounces the switch back off and leaves the reason on screen.
  async function toggleNotify() {
    if (restNotify) {
      askFail = '';
      restNotify = false;
      return;
    }
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') {
      const perm = await askPermission();
      if (perm !== 'granted') {
        askFail = perm === 'denied' ? BLOCKED : NOT_ALLOWED;
        return;
      }
    }
    askFail = '';
    restNotify = true;
  }

  async function save() {
    saving = true;
    error = '';
    try {
      const res = await fetch(`${base}/api/workout/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restSeconds, restSound, restVibrate, restNotify, markComplete, restAutoStart }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Left to the server to phrase: the range rule lives with the column, and a
        // second copy here would drift and start accepting what the API refuses.
        error = data.error || 'Could not save those settings.';
        dispatch('error', error);
        return;
      }
      dispatch('saved', data);
      notifyWorkoutsChanged();
      dispatch('close');
    } catch {
      error = 'Could not reach the server.';
      dispatch('error', error);
    } finally {
      saving = false;
    }
  }
</script>

<div class="scrim" role="presentation" on:click={() => dispatch('close')}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Workout settings" on:click|stopPropagation>
    <p class="sheet-title">Workout settings</p>

    <form on:submit|preventDefault={save}>
      <label>
        Default rest
        <span class="rest-row">
          <!-- no min/max/step here on purpose: a native constraint violation blocks the submit,
               and the user gets a Save button that does nothing. "17" was silently refused that
               way. The endpoint owns the 0-3600 integer rule and its sentence is shown instead. -->
          <input class="num" type="number" bind:value={restSeconds} placeholder="180" autofocus />
          <span class="read">{human(restSeconds)}</span>
        </span>
      </label>
      <p class="note">The pause the countdown takes when an exercise has no rest of its own.</p>

      <p class="section-title">The break</p>

      <button class="toggle" class:on={restAutoStart} type="button" role="switch" aria-checked={restAutoStart} on:click={() => (restAutoStart = !restAutoStart)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="13" r="8"></circle>
          <path d="M12 10v3l2 2"></path>
          <path d="M9 3h6"></path>
        </svg>
        <span class="toggle-text">Start the break when I tick a set</span>
        <span class="state">{restAutoStart ? 'On' : 'Off'}</span>
      </button>
      <p class="note">Off leaves the countdown to the ⏱ button on each exercise.</p>

      <button class="toggle" class:on={restSound} type="button" role="switch" aria-checked={restSound} on:click={() => (restSound = !restSound)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="5 9 5 15 9 15 14 19 14 5 9 9 5 9"></polygon>
          <path d="M17 9.5a4 4 0 0 1 0 5"></path>
        </svg>
        <span class="toggle-text">Sound when the break ends</span>
        <span class="state">{restSound ? 'On' : 'Off'}</span>
      </button>

      <button class="toggle" class:on={restVibrate} type="button" role="switch" aria-checked={restVibrate} on:click={() => (restVibrate = !restVibrate)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="7" y="3" width="10" height="18" rx="2"></rect>
          <path d="M11 18h2"></path>
        </svg>
        <span class="toggle-text">Vibrate when the break ends</span>
        <span class="state">{restVibrate ? 'On' : 'Off'}</span>
      </button>
      <button
        class="toggle"
        class:on={restNotify}
        type="button"
        role="switch"
        aria-checked={restNotify}
        on:click={toggleNotify}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8"></path>
          <path d="M10.2 20a2 2 0 0 0 3.6 0"></path>
        </svg>
        <span class="toggle-text">Notify when the break ends</span>
        <span class="state">{restNotify ? 'On' : 'Off'}</span>
      </button>
      {#if notifNote}
        <p class="note perm-note">{notifNote}</p>
      {/if}
      <p class="note">Sound, vibration and the notification all apply to the break already running, from the moment it ends.</p>

      <p class="section-title">Logging</p>

      <button class="toggle" class:on={markComplete} type="button" role="switch" aria-checked={markComplete} on:click={() => (markComplete = !markComplete)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3"></rect>
          <path d="M8 12.5l3 3 5-6"></path>
        </svg>
        <span class="toggle-text">Mark sets complete as I log them</span>
        <span class="state">{markComplete ? 'On' : 'Off'}</span>
      </button>
      <p class="note">Off leaves a logged set unticked, so you tick it when the set is really done.</p>

      {#if error}
        <p class="form-error">{error}</p>
      {/if}

      <div class="sheet-actions">
        <button class="cancel-btn" type="button" on:click={() => dispatch('close')}>Cancel</button>
        <button class="submit-btn" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(17, 19, 28, 0.72);
    display: flex;
    align-items: flex-end;
    /* Same layer as the other day-view sheets: under ConfirmDialog's 60 and the bottom
       bar's 100, above the sticky rest bar's 5. */
    z-index: 40;
  }

  .sheet {
    background: #232636;
    border: 1px solid #363a4f;
    border-bottom: none;
    border-radius: 14px 14px 0 0;
    width: 100%;
    max-height: 82vh;
    overflow-y: auto;
    padding: 14px;
    /* The fixed bottom bar paints over the last 64px of anything on screen, so the
       sheet reserves that band itself - same fill, so the reserve is invisible. */
    padding-bottom: calc(78px + env(safe-area-inset-bottom, 0px));
  }

  .sheet-title,
  .section-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #6c7086;
    margin: 0 0 12px;
  }

  .section-title {
    margin: 20px 0 8px;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    color: #a6adc8;
    font-size: 12px;
    font-weight: 600;
  }

  .rest-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .num {
    flex: 1;
    min-width: 0; /* a number input will not shrink under its own digits otherwise */
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    padding: 10px 12px;
    color: #cdd6f4;
    font-size: 14px;
    font-family: inherit;
    min-height: 44px;
  }

  .num:focus {
    outline: none;
    border-color: #b4befe;
  }

  .read {
    color: #94e2d5;
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    margin-top: 8px;
    padding: 0 12px;
    background: #2a2e3f;
    border: 1px solid #454a60;
    border-radius: 10px;
    color: #6c7086;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .toggle.on {
    color: #f9e2af;
    border-color: #f9e2af;
  }

  .toggle-text {
    flex: 1;
    text-align: left;
    line-height: 1.3;
  }

  .state {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #6c7086;
  }

  .toggle.on .state {
    color: #f9e2af;
  }

  .note {
    color: #6c7086;
    font-size: 12px;
    line-height: 1.45;
    margin: 8px 0 0;
  }

  /* The permission state is a warning, not a server rejection — .form-error's red reads as
     "your save failed" when what it means is "Android has not been asked yet". */
  .perm-note {
    color: #f9e2af;
  }

  .form-error {
    color: #f38ba8;
    font-size: 12px;
    margin: 12px 0 0;
  }

  .sheet-actions {
    display: flex;
    gap: 8px;
    margin-top: 20px;
  }

  .cancel-btn,
  .submit-btn {
    flex: 1;
    border: none;
    border-radius: 10px;
    min-height: 44px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .cancel-btn {
    background: #363a4f;
    color: #a6adc8;
  }

  .submit-btn {
    background: #b4befe;
    color: #1e1e2e;
  }

  .submit-btn:disabled {
    opacity: 0.6;
  }

  @media (min-width: 900px) {
    .scrim {
      align-items: center;
      justify-content: center;
    }

    .sheet {
      max-width: 480px;
      margin: 0 auto;
      border-bottom: 1px solid #363a4f;
      border-radius: 14px;
      max-height: 74vh;
      /* no bottom bar above this width, so the reserve goes away with it */
      padding: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
  }
</style>
