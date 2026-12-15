// Offline cache. Bump VERSION when the app files change.
const VERSION = 'timelog-v8';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const FN_URL = 'https://bvdzmqsfqmoatmgdhwfy.supabase.co/functions/v1/checkin';
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Only the app's own files: network first (so updates arrive), cache when offline. Sync calls pass straight through.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});

// Check-in: "Still on <last entry>?"  Yes = keep going. Something else / tap = open the app to type it.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch {}
  const title = d.text ? `Still on ${d.text}?` : 'What are you doing now?';
  e.waitUntil(self.registration.showNotification(title, {
    tag: 'checkin', renotify: true, requireInteraction: true,
    icon: 'icon-192.png', badge: 'icon-192.png',
    data: { id: d.id || null },
    actions: d.text ? [{ action: 'yes', title: 'Yes' }, { action: 'new', title: 'Something else' }] : [],
  }));
});
self.addEventListener('notificationclick', e => {
  const id = e.notification.data && e.notification.data.id;
  e.notification.close();
  if (e.action === 'yes') {
    if (id) e.waitUntil(fetch(FN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, answer: 'yes' }) }).catch(() => {}));
    return;
  }
  const url = new URL(id ? './?checkin=' + encodeURIComponent(id) : './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(w => w.url.startsWith(self.registration.scope));
    if (c) { if (id) c.postMessage({ checkin: id }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
