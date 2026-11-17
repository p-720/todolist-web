# PomoTasker on the TV box (192.168.1.25)

Entware target: `armv7sf-k3.2` — **soft-float** userspace, **glibc 2.27**, Android 10, 4 GB RAM.
Nothing here runs on a normal dev box; every constraint below cost time to find.

## Runtime constraints

- **node**: Entware `node 18.20.2` is the newest armv7 build that runs on glibc 2.27
  (official/unofficial Node ≥ 22 need glibc ≥ 2.28; bun has no 32-bit ARM build at all).
- **that node ships with no ICU** (`process.versions.icu === undefined`), so V8 rejects
  `\p{...}` unicode-property regexes outright. Two consequences:
  - `jose` is pinned to **6.1.0** — ≥ 6.2 verifies with `/[\p{Cs}\p{Cn}]/u` and throws
    `SyntaxError: Invalid property name` at import time. Stay ≤ 6.1 until this box has ICU.
  - `npm run build` **cannot run on the box**: vite/rollup use `/\p{Surrogate}/u`.
    Build on a full-ICU machine and ship `build/` (the output is arch-independent JS).
- **OpenSSL**: Entware's node ipk is linked against `OPENSSL_3.4.0`, the box ships libopenssl 3.0.15.
  Rather than upgrade libopenssl box-wide (mihomo/python/curl depend on it), node gets private
  3.5 copies in `/opt/pomotasker/lib`, selected by `LD_LIBRARY_PATH` in the service config.
- **better-sqlite3** must compile on the box: the published `linux-arm` prebuilds are hard-float
  (this is soft-float) *and* need glibc ≥ 2.28. Entware's gcc is 8.4 and rejects the upstream
  `-std=c++20`, so `binding.gyp:12` gets `sed 's/-std=c++20/-std=c++2a/'` before building.
  The source has no C++20-only constructs, so `c++2a` is sufficient. Verified: doubles round-trip
  exactly (a hard-float module here would corrupt them silently).
- Any `node_modules/.bin` script fails with `sh: <tool>: not found` — the shebang `#!/usr/bin/env node`
  can't resolve because this Android rootfs has **no `/usr/bin/env`**. Call `node <path-to-tool>` directly.

## Layout

- app: `/opt/pomotasker` (data in `/opt/pomotasker/data`, pre-cutover snapshot in `data.pre-112-20261107`)
- config: `/opt/etc/pomotasker.conf` (`PORT`, `BASE_PATH=/pomotask`, proxy env, `LD_LIBRARY_PATH`)
- service: `/opt/etc/init.d/S99pomotasker {start|stop|restart|status}`, log `/opt/var/log/pomotasker.log`
- monitored by `service-watch` (`pomotasker|pomotasker/server.js|S99pomotasker`)
- egress requires mihomo: `HTTP(S)_PROXY=http://localhost:8092`; direct connections time out on this network

## Data moved from 192.168.1.112

.112 ran the app from a nix derivation with state in `/var/lib/pomotasker/data`. Consistent snapshot
taken without stopping it: `node --experimental-sqlite` + `VACUUM INTO` (no sqlite3 CLI on that host),
plus `auth-secret`, `vapid.json`, `google-oauth.json`, `google-token.json`, `calendar-prefs.json`
(the last three do not exist in the git checkout — copy them or calendar login starts blank).

## Edge

`nginx` on 192.168.1.153 (`/opt/etc/nginx/nginx.conf`, backup `nginx.conf.bak-pomotasker`):
`location /pomotask → http://192.168.1.25:3000`. Note `ugstore.kyrgyzstan.kg` still proxies
`http://192.168.1.112:3000`, so that hostname keeps using the old instance and the old DB.

## Deploying (learned the hard way on 2026-11-16)

- **Build here, ship `build/` + `package.json` + `package-lock.json`.** Not `node_modules`:
  install there with `npm ci` from the committed lock, or the jose pin and every native module
  goes wrong. Deploys that touch no dependency need no `npm ci` at all — the box keeps working.
- **Never move `build/` aside while the service is live.** `mv build build.pre-<ts>` followed by
  an extract leaves the old process free to be between its `stat` and its `open` on a file that
  is no longer there; the ENOENT on a static `ReadStream` has no handler, it is uncaught, and the
  whole server dies (service-watch brings it back, but the websockets go with it). Copy the old
  assets *over* the new ones instead — `cp -rn build.pre-<ts>/client/. build/client/` — so a phone
  still holding an older cached shell can resolve its own chunk names. Nothing hashes-changes
  the URL of `index.html`, so nothing old is ever served to a fresh client anyway.
- `/tmp` on the box is **read-only**. Scratch lives in `/opt/tmp`.
- root's login shell is **fish** — anything with `VAR=value` or `$0` breaks it. Upload a script
  and run it as `sh /opt/tmp/<name>.sh`.
- **No `scp`** (no sftp subsystem): stream files with `cat local | ssh box 'cat > /opt/tmp/f'`,
  or `tar -cf - build | ssh box 'tar -xf -'`.
- Every ad-hoc node script needs `export LD_LIBRARY_PATH=/opt/pomotasker/lib` first, or node dies
  on `libcrypto.so.3: version OPENSSL_3.4.0 not found` before it prints anything.
- Snapshot the DB before anything that writes it, and snapshot with `VACUUM INTO` through the
  app's own `better-sqlite3` — the live `-wal` held 1.7 MB, so a plain `cp` copies a stale file.
- Probe an authenticated endpoint by minting with the app's own signer:
  `node -e "import { signUserToken } from '/opt/pomotasker/auth-server.js'; ..."` with cwd
  `/opt/pomotasker` (every data path is cwd-relative). That exercises the real jose verify path,
  which is the whole reason the pin exists.
- **Rehearse on the box's own data before touching the box**: snapshot → copy the snapshot + a
  fresh `build/` into a scratch dir here → apply whatever the deploy would apply → run
  `tests/workouts.spec.js` against `node server.js` on that copy. It found three tests that only
  passed against the dev DB (see `fix(tests): stop the settings tests assuming a workout_* row
  exists`), and the first rehearsal attempt aborted for the right reason: the script refused a DB
  that already had workout rows.

## Workout history

The FitNotes history is in the box's DB as of 2026-11-16 (1590 sets / 215 days / 114 exercises /
9 categories / 9 plans), copied out of the dev DB with `scripts/export-workout.cjs` → `scripts/apply-workout.cjs`
(JSON in the middle, not an ATTACH: auditable, the apply runs in one transaction, and it refuses
a target that already has workout rows, so a repeat deploy cannot double-insert).

```bash
node scripts/export-workout.cjs data/pomotasker.db /tmp/history.json 1
# on the server, with the service stopped and the DB copied aside first:
LD_LIBRARY_PATH=/opt/pomotasker/lib node scripts/apply-workout.cjs data/pomotasker.db /opt/tmp/history.json --from-user 1 --to-user 1
# --dry-run to see what it would do; BETTER_SQLITE3=/path/to/better-sqlite3 if it cannot resolve one
```

`p720` is id 1 on both sides, so
nothing was remapped. `workout_*` settings rows were deliberately **not** copied: the server's
defaults are sane and the dev DB's `workout_rest_seconds` was 10.
