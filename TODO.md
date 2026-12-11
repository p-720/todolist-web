# TODO

## Goal

Port PomoTasker (Rust/GTK4 desktop habit/pomodoro tracker) to a responsive web app using SvelteKit + Bun + SQLite, with server-side data sync between PC and mobile browsers.

## Tasks

### 1. Project Setup

- [x] Initialize SvelteKit project in /mnt/md127/todolist-bun (use `npx create-svelte@latest`, minimal template, no TypeScript)
- [x] Install dependencies: `better-sqlite3` (or `bun:sqlite`), `@tailwindcss/vite` (or plain CSS), `dayjs`
- [x] Configure Bun as runtime (bun dev / bun run)
- [x] Set up project structure: `src/lib/server/db.ts`, `src/routes/api/`, `src/lib/components/`

### 2. Database Layer (Server)

- [x] Create SQLite schema: `habits` table (id, description, order_index, timer_duration_seconds, mode, habit_type, min_value) and `sessions` table (id, habit_id, date, duration_seconds, completed_at, value)
- [x] Implement DB init and connection in `src/lib/server/db.ts` (auto-init on first access)
- [x] Implement server functions: getHabits, addHabit, updateHabit, deleteHabit, getSessionsForDate, addSession, getWeekSummary

### 3. API Endpoints

- [x] `GET /api/habits` — return all habits
- [x] `POST /api/habits` — create a habit (description, timerDuration, mode, habitType, minValue)
- [x] `PUT /api/habits/:id` — update a habit
- [x] `DELETE /api/habits/:id` — delete a habit + its sessions
- [x] `GET /api/sessions?habitId=&date=` — get sessions for a habit/date range
- [x] `POST /api/sessions` — record a session (habitId, date, durationSeconds, value)
- [x] `DELETE /api/sessions/:id` — delete a session

### 4. UI — Layout & Theme

- [x] Create responsive app layout (vertical habit list, works on narrow mobile and wide desktop)
- [x] Apply Catppuccin Mocha dark theme (background #1e1e2e, cards #232636, text #cdd6f4, accent #b4befe / #cba6f7)
- [x] Mobile: max-width container, larger touch targets. Desktop: centered narrow column (~380px)

### 5. UI — Habit List & Row

- [x] Build HabitList component: scrollable vertical list, shows all habits
- [x] Build HabitRow component: description label + 7-circle grid (Mon–Sun)
- [x] Circle states: empty (gray, show day letter M/T/W/T/F/S/S), complete (green/glow), partial (amber), today (highlighted border)
- [x] Timer-type habit: circle shows "Xm" (minutes) or day letter
- [x] Boolean-type habit: circle shows checkmark or day letter, click toggles
- [x] Number-type habit: circle shows value or day letter, click opens input

### 6. UI — Pomodoro Timer

- [x] Build TimerBanner component: circular clock ring (SVG or CSS), elapsed/remaining display, Start/Stop button
- [x] Timer modes: Timed (countdown from habit duration) and Stopwatch (count up). Toggle button.
- [x] On stop/complete: POST session to server, update circle visually
- [x] Show pomodoro count (total elapsed / duration = X.X pomodoros)
- [x] Use browser `setInterval` for timer tick, store active timer state in Svelte store

### 7. UI — Add/Edit Habit Dialog

- [x] Create modal dialog for adding a habit: description input, habit type selector (Timer/Boolean/Number), timer duration input (for Timer type), min value input (for Number type)
- [x] Create edit dialog: same fields, pre-filled
- [x] +Add Habit button at bottom of list

### 8. UI — Week Summary

- [x] Display week total: total sessions, total time, total pomodoros
- [x] Position below timer banner (or collapsible on mobile)

### 9. UI — Circle Context Actions

- [x] Long-press or right-click on today's circle: edit time, remove time, toggle complete
- [x] On mobile: tap opens the action options; tap non-today circle toggles that day

### 10. Polish & Mobile UX

- [x] Touch-friendly: circles at least 36x36px, buttons 44x44px minimum
- [x] Smooth transitions on circle state changes
- [x] Pull-to-refresh or auto-refresh on visibility change
- [x] Handle offline: if server unreachable, show error toast
- [x] Test on mobile viewport (320px–414px) and desktop viewport

## Discovered Tasks

- [x] `initSchema` created `uidx_sessions_run_key` before `migrateSessionRunKey`
      added the column → every existing (prod-shaped) DB 500s on every request the
      moment it is deployed. Caught by running the suite against a copy of the old
      dev DB; index creation now belongs to the migration only. Re-verified: old DB
      → login/habits 200, column + partial unique index present, duplicate run_key
      ignored, different run_key inserted.
- [x] Two-client Playwright test initially passed on clean HEAD: `browser.newPage()`
      makes a new browser *context*, so the second page had no session cookie and
      never became a client. Switched to `page.context().newPage()` + an assertion
      that both banners show the run — it then reproduces the bug on HEAD
      (2 sessions, both 2s, one stop) and passes with the fix.

## Not covered by tests

- Ghost-TTL expiry (`GHOST`/`MAX_SESSION` = 6h) and the refuse-to-save branch: both
  would need the threshold lowered by env or a 6h wait. The stale-startTime test
  covers the primary defence instead (the server ignores the client's wall clock).
- 4 pre-existing failures in `tests/pomotask.spec.js` (add/toggle/remove/start tests):
  they wait for `getByRole('button', { name: 'Add habit' })`, which the current UI
  calls "New habit". Identical failures on clean HEAD — stale tests, not this change.

## Notes

- Source of truth: `../todolist` (Rust app). Schema, habit types, circle logic, CSS colors all from there.
- Runtime: Bun (directory name implies this). Use `bun:sqlite` if it has the features, otherwise `better-sqlite3`.
- No auth needed (local server only).
- Timer state is client-side (browser interval). Session is recorded on server when timer stops.
- Catppuccin Mocha palette: bg #1e1e2e, surface #232636, border #363a4f, text #cdd6f4, blue #89b4fa, green #a6e3a1, lavender #b4befe, mauve #cba6f7, red #f38ba8, yellow #f9e2af.

---

## Feature: Numbered Goals (counters) — plan agreed 2025-07

New goal type `numbered`: a live integer counter moving from a **start** to a **target** (either direction; target 0 = "get number to 0"). Plain-text goals unchanged.

### Decisions (grilled)
- Live counter on the goal (`current_value`), **no auto-complete** — manual Complete button stays.
- One type `numbered` (not two up/down types); direction derived: target > start → ↑, else ↓.
- Integers only.
- Counter edited on the card: editable number field **+** −/− buttons, step 1, no step config.
- Per-day, recomputed live: `ceil(|target − current| / max(1, daysUntil(due) + 1))` (inclusive of today; overdue clamps to 1 → "do all now").
- Card: title (+overdue badge), counter row `− [current] + → target ↑/↓`, `Due X · N/day`, discreet progress bar along card bottom = `(current − start)/(target − start)` clamped 0–1 (guard start === target → 1).
- Add dialog: type picker Text/Numbered; Numbered adds Start + Target inputs (integers, required when numbered). Edit dialog: same; **changing start resets current to the new start** (incl. text→numbered); otherwise current is preserved.
- Migration: `ALTER TABLE goals ADD COLUMN type TEXT NOT NULL DEFAULT 'text'` + `start_value`, `target_value`, `current_value` INTEGER. Old rows → text/NULLs. `reminders.js` hand-synced schema gets the same columns. At creation `current_value = start_value`.
- Push (09:00): digest line for numbered goals `Title — N days left · 12 → 0 · 4/day`; overdue body `Overdue since <date> — <remaining> left, do <remaining> today`. Text goals: format unchanged.
- Pure math (`perDay`, `progress`, line formatting) in `src/lib/goal-math.js`, bundled by SvelteKit. `reminders.js` keeps a mirrored copy of the worker-side parts (flake ships `reminders.js` to the nix store WITHOUT `src/` — no src/ imports allowed there). `tests/reminders.test.mjs` asserts both copies agree.
- Tests: extend `tests/reminders.test.mjs` (perDay: normal/due-today/overdue/at-target; digest line ↑ and ↓) and `tests/goals.spec.js` (e2e: create numbered goal, counter +/− updates per-day, due-date edit recomputes).

### Implementation order
1. [x] `src/lib/server/db.ts`: schema + migration + `addGoal`/`updateGoal` take type/start/target; new `updateGoalValue(id, current)`
2. [x] `src/lib/goal-math.js`: `perDay()`, `progress()`, `numberedDigestLine()`, `numberedOverdueBody()`
3. [x] `src/routes/api/goals/+server.ts` + `[id]/+server.ts`: accept new fields in POST/PATCH (incl. `action: "value"`), integer validation
4. [x] `AddGoalDialog.svelte`: type picker + start/target inputs; edit prefill
5. [x] `GoalsView.svelte`: numbered card (counter row, per-day, progress bar)
6. [x] `reminders.js`: schema sync + migrate + use shared math in digest/overdue payloads
7. [x] Tests: `reminders.test.mjs` (unit) + `goals.spec.js` (e2e); verified: reminders unit OK, goals e2e 4/4, habits e2e 4/4, live DB migrated (old rows → type='text')

---

## Feature: Workout tab (FitNotes clone) — plan agreed 2026-11-15

Goal: retire FitNotes. Import the 2024-09-07 → 2026-11-15 history (1,589 sets, 215 days,
25 exercised / 114 defined, 9 categories, 6 goals, 2 routines / 9 day-sections), then log new
sets here with PBs, graphs, templates, supersets, a calendar grid, breakdown and a rep-max grid.

### Decisions (grilled)

- **PomoTasker becomes the logger.** FitNotes is retired; a later `.fitnotes` backup can still be
  merged, additively, keyed on `source_id`. A set deleted in FitNotes stays here (FitNotes deletes
  routinely: 2,000 historical ids, 1,589 rows left).
- **Native schema**, not a FitNotes mirror. FitNotes warts deliberately dropped: `_id`,
  `metric_weight` (always kg anyway), `training_log.unit` (that is a *distance* unit),
  `is_personal_record_first` (dead legacy column), superset membership by `(date, exercise_id)`
  join, and "a workout is a date with no row".
- **One session per date**: `UNIQUE(user_id, date)`. Backdating and editing past sets allowed.
- **PR semantics = FitNotes rep maxes**, not "top weight". A rep-max table per exercise;
  no PR column, everything derived on read, so an edit can never leave a stale record.
  Imported `is_personal_record` flags are decorative ("logged as PR") only.
- **Every saved set counts.** `is_complete` is a mid-session tick (starts the rest timer),
  never a filter — matching FitNotes, whose PR/volume SQL ignores it. 445 of the imported sets
  are unticked and must still count.
- **e1RM is hybrid**, matching the decompiled app: `reps <= 10 → w / (1.0278 - 0.0278*reps)`
  (Brzycki), else `w * (1 + reps/30)` (Epley). 649 of the imported sets are above 10 reps, so the
  second branch is not theoretical.
- **Volume = weight × reps.** Never sets × reps.
- **kg only.** Weight is stored in kg; per-exercise display units deferred. Cardio
  distance/time sets are not supported (0 imported rows); those 10 exercises import as
  `kind = 'inactive'`. Set kinds supported: `weight_reps`, `reps_only`.
- **Day is empty by default.** You add exercises like the app. Templates are pulled explicitly
  via a "copy" action, never auto-inserted. Weekday only orders/highlights template cards
  (the history proves the Monday/Tuesday mapping is aspirational).
- **A newly added exercise prefills from its own most recent set** (`4 × 10`), tap to clear.
  New exercises append to the day's last superset group; membership fixed via "move to group".
- **Exercise cues are real data**: 15 exercises have notes ("Partials") → show one truncated line
  on the log row and the picker row, full text on the exercise page.
- **Archive is the only delete.** Anything with history keeps it (PBs/rep-max grid still owned);
  hard delete offered only when there are zero sets. Same for templates and groups.
- **Categories are editable** (add/rename/recolour/reorder); deleting one moves its exercises to
  "Uncategorised".
- **Goals**: the 6 imported `type_id 9` rows are **estimated-1RM targets**, kept as such
  (workout-local table), shown with "at 10 reps that means N kg" to be actionable. NOT folded into
  the habit `goals` table — different notification semantics.
- **Settings** live in the existing `settings(user_id, key, value)` KV, namespaced
  `workout_*`, seeded on import from the FitNotes row (rest 180s auto-start vibrate sound 0.5,
  increment 1 kg, Monday week start, PRs on, mark-complete on).
- **Graph chrome is fixed**: points drawn, no trend line, padded auto floor, periods
  1m/3m/6m/1y/all. No settings UI (the backup shows they were never touched).
- **No new npm deps.** Graphs are hand-drawn SVG (repo precedent: the `TimerBanner` ring; the
  only other "charts" are CSS-height bars and a `<table>` heatmap). DEPLOY.md constrains the
  runtime to node 18 / no ICU / armv7, so nothing fancy.
- **Out of scope**: body tracker, plate calculator, bodyweight, workout start/end times, workout
  comments, push on PR, today-board integration, exercises-compare graph, favourite graphs.
- **Offline**: online-only saves in v1; a failed save must fail loudly, not silently.
- **Realtime**: client-side `send({type:'workouts:update'})` only. `ws-server.js` rebroadcasts any
  type verbatim, so no server change. Consequence accepted (same one goals already live with): a set
  logged by the Android app does not appear in an open browser tab until that tab refocuses.

### Schema (added to `initSchema`, `id`/`user_id`/`order_index`/`archived_at` per house style)

```sql
exercise_categories(id, user_id, name, color, order_index, archived_at, source_id, UNIQUE(user_id,name))
exercises(id, user_id, name, category_id, kind TEXT 'weight_reps'|'reps_only'|'inactive',
          notes, weight_increment REAL, default_rest_seconds, is_favourite, order_index,
          archived_at, source_id, UNIQUE(user_id,name))
routines(id, user_id, name, order_index, archived_at, source_id, UNIQUE(user_id,name))
session_templates(id, user_id, routine_id, name, weekday /*1=Mon..7=Sun, NULL=any*/,
                  order_index, archived_at, source_id)
template_groups(id, template_id, name, color, order_index, source_id)
template_exercises(id, template_group_id, exercise_id, order_index)
workout_sessions(id, user_id, date, created_at, UNIQUE(user_id,date))
session_groups(id, session_id, name, color, order_index)
session_exercises(id, session_id, group_id, exercise_id, order_index)
workout_sets(id, session_exercise_id, user_id, exercise_id, date, weight_kg REAL, reps,
             is_complete, order_index, logged_at, source_id)
exercise_targets(id, user_id, exercise_id, target_e1rm_kg, achieved_at, order_index,
                 source_id, UNIQUE(user_id,exercise_id))
-- indexes
idx_exercises_category(user_id, category_id)
idx_workout_sets_user_exercise_date(user_id, exercise_id, date)
idx_workout_sets_user_date(user_id, date)
idx_session_exercises_session(session_id)
-- re-import dedupe: unique but NULL-tolerant (native rows have source_id NULL)
CREATE UNIQUE INDEX ... ON workout_sets(user_id, source_id) WHERE source_id IS NOT NULL
```

`workout_sets` carries `user_id`/`exercise_id`/`date` denormalised on purpose: PB and calendar
queries must not join through `session_exercises` (that join is where the `sessions` table's
`OWNED_HABIT` fragment already caused a param-count bug).

### Math — `src/lib/workout-math.js` (pure, no DB, no DOM)

- `e1rm(weight, reps)` → hybrid formula, 0 when weight or reps ≤ 0.
- `repMaxTable(sets)` → for each rep count r observed: `repMax(r) = max weight among sets with
  reps >= r`, which is exactly why one heavy set at 5 reps becomes the 4RM *and* the 5RM.
  Also returns `superseded` (faded cells) and, for r ≤ maxObserved, the estimated projection
  `est(r) = bestE1rm * (1.0278 - 0.0278*r)` for r ≤ 10, else `bestE1rm / (1 + r/30)`.
- `prEvents(sets)` → the set that first raised the table for its own rep count: earliest by
  `(date, id)`, weight (2dp) equal to `repMax(its reps)` AND strictly above every set at higher
  rep counts. Ties resolve earliest-date-then-lowest-id, as FitNotes does.
- `volume(weight, reps)`, `volumeByWeek(sets)` (Monday first, `(getDay()+6)%7`),
  `breakdown(sets, by='category'|'exercise', metric='volume'|'sets'|'reps')`.
- Rounding: compare weights at 2dp (`x.toFixed(2)`), because float noise in `metric_weight`
  is why FitNotes wraps its SQL in `ROUND(..., 2/4)`.

### Import — `scripts/import-fitnotes.mjs`

`node scripts/import-fitnotes.mjs [path.fitnotes] [--to db] [--user p720] [--dry-run]`
- Reads the SQLite backup read-only via `better-sqlite3`.
- Idempotent: matches on `source_id`, `INSERT OR IGNORE`, never deletes, never rescales.
- Maps: `Category` → categories (signed ARGB → `#rrggbb`); `exercise` → exercises (type 0 →
  `weight_reps`, 7 → `reps_only`, others → `inactive`; keeps notes and `weight_increment`);
  `Routine`/`RoutineSection` → routines/templates (weekday parsed from a leading
  "Monday|Tuesday|…/Everyday" in the section name, NULL otherwise); `WorkoutGroup` rows with
  `date = ''` → `template_groups` + `template_exercises`; rows with a real date → the day's
  `session_groups`/`session_exercises`; `training_log` → `workout_sets` (kg straight through,
  `is_complete` kept, `logged_at` = its date); `Goal` `type_id 9` → `exercise_targets.target_e1rm_kg`
  (other goal types: reported and skipped — the backup has only type 9).
- Seeds `workout_*` settings from the FitNotes `settings` row.
- Prints a checksum report and fails loudly if counts move on a second run:
  `1589 sets · 215 days · 25 exercised · 114 defined · 9 categories · 6 targets · 2 routines ·
  9 templates · 7 template groups`.

### API (all `requireUser`, JSON in camelCase / rows out snake_case, `?type=` discriminators)

- `GET/POST /api/workout/day?date=` — today's session tree (groups → exercises → sets), creates
  the session row on first mutation. `PATCH/DELETE /api/workout/day/[id]`.
- `POST /api/workout/sets` `{exerciseId, date, weight, reps}` → `{id, isRepMax, prLabel}`;
  `PATCH /api/workout/sets/[id]` (value edit, `{action:"complete"}` tick);
  `DELETE /api/workout/sets/[id]?move=up|down`.
- `GET/POST /api/workout/exercises`, `PATCH/DELETE /[id]` (archive; `?picker=1` returns the
  picker shape: search, category chips, last-used order, `lastWeight/lastReps/lastDate`).
- `GET/POST /api/workout/categories`, `PATCH/DELETE /[id]`, `PATCH` reorder.
- `GET/POST /api/workout/templates`, `POST /api/workout/templates/[id]/copy` → inserts into a day.
- `GET /api/workout/stats?type=history|pb|repmax|progress|breakdown|calendar|exercise` with
  `&range=1m|3m|6m|1y|all&categoryId=&exerciseId=`.
- `GET/POST /api/workout/targets`, `DELETE /[id]`.

### UI — `WorkoutView.svelte` + friends, 4th bottom tab (client state, self-contained)

Sections, in order: Today card (empty day; FAB = "Add exercise") → template cards with copy
button + weekday marker → month strip + history list → analysis → rep-max grid → PB list →
settings block. Exercise drill-down replaces the list in-tab (no new route). Style follows the
house recipe literally: mobile rules then one trailing `@media (min-width: 900px)` block,
hardcoded hex (do not "improve" with `var(--…)` — 9 of 10 components hardcode), cards
`#232636` / border `#363a4f` / radius 12 → 18, section titles 11px/600/0.12em/uppercase
`#6c7086`, inline stroke SVG icons, no new dialog pattern (overlay + bottom sheet, desktop
centred modal).

Design bar (from `$design-taste-frontend`, applied as a *quality* bar inside the existing
Catppuccin system — not its palette-deal/hero/landing-page machinery, which would fight the app):
one section per screen, equal left/right edges on the tab's grid, one card style, one radius
scale, tap targets ≥44px, hover/press feedback on every control, no filler copy, no generic
"AI dashboard" chrome, contrast read in a real browser at 390 / 900 / 1440.

### Milestones (branch `workout-tab`, one commit per step, each shippable)

- **M1** schema + import + history + PBs + exercise pages + graph + rep-max table
- **M2** templates, log-a-set, supersets, rest timer, exercise/category CRUD
- **M3** calendar month grid, breakdown donut, rep-max grid screen, progress graphs

### Implementation order (M3)

- [x] 1. Month grid in History (`stats?type=calendar&month=`, volume-coloured cells, arrows,
      cell opens its day) — `a072ddb`. `loadMore`/`historyCursor` dropped from the tab; the
      month arrows are the time travel now. `maxVolume` is all-time so months stay comparable;
      intensity is a cube root because linear hid 166 of the 215 real days in the palest band.
- [x] 2. Weekly progress graph + breakdown donut (`stats?type=progress|breakdown`, metric and
      range chips shared by both, in History below the grid) — `b3b2ed6`. `fillWeeks` fills the
      weeks you skipped because `volumeByWeek` deliberately omits them; `WorkoutGraph` grew a
      `bars` prop because a line through weekly volume invents the weeks you did not train.
- [x] 3. Rep-max grid screen in Records (`stats?type=repmax` already works — UI only) — `af08f10`.
      Needed a math fix first: `repMaxTable` only emitted rep counts you had done, so the grid
      had holes where you never tested exactly 7 reps. A hole was not "unknown" — repMax(r) is
      the best across sets of r reps *or more*, so it is a 7RM you never took. It now fills
      maxReps → 1; `prEvents` and `holdsRepMax` verified unchanged in behaviour.

**M3 done** (`a072ddb`, `890d3ea`, `af08f10`): month grid, weekly volume bars, muscle
breakdown, rep-max grid. What the tab still cannot do is in *Follow-ups from using it* below.

### Implementation order (M1)

- [x] 1. `src/lib/server/workout-ddl.js` (shared DDL, imported by `db.ts` AND the import script —
      no mirror, so no drift) + `db.ts` tables, `migrateWorkouts(db)`, workout query layer
- [x] 2. `src/lib/workout-math.js` — e1RM, rep-max table, PR events, volume/breakdown/week math
- [x] 3. `tests/workout-math.test.mjs` — unit tests on the math (exact numbers, no browser)
- [x] 4. `scripts/import-fitnotes.mjs` — idempotent importer + checksum report
- [x] 5. run import against local `data/pomotasker.db`, verify checksums (db backed up first)
      — 2817 rows: 114 exercises, 215 days, 1589 sets, 6 targets, 8 settings. Second run reports
      `no-op: 0 rows inserted anywhere`.
- [x] 6. `src/routes/api/workout/**` — day, sets, exercises, stats (pb/exercise/history)
      (`/days` and `/routines` were never needed: the root `+layout` load feeds the day list)
- [x] 7. `BottomNav.svelte` + `SideNav.svelte` — "Workout" tab
- [x] 8. `src/lib/components/WorkoutView.svelte` — history + PB list + exercise drill-down + SVG line graph
- [x] 9. `src/lib/stores/sync.js` + `+layout.svelte` — `workouts:update` → `sync:workouts`
- [x] 10. `tests/workouts.spec.js` — login, PB numbers, graph renders, add a set, PR state
- [x] 11. build + browser check at 390 / 900 / 1440
      — fixed from the browser pass: `.seg` collapsed to 8px inside the height-capped
      `.main-panel` flex column (clipped the History/Records/Exercises bar); metrics bar
      pushed the range chips off the card; target card showed "0 kg now" because the
      exercise overview returned the raw `exercise_targets` row without `current_e1rm`;
      "1 exercises" → "1 exercise".

### Implementation order (M2 — log a day)

- [x] 1. day tree carries `last` (previous session's weight/reps) and `isRecord` per set
- [x] 2. day mutations: add/remove exercise, reorder, move between blocks; add/rename/
      reorder/delete blocks
- [x] 3. plans: `GET/POST /templates`, `POST /templates/[id]/apply` (idempotent), save a day
      as a plan; `GET /settings` for rest defaults
      — dead code until then: `moveSessionExercise` asked for a column `ws.session_id` that
      does not exist (every move would 500) and `addGroup` returned the prepared statement
      instead of its rowid.
      — `routines` (2 imported rows) has no children table, so the picker lists plans
      (`session_templates`, 9) — the weekday ones are what the source app actually logged.
      Consider dropping `routines` or importing routine → section links.
- [x] 4. `WorkoutDay.svelte` — blocks, set chips (tap to edit, long-press/right-click to
      tick), prefilled log row, remove/reorder, exercise picker, plan sheet, rest timer bar
- [x] 5. `WorkoutView.svelte` — Day tab first and default; History day rows open that day
- [x] 6. `src/lib/rest-timer.js` + `tests/rest-timer.test.mjs` (delegated) — 18 tests, and
      it matched the surface the component already called, so no UI edit was needed
- [x] 7. day-view spec in `tests/workouts.spec.js` + browser pass at 390 / 900 / 1440
      (15 shots via `scripts/shots.mjs`). What the pass caught:
      — `removeExercise` dropped its draft row *before* reloading, and the prefill inputs
        bind `draft[ex.id].weight` directly, so the render in between read `.weight` off
        undefined and threw the whole day view away. Cleanup now happens after the reload.
      — two GETs could race (date flip, or a mutation's reload vs a timer-driven one) and
        an older response could repaint deleted rows; `loadDay` now has a generation guard.
      — after logging a set the prefill still offered the *previous session's* last set.
        It now offers what you just logged, which is what makes mid-workout logging fast.
      — "1 exercises" in the plan sheet.
      Caveat for future specs: Playwright auto-dismisses `confirm()`, so removing an
      exercise that has sets needs `page.on('dialog')` handled, and `getByRole` name
      matching is substring-ish — "Plan" also hits "Save as plan" without `exact: true`.
- [x] 8. exercise editor + category CRUD screens — `be4877d`. Editor sheet on the drill-down
      (name, category, notes, weight step, rest, favourite); category manager (rename, recolour
      from the habit palette, add, delete).
      — `DELETE /exercises/:id` is unreachable from the UI as built: the library filters
        `set_count > 0`, so only exercises the app would let you delete are already hidden.
        Archive is one-way (no unarchive endpoint).
      — No `kind` control: nothing in the app reads `kind`, so a `reps_only` option would
        promise a day view that hides the weight field, which does not exist.

### Next (user-picked after M3)

- [x] 1. Plan editor — `2691500`. `PATCH`/`DELETE /templates/:id`, editor sheet, blocks carried
      through apply. Saves replace the whole structure because a plan's block has no identity the
      client can see (`template_groups.id` is a row id nothing on screen holds).
      — the DDL's `ON DELETE CASCADE` is **dead code**: no `PRAGMA foreign_keys = ON` is ever
        issued, so nothing in this schema is enforced. Worth a look before it bites a join.
      — A block's identity on a day is its **name**, so two plans both containing "Superset 1"
        stamp onto the same block. Fine for the imported data, ambiguous once blocks are named.
- [x] 2. Workout settings sheet — `ec97dc9`. Rest length, sound, vibrate, mark-complete, and
      `workout_rest_auto_start` wired so it means what it says (it was in the payload and read by
      nothing). `weight_increment` (global *and* per-exercise) and `track_prs` are still dead data
      — left in the GET, unwritable, so nobody ships a control that changes nothing.
      — the rest input has no min/max/step: a native constraint violation blocks form submit
        silently and turned Save into a dead button. The endpoint's 400 sentence is the validator.
- [x] 3. Multi-device sync — `1326007`. Every workout write goes through one named helper.
      The wire echo was **already** filtered by `clientId`, so the leftover refetch came from
      `send()` dispatching locally first — and that copy carries no `clientId` at all, so the fix
      is tagging the local dispatch, not adding a filter. Only `workouts:update` carries a detail
      object, so habits/goals/sessions/notes/timer receive byte-identical events.
      — the day view defers a remote refresh while a field is focused (every logged set is a live
        input) and coalesces a burst into one GET.
      — `ws-server.js` still echoes to the sender. It should gain an additive
        `broadcastToUser(..., { exceptSocket })` and `clientId` should stop being a client-side
        `Math.random()` — decide with the Android app in view, not as a bare edit.
- [x] 4. Library scope + unarchive — `0335044`. Trained / All / Archived, `action:"unarchive"`,
      and Delete stops being dead code. `includeArchived` ("also include") could not say "only
      archived" and had no caller at all; `archivedOnly` is its sibling, not an overload.
      — the counts line counts the **whole library** deliberately: a number that follows the last
        chip tapped is a number you can't trust.
      — library truth: 114 defined, 29 trained, 85 never trained (the 104/25 figures quoted
        earlier were stale).

### Also worth doing, in rough order of "it bites you first"

- [x] 0. Create an exercise — `21ff49c`. The endpoint existed; no client ever called it, so the
      library was frozen at whatever the import brought in. `UNIQUE(user_id, name)` is
      **case-sensitive**, so `Lat pulldown` / `Lat Pulldown` would be two exercises each holding
      half your records — checked server-side on `LOWER(TRIM(name))`, index kept as the race
      guard. Zero such collisions in the 114 rows today, so no merge tool.
      — also fixed: the day picker's sheet had no mobile bottom reserve, so a short list sat
        under the fixed bottom nav and could not be tapped at all.
      — schema fix that would remove the client check: `COLLATE NOCASE` on the unique index,
        which needs a migration over the live table.
- [ ] A. Production smoke test. Everything so far has been verified against **vite dev**; the
      shippable shape is `npm run build` + `node server.js` (adapter-node) with the websocket
      mounted by the server rather than proxied by vite. Run the whole suite against that.
- [ ] B. Dead-data sweep. Read by nothing: `workout_weight_increment`, `workout_track_prs`,
      `workout_week_start` (not even in the API), `exercises.kind`, `session_templates.routine_id
      / weekday / archived_at`, the whole `routines` table (2 rows, no children table).
      Plus: **no `PRAGMA foreign_keys = ON` is ever issued**, so every `ON DELETE CASCADE` in the
      DDL is decoration. Decide whether to enable it (audit for existing orphans first) or stop
      pretending in the schema.
- [ ] C. Design pass over all five tabs at 360/390/768/900/1440 against the design bar.
- [ ] D. Native Android workout support (`/mnt/new/todolist-android`, Kotlin, separate repo) —
      it has **zero** workout code, so a phone can't yet produce the events the sync above carries.
      The phone's browser gets the PWA today; that's the cheap path to logging in the gym.

### Follow-ups from using it (2026-11-15)

- [x] 1. Sets log as **rows with live inputs**, not chips you tap into an edit mode. Each
      row commits on blur/Enter via `PATCH /sets/:id` and updates optimistically from the
      response — reloading the day on every blur rebuilt the rows and stole focus the
      instant you tabbed out of the weight box.
- [x] 2. Max reps ever done at the weight you typed, under every row.
      `bestRepsForWeight` (exact bucket within 0.01, else the heaviest strictly below,
      highest reps wins ties) + `bestRepsByWeight` buckets on the day payload, one
      GROUP BY per day load rather than per exercise.
- [x] 3. A plan opens **in the sheet** with a tick box per exercise, so one popup is the
      whole decision: which of its exercises go on the day, and which are already there
      (`3/4` in the header). No queue, no checklist card on the day, no `＋ all`.
      Un-ticking is the same removal as the exercise's own ✕, so it confirms when sets
      are logged under it. `POST /templates/:id/apply` is unused by the UI.
      — plan exercises all land in the last block you have (screenshots show a plan's
        exercises under `SUPERSET 1`). Keeping the plan's own blocks means carrying its
        group names through the POST, which is a server change.
- [x] 4. Category chips filter the library (`?categoryId=`), toggle off by re-tapping.
- [x] 5. Scrolling: the workout view had no scroll region while Goals and Stats each own
      one, so `.app-container`'s `height:100dvh; overflow:hidden` clipped History, Records
      and any busy Day below the tab bar with nothing to scroll. Added `.workout-scroll`
      and made the tab bar sticky inside it.
- [x] 6. Ticking a set arms the break (and re-ticking re-arms it). Un-ticking does not —
      that is a mistake being corrected, not a set being finished.
- [x] 7. The rest timer moved to a module store (`stores/rest.js`) so it survives the day
      view unmounting, and renders as a sticky bar below 1360px and as a right-sidebar
      card from 1360px up. Expiry sound/vibration live in `sfx.js`, registered by the page,
      because the hook a component owned died with it while the countdown went on.
      — `.rail-block { display: flex }` inside the 900px media query beat the base
        `.rail-rest { display: none }` by source order, so the countdown showed twice.
- [x] 8. Adding an exercise stamps in the sets from its last session as editable rows,
      instead of showing "last 12 Nov: 4×10 4×11 …" to copy by eye. The copies come in
      unticked. Only a fresh add copies — `sessionExerciseFor` is idempotent, so a second
      tap on the same exercise would otherwise double its rows.
- [x] 9. Deletes ask through `ConfirmDialog.svelte` rather than the browser's `confirm()`.
      Six other call sites in the app still use the native one (`+page.svelte`,
      `HabitList`, `GoalsView`, calendar) — same swap when someone wants it.

---

# Bug fix: stopping a timer can record an insane duration (2026-12-02)

## Goal

Make the recorded session duration come from one guarded, server-clocked calculation, so stopping a 5-minute timer can never write a 1h51m session into a habit's day circle.

## Diagnosis (evidence)

- Every stop path computes `elapsed = Date.now() - state.startTime`, where `startTime` is a **wall clock written by whichever client started** (browser / rofi python / Android) and read **by whichever web client is connected at stop time**. No server clock, no clamp, no dedup.
- `ws-server.js` keeps `state.snapshot` in memory and only clears it on an explicit stop → a lost stop leaves a **ghost running timer** whose age is then written as the next session's duration.
- `sync.js:103` `timerStore.set(msg.data)` on `timer:sync` overwrites a **locally started** timer with the server's state (a start sent while the socket is CONNECTING never reaches the server) → the user stops "their" timer and records the ghost's age, under the habit they clicked.
- `sync.js:106` every connected web client runs `timerStore.stop()` on a network `timer:stop` → N clients = N sessions for one stop.
- `HabitRow.stopTimer` re-implements the stop: no `running` check, no negative clamp, takes the habit from its closure but the elapsed from the store, and leaves the store `running` for the whole awaited session POST (double tap = second session).
- Live DB has no 6665-ish row in the last 120 days (TimeEditor `DELETE`s the day's sessions before re-inserting, so hand-corrections erased it).

## Tasks

### 1. Server owns the run clock (`ws-server.js`)

- [x] Track the per-user active run: `runId`, `startServerMs`, last-seen client `startTime`; open a run on `timer:update` with `running:true` and an unknown run/startTime, close it on `timer:stop` or a `running:false` update.
- [x] Stamp every outbound state with `runId`, `serverStartMs`, `serverNow`; attach `serverElapsed` (integer seconds, clamped ≥ 0) to the stop broadcast and to `timer:sync`.
- [x] Re-announce handling: when a client re-announces a run the server never saw, set `startServerMs = Date.now() - min(announcedElapsed, MAX_SESSION) * 1000` (keeps a legit offline run, bounds garbage).
- [x] Expire ghosts: on `timer:sync`, if the tracked run is older than `GHOST_TTL` (6h), send a stopped state and log `[ws] expired ghost timer …`.

### 2. Client elapsed from the server clock (`src/lib/stores/timer.js`, `sync.js`)

- [x] Keep `runId`, `serverStartMs`, `serverOffset` (serverNow − Date.now() at receipt) in the timer store; refresh on every sync/update.
- [x] `timerStore.stop(opts)` prefers `serverElapsed` / `serverNow − serverStartMs`, falls back to local math, and never returns < 0.
- [x] Refuse-to-save guard: elapsed > `MAX_SESSION` (6h) → skip the session POST, reset the timer, notify + console.error instead of writing garbage.
- [x] Send `runId` in the session POST body.

### 3. Idempotent sessions (`src/lib/server/db.ts`, `src/routes/api/sessions/+server.ts`)

- [x] Migration: `ALTER TABLE sessions ADD COLUMN run_id` (idempotent) + partial unique index on `(habit_id, run_id) WHERE run_id IS NOT NULL`.
- [x] `addSession` uses `INSERT OR IGNORE` when `run_id` is present; API still returns `{ id }` (`null` when the run was already recorded).

### 4. One stop implementation (`HabitRow.svelte`, `TimerBanner.svelte`, `FabButton.svelte`)

- [x] `HabitRow.stopTimer` calls `timerStore.stop()` and only paints the circle label from the returned result (kills the duplicate math, the missing `running` check, and recording another habit's duration).
- [x] Set a `stopping` flag synchronously before the awaited POST so a second tap can't re-run the stop.
- [x] Only the client that initiated the stop posts; network-initiated stops reset the UI everywhere and rely on the DB unique index for the single write.

### 5. A locally running timer can't be silently wiped (`sync.js`)

- [x] On `timer:sync`/`timer:update`, if the local store is running and the server state doesn't know that run, re-announce the local state instead of overwriting it.

### 6. Display clamps

- [x] Clamp `getElapsed()` ≥ 0 in `HabitRow.svelte`, `TimerBanner.svelte`, `scripts/polybar-pomotask.py`, `scripts/rofi-pomotask-backend.py`.

### 7. Tests (`tests/pomotask.spec.js`)

- [x] Stop after a run → exactly one session, sane circle label.
- [x] Double-tap stop → still exactly one session.
- [x] Two clients (raw ws) + one stop → one session (run_id idempotency).
- [x] Ghost run older than `GHOST_TTL` → new client is synced stopped; stopping writes nothing.

### 8. Verify

- [x] Run the spec suite against the dev server; then deploy and re-check the live circle labels.

## Discovered Tasks

- [x] `initSchema` created `uidx_sessions_run_key` before `migrateSessionRunKey`
      added the column → every existing (prod-shaped) DB 500s on every request the
      moment it is deployed. Caught by running the suite against a copy of the old
      dev DB; index creation now belongs to the migration only. Re-verified: old DB
      → login/habits 200, column + partial unique index present, duplicate run_key
      ignored, different run_key inserted.
- [x] Two-client Playwright test initially passed on clean HEAD: `browser.newPage()`
      makes a new browser *context*, so the second page had no session cookie and
      never became a client. Switched to `page.context().newPage()` + an assertion
      that both banners show the run — it then reproduces the bug on HEAD
      (2 sessions, both 2s, one stop) and passes with the fix.

## Not covered by tests

- Ghost-TTL expiry (`GHOST`/`MAX_SESSION` = 6h) and the refuse-to-save branch: both
  would need the threshold lowered by env or a 6h wait. The stale-startTime test
  covers the primary defence instead (the server ignores the client's wall clock).
- 4 pre-existing failures in `tests/pomotask.spec.js` (add/toggle/remove/start tests):
  they wait for `getByRole('button', { name: 'Add habit' })`, which the current UI
  calls "New habit". Identical failures on clean HEAD — stale tests, not this change.

## Notes

- Thresholds: `GHOST_TTL = MAX_SESSION = 6h` (legit long sessions in the DB top out at 3.5h "Chilling").
- No back-fill/auto-repair: no anomalous rows found in the last 120 days.
- Cross-device wall-clock skew stops mattering once the server clock drives elapsed; rofi/polybar/Android stay display-only (they never post sessions).

---

---

# Feature: habit prompts — anchor, pearl, while (2026-12-09)

## Goal

A habit can carry any number of optional prompts, shown as text under it. Three kinds,
three styles: an **anchor** ("After I …"), a **pearl** ("If …") and a **while** ("While …",
the meantime habit). No tabs, no interactivity, the habit works exactly as usual.

```
5 min high-intensity bike        (habit, unchanged)
  ├─ anchor  After I open my laptop
  ├─ while   While I cook dinner
  └─ pearl   If I read a negative comment → 5 min intense bike, before 19:00
```

## Decisions (settled)

- **The kind supplies the glue, the user supplies the trigger.** The editor's
  dropdown is the whole "kind": `After I`, `If` or `While`. Type "open my laptop" and the row
  prints "After I open my laptop"; type the whole sentence and it is kept as typed
  rather than reading "If If I …". An anchor typed with a leading "I" loses it
  ("After I I …"), a pearl keeps it ("If I read …").
- **The rest is verbatim.** "Before 19:00" is part of the string — no time column, no
  deadline, no expiry, no dimming.
- **Three kinds, three looks.** `kind` also picks the styling: anchor = italic grey, pearl =
  mauve with a solid left rule, while = teal with a dashed one (a stretch of time you are
  already inside, not a moment you pass through — so it borrows neither hue). Nothing reads
  `kind` for logic. All pass 4.5:1 on the card: prefix 10.36:1, anchor 6.73:1, pearl
  7.37:1, while 10.06:1. The first cut had the prefix at 2.24:1 and the anchor at
  3.07:1, which is invisible at 11px.
- **An arrow ties the prompts to the squares.** Inline `⤵` at the end of each prompt line —
  same line as the text, pointing down at the squares. Inline, not a gutter or an overlay:
  both of those cost the day circles width (13px of gutter is ~2px off every circle) and an
  absolute glyph can drift onto the first circle. Measured at 390px: 45.7px circles with and
  without prompts, no horizontal overflow.
- **The arrow is a font glyph, which is a real risk.** First attempt was `↳` (U+21B3) and it
  rendered as a tofu box — Segoe UI, Roboto and Arial do not carry it. `⤵` (U+2935) is also
  rare, so the span carries a symbol-font fallback chain. Check a candidate glyph by
  measuring it against an undefined codepoint: real glyph 6px, tofu 13.22px.
- **No interactivity.** Prompts are not tappable. Checking off, timers, numbers, calendar
  and celebration all run through the existing habit row untouched.
- **New table only, no `ALTER` on `habits`.** `CREATE TABLE IF NOT EXISTS` in
  `initSchema`, which runs on every `getDb()` (`db.ts:29-36`), so a fresh DB and the live
  DB converge. Existing habits/sessions/groups/workouts/goals are untouched.
- **Optional and silent when absent.** A habit with no prompts renders exactly as today.
- **Edited in `AddHabitDialog`**, which already serves create and edit via `editingHabit`.
  The row only displays them.
- **Saves are upsert-by-id** (update by id, insert new, delete omitted), inside one
  transaction. Prompt ids stay stable.

## Tasks

### 1. Schema and db helpers

- [x] `habit_prompts` in `initSchema`: `id, user_id, habit_id, kind, text, order_index,
      created_at`, `FOREIGN KEY (habit_id) REFERENCES habits(id) ON DELETE CASCADE`, plus
      `idx_habit_prompts_habit`.
- [x] `getHabitPrompts(userId, habitIds)` — one batched `IN (…)` query returning a Map,
      the shape `bestRepsBuckets` already uses; no per-habit query.
- [x] `saveHabitPrompts(userId, habitId, prompts)` — one transaction: update by id, insert
      new, delete omitted. Whitelists `kind`, trims text, drops empty rows.

### 2. API

- [x] `getHabitsTree` and `getArchivedHabits` attach `prompts: []` per habit from the
      batched map — the existing groups → habits tree shape stays identical.
- [x] `POST /api/habits` accepts an optional `prompts` array, saved in the same
      transaction as the habit.
- [x] `PUT /api/habits/[id]` accepts an optional `prompts` array, applied via
      `saveHabitPrompts`.

### 3. UI

- [x] `HabitRow`: prompt lines under the description — italic grey (anchor), mauve with a
      solid left rule (pearl), teal with a dashed one (while). Not buttons. Each line prints
      its kind's glue and ends with the `⤵` connector.
- [x] `AddHabitDialog`: repeatable prompt rows — kind toggle, one text field, remove
      inline.
- [x] 390px check: prompts must not push the day circles out of reach or collide with the
      bottom nav / FAB.

### 4. Tests

- [x] Playwright: create a habit with an anchor, a pearl and a while, reload, all three
      render as typed (`tests/habit-prompts.spec.js`).
- [x] Playwright: editing rewrites a prompt, clearing a row deletes it, and a habit with
      prompts still checks off.

## Verified

- **Legacy DB, additive only.** The box's own DB (1 habit, no `habit_prompts`) was
  snapshotted into a scratch prod server. `habit_prompts` appeared on the first request's
  `getDb()`; the pre-existing habit row was byte-identical afterwards.
- **API lifecycle, by curl against that copy.** `POST /api/habits` with 2 prompts → both
  stored; `PUT` retitling the pearl and omitting the anchor → prompt id 1 kept, id 2
  deleted, order renumbered; `PUT` with no `prompts` key → prompts untouched (old clients);
  a foreign prompt id (99999) → inserted fresh instead of stealing another habit's row;
  `DELETE` habit → 0 orphan prompts.
- **UI.** `npm run build` clean. `tests/habit-prompts.spec.js` 3/3 at 390×844 (the FAB is
  the only "Add habit" at that width, and that is the viewport where prompts could crowd
  the day circles). The spec types one trigger with its glue and one without, so both the
  "If I read …" pass-through and the "After I" injection are covered.
  `tests/celebration.spec.js` 1/1 and `tests/workouts.spec.js` **46/46** against the same DB
  copy, confirming the `initSchema`/`habits` changes broke nothing.
- **Live, on the box, in two passes.** The first deploy shipped a stale `build/` (rebuilt
  from `main` for the A/B check above) and the `habit_prompts` table was absent — the
  post-deploy probe caught it, the bundle was rebuilt from the branch and redeployed. Final
  state: 63 habits / 890 sessions / 1692 sets unchanged, every active habit answering with
  `prompts`, and a real user had already added a pearl ("Have a negative spiral" on
  "1 Chess puzzle") before the day was out.

## Risks

- `getHabitsTree` groups habits by `group_id`; prompts arrive as a separate map keyed by
  habit id, so adding them cannot reorder or reshape the tree.
- A DB that predates the table gets it on first boot `initSchema`; code that never reads
  `habit_prompts` is unaffected by its presence.

---
# Feature: per-exercise volume on the day card (2026-12-09)

## Goal

On the Workout tab's day view, every exercise card says how much work it got today and
what its best day of that lift was: `Volume 475 · best 264 kg`.

## Decisions

- **"Best" is the best single DAY**, not the best single set (grilled: option b). Two
  numbers answering the same question, and a 3-set day is not compared against one set.
- Volume is `Σ weight × reps` over the day's sets, **including unticked ones** — the same
  rule PRs already follow (`workouts.ts:687`): letting `is_complete` change the arithmetic
  would make the number lie.
- Today's total is computed in the client from `sets` (already in the day payload), so a
  set typed in mid-workout moves the line with no round trip. `best` rides the day payload
  and every set write, because logging can raise it and deleting can lower it.
- A day that ties its record counts (`>=`), tagged `best day` in the volume green.

## Tasks

- [x] `bestVolumeBuckets(userId, exerciseIds)` — one `IN (…)` query, `MAX` over a
      `GROUP BY exercise_id, date`, the same batch shape as `bestRepsBuckets`.
- [x] `getWorkoutDay` sends `bestVolume`; `prSnapshot` carries it so POST/PATCH `sets`
      hand back the refreshed number.
      — the POST route cherry-picks snapshot fields instead of spreading them, so the new
        field had to be added there by hand; PATCH spreads and needed nothing.
- [x] `WorkoutDay.svelte` — the line under the set rows, `totalVolume()` + `grouped()`,
      `bestVolume` refreshed from both write responses.
- [x] `tests/workouts.spec.js` — "the card shows the exercise's volume today beside its
      best day": 1000 kg best day, 500 kg today, then one logged set passes the best and
      flips the tag without a reload. `getByLabel("Weight")` matches "Set 1 weight" too, so
      the entry fields are matched with `exact: true`.

## Verified

Full `tests/workouts.spec.js` against a snapshot of the box's own DB: **45 passed, 1
failed**. The failure ("workout settings sheet at 390 … Save clear of the bottom bar",
858.6 < 836) reproduces identically on HEAD with these changes stashed, so it is
pre-existing and unrelated. Live check on the same snapshot: today's card reads
`Volume 672 · best 672 kg best day`, 4 Feb's six exercises read 75/264, 90/381, 96/237,
200/932, 200/672, 60/246, and logging 40 × 10 moves the first to 475/475 + tag in place.

# Feature: check-off celebrations (2026-12-09)

## Goal

Every check-off feels good, and the better it is, the bigger it gets. A floor that always
looks intentional, four tiers that escalate on what the day actually achieved, one canvas,
one chime family, nothing that lags behind the finger.

Design was grilled to a fixed tree first; the decisions below are settled, not proposals.

## Decisions (settled)

- **Triggers: everything the user causes.** Boolean check (today and backfill), number save
  that *raises* the value, timer stop. Uncheck is not an achievement: dim pop, no chime.
- **Local device only.** The checking device celebrates; other tabs get a quiet 300 ms glow
  off the existing `sync:sessions` (a chime from a tab you aren't looking at is a jump
  scare). `send()` already distinguishes local from remote.
- **Boolean tier input = streak. Number tier input = your own history** (not ratio to
  `min_value`; that was rejected). Timer = elapsed ÷ `timer_duration_seconds`.
- **Four tiers, floor already good.** Three can't separate "7-day streak" from "whole day
  done"; five is fiddling.
- **Sound is synthesised, not shipped.** `sfx.js` already owns the one-context/unlock rule
  and the iOS "about four live contexts" lesson; an asset would need precaching on a PWA
  that currently precaches nothing.
- **On by default**, mute flag persisted per user in the DB (rides the `workout_rest_sound`
  pattern). iOS Safari has no `navigator.vibrate` at all — haptics are Android-only, so on
  iPhone the chime is the second channel.
- **Android: later.** Separate Kotlin repo (`/mnt/new/todolist-android`), this repo can't
  reach it. Prove the tier table here first.

## Tier table

| | boolean | number | timer | effect |
|--|--|--|--|--|
| T1 | any check | ≥ 1.0× 14-day mean | < 25% of target | ring burst out of the circle, 120 ms scale pop, one note |
| T2 | streak 2–6 | ≥ 1.25× mean **and** +1 | 25–75 % | 3-note rise, row-wide glow sweep, 6–10 petals |
| T3 | streak 7–29 | ≥ 1.75× mean **and** +1 | 75–100 % | numeral punch-in, flame badge, 5-note run |
| T4 | streak 30/100/365, 7/7 week, last incomplete habit of the day | new all-time best | new best duration | full-screen confetti, chord swell, Android haptic roll |

Rules that make the table honest:

- Ratio bands need **both** the ratio and an absolute +1, or a habit averaging 1.2 a day
  treats "2" as a 1.67× blowout and every day is T3.
- Cold start: first value ever logged on a number/timer habit → T2, not confetti.
- Timer under 25 % of target → T1, never nothing. A 4-second stop must not look like a
  failure.
- T4 latches per `(habit, date, kind)` for the session: toggle-spam and re-saving the same
  number cannot farm confetti.
- Backfill (past-day cell) is capped at T1. A cell filled for last Tuesday doesn't own the
  screen.
- Uncheck: no chime, 90 ms dim pop. Nothing else.

## Data

`GET /api/sessions?type=context` → `{ [habitId]: { streak, allTimeBest, last14: number[],
todayDone: boolean } }`, fetched **in parallel** with the existing habits + weekdata calls
at load. New endpoint rather than folded into `GET /api/habits` (keeps the habits tree
clean) and rather than `/api/stats?month=` (per-month, heavier, and re-derives streaks we
don't need).

Why a warm call at all: `getStreak()` lives in `db.ts` and walks the habit's whole session
history, while the client only holds the current week (`weekDataStore`). Without it the
tier would have to wait on the POST's round trip — a chime 300 ms behind the finger reads
as a glitch. The client bumps its own cached streak/allTimeBest optimistically on success,
so the cache cannot go stale within a session.

## Files

- `src/lib/celebration/tier.js` — pure function, no window/document: `tierFor({habit, context,
  change})` → `1|2|3|4` + `kind` (for T4 latching). This is the part tests own.
- `src/lib/celebration/particles.js` — canvas confetti, object-pooled.
- `src/lib/components/CelebrationLayer.svelte` — one fixed canvas, mounted in `+layout.svelte`
  (survives tab switches), `pointer-events: none`.
- `src/lib/sfx.js` — extend, don't fork: `chime(tier)`.
- `src/lib/components/HabitRow.svelte` — call sites for boolean toggle, number save, timer stop.
- `src/lib/components/NumberEditor.svelte`, `TimeEditor.svelte` — report the saved value out.
- `src/routes/+page.svelte` — warm the context, speaker toggle in `page-head`.
- `src/routes/api/sessions/+server.ts` + `db.ts` — `type=context`, celebration flag column.

## Effects spec

- **CSS for T1/T2** (compositor-only transforms, zero JS per frame). One fixed canvas for
  T3/T4.
- Canvas budget: ≤ 160 particles, 1.2 s life, DPR capped at 2, RAF loop stops itself when
  the last particle dies and removes the canvas from layout, skip while
  `document.hidden`.
- `prefers-reduced-motion: reduce` → no particles, colour pop + glow only, sound unchanged.
  Nothing in the app honours it today; this is the first place it means something.
- **Sound: one C-major pentatonic family** — C5 D5 E5 G5 A5 C6 — so every tier is a subset
  of the same chord and nothing ever clashes. T1 one note (~180 ms), T2 three-note rise
  (~450 ms), T3 five-note resolving run (~800 ms), T4 stacked chord swell (~1.4 s). Sine /
  triangle, 20–30 ms ramps, peak gain ~0.12 — deliberately under the rest beep's 0.16 so a
  habit tap can never sound louder than a timer.
- **Rest-beep interlock**: if the rest beep fired in the last 1.5 s, the chime skips.
  Otherwise a habit tap during a rest-end is two sounds fighting.

## Tasks

- [x] 1. `tests/celebration-tier.test.mjs` first (`node`, `node:assert`, no browser) — every
      band boundary, the ratio+delta guard, cold start, null `min_value`, backfill cap,
      T4 latch. 13 tests. Two bands moved while writing it: a timer's target outranks the
      cold-start courtesy (a 100 s stop against a 30-minute target is the floor on your
      first run too), and the "delta of exactly 1" case had to be an integer one — number
      habits store INTEGERs, so a fractional ratio band can never be the only reason.
- [x] 2. `src/lib/celebration/tier.js` — the table as data, `tierFor({habit, context,
      change})` → `{tier, kind}`, plus `isRaise()` for the overwrite rule.
- [x] 3. `GET /api/celebrations` returns `{sound, context}` in one call, `PATCH` writes the
      flag. Not `sessions?type=context`: the mute switch needs a write endpoint anyway, and
      a settings read does not belong on the sessions route.
      — the flag is a row in the existing per-user `settings` key/value table, so no
        migration and no new column on the live DB.
      — `getCelebrationContext` in `db.ts` (4 queries per habit: streak run, all-time best,
        last 14 days, today), and `getStreakRun` is new: `getStreak()` demands today and
        answers 0 otherwise, which ranks a five-day streak as a first-ever check.
- [x] 4. Warm it in `+page.svelte` next to `loadData`, in parallel on purpose.
- [x] 5. Speaker toggle in the **habit list header**, not `page-head`: `.page-head` is
      `display: none` below 900px, so a toggle there is invisible on the phone that needs it.
- [x] 6. `sfx.js` → `chime(tier)` (one C-major pentatonic family, sine + a detuned triangle
      sub, exponential decay, peak 0.12) + `celebrateBuzz(tier)` + `lastBeepAt` for the
      1.5 s rest-beep interlock.
- [x] 7. T1/T2 CSS in `HabitRow.svelte` — scale pop, `box-shadow` ring burst, brightness
      flash. The ring is a shadow spread rather than a pseudo-element because `.circle`
      clips its own overflow for the label ellipsis.
- [x] 8. `src/lib/celebration/particles.js` (no `CelebrationLayer.svelte`): it attaches its
      own fixed canvas on the first burst and removes it with the last particle, so it
      survives tab switches and works from the two editor sheets without a mount point.
      Pooled, capped at 320, DPR ≤ 2, skips hidden tabs, never throws.
- [x] 9. Wired: boolean `toggleBoolean`, `NumberEditor` save (raise only), `TimeEditor`
      save (raise only), `HabitRow.stopTimer`, and `uncelebrate()` for the un-check.
      — extracted `dayState`/`weekDates` into `src/lib/habit-state.js` so the circles and
        the ladder cannot disagree about what "done" means.
      — second bug from the browser pass: "last habit of the day" never fired, because
        `weekDataStore` only refreshes on the next `loadData`, so the habit checked one
        second ago still looked open. A local `doneToday` set now covers the gap.
- [x] 10. `tests/celebration.spec.js` — mints its own token like `workouts.spec.js`, so it
      needs no password; `pomotask.spec.js` does, which is why it is not the home for this.
      Asserts the floor draws no canvas, the jackpot does, and the canvas leaves the DOM.
      Pop classes are deliberately not asserted: they live half a second.
- [ ] 11. Browser pass at 390 / 900 / 1440, plus `prefers-reduced-motion` emulated.
      Verified by DOM at 390 and 1280, and reduced motion at 390 (no canvas, no console
      errors, 4 664 lit canvas pixels on the jackpot, canvas gone after 2 s). **Still owed:
      a human look** — whether the chime is pleasant and the confetti density right is not
      something a log line answers, and 900/1440 were never opened.

## Deployed (2026-12-09, box 192.168.1.25)

- Rehearsed against the box's own DB first (snapshot + `build/` + the repo's
  `data/auth-secret` in a scratch dir at :4311). That found a **test** assumption, not a
  bug: the e2e asserted "last habit of the day" from two scratch habits, which is
  unreachable on an account with 37 active habits. The spec now proves the same two
  things with a fresh boolean (floor) and a record-beating number value (jackpot), which
  is deterministic on any account.
- Shipped `build/` only — no dependency change, so no `npm ci`. Old chunks stay in place
  (tar over, never `mv`) so a phone holding a cached shell still resolves its own names.
  DB snapshotted with `VACUUM INTO` before the restart; `build` copied to
  `/opt/tmp/build.pre-20261209-*` first.
- **User-caught gap, same evening**: saving a number or a hand-entered time played the
  chime and left the square still. The pop was wired to the two click handlers, which the
  two editor sheets do not have a handle on. It now travels from `celebrate()` as a
  `celebrate:pop` window event carrying `{habitId, date, tier}`, so every path — click,
  number sheet, time sheet, timer stop — animates the same square the same way. Pinned by
  a MutationObserver in `celebration.spec.js` (the class lives half a second; asserting it
  after the fact would be a race, recording it is not). Redeployed.
- Measured on the box afterwards: `/api/celebrations` was 158–167 ms warm for 37 habits
  against a 41 ms `/api/habits` baseline. Cause was `db.prepare()` inside the per-habit
  loop — 4 compiles × 37 habits. Statements are now prepared once and looped: 70–86 ms.
  Re-deployed, re-measured, then verified with a box-minted token (`200`, 37 entries, none
  malformed) and `401` unauthenticated.


## Chime rework, 2026-12-10 (user: "yes/no habits should always have a good ding")

An ordinary yes/no check sounded thin next to a streak, so the habit felt *less* rewarded in
its first week than its second. Two wrong assumptions were spent before the real one:

- **Tier 1 is not the everyday sound.** `booleanTier` sends every today-check to **tier 2**;
  tier 1 is reachable only by backfilling a past day (deliberately — bookkeeping is not an
  achievement). Reworking tier 1 first changed nothing audible.
- **The fix belongs in tier 2.** It was three short notes at 0.12 / 0.34 s. It is now a C5 +
  G5 + C6 bell, 0.5 s tail, peak 0.13 — loudest *combined* peak 0.159, still under the 0.16
  rest beep, which is the budget the file already claimed. Tier 1 went back to a short quiet
  ack (0.3 s, peak 0.11).
- **Escalation is by notes and length, never by volume**: lengths are now 0.3 / 0.5 / 0.55 /
  1.1, note counts 2 / 3 / 5 / 5.
- `tests/sfx-chime.test.mjs` derives the tier from `tierFor()` instead of assuming it, sums
  the real decay envelope so overlapping partials are counted, and asserts the budget for the
  ordinary tiers. Tier 4's chord peaks at 0.36 by design and predates this.

## Not doing

- Android parity (separate repo, later).
- Live-syncing the mute flag between open tabs — needs a new WS message type for a switch
  nobody flips twice; the next load picks it up.
- A "N days above average in a row" combo for number habits; history comparison is enough
  escalation already.
- Sound on uncheck.
