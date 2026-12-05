import { ymd, addDays, parseYmd, runs, streaks, bestIn, weekdayIdx, activeOn, measure } from './logic.js';
import { load } from './store.js';
import { WD, esc, plural, short } from './ui.js';

export let state = load();

export let tab = 'hoy';

export const setOf = h => (state.done[h.id] ??= new Set());
// The marked days that count: for a scheduled habit, only those inside its dates (the others stay stored).
export const countedOf = h => (h.from ? new Set([...setOf(h)].filter(k => activeOn(h, k))) : setOf(h));

// Per-render cache of each habit's periods, streaks and drawn days.
export let cache = new Map();

export function info(h) {
  if (!cache.has(h.id)) {
    // Only days inside a scheduled habit's dates count; an ended one is measured as of the day after its end.
    const { ps, cov } = measure(h, setOf(h), new Date());
    cache.set(h.id, { ps, cov, ...streaks(ps) });
  }
  return cache.get(h.id);
}

export const unit = (h, n) => (h.freq.type === 'weekly' ? plural(n, 'semana', 'semanas') : plural(n, 'día', 'días'));

export const freqLabel = f =>
  f.type === 'days' ? f.days.map(i => WD[i]).join(' ') : f.type === 'weekly' ? `${f.times} ${f.times === 1 ? 'vez' : 'veces'} por semana` : 'Diario';

// ---- Habits with a daily goal: a count or minutes. The day joins `done` once the goal is met.
export const progressOf = (h, key) => state.progress[h.id]?.[key] ?? 0;

export function setProgress(h, key, v) {
  if (!h?.goal) return;
  v = Math.max(0, Math.min(Math.round(v), 9999));
  const p = (state.progress[h.id] ??= {});
  if (v) p[key] = v; else delete p[key];
  if (!Object.keys(p).length) delete state.progress[h.id];
  v >= h.goal.n ? setOf(h).add(key) : setOf(h).delete(key);
}

// After a goal changes, days already measured follow the new goal; days marked without a count stay as they were.
export const refitProgress = h => { if (h.goal) for (const [k, v] of Object.entries(state.progress[h.id] ?? {})) setProgress(h, k, v); };

export const goalText = (h, key) => {
  const v = progressOf(h, key), g = h.goal;
  return g.kind === 'time' ? `${v}/${g.n} min` : `${v}/${g.n}${g.unit ? ` ${g.unit}` : ''}`;
};

// A habit's line in lists: its frequency (and end date while it runs), or when it starts or ended.
export const habitLabel = (h, key) => (activeOn(h, key) ? `${freqLabel(h.freq)}${h.to ? ` · hasta el ${short(h.to)}` : ''}` : key < h.from ? `Empieza el ${short(h.from)}` : `Terminó el ${short(h.to)}`);

export const dueOn = (h, d) => h.freq.type !== 'days' || h.freq.days.includes(weekdayIdx(d));

export function weekCount(h, d) {
  const mon = addDays(d, -weekdayIdx(d));
  const done = countedOf(h);
  return Array.from({ length: 7 }, (_, i) => ymd(addDays(mon, i))).filter(k => done.has(k)).length;
}
// Share of finished periods met in [from, to]; null when nothing to measure yet.

export function rate(h, from, to) {
  const ps = info(h).ps.filter(p => ymd(p.start) >= from && ymd(p.start) <= to);
  return ps.length ? Math.round((100 * ps.filter(p => p.ok).length) / ps.length) : null;
}

export function legendItem(h, n, from, to, scope) {
  const r = rate(h, from, to);
  return `<li><i class="sw t${h.tone}"></i><span>${esc(h.name)}</span><b>${plural(n, 'día', 'días')}</b>
    <small>${r === null ? '' : `Cumplimiento ${r}%. `}Mejor racha ${scope}: ${unit(h, bestIn(info(h).ps, from, to))}</small></li>`;
}


// One bar per streak run. `cl`/`cr` mark a run that continues past the row edge.
export function bars(days, h, row, colOffset = 0) {
  const set = info(h).cov;
  return runs(days, set).map(([s, e]) => {
    const cl = (s === 0 || !days[s - 1]) && set.has(ymd(addDays(days[s], -1)));
    const cr = (e === days.length - 1 || !days[e + 1]) && set.has(ymd(addDays(days[e], 1)));
    return `<i class="bar t${h.tone}${cl ? ' cl' : ''}${cr ? ' cr' : ''}" style="grid-row:${row};grid-column:${s + 1 + colOffset}/${e + 2 + colOffset}"></i>`;
  }).join('');
}


export const MAX_GOALS = 3;

export const activeGoals = () => state.goals.filter(g => g.status === 'active');

export const entryOf = k => state.journal[k];


export const daysIn = (from, to) => { const out = []; for (let d = parseYmd(from); ymd(d) <= to; d = addDays(d, 1)) out.push(ymd(d)); return out; };

// ---- Custom metrics
export const valOf = (m, key) => state.values[m.id]?.[key];

export const focusOn = key => state.focus.filter(f => ymd(new Date(f.start)) === key).reduce((n, f) => n + f.mins, 0);

export const focusIn = (from, to, goal) => state.focus
  .filter(f => { const k = ymd(new Date(f.start)); return k >= from && k <= to && (goal === undefined || f.goal === goal); })
  .reduce((n, f) => n + f.mins, 0);


export const lastDays = (n, end = new Date()) => Array.from({ length: n }, (_, i) => ymd(addDays(end, i - n + 1)));

export const setState = s => (state = s);
export const setTab = t => (tab = t);
export const resetCache = () => (cache = new Map());
