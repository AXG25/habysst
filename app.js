import { starter } from './seed.js';
import { startTutorial } from './tutorial.js';
import { save, hasData, loadProblem, recover, takePending } from './store.js';
import { $sheet, $view, reduceMotion, ui } from './ui.js';
import { progressOf, resetCache, setOf, setProgress, setState, setTab, state, tab } from './core.js';
import { viewHoy } from './hoy.js';
import { calMode, viewAnalisis, viewAno, viewMes } from './progreso.js';
import { viewDiario } from './registro.js';
import { viewMetas } from './metas.js';
import { renderZen } from './enfoque.js';
import { fillDataStatus, setTheme, viewHabitos } from './ajustes.js';
import { TABS, go } from './motion.js';
import { sync } from './avisos.js';
import { resetCursor } from './progreso.js';
import { actions as uiActions } from './ui.js';
import { actions as hoyActions } from './hoy.js';
import { actions as progresoActions } from './progreso.js';
import { actions as registroActions } from './registro.js';
import { actions as revisionesActions } from './revisiones.js';
import { actions as metasActions } from './metas.js';
import { actions as enfoqueActions } from './enfoque.js';
import { actions as ajustesActions } from './ajustes.js';
import { actions as shareActions } from './share.js';

const views = { hoy: viewHoy, rachas: () => (calMode === 'mes' ? viewMes() : calMode === 'ano' ? viewAno() : viewAnalisis()), diario: viewDiario, metas: viewMetas, habitos: viewHabitos };


// `enter` replays the ink-stroke reveal; only on navigation, never on a check-in.
export function render(enter = false) {
  resetCache();
  if (tab === 'habitos') queueMicrotask(fillDataStatus);
  queueMicrotask(() => sync(state.habits, state.timer)); // no-op unless the reminders or the timer changed
  renderZen();
  $view.classList.toggle('enter', enter && !reduceMotion.matches);
  $view.innerHTML = views[tab]();
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
}


// Every tappable element names its action in data-act; each module handles its own.
const actions = { ...uiActions, ...hoyActions, ...progresoActions, ...registroActions, ...revisionesActions, ...metasActions, ...enfoqueActions, ...ajustesActions, ...shareActions };
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act], [data-tab]');
  if (!el) {
    if (e.target === $sheet) $sheet.close(); // tap on backdrop
    return;
  }
  if (el.dataset.tab) {
    const next = el.dataset.tab;
    if (next === tab) return;
    return go(() => { setTab(next); if (next === 'rachas') resetCursor(); render(true); }, TABS.indexOf(next) > TABS.indexOf(tab) ? 'fwd' : 'back');
  }
  actions[el.dataset.act]?.(el, e);
});

// Re-render when returning to the app so "today" is correct after midnight.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { applyPending(); if (!$sheet.open) render(); } });

// Check-ins made with a notification's «Hecho» button while the app was closed.
async function applyPending() {
  let n = 0;
  for (const { h: id, d, a } of await takePending()) {
    const h = state.habits.find(x => x.id === id);
    if (!h || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (a === 'plus' && h.goal) setProgress(h, d, progressOf(h, d) + 1);
    else if (setOf(h).has(d)) continue;
    else if (h.goal) setProgress(h, d, Math.max(progressOf(h, d), h.goal.n));
    else setOf(h).add(d);
    n++;
  }
  if (n) { resetCache(); save(state); if (!$sheet.open) render(); }
}
navigator.serviceWorker?.addEventListener('message', e => e.data === 'pending' && applyPending());


if (ui.theme && ui.theme !== 'system') setTheme(ui.theme);


// Startup: ask the browser to keep our data, and recover from the second copy if the main one is gone or broken.
if (hasData(state)) navigator.storage?.persist?.();

const startProblem = loadProblem;
if (startProblem) recover().then(s => {
  if (!s) {
    if (startProblem === 'corrupt') return alert('Tus datos guardados estaban dañados y no hay copia interna. Si tienes un respaldo, impórtalo desde Ajustes.');
    // First open on this phone: start from the recipe instead of an empty screen.
    setState(starter(new Date()));
    save(state);
    render(true);
    if (!ui.tutorialDone) startTutorial();
    return;
  }
  setState(s);
  save(state);
  render();
  applyPending();
  alert('Recuperamos tus datos desde la copia interna de este teléfono.');
});


if ('serviceWorker' in navigator) {
  // A new version took over while the app was open: reload once so it shows now, not on the next open.
  // Skipped while something is being edited (an open sheet or a focused field), so nothing typed is lost.
  const updating = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updating || document.querySelector('dialog[open]') || document.activeElement?.matches('input, textarea')) return;
    location.reload();
  }, { once: true });
  navigator.serviceWorker.register('sw.js');
}

render(true);
if (!startProblem) applyPending();

