// Android app: the native side owns the sign-in, the reminders and what the widget logged. "Native" is its bridge.
const nativeCfg = () => { try { return JSON.parse(Native.getCfg()); } catch { return null; } };
function takeCfg() { const c = nativeCfg(); if (c && syncCfg) { if (c.access !== syncCfg.access) { Object.assign(syncCfg, c); saveCfg(); } } }

// If Android killed the app right after signing in, the page may not have kept the sign-in. The native side has.
if (!syncCfg && nativeCfg()) { syncCfg = nativeCfg(); saveCfg(); setSyncStatus(); scheduleSync(0); }

/* ---------- Sign-in tokens: refreshed in one place only ---------- */
const refreshes = new Map(); let refreshNo = 0;
window.nativeRefreshed = (call, status, err) => { const r = refreshes.get(call); refreshes.delete(call); if (r) err ? r[1](httpErr(status || undefined, err)) : r[0](); };
const _authCall = authCall;
authCall = async (grant, body) => {
  if (grant !== 'refresh_token') { await _authCall(grant, body); return Native.setCfg(JSON.stringify(syncCfg)); }
  const call = String(++refreshNo);
  await new Promise((res, rej) => { refreshes.set(call, [res, rej]); Native.refresh(syncCfg.access || '', call); });
  takeCfg();
};
const _api = api; api = (path, opts, retried) => { if (!retried) takeCfg(); return _api(path, opts, retried); };
const _setSyncStatus = setSyncStatus; setSyncStatus = msg => { _setSyncStatus(msg); if (!syncCfg && Native.getCfg()) Native.setCfg(''); };
writeOutbox = async () => {};   // that list was for the service worker, which the app does not have

/* ---------- Rows between the page and the widget ---------- */
function sendState() {
  const rows = store.filter(e => e.ts <= Date.now() + 60000).sort((a, b) => b.ts - a.ts), pick = new Set([...rows.slice(0, 10), ...rows.filter(e => e.counts && e.counts.length).slice(0, 50)]);
  Native.state(JSON.stringify([...pick].map(e => ({ id: e.id, ts: e.ts, text: e.text, u: e.u || e.ts, del: !!e.del, timer: e.timer || null, notes: e.notes || null, counts: e.counts || null, kind: e.kind || null }))));
}
const _refresh = refresh; refresh = () => { _refresh(); sendState(); };
window.nativeDrain = () => {
  const raw = Native.inbox(), rows = JSON.parse(raw); if (!rows.length) return;
  const known = new Set(store.map(e => e.id));
  mergeIn(rows);
  for (const r of rows) {
    const e = store.find(x => x.id === r.id);
    // Logged from outside during a session: mark Done, Break and so on, as the page does when logging.
    if (!known.has(r.id) && !e.kind && entries.some(openCount) && guessKind(e.text) !== 'note') { e.kind = guessKind(e.text); e.u++; }
    markDirty(e.id);
  }
  save();
  Native.inboxDone(raw);   // only now that they are stored here
  renderToday(); renderTimer(); if (document.body.classList.contains('open') && !editingId) { renderHistory(); renderRange(); }
};

/* ---------- Check-ins ---------- */
closeCheckinNotes = async () => Native.clearQuestion();
window.nativeCheckins = on => { localStorage.setItem(CI_KEY, on ? 'on' : 'off'); renderCheckins(); };
$('ciToggle').onclick = () => Native.checkins(!nativeCheckinsOn());
$('ciTest').onclick = () => Native.test();
nativeCheckins(Native.checkinsOn());

/* ---------- The rest ---------- */
const _renderQuick = renderQuick; renderQuick = () => { _renderQuick(); Native.quick(JSON.stringify(quickList())); };
download = async (name, type, content) => Native.saveFile(name, type, content);
addSetting('<h3>Android app</h3><button id="addWidget">Add the widget to the home screen</button>');
$('addWidget').onclick = () => Native.addWidget();
window.noAddWidget = () => { $('addWidget').textContent = 'Hold an empty spot on the home screen, then Widgets'; };
takeCfg(); renderQuick(); sendState(); nativeDrain();
