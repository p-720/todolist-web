# ff

## Testing

### Prerequisites (once)
```bash
# Symlink @playwright/test to system nix store (avoids version conflicts)
ln -sf /nix/store/1i3ahl6fk8llj3f0qnpzmi6rvks5fxdi-playwright-test-1.59.1/lib/node_modules/@playwright/test node_modules/@playwright/test
```

### Run tests
```bash
# Terminal 1: start dev server
POMO_BASE='' npm run dev

# Terminal 2: run Playwright tests (fresh db is fine — the first login
# triggers the auth migration, which seeds the p720 user)
APP_URL=http://localhost:5173/pomotask \
POMOTASK_TEST_PASSWORD='...' \
/run/current-system/sw/bin/playwright test tests/pomotask.spec.js --project=firefox
```

Notes on auth (added with the multi-user rollout):
- Every `/api/*` route requires a session: login `POST /pomotask/api/auth`
  with `{action:"login",username,password}` sets a `pomo_token` cookie (JWT,
  1-year expiry, signing secret in `data/auth-secret`, mode 0600).
- Tests log in as `p720` (the migration owner); its password is only its
  scrypt hash in the code — pass the real one via `POMOTASK_TEST_PASSWORD`.
- The spec copies the API login's cookie into the browser context, since the
  Playwright `request` and `page` fixtures don't share cookies.
- `APP_URL` must use `localhost`, never `127.0.0.1`. The session cookie is set `Secure`
  (`src/routes/api/auth/+server.ts`), so a cookie jar drops it over plain http on a host
  that isn't a secure context — every `/api/*` call then answers 401, which reads exactly
  like broken auth rather than a hostname. (`localhost` is exempt; `127.0.0.1` is not.)

### Playwright on this machine (no system `playwright`, no browsers cache)
The nix-store `@playwright/test` symlink in the prerequisite above is gone after a
system rebuild, and `/run/current-system/sw/bin/playwright` no longer exists. Use the
npm copy and let playwright download its own firefox:

```bash
node node_modules/playwright-core/cli.js install firefox
# Firefox needs a lib union NixOS does not put on the loader path.
LIBS=$(nix-build -E 'with import <nixpkgs> {}; symlinkJoin { name = "pwlibs"; paths = [ gtk3 libX11 libXrandr libXcomposite libXdamage libXcursor libXi libXtst libXfixes libXext mesa libdrm libxkbcommon nss nspr alsa-lib cups libxshmfence gcc13 pango cairo fontconfig freetype expat dbus at-spi2-atk at-spi2-core atk ]; }' --no-out-link)
LD_LIBRARY_PATH="$LIBS/lib" PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 \
  APP_URL=http://localhost:5173/pomotask \
  node node_modules/@playwright/test/cli.js test tests/workouts.spec.js --project=firefox
```

Keep the lib-union path in `~/.local/share/pomotasker/pwlibs` and read it with
`LIBS=$(cat ~/.local/share/pomotasker/pwlibs)`, not from `/tmp/pwlibs`: `/tmp` gets emptied, and
when that symlink disappears every test fails with Firefox refusing to start, which looks
exactly like a broken browser install and nothing like a missing path file.

The file must point at `~/.local/share/pomotasker/pwlibs-root`, a **GC root**, not at the store
path. Built with `nix-build --no-out-link` it is collectable, and once nix collected it every
Firefox test failed on `libgtk-3.so.0: cannot open shared object file` — the same symptom, one
layer deeper. Rebuild with `cd ~/.local/share/pomotasker && nix-build ./pwlibs.nix -o pwlibs-root`.

`tests/workouts.spec.js` needs **no** password: it mints the same `pomo_token` JWT the
login endpoint would set (`signUserToken` + the user row from `data/pomotasker.db`) and
injects it as a cookie. `POMOTASK_TEST_PASSWORD` still wins when set, for runs against a
remote `APP_URL`.

### Production build check (dev server is NOT the shipped shape)
Everything normally runs against vite; `npm run build` + `node server.js` is what ships
(websocket mounted by the app itself, statics served by it too). To exercise that shape:

```bash
# every DATA path is process.cwd()-relative (db.ts, ws-server.js, reminders.js, auth-server.js,
# vapid.ts), so a scratch cwd is the whole isolation lever — but statics resolve from
# import.meta.url, so build/ has to move intact next to server.js.
mkdir -p /tmp/pomo-prod/data && cd /tmp/pomo-prod
ln -s /home/andrew/src/pomotasker/node_modules .
cp -a /home/andrew/src/pomotasker/{build,server.js,ws-server.js,reminders.js,auth-server.js,package.json} .
node -e "const D=require('better-sqlite3');new D('/home/andrew/src/pomotasker/data/pomotasker.db',{readonly:true})\
  .prepare('VACUUM INTO ?').run('/tmp/pomo-prod/data/pomotasker.db')"   # a plain cp misses the WAL
cp -p /home/andrew/src/pomotasker/data/auth-secret /tmp/pomo-prod/data/   # REQUIRED, not optional
# Without it the server silently *generates its own* data/auth-secret at boot, every request
# the spec makes with a locally-minted token answers 401, and all 42 tests fail in a way that
# looks completely like a production bug. (It did exactly that once.)
cd /tmp/pomo-prod && PORT=4310 HOST=127.0.0.1 BASE_PATH=/pomotask node server.js &

# POMOTASK_DB points the spec at the copy, so the test writes never touch the real data
LIBS=$(cat ~/.local/share/pomotasker/pwlibs) LD_LIBRARY_PATH="$LIBS/lib" PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 \
  APP_URL=http://127.0.0.1:4310/pomotask POMOTASK_DB=/tmp/pomo-prod/data/pomotasker.db \
  node node_modules/@playwright/test/cli.js test tests/workouts.spec.js --project=firefox
```

- **Kill the scratch server by port, not by process name** — under this nixpkgs `nodejs-slim` the
  server's comm is `MainThread`, so `ps -C node | rg server.js` matches nothing: the old process
  keeps holding 4310, every restart dies on `EADDRINUSE`, and the suite goes on testing whatever
  `ws-server.js` was on disk when it first booted. A green run that proves nothing. Use
  `ss -ltnp | rg :4310 | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | xargs -r kill`.
- **`npm run build` kills a running vite dev server** — it runs `svelte-kit sync`, which rewrites
  `.svelte-kit/generated/*` out from under it. `curl -s -o /dev/null -w '%{http_code}' \
  http://localhost:5173/pomotask/` after any build; restart with the documented `setsid nohup` line.
- **`POMO_BASE=''` is a no-op** — nothing in JS reads it; `base: "/pomotask"` is hardcoded in
  `svelte.config.js` and `vite.config.ts`. It survives only in this file's dev command.
- **node 18 for the box's runtime** (see `DEPLOY.md`: armv7, node 18.20.2, no ICU): nixpkgs no
  longer ships `nodejs_18`, so grab `https://nodejs.org/dist/v18.20.2/node-v18.20.2-linux-x64.tar.xz`
  and `npm rebuild better-sqlite3` against it in a copy of `node_modules` (better-sqlite3 dlopens
  lazily, so a mismatch surfaces at `new Database()`, not at import).
- **`jose` must stay ≤ 6.1.0** — ≥ 6.2 verifies with `/[\p{Cs}\p{Cn}]/u`, which a no-ICU V8 refuses
  to compile. Install on the box with `npm ci` from the committed lock, never by rsyncing this
  machine's `node_modules`.

### Notes
- Uses system `playwright` (nix store), not `playwright-cli` or npm `@playwright/test`
- `node tests/focus-map.test.mjs` checks the Focus Map geometry, quadrant sorting
  and spark bank without a browser or DB. `tests/focus-map.spec.js` mints the same
  `pomo_token` as `workouts.spec.js` (no password needed) and creates/deletes a
  scratch aspiration, so it leaves the real map alone.
- Dev server runs on `http://localhost:5173/pomotask` (SvelteKit base path)
- The dev server also serves the app websocket (`/pomotask/ws`, wired in
  `vite.config.ts`), so WS-dependent features can be tested in dev just like
  in the production build (`node server.js`).
- `find`/`grep` banned. Use `fd`/`rg` only.

## Android app

The Android app is a SEPARATE native Kotlin project at `/mnt/new/todolist-android`
(package `com.pomotasker.phone`, okhttp-based, talks to this app's API/WS).
This repo is the web server / PWA only — there is NO Capacitor here.

**Build it with the zenmaps dev shell** — there is no Android SDK or JDK on the PATH in a
normal shell, and the SDK lives only in the nix store:

```bash
cd /mnt/new/todolist-android
nix develop /mnt/md127/zenmaps -c ./gradlew assembleDebug   # /mnt/new/zenmaps no longer exists
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

`/mnt/new/todolist-android/AGENTS.md` has the full recipe: `local.properties` is required,
the HyperOS/Android-16 quirks that make notification debugging lie to you, the `dumpsys`
commands that actually answer the question, and why nothing here may write to the live
server while testing timers.

