# Hábitos programados — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Habits can have an optional start and end date; outside them they leave Hoy, stop reminding, and stop counting, while their history stays.

**Architecture:** Two optional fields on a habit, `from` and `to` ('YYYY-MM-DD', local dates). One pure rule in `logic.js`, `activeOn(h, key)`, decides whether a habit counts on a day; every view filters with it. Streaks are computed only from days inside the window and, for an ended habit, as of the day after `to`. The push worker receives the dates and applies the same rule in the phone's time zone.

**Tech Stack:** Vanilla ES modules, `node --test`, Playwright e2e (`test/e2e/datos.cjs`), Cloudflare Worker (`worker/index.js`, deployed with `npx wrangler@4 deploy` from `worker/`).

**Spec:** `docs/superpowers/specs/2026-12-05-scheduled-habits-design.md`

## Global Constraints

- Dates are local 'YYYY-MM-DD' strings; `from ≤ to`; both or neither (the editor requires both for «Entre fechas»).
- Editor copy: legend «Duración», options «Siempre» (default) and «Entre fechas», fields «Inicio» and «Fin»; defaults today and today + 29 days.
- Edit-mode labels on Hoy: «Empieza el <d mmm>» before the start, «Terminó el <d mmm>» after the end (use `short()` from ui.js for the date).
- History is never deleted: changing or removing the dates only changes what counts.
- Bump `CACHE` in `sw.js` in the last task. Commits end with the session's two trailer lines; never push before the final review.

## Review Focus

1. Editing an existing habit to «Entre fechas» that already has history before `from`: those days stay stored but no longer count; switching back to «Siempre» counts them again.
2. A one-day habit (`from === to`) is valid and shows only that day.
3. A backup with bad dates (`'2026-13-40'`, `to < from`, numbers) imports as «Siempre», never crashes.
4. A habit that ended yesterday keeps its final streak (not 0) in Progreso.
5. A reminder for a habit that starts tomorrow is sent tomorrow even if the app is not opened.

---

### Task 1: Dates on a habit and the shared rule

**Files:** Modify `store.js` (habit cleaning in `fromJSON`), `logic.js` (append). Test: `test/logic.test.js`.

**Interfaces — Produces:**
- `activeOn(h: {from?, to?}, key: string) -> boolean` in logic.js: `(!h.from || key >= h.from) && (!h.to || key <= h.to)`.
- `asOf(h: {to?}, now: Date) -> Date` in logic.js: `now`, or the day after `h.to` when `ymd(now) > h.to`.
- Cleaned habits carry `from`/`to` only when both are valid dates with `from ≤ to`; otherwise neither.

- [ ] **Step 1: Failing tests**

```js
test('scheduled habits: dates are cleaned, activeOn and asOf follow them', async () => {
  const { activeOn, asOf, ymd } = await import('../logic.js');
  const base = { version: 1, done: {}, habits: [{ id: 'h1', name: 'Reto', from: '2026-12-01', to: '2026-12-30' }] };
  assert.deepEqual(['from', 'to'].map(k => fromJSON(base).habits[0][k]), ['2026-12-01', '2026-12-30']);
  for (const bad of [{ from: '2026-12-31', to: '2026-12-01' }, { from: '2026-13-40', to: '2026-12-30' }, { from: 5, to: 6 }, { from: '2026-12-01' }])
    assert.equal('from' in fromJSON({ ...base, habits: [{ id: 'h1', name: 'x', ...bad }] }).habits[0], false);
  const h = { from: '2026-12-01', to: '2026-12-30' };
  assert.deepEqual(['2026-11-30', '2026-12-01', '2026-12-30', '2026-12-31'].map(k => activeOn(h, k)), [false, true, true, false]);
  assert.equal(activeOn({}, '1999-01-01'), true);
  assert.equal(activeOn({ from: '2026-12-05', to: '2026-12-05' }, '2026-12-05'), true);
  assert.equal(ymd(asOf(h, new Date(2027, 0, 9, 15))), '2026-12-31');
  assert.equal(ymd(asOf(h, new Date(2026, 11, 9, 15))), '2026-12-09');
});
```

- [ ] **Step 2:** `npm test` → FAIL (`activeOn` not exported).
- [ ] **Step 3:** Implement both functions and the cleaning (`DATE` regex already exists in store.js; also check the date is real, e.g. via `ymd(parseYmd(k)) === k`).
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit «Scheduled habits: start and end dates on a habit».

### Task 2: Hoy, editor, day sheet and streaks

**Files:** Modify `hoy.js` (viewHoy lists, edit-mode item, openEditor + its submit, openDay, the «Día completo» check), `core.js` (`info`). Test: `test/e2e/datos.cjs`.

**Interfaces — Consumes:** `activeOn`, `asOf` (Task 1).

Behaviour:
- `info(h)`: periods/covered/streaks from `done` filtered with `activeOn(h, k)`, as of `asOf(h, new Date())`.
- Hoy due/rest lists, the «N de M hechos» count and the «Día completo» stamp use only habits with `activeOn(h, today)`.
- Edit mode lists every habit; a habit not active today shows «Empieza el …» or «Terminó el …» in place of its frequency line.
- Editor: fieldset «Duración» after «Frecuencia»; radio `span` = `always` | `dates`; `.when-dates` with `<input type="date" name="from">` and `name="to"` shown only for «Entre fechas» (same pattern as `.when-custom`, selector specific enough to beat `.nums.two`); on save `to < from` → `alert('La fecha de fin no puede ser antes del inicio.')` and keep the sheet open; «Siempre» deletes `from`/`to`.
- `openDay(key)` lists only habits active that day.

- [ ] **Step 1: Failing e2e checks** (new page `p6` with starter data, tutorial dismissed):
  - create a habit via the editor with «Entre fechas» starting tomorrow → not in `.habits:not(.rest) .hname` nor `.rest`; in edit mode its row contains «Empieza el».
  - set its dates in the past (edit again) → still hidden; edit-mode row contains «Terminó el».
  - `to` before `from` → alert seen, habit unchanged.
- [ ] **Step 2:** `npm run test:e2e` → those checks FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` and `npm run test:e2e` → all pass. Screenshot the editor (iPhone 14) and look at it.
- [ ] **Step 5:** Commit «Hoy follows a habit's dates; editor gets Duración».

### Task 3: Reminders respect the dates (server)

**Files:** Modify `avisos.js` (`items`), `worker/index.js` (`parseSync`, `due`, a local-date helper next to `minuteOfWeek`). Test: `test/push.test.js`.

**Interfaces — Produces:** sync items may carry `from`/`to` ('YYYY-MM-DD'); `localDay(ms, tz) -> 'YYYY-MM-DD'` in worker; `due()` skips an item whose local day (at `to`, the run's time) is outside `[from, to]`.

- [ ] **Step 1: Failing test** in push.test.js: an item `{ t: '21:00', d: [0..6], title: 'Reto', from: '2026-11-24', to: '2026-11-24' }` in Bogotá is due on 24 Nov at 21:00 local and not on 23 or 25 Nov; `parseSync` keeps valid `from`/`to`, drops invalid ones (item kept without them).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement; `avisos.js` adds `from`/`to` to each reminder item when the habit has them.
- [ ] **Step 4:** `npm test` → pass. Deploy: from `worker/`, `CLOUDFLARE_API_TOKEN=dummy CLOUDFLARE_ACCOUNT_ID=0c946fd89de2ee72545ec790fe7c68b9 npx --yes wrangler@4 deploy` (the environment's proxy injects the real token); check `OPTIONS /sync` → 204.
- [ ] **Step 5:** Commit «Reminders only inside a habit's dates».

### Task 4: Progreso and release

**Files:** Modify `progreso.js` (`viewMes`, `viewAno` and its chips), `style.css` (if needed), `sw.js` (`CACHE` bump). Test: `test/e2e/datos.cjs`.

Behaviour: Mes shows a habit only if `from ≤ last day of month` and `to ≥ first day` (or it has no dates); its mini-calendar days outside the window are not tappable and look like future days. Año likewise for the year (bars and chips).

- [ ] **Step 1: Failing e2e check:** a habit with `from`/`to` entirely in last year is absent from this month's `.minical` titles and from Año's chips; present when browsing back to that year.
- [ ] **Step 2:** `npm run test:e2e` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, `npm run test:e2e`, impeccable detector (`impeccable detect --json --changed` → `[]`), screenshot Mes on iPhone 14.
- [ ] **Step 5:** Commit «Progreso follows a habit's dates»; after the final review, push.
