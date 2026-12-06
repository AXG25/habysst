// HabyssT push server (Cloudflare Worker + D1).
// The app sends each phone's reminders here; a cron every minute sends the ones that are due.
// Stored per phone: its push address, time zone, and each reminder's time, weekdays, habit name, message and
// (for a habit with dates) its start and end day; while a focus timer runs, the minute it ends.

const MAX_ITEMS = 100;
// shortcut: the free plan caps work per run, so at most BATCH phones get a push each minute and the rest
// follow the next minute (a reminder is still sent up to WINDOW minutes late). Raise BATCH on the paid plan.
const BATCH = 25;
const WINDOW = 15;
const WEEK = 7 * 1440;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// Only real browser push services: the worker must never be usable to POST to arbitrary URLs.
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', '.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
const subtle = crypto.subtle;

// ---- Schedule

// Local minute of the week (0 = Monday 00:00) of instant `ms` in time zone `tz`.
const WDAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const fmts = new Map();
export function minuteOfWeek(ms, tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(fmts.get(tz).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return WDAY[p.weekday] * 1440 + +p.hour * 60 + +p.minute;
}

// The phone's calendar day at `ms`, 'YYYY-MM-DD' (for habits with a start and an end date).
const dayFmts = new Map();
export function localDay(ms, tz) {
  if (!dayFmts.has(tz)) dayFmts.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return dayFmts.get(tz).format(new Date(ms));
}
const realDay = k => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k) && !isNaN(Date.parse(`${k}T00:00:00Z`)) && new Date(`${k}T00:00:00Z`).toISOString().startsWith(k);

// Habits with a reminder in the minutes after `from` up to and including `to` (at most WINDOW back),
// one per habit: { id, n: name, m: its own message or '', a: its button ('done', 'plus' or '') }.
export function due(items, tz, from, to) {
  const span = Math.min(Math.floor(to / 6e4) - Math.floor(from / 6e4), WINDOW);
  if (span <= 0) return [];
  const now = minuteOfWeek(to, tz);
  const out = new Map();
  let today = null;
  for (const it of items) {
    const k = it.id || it.title;
    // A one-off (the focus timer's end): due once, in the first run at or after its minute, still within WINDOW.
    if (it.at) { if (!out.has(k) && it.at <= to && it.at > from && to - it.at < WINDOW * 6e4) out.set(k, { id: it.id || '', n: it.title, m: it.msg || '', a: '' }); continue; }
    if (it.from && (today ??= localDay(to, tz)) && (today < it.from || (it.to && today > it.to))) continue; // outside the habit's dates
    const [h, m] = it.t.split(':').map(Number);
    if (!out.has(k) && it.d.some(d => (now - (d * 1440 + h * 60 + m) + WEEK) % WEEK < span)) out.set(k, { id: it.id || '', n: it.title, m: it.msg || '', a: it.a ?? 'done' });
  }
  return [...out.values()];
}

// ---- Web Push (RFC 8291 payload encryption, RFC 8292 VAPID)

const hkdf = async (salt, ikm, info, bytes) =>
  new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bytes * 8));

const ecJwk = (pub, d) => ({ kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ...(d ? { d } : {}) });

// `sender` and `salt` are only passed by tests (RFC 8291 test vector); real messages use fresh ones.
export async function encrypt(payload, p256dh, auth, sender, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const ua = unb64u(p256dh);
  const as = sender
    ? { privateKey: await subtle.importKey('jwk', ecJwk(unb64u(sender.pub), sender.priv), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']), pub: unb64u(sender.pub) }
    : await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']).then(async k => ({ privateKey: k.privateKey, pub: new Uint8Array(await subtle.exportKey('raw', k.publicKey)) }));
  const uaKey = await subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), secret, concat(enc.encode('WebPush: info\0'), ua, as.pub), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, 65]), as.pub, body); // record size 4096, key id = sender public key
}

export async function vapid(endpoint, env, now = Date.now()) {
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT })));
  const key = await subtle.importKey('jwk', ecJwk(unb64u(env.VAPID_PUBLIC), env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}

async function push(row, message, env) {
  return fetch(row.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapid(row.endpoint, env), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(WINDOW * 60), Urgency: 'high' },
    body: await encrypt(JSON.stringify(message), row.p256dh, row.auth),
  });
}

// ---- Validation of what a phone sends (trust boundary)

const okHost = h => PUSH_HOSTS.some(p => (p.startsWith('.') ? h.endsWith(p) : h === p));
const keyLen = (s, n) => { try { return typeof s === 'string' && unb64u(s).length === n; } catch { return false; } };
const okZone = tz => { try { return typeof tz === 'string' && tz.length < 64 && !!new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return false; } };

export function parseSync(body) {
  const s = body?.sub;
  let url;
  try { url = new URL(s?.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || !okHost(url.hostname) || s.endpoint.length > 1024) return null;
  if (!keyLen(s.keys?.p256dh, 65) || !keyLen(s.keys?.auth, 16) || !okZone(body.tz)) return null;
  if (!Array.isArray(body.items) || body.items.length > MAX_ITEMS) return null;
  const items = [];
  for (const it of body.items) {
    const d = Array.isArray(it?.d) ? [...new Set(it.d)].filter(x => Number.isInteger(x) && x >= 0 && x < 7).sort() : [];
    const title = typeof it?.title === 'string' ? it.title.trim().slice(0, 60) : '';
    const msg = typeof it?.msg === 'string' ? it.msg.trim().slice(0, 80) : '';
    const id = typeof it?.id === 'string' && /^[\w-]{1,64}$/.test(it.id) ? it.id : '';
    if (!title) return null;
    // One-off: an exact time within the next day (the end of a focus timer).
    if (it?.at !== undefined) {
      if (!Number.isInteger(it.at) || it.at < Date.now() - 6e4 || it.at > Date.now() + 864e5) return null;
      items.push({ at: it.at, title, msg, id });
      continue;
    }
    if (!TIME.test(it?.t) || !d.length) return null;
    const a = ['done', 'plus', ''].includes(it?.a) ? it.a : 'done';
    items.push({ t: it.t, d, title, msg, id, a, ...(realDay(it.from) && (it.to === undefined ? { from: it.from } : realDay(it.to) && it.from <= it.to && { from: it.from, to: it.to })) });
  }
  return { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, tz: body.tz, items, test: body.test === true };
}

// ---- Worker

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const reply = (status, text = '') => new Response(text, { status, headers: CORS });

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return reply(204);
    if (req.method !== 'POST' || new URL(req.url).pathname !== '/sync') return reply(404);
    const raw = await req.text();
    if (raw.length > 32768) return reply(413);
    let s;
    try { s = parseSync(JSON.parse(raw)); } catch { s = null; }
    if (!s) return reply(400, 'Datos no válidos');
    if (!s.items.length) {
      await env.DB.prepare('DELETE FROM subs WHERE endpoint = ?').bind(s.endpoint).run();
      return reply(204);
    }
    await env.DB.prepare(`INSERT INTO subs (endpoint, p256dh, auth, tz, items, sent) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz, items = excluded.items, sent = excluded.sent`)
      .bind(s.endpoint, s.p256dh, s.auth, s.tz, JSON.stringify(s.items), Date.now()).run();
    if (s.test) ctx.waitUntil(push(s, { test: true }, env).catch(() => {}));
    return reply(204);
  },

  async scheduled(_event, env) {
    const now = Date.now();
    const { results } = await env.DB.prepare('SELECT * FROM subs ORDER BY sent').all();
    const batch = [];
    for (const row of results) {
      const habits = due(JSON.parse(row.items), row.tz, row.sent, now);
      if (habits.length) batch.push([row, habits]);
      if (batch.length >= BATCH) break;
    }
    await Promise.all(batch.map(async ([row, habits]) => {
      try {
        const res = await push(row, { habits }, env);
        // 404/410: the phone unsubscribed or uninstalled the app. 429/5xx: retry next minute. Other 4xx: our fault, don't loop.
        if (res.status === 404 || res.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint = ?').bind(row.endpoint).run();
        else if (res.ok || res.status < 429) await env.DB.prepare('UPDATE subs SET sent = ? WHERE endpoint = ?').bind(now, row.endpoint).run();
      } catch (e) {
        console.warn('push failed', e);
      }
    }));
  },
};
