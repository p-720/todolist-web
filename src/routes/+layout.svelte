<script>
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import { initSync, reconnect } from '$lib/stores/sync.js';
  import { loadAuth, authStore } from '$lib/stores/auth.js';
  import { initPalette } from '$lib/theme.js';

  let authed = $authStore.authenticated;

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register(`${base}/sw/service-worker.js`).then(() => {
      if (navigator.serviceWorker.controller) return;
      return new Promise(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
      });
    });
  }

  onMount(async () => {
    initPalette();
    const isAuthPage = $page.url.pathname === `${base}/login` || $page.url.pathname === `${base}/register`;
    authed = await loadAuth();
    if (!authed && !isAuthPage) {
      goto(`${base}/login`);
      return;
    }

    if (authed) initSync();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        reconnect();
        window.dispatchEvent(new CustomEvent('sync:habits'));
        window.dispatchEvent(new CustomEvent('sync:sessions'));
        window.dispatchEvent(new CustomEvent('sync:notes'));
        window.dispatchEvent(new CustomEvent('sync:goals'));
        window.dispatchEvent(new CustomEvent('sync:workouts'));
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  });
</script>

<svelte:head>
  <title>PomoTasker</title>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#1e1e2e" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <link rel="manifest" href="{base}/manifest.json" />
  <link rel="apple-touch-icon" href="{base}/icons/icon-192.png" />
</svelte:head>

<main class="app">
  <slot />
</main>

<style>
  :global(:root) {
    --bg: #1e1e2e;
    --surface: #232636;
    --surface2: #2a2e3f;
    --border: #363a4f;
    --text: #cdd6f4;
    --text-dim: #6c7086;
    --blue: #89b4fa;
    --green: #a6e3a1;
    --lavender: #b4befe;
    --mauve: #cba6f7;
    --red: #f38ba8;
    --yellow: #f9e2af;
    --peach: #fab387;

    --c-bg: #11131a;
    --c-panel: #1b1e29;
    --c-panel2: #202431;
    --c-line: #2a2f3f;
    --c-line2: #232736;
    --c-ink: #e6e9f2;
    --c-ink2: #a7adc0;
    --c-muted: #70778d;
    --c-faint: #5f6579;
    --c-accent: #cba6f7;
    --c-accent-soft: rgba(203, 166, 247, .11);
    --c-accent-ink: #191622;
    --c-mint: #a6e3a1;
    --c-mint-deep: #8ed58a;
    --c-mint-ink: #142016;
    --c-amber: #f9e2af;
    --c-amber-soft: rgba(249, 226, 175, .45);
    --c-quote-1: #2e2a4c;
    --c-quote-2: #24203c;
    --c-quote-border: #332e56;
    --c-quote-label: #c0b0e6;
    --c-quote-fine: #9d8cc9;
    --c-quote-text: #f3eefb;
    --c-quote-by: #b9a8e0;
    --c-glow-1: rgba(203, 166, 247, .07);
    --c-glow-2: rgba(166, 227, 161, .04);
    --c-scroll: #363a4f;
  }

  :global(:root[data-palette="pine"]) {
    --c-bg: #0f1411;
    --c-panel: #161c18;
    --c-panel2: #1d2520;
    --c-line: #28332b;
    --c-line2: #222c25;
    --c-ink: #ede9df;
    --c-ink2: #b8c0b5;
    --c-muted: #818d82;
    --c-faint: #5d6a5f;
    --c-accent: #e28a5f;
    --c-accent-soft: rgba(226, 138, 95, .14);
    --c-accent-ink: #181008;
    --c-mint: #63ab87;
    --c-mint-deep: #4a9271;
    --c-mint-ink: #0f1610;
    --c-amber: #d6ab61;
    --c-amber-soft: rgba(214, 171, 97, .45);
    --c-quote-1: #2b2019;
    --c-quote-2: #201812;
    --c-quote-border: #3b2c22;
    --c-quote-label: #e0b9a2;
    --c-quote-fine: #b38f7c;
    --c-quote-text: #f2ece4;
    --c-quote-by: #d9b39d;
    --c-glow-1: rgba(226, 138, 95, .08);
    --c-glow-2: rgba(99, 171, 135, .07);
    --c-scroll: #2c3a30;
  }

  :global(:root[data-palette="rosewood"]) {
    --c-bg: #161014;
    --c-panel: #211820;
    --c-panel2: #2a1e28;
    --c-line: #3a2a36;
    --c-line2: #2e222c;
    --c-ink: #f1e6ee;
    --c-ink2: #c4b0bf;
    --c-muted: #8e7a88;
    --c-faint: #6a5865;
    --c-accent: #f38ba8;
    --c-accent-soft: rgba(243, 139, 168, .12);
    --c-accent-ink: #1c0f16;
    --c-mint: #a6e3a1;
    --c-mint-deep: #8ed58a;
    --c-mint-ink: #142016;
    --c-amber: #f9e2af;
    --c-amber-soft: rgba(249, 226, 175, .45);
    --c-quote-1: #3a2230;
    --c-quote-2: #2a1822;
    --c-quote-border: #4a2c3c;
    --c-quote-label: #e9b9c9;
    --c-quote-fine: #bd8fa0;
    --c-quote-text: #f7eaf0;
    --c-quote-by: #dfb1c1;
    --c-glow-1: rgba(243, 139, 168, .07);
    --c-glow-2: rgba(203, 166, 247, .05);
    --c-scroll: #44303e;
  }

  :global(:root[data-palette="ocean"]) {
    --c-bg: #0c1518;
    --c-panel: #132025;
    --c-panel2: #192a30;
    --c-line: #223840;
    --c-line2: #1b2e34;
    --c-ink: #e3eef0;
    --c-ink2: #a9c2c8;
    --c-muted: #728d95;
    --c-faint: #526b72;
    --c-accent: #89dceb;
    --c-accent-soft: rgba(137, 220, 235, .12);
    --c-accent-ink: #0a1518;
    --c-mint: #7bd8b0;
    --c-mint-deep: #55b98f;
    --c-mint-ink: #0d1814;
    --c-amber: #f9e2af;
    --c-amber-soft: rgba(249, 226, 175, .45);
    --c-quote-1: #14303b;
    --c-quote-2: #0f242d;
    --c-quote-border: #1f424f;
    --c-quote-label: #a9d6e2;
    --c-quote-fine: #7fb1bf;
    --c-quote-text: #ecf5f7;
    --c-quote-by: #97c6d3;
    --c-glow-1: rgba(137, 220, 235, .08);
    --c-glow-2: rgba(123, 216, 176, .06);
    --c-scroll: #2a444d;
  }

  :global(*) {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  :global(html) {
    background: var(--c-bg);
    color: var(--c-ink);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    scrollbar-color: var(--c-scroll) transparent;
    scrollbar-width: thin;
  }

  :global(body) {
    min-height: 100vh;
    min-height: 100dvh;
  }

  .app {
    width: 100%;
    min-width: 0;
    margin: 0 auto;
    min-height: 100vh;
    min-height: 100dvh;
    background: var(--c-bg);
    overflow-x: hidden;
  }

  @media (max-width: 899px) {
    .app {
      max-width: 480px;
    }
  }

  @media (min-width: 900px) {
    .app {
      background:
        radial-gradient(900px 500px at 85% -10%, var(--c-glow-1), transparent 62%),
        radial-gradient(760px 440px at 6% 108%, var(--c-glow-2), transparent 68%),
        var(--c-bg);
    }

    :global(::-webkit-scrollbar) {
      width: 10px;
      height: 10px;
    }

    :global(::-webkit-scrollbar-track) {
      background: transparent;
    }

    :global(::-webkit-scrollbar-thumb) {
      background: var(--c-scroll);
      border: 3px solid transparent;
      border-radius: 999px;
      background-clip: content-box;
    }

    :global(::-webkit-scrollbar-thumb:hover) {
      background: var(--c-line);
      background-clip: content-box;
      border: 3px solid transparent;
    }
  }
</style>
