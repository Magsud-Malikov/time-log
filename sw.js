// Offline cache. Bump VERSION, and APP_VERSION in index.html, when the app files change.
const VERSION = 'timelog-v16';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const FN_URL = 'https://bvdzmqsfqmoatmgdhwfy.supabase.co/functions/v1/checkin';
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Only the app's own files: network first, past the browser's own 10-minute cache (so updates arrive), cache when offline. Sync calls pass straight through.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache' }).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});

// Check-in: "Still on <latest entry>?"  Yes = keep going. Something else / tap = open the app to type it.
// Long: a count has run 3 hours or into the next day. "It ended" / tap = open the app, which asks when.
// A question that arrives after something newer was logged is not shown.
async function outOfDate(d) {
  if (!d.id) return false;
  const box = await idbDo('readonly', st => st.get('outbox')).catch(() => null);   // logged here but not sent yet
  if (d.type === 'checkin' && d.ts && ((box && box.rows) || []).some(x => !x.del && x.ts > d.ts && x.id !== d.eid)) return true;
  try {
    const r = await fetch(FN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ id: d.id, got: /Android/i.test(navigator.userAgent) ? 'phone' : 'laptop' }) });
    return r.ok && (await r.json()).current === false;
  } catch { return false; }
}
// Timer: a timer ran out. Tapping opens the app, which asks what got done.
// Refresh: a newer entry was logged, so replace an open check-in with the current task (quietly).
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil((async () => {
    const open = await self.registration.getNotifications({ tag: 'checkin' });
    if (d.type === 'refresh') {
      if (!open.length) return;
      return self.registration.showNotification(`Now: ${d.text}`, {
        tag: 'checkin', renotify: false, silent: true, icon: 'icon-192.png', badge: 'icon-192.png',
        body: d.since ? 'since ' + d.since : '', data: { id: null },
      });
    }
    if (await outOfDate(d)) return;
    if (d.type === 'timer') {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (wins.some(w => w.visibilityState === 'visible')) return;   // the app is on screen and already asking
      return self.registration.showNotification(`${d.minutes} min on ${d.text}`, {
        tag: 'checkin', renotify: true, requireInteraction: true, icon: 'icon-192.png', badge: 'icon-192.png',
        body: `What have you done in the past ${d.span}?`, data: { id: null },
      });
    }
    if (d.type === 'long') return self.registration.showNotification(`Still working on ${d.text}?`, {
      tag: 'checkin', renotify: true, requireInteraction: true, icon: 'icon-192.png', badge: 'icon-192.png',
      body: `${d.hours}h so far, since ${d.since}`, data: { id: d.id, long: true },
      actions: [{ action: 'yes', title: 'Yes' }, { action: 'ended', title: 'It ended' }],
    });
    return self.registration.showNotification(d.text ? `Still on ${d.text}?` : 'What are you doing now?', {
      tag: 'checkin', renotify: true, requireInteraction: true,
      icon: 'icon-192.png', badge: 'icon-192.png',
      body: d.since ? 'since ' + d.since : '',
      data: { id: d.id || null },
      actions: d.text ? [{ action: 'yes', title: 'Yes' }, { action: 'new', title: 'Something else' }] : [],
    });
  })());
});
self.addEventListener('notificationclick', e => {
  const id = e.notification.data && e.notification.data.id;
  e.notification.close();
  if (e.action === 'yes') {
    if (id) e.waitUntil(fetch(FN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, answer: 'yes' }) }).catch(() => {}));
    return;
  }
  const long = e.notification.data && e.notification.data.long;
  const url = new URL(long ? './?ask=1' : id ? './?checkin=' + encodeURIComponent(id) : './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(w => w.url.startsWith(self.registration.scope));
    if (c) { if (long) c.postMessage({ ask: true }); else if (id) c.postMessage({ checkin: id }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});

// Background sync (Chrome/Android): push entries logged on this device as soon as there is a connection,
// even if the app was closed straight after logging. The app keeps an "outbox" in IndexedDB.
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('timelog', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction('kv', mode), st = t.objectStore('kv'); let out; const r = fn(st); if (r) r.onsuccess = () => { out = r.result; }; t.oncomplete = () => res(out); t.onerror = () => rej(t.error); });
}
async function flushOutbox() {
  const box = await idbDo('readonly', st => st.get('outbox'));
  if (!box || !box.rows || !box.rows.length || !box.cfg || !box.cfg.access) return;
  if (Date.now() > box.cfg.exp - 30000) return;   // sign-in expired: the app pushes when it is next opened
  const r = await fetch(`${box.cfg.url}/rest/v1/entries?on_conflict=id`, { method: 'POST',
    headers: { apikey: box.cfg.key, Authorization: 'Bearer ' + box.cfg.access, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(box.rows) });
  if (!r.ok) throw new Error('HTTP ' + r.status);   // the browser retries later
  const sent = new Map(box.rows.map(x => [x.id, x.u]));
  await idbDo('readwrite', st => {
    const g = st.get('outbox');
    g.onsuccess = () => { const cur = g.result; if (cur) { cur.rows = cur.rows.filter(x => sent.get(x.id) !== x.u); st.put(cur, 'outbox'); } };
  });
}
self.addEventListener('sync', e => { if (e.tag === 'push-entries') e.waitUntil(flushOutbox()); });
self.addEventListener('message', e => { if (e.data === 'flush') e.waitUntil(flushOutbox().catch(() => {})); });
