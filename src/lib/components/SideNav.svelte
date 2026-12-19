<script>
  import { base } from '$app/paths';
  import { goto } from '$app/navigation';
  import { authStore, logout } from '$lib/stores/auth.js';
  import { PALETTES, paletteStore } from '$lib/theme.js';

  export let activeTab = 'main';
  export let goalsBadge = 0;

  $: initial = ($authStore.username || '?').slice(0, 1).toUpperCase();

  async function signOut() {
    await logout();
    goto(`${base}/login`);
  }
</script>

<aside class="side-nav" aria-label="Primary">
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="13" r="7.5"></circle>
        <path d="M12 9.5v4l2.4 2.2"></path>
        <path d="M9.5 2.5h5"></path>
      </svg>
    </span>
    <span class="brand-word">PomoTasker</span>
  </div>

  <div class="nav-label">Workspace</div>
  <nav class="side-links">
    <button class="side-link" class:active={activeTab === 'main'} on:click={() => activeTab = 'main'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 6h18"></path>
        <path d="M3 12h18"></path>
        <path d="M3 18h18"></path>
      </svg>
      <span>Today</span>
    </button>

    <button class="side-link" class:active={activeTab === 'goals'} on:click={() => activeTab = 'goals'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M9 11l3 3L22 4"></path>
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
      </svg>
      <span>Goals</span>
      {#if goalsBadge > 0}
        <span class="side-badge">{goalsBadge}</span>
      {/if}
    </button>

    <button class="side-link" class:active={activeTab === 'workouts'} on:click={() => activeTab = 'workouts'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M6.5 6.5v11"></path>
        <path d="M17.5 6.5v11"></path>
        <path d="M3 9v6"></path>
        <path d="M21 9v6"></path>
        <path d="M6.5 12h11"></path>
      </svg>
      <span>Workout</span>
    </button>

    <button class="side-link" class:active={activeTab === 'focus'} on:click={() => activeTab = 'focus'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"></path>
        <path d="M18 16l.9 2.1L21 19l-2.1.9L18 22l-.9-2.1L15 19l2.1-.9z"></path>
      </svg>
      <span>Focus Map</span>
    </button>

    <button class="side-link" class:active={activeTab === 'stats'} on:click={() => activeTab = 'stats'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M18 20V10"></path>
        <path d="M12 20V4"></path>
        <path d="M6 20v-6"></path>
      </svg>
      <span>Statistics</span>
    </button>

    <button class="side-link" on:click={() => goto(`${base}/calendar`)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="17" rx="2"></rect>
        <path d="M16 2v4M8 2v4M3 10h18"></path>
      </svg>
      <span>Calendar</span>
    </button>
  </nav>

  <div class="side-rule"></div>
  <div class="side-cards">
    <slot name="cards" />
  </div>

  <div class="side-foot">
    <div class="palette-picker">
      <span class="palette-label">Palette</span>
      <div class="palette-row">
        {#each PALETTES as p}
          <button
            class="swatch"
            class:active={$paletteStore === p.id}
            style="background: {p.swatch}"
            title={p.name}
            aria-label={`${p.name} palette`}
            aria-pressed={$paletteStore === p.id}
            on:click={() => paletteStore.set(p.id)}
          ></button>
        {/each}
      </div>
    </div>

    <div class="side-user">
      <span class="avatar" aria-hidden="true">{initial}</span>
      <span class="user-name">{$authStore.username || 'Signed in'}</span>
      <button class="signout" title="Sign out" aria-label="Sign out" on:click={signOut}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
          <path d="M16 17l5-5-5-5"></path>
          <path d="M21 12H9"></path>
        </svg>
      </button>
    </div>
  </div>
</aside>

<style>
  .side-nav {
    display: none;
  }

  @media (min-width: 900px) {
    .side-nav {
      display: flex;
      flex-direction: column;
      min-height: 0;
      height: 100%;
      padding: 18px 14px 14px;
      background: var(--c-panel);
      border: 1px solid var(--c-line2);
      border-radius: 22px;
      overflow-y: auto;
      scrollbar-width: none;
    }

    .side-nav::-webkit-scrollbar {
      display: none;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 4px 16px;
    }

    .brand-mark {
      width: 32px;
      height: 32px;
      display: grid;
      place-items: center;
      border-radius: 10px;
      background: linear-gradient(145deg, color-mix(in srgb, var(--c-accent) 70%, white 30%), var(--c-accent));
      color: var(--c-accent-ink);
      flex-shrink: 0;
      box-shadow: 0 6px 16px color-mix(in srgb, var(--c-accent) 22%, transparent);
    }

    .brand-mark svg {
      width: 19px;
      height: 19px;
    }

    .brand-word {
      font-family: 'IBM Plex Serif', Georgia, serif;
      font-size: 16px;
      font-weight: 600;
      color: var(--c-ink);
      letter-spacing: -0.025em;
    }

    .nav-label {
      padding: 0 8px 6px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.15em;
      text-transform: uppercase;
      color: var(--c-faint);
    }

    .side-links {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .side-link {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      height: 32px;
      padding: 0 9px;
      border: none;
      border-radius: 9px;
      background: transparent;
      color: var(--c-muted);
      font-size: 12px;
      font-weight: 540;
      text-align: left;
      cursor: pointer;
      transition: background 140ms, color 140ms;
    }

    .side-link svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      color: color-mix(in srgb, var(--c-muted) 80%, var(--c-bg));
    }

    .side-link:hover {
      background: var(--c-panel2);
      color: var(--c-ink2);
    }

    .side-link.active {
      background: var(--c-accent-soft);
      color: var(--c-ink);
      font-weight: 640;
    }

    .side-link.active svg {
      color: var(--c-accent);
    }

    .side-badge {
      margin-left: auto;
      min-width: 18px;
      height: 17px;
      padding: 0 5px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--c-accent) 18%, var(--c-panel2));
      color: var(--c-accent);
      font-size: 9.5px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .side-rule {
      height: 1px;
      background: var(--c-line2);
      margin: 12px 4px;
    }

    .side-cards {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 0;
    }

    .side-utility {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 9px 9px;
      border: none;
      border-radius: 9px;
      background: transparent;
      color: var(--c-muted);
      font-size: 12px;
      font-weight: 540;
      text-align: left;
      cursor: pointer;
      transition: background 140ms, color 140ms;
    }

    .side-utility svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      color: color-mix(in srgb, var(--c-muted) 80%, var(--c-bg));
    }

    .side-utility:hover {
      background: var(--c-panel2);
      color: var(--c-ink2);
    }

    .side-foot {
      margin-top: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding-top: 14px;
    }

    .palette-picker {
      padding: 9px 4px 0;
      border-top: 1px solid var(--c-line2);
    }

    .palette-label {
      display: block;
      margin-bottom: 7px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--c-muted);
    }

    .palette-row {
      display: flex;
      gap: 7px;
    }

    .swatch {
      width: 21px;
      height: 21px;
      padding: 0;
      border-radius: 50%;
      border: 2px solid transparent;
      cursor: pointer;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
      transition: transform 120ms, border-color 120ms;
    }

    .swatch:hover {
      transform: scale(1.08);
    }

    .swatch.active {
      border-color: var(--c-ink);
    }

    .side-user {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 4px 0;
      border-top: 1px solid var(--c-line2);
    }

    .avatar {
      width: 27px;
      height: 27px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: var(--c-panel2);
      color: var(--c-accent);
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .user-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--c-ink2);
      font-size: 11.5px;
      font-weight: 600;
    }

    .signout {
      margin-left: auto;
      width: 30px;
      height: 30px;
      display: grid;
      place-items: center;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--c-faint);
      cursor: pointer;
      transition: background 140ms, color 140ms;
    }

    .signout svg {
      width: 16px;
      height: 16px;
    }

    .signout:hover {
      background: var(--c-panel2);
      color: var(--c-accent);
    }
  }
</style>
