// End-to-end checks for the things that must never break: losing data and running code from a backup.
// Run: npm run test:e2e  (needs Playwright with Chromium installed)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '../..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});

let failed = 0;
const check = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) failed++; };

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  const alerts = []; p.on('dialog', d => { alerts.push(d.message()); d.accept(); });
  const ls = () => p.evaluate(() => JSON.parse(localStorage.getItem('habysst') ?? 'null'));
  const idb = (fn, arg) => p.evaluate(([fn, arg]) => new Promise(r => {
    const o = indexedDB.open('habysst', 1);
    o.onsuccess = () => { const q = o.result.transaction('kv').objectStore('kv')[fn](arg); q.onsuccess = () => r(q.result ?? null); };
  }), [fn, arg]);
  const today = () => p.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });

  await p.goto(url);
  await p.waitForSelector('.driver-popover', { timeout: 8000 }).catch(() => {});
  const first = await ls();
  check('first open starts from the recipe, with removable history', first?.habits?.length === 6 && first.lists.length === 2 && first.demo?.journal.length > 0);
  check('first open shows the tutorial once', !!(await p.$('.driver-popover')));
  await p.evaluate(() => localStorage.setItem('habysst', JSON.stringify({ version: 1,
    habits: [{ id: 'h1', name: 'Leer', tone: 0 }, { id: 'h2', name: 'Correr', tone: 1 }], done: { h1: ['2026-11-19', '2026-11-20'] },
    journal: { '2026-11-20': { mood: 4, text: 'Un buen día' } }, lastBackup: new Date().toISOString() })));
  await p.reload(); await p.waitForTimeout(300);

  await p.click('[data-act=toggle][data-h=h2]'); await p.waitForTimeout(900);
  check('the second copy follows every change', JSON.parse(await idb('get', 'current')).done.h2?.length === 1);
  check('a daily snapshot is created', (await idb('getAllKeys')).some(k => k.startsWith('snap:')));

  await p.evaluate(() => localStorage.setItem('habysst', '{not json'));
  alerts.length = 0; await p.reload(); await p.waitForTimeout(800);
  check('corrupt data is recovered from the second copy', (await ls())?.habits?.length === 2 && alerts.some(a => a.includes('Recuperamos')));
  check('corrupt data is kept aside, never dropped', await p.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('habysst:corrupt:'))));

  await p.evaluate(() => localStorage.removeItem('habysst'));
  await p.reload(); await p.waitForTimeout(800);
  check('wiped data is recovered from the second copy', (await ls())?.habits?.length === 2);

  await p.click('[data-tab=habitos]'); await p.waitForTimeout(400);
  await p.click('[data-act=edit][data-h=h1]'); await p.waitForTimeout(400);
  await p.click('[data-act=delete]'); await p.waitForTimeout(1200);
  await p.click('.snapbox summary'); await p.waitForTimeout(200); // the copy list is folded
  const restore = await p.$('.snaps li:has-text("Antes de borrar el hábito") [data-act=restore]');
  check('deleting takes a snapshot first', !!restore);
  await restore.click(); await p.waitForTimeout(900);
  check('restoring a snapshot brings deleted data back', (await ls()).done.h1?.length === 2);

  await p.click('[data-act=new]'); await p.fill('#editor input[name=label]', 'Temporal'); await p.click('#editor .btn'); await p.waitForTimeout(200);
  await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('habysst')); s.habits = s.habits.filter(h => h.name === 'Temporal'); s.done = {}; s.journal = {}; localStorage.setItem('habysst', JSON.stringify(s)); });
  await p.reload(); await p.waitForTimeout(300);
  await p.click('[data-tab=habitos]'); await p.click('[data-act=edit]'); await p.click('[data-act=delete]'); await p.waitForTimeout(1200);
  check('an emptied app never overwrites a full second copy', JSON.parse(await idb('get', 'current')).habits.length >= 2);

  const p2 = await ctx.newPage(); await p2.goto(url); await p2.waitForTimeout(300);
  await p2.click('[data-act=new]'); await p2.fill('#editor input[name=label]', 'Otra pestaña'); await p2.click('#editor .btn'); await p2.waitForTimeout(400);
  await p.click('[data-tab=hoy]'); await p.waitForTimeout(300);
  await p.click('#fold-checkin [data-k=mood][data-v="3"]'); await p.waitForTimeout(300);
  check('two open tabs do not overwrite each other', (await ls()).habits.some(h => h.name === 'Otra pestaña'));
  await p2.close();

  await p.click('#fold-checkin [data-act=entry]'); await p.waitForTimeout(500);
  await p.type('textarea[name=text]', 'Escrito antes de salir');
  await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  check('typed text is saved when the app goes to the background', (await ls()).journal[await today()]?.text === 'Escrito antes de salir');

  const evil = path.join(require('node:os').tmpdir(), 'habysst-evil.json');
  fs.writeFileSync(evil, JSON.stringify({ version: 1, done: {}, habits: [{ id: 'x"><img src=x onerror="window.__pwned=1">', name: 'Malo' }] }));
  const p3 = await ctx.newPage(); p3.on('dialog', d => d.accept());
  await p3.goto(url); await p3.click('[data-tab=habitos]'); await p3.setInputFiles('#import', evil); await p3.waitForTimeout(500);
  await p3.click('[data-tab=hoy]'); await p3.waitForTimeout(300);
  check('a crafted backup cannot run code', !(await p3.evaluate(() => window.__pwned)));

  const p4 = await ctx.newPage(); await p4.goto(url); await p4.waitForTimeout(300);
  await p4.evaluate(() => { const s = JSON.parse(localStorage.getItem('habysst')); s.habits = []; s.timer = { start: new Date().toISOString(), target: 25, goal: null, phase: 'work', pomo: 0 }; localStorage.setItem('habysst', JSON.stringify(s)); });
  await p4.reload(); await p4.waitForTimeout(300);
  check('a running session shows one clock, even with no habits', (await p4.$$('.focusbox')).length === 1);

  await p4.click('[data-tab=diario]'); await p4.waitForTimeout(300);
  await p4.click('[data-act=journal-settings]'); await p4.waitForTimeout(300);
  await p4.fill('#review-prompts-week', '¿Qué evité?'); await p4.keyboard.press('Escape'); await p4.waitForTimeout(300);
  check('question settings closed without Guardar are kept', JSON.parse(await p4.evaluate(() => localStorage.getItem('habysst'))).reviewPrompts.week?.[0] === '¿Qué evité?');
  await p4.click('[data-act=journal-settings]'); await p4.waitForTimeout(300);
  await p4.fill('#review-prompts-week', 'Borrado'); await p4.click('#jsettings [data-act=close]'); await p4.waitForTimeout(300);
  check('Cancelar leaves the questions as they were', JSON.parse(await p4.evaluate(() => localStorage.getItem('habysst'))).reviewPrompts.week?.[0] === '¿Qué evité?');

  // Starter data, as on a first open, with the tutorial already seen.
  const p5 = await ctx.newPage(); await p5.goto(url); await p5.waitForTimeout(300);
  await p5.evaluate(async () => {
    const [{ starter }, { save }] = await Promise.all([import('./seed.js'), import('./store.js')]);
    save(starter(new Date())); localStorage.setItem('habysst:ui', JSON.stringify({ tutorialDone: true }));
  });
  await p5.reload(); await p5.waitForTimeout(300);
  const poster = await p5.evaluate(async () => {
    const { drawPoster } = await import('./share.js');
    const c = document.createElement('canvas');
    await drawPoster(c, { names: false, year: new Date().getFullYear() }); const off = c.toDataURL();
    await drawPoster(c, { names: true, year: new Date().getFullYear() });
    return { w: c.width, h: c.height, differs: off !== c.toDataURL(), inked: c.getContext('2d').getImageData(0, 0, 1080, 1920).data.some((v, i) => i % 4 === 0 && v < 128) };
  }).catch(e => (console.log(e.message), {}));
  check('the share image is 1080×1920 and drawn', poster.w === 1080 && poster.h === 1920 && poster.inked);
  check('the names switch changes the image', poster.differs);

  const fallback = await p5.evaluate(async () => {
    const { drawPoster } = await import('./share.js'), load = document.fonts.load;
    document.fonts.load = () => Promise.reject(new Error('x'));
    try {
      const c = document.createElement('canvas');
      await drawPoster(c, { names: true, year: new Date().getFullYear() });
      return c.width === 1080 && c.getContext('2d').getImageData(0, 0, 1080, 1920).data.some((v, i) => i % 4 === 0 && v < 128);
    } catch { return false; } finally { document.fonts.load = load; }
  });
  check('the share image still draws when a font fails to load', fallback);

  await p5.click('[data-tab=rachas]'); await p5.click('[data-act=share-open]');
  await p5.waitForTimeout(300);
  check('the share image hides habit names by default', !(await p5.isChecked('#sharef [name=names]')));
  check('the share image says its numbers to screen readers', /\d+ días? .*\d+% cumplido/.test(await p5.getAttribute('#sharef .poster', 'aria-label')));
  const [dl] = await Promise.all([p5.waitForEvent('download'), p5.click('[data-act=share-go]')]);
  check('sharing on a computer downloads the PNG', /^habysst-\d{4}\.png$/.test(dl.suggestedFilename()));
  // p4 has no habits
  await p4.click('[data-tab=rachas]');
  check('no share button without habits', !(await p4.$('[data-act=share-open]')));

  // Reorder habits from Hoy's edit mode; the order must survive a reload.
  const order = () => p5.evaluate(() => JSON.parse(localStorage.getItem('habysst')).habits.map(h => h.id));
  await p5.click('[data-tab=hoy]'); await p5.waitForTimeout(300);
  await p5.click('[data-act=editmode][data-k=habits]'); await p5.waitForTimeout(300);
  const was = await order();
  await p5.focus('.sortable:nth-child(2) .grip'); await p5.keyboard.press('ArrowUp'); await p5.waitForTimeout(300);
  const g = await (await p5.$('.sortable:nth-child(3) .grip')).boundingBox();
  const step = await p5.evaluate(() => { const r = document.querySelectorAll('.sortable'); return r[1].getBoundingClientRect().top - r[0].getBoundingClientRect().top; });
  await p5.mouse.move(g.x + 20, g.y + 20); await p5.mouse.down();
  for (let i = 1; i <= 8; i++) await p5.mouse.move(g.x + 20, g.y + 20 - (step * 2.5 * i) / 8);
  await p5.mouse.up(); await p5.waitForTimeout(600);
  await p5.reload(); await p5.waitForTimeout(300);
  check('habits keep the order they were dragged into', JSON.stringify(await order()) === JSON.stringify([was[2], was[1], was[0], ...was.slice(3)]));

  // Scheduled habits: hidden from Hoy before their start and after their end; edit mode says when.
  const p6 = await ctx.newPage(); const p6alerts = []; p6.on('dialog', d => { p6alerts.push(d.message()); d.accept(); });
  await p6.goto(url); await p6.waitForTimeout(300);
  await p6.evaluate(() => localStorage.setItem('habysst:ui', JSON.stringify({ tutorialDone: true }))); await p6.reload(); await p6.waitForTimeout(300);
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };
  const onHoy = () => p6.$$eval('#view .habits .hname', n => n.map(x => x.textContent));
  await p6.click('[data-act=new]'); await p6.waitForTimeout(300);
  await p6.fill('#editor input[name=label]', 'Reto programado');
  await p6.check('#editor input[name=span][value=dates]');
  await p6.fill('#editor input[name=from]', day(1)); await p6.fill('#editor input[name=to]', day(30));
  await p6.click('#editor .btn:not(.ghost)'); await p6.waitForTimeout(400);
  check('a habit that starts tomorrow is not on Hoy', !(await onHoy()).includes('Reto programado'));
  await p6.click('[data-act=editmode][data-k=habits]'); await p6.waitForTimeout(300);
  check('edit mode says when it starts', /Empieza el/.test(await p6.textContent('.sortable:has-text("Reto programado")')));
  await p6.click('.sortable:has-text("Reto programado") [data-act=edit]'); await p6.waitForTimeout(300);
  await p6.fill('#editor input[name=from]', day(-20)); await p6.fill('#editor input[name=to]', day(-1));
  await p6.click('#editor .btn:not(.ghost)'); await p6.waitForTimeout(400);
  check('edit mode says when it ended', /Terminó el/.test(await p6.textContent('.sortable:has-text("Reto programado")')));
  await p6.click('[data-act=editmode][data-k=habits]'); await p6.waitForTimeout(300);
  check('an ended habit is not on Hoy', !(await onHoy()).includes('Reto programado'));
  await p6.click('[data-act=editmode][data-k=habits]'); await p6.waitForTimeout(300);
  await p6.click('.sortable:has-text("Reto programado") [data-act=edit]'); await p6.waitForTimeout(300);
  await p6.fill('#editor input[name=from]', day(5)); await p6.fill('#editor input[name=to]', day(2));
  await p6.click('#editor .btn:not(.ghost)'); await p6.waitForTimeout(400);
  const kept = await p6.evaluate(() => JSON.parse(localStorage.getItem('habysst')).habits.find(h => h.name === 'Reto programado'));
  check('an end before the start is refused and nothing changes', p6alerts.some(a => /fin no puede ser antes/.test(a)) && kept.to === day(-1));

  // Progreso shows a scheduled habit only in the months and years its dates touch.
  const last = new Date().getFullYear() - 1;
  await p6.evaluate(y => {
    const s = JSON.parse(localStorage.getItem('habysst'));
    s.habits.push({ id: 'old1', name: 'Reto viejo', tone: 3, freq: { type: 'daily' }, from: `${y}-03-10`, to: `${y}-03-31` });
    s.done.old1 = [`${y}-03-05`, `${y}-03-12`]; // the 5th is before its start: kept, but it does not count
    localStorage.setItem('habysst', JSON.stringify(s));
  }, last);
  await p6.reload(); await p6.waitForTimeout(300);
  await p6.click('[data-tab=rachas]'); await p6.waitForTimeout(400);
  const titles = () => p6.$$eval('.minical h2', n => n.map(x => x.textContent.trim()));
  check('an old scheduled habit is not in this month', !(await titles()).includes('Reto viejo'));
  await p6.click('[data-act=cal][data-m=ano]'); await p6.waitForTimeout(400);
  const chips = () => p6.$$eval('.chips .chip', n => n.map(x => x.textContent.trim()));
  check('nor in this year', !(await chips()).includes('Reto viejo'));
  await p6.click('[data-act=prev]'); await p6.waitForTimeout(400);
  check('but it is in its own year', (await chips()).includes('Reto viejo'));
  check('its year legend counts only days inside its dates', /1 día/.test(await p6.textContent('.legend li:has-text("Reto viejo") b')));
  await p6.click('.chip:has-text("Reto viejo")'); await p6.waitForTimeout(300);
  await p6.click('[data-act=next]'); await p6.waitForTimeout(300); await p6.click('[data-act=prev]'); await p6.waitForTimeout(300);
  check('the Año filter survives browsing to a year without that habit', (await p6.getAttribute('.chip:has-text("Reto viejo")', 'aria-pressed')) === 'true');
  await p6.click('.yr[data-m="2"]'); await p6.waitForTimeout(400);
  const dots = await p6.$$eval('.minical', cs => cs.filter(c => c.querySelector('h2').textContent.trim() === 'Reto viejo').map(c => c.querySelectorAll('.mday .dot').length));
  check('only days inside its dates get a dot', dots.length === 1 && dots[0] === 1 || (console.log('dots', dots, await p6.$eval('.hero h1', h => h.textContent)), false));

  await p6.click('[data-tab=habitos]'); await p6.waitForTimeout(300);
  check('Ajustes says when a scheduled habit ended', /Terminó el/.test(await p6.textContent('.manage li:has-text("Reto programado")')));
  await p6.evaluate(() => { const s = JSON.parse(localStorage.getItem('habysst')); s.habits.forEach(h => { h.from = '2099-01-01'; h.to = '2099-01-31'; }); localStorage.setItem('habysst', JSON.stringify(s)); });
  await p6.reload(); await p6.waitForTimeout(300);
  check('Hoy says so when no habit is on today', /Ningún hábito toca hoy/.test(await p6.textContent('#fold-habits')));
  await p6.evaluate(() => { const s = JSON.parse(localStorage.getItem('habysst')); s.habits.forEach(h => { delete h.from; delete h.to; }); localStorage.setItem('habysst', JSON.stringify(s)); });
  await p6.reload(); await p6.waitForTimeout(300);
  // Lists can be reused: «Desmarcar todas» turns every done item back into a pending one.
  await p6.click('[data-tab=metas]'); await p6.waitForTimeout(300);
  await p6.click('[data-act=metas-mode][data-m=listas]'); await p6.waitForTimeout(300);
  await p6.click('.listcard'); await p6.waitForTimeout(300);
  await p6.click('.items .item >> nth=0'); await p6.click('.items .item >> nth=0'); await p6.waitForTimeout(300);
  const doneCount = () => p6.evaluate(() => JSON.parse(localStorage.getItem('habysst')).lists[0].items.filter(i => i.done).length);
  const before = await doneCount();
  await p6.click('[data-act=list-undo]'); await p6.waitForTimeout(400);
  const items = await p6.evaluate(() => JSON.parse(localStorage.getItem('habysst')).lists[0].items);
  check('«Desmarcar todas» leaves the whole list pending, nothing deleted', before > 0 && items.every(i => !i.done && !i.doneAt) && items.length > 0);

  // Categories: chips over Hoy's habits. «Todos» shows everything; picking categories shows only theirs.
  const newHabit = async (name, cat) => {
    await p6.click('[data-tab=hoy]'); await p6.waitForTimeout(200);
    await p6.click('[data-act=new]'); await p6.waitForTimeout(300);
    await p6.fill('#editor input[name=label]', name); await p6.fill('#editor input[name=newcat]', cat);
    await p6.click('#editor .btn:not(.ghost)'); await p6.waitForTimeout(400);
  };
  await newHabit('Estirar', 'Salud'); await newHabit('Tender la cama', 'Mañana');
  const chipsHoy = () => p6.$$eval('#fold-habits .catchips .chip', n => n.map(x => x.textContent.trim()));
  const pressed = () => p6.$$eval('#fold-habits .catchips .chip[aria-pressed=true]', n => n.map(x => x.textContent.trim()));
  check('Hoy shows «Todos» and each category, «Todos» chosen', JSON.stringify(await chipsHoy()) === '["Todos","Salud","Mañana"]' && JSON.stringify(await pressed()) === '["Todos"]');
  const all = (await onHoy()).length;
  await p6.click('#fold-habits .catchips .chip:has-text("Salud")'); await p6.waitForTimeout(300);
  check('picking a category shows only its habits', JSON.stringify(await onHoy()) === '["Estirar"]');
  await p6.click('#fold-habits .catchips .chip:has-text("Mañana")'); await p6.waitForTimeout(300);
  check('picking another adds its habits', (await onHoy()).length === 2 && JSON.stringify(await pressed()) === '["Salud","Mañana"]');
  await p6.click('#fold-habits .catchips .chip:has-text("Todos")'); await p6.waitForTimeout(300);
  check('«Todos» shows everything again', (await onHoy()).length === all);
  await p6.click('[data-tab=habitos]'); await p6.waitForTimeout(300);
  await p6.fill('#addcat input', 'Noche'); await p6.click('#addcat .btn'); await p6.waitForTimeout(300);
  await p6.focus('.cats .sortable:nth-child(2) .grip'); await p6.keyboard.press('ArrowUp'); await p6.waitForTimeout(300);
  await p6.fill('.cats .sortable:has(input[value="Salud"]) .catname', 'Cuerpo'); await p6.keyboard.press('Enter'); await p6.waitForTimeout(300);
  await p6.click('.cats .sortable:has(input[value="Noche"]) [data-act=cat-del]'); await p6.waitForTimeout(300);
  await p6.click('[data-tab=hoy]'); await p6.waitForTimeout(300);
  check('Ajustes adds, orders, renames and deletes categories', JSON.stringify(await chipsHoy()) === '["Todos","Mañana","Cuerpo"]');
  await p6.click('[data-tab=habitos]'); await p6.waitForTimeout(300);
  await p6.click('.cats .sortable:has(input[value="Cuerpo"]) [data-act=cat-del]'); await p6.waitForTimeout(300);
  await p6.click('[data-tab=hoy]'); await p6.waitForTimeout(300);
  check('deleting a category keeps its habits', JSON.stringify(await chipsHoy()) === '["Todos","Mañana"]' && (await onHoy()).includes('Estirar'));
  // In the editor, categories are badges: tapping one on an existing habit saves it at once.
  await p6.click('[data-act=editmode][data-k=habits]'); await p6.waitForTimeout(300);
  await p6.click('.sortable:has-text("Estirar") [data-act=edit]'); await p6.waitForTimeout(300);
  await p6.click('#editor .catpick label:has-text("Mañana")'); await p6.waitForTimeout(300);
  await p6.click('#editor [data-act=close]'); await p6.waitForTimeout(300);
  const catOf = n => p6.evaluate(n => JSON.parse(localStorage.getItem('habysst')).habits.find(h => h.name === n)?.cat ?? null, n);
  check('picking a category badge saves it right away', (await catOf('Estirar')) === 'Mañana');
  await p6.click('[data-act=editmode][data-k=habits]'); await p6.waitForTimeout(300);
  // «Desde una fecha»: a start, no end.
  await p6.click('[data-act=new]'); await p6.waitForTimeout(300);
  await p6.fill('#editor input[name=label]', 'Sin fin');
  await p6.check('#editor input[name=span][value=from]');
  check('«Desde una fecha» asks only for the start', await p6.isVisible('#editor input[name=from]') && !(await p6.isVisible('#editor input[name=to]')));
  await p6.fill('#editor input[name=from]', day(1));
  await p6.click('#editor .btn:not(.ghost)'); await p6.waitForTimeout(400);
  const sinFin = await p6.evaluate(() => JSON.parse(localStorage.getItem('habysst')).habits.find(h => h.name === 'Sin fin'));
  check('a habit with a start and no end is saved without an end, and waits for its start', sinFin.from === day(1) && !('to' in sinFin) && !(await onHoy()).includes('Sin fin'));

  check('no script errors', errors.length === 0 || (console.log(errors), false));
  await browser.close(); server.close();
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();
