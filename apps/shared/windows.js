// Windows app: the quick box (a second small window) sends what was typed here, and this window decides when to ask.
const { invoke } = window.__TAURI__.core, { listen, emitTo } = window.__TAURI__.event;
const me = window.__TAURI__.window.getCurrentWindow();
const ASK_KEY = 'timelog.ask';
let ask = { at: 0, long: 0, longId: '', yesAt: 0, seen: [], ...getJSON(ASK_KEY, {}) };   // what this app asked, and when
let question = null;                                                                      // the question on screen
const saveAsk = () => localStorage.setItem(ASK_KEY, JSON.stringify(ask));
function hideQuestion() { if (question) { question = null; invoke('quick_hide'); } }

/* ---------- Quick box ---------- */
const sendButtons = () => emitTo('quick', 'buttons', quickList());
const _renderQuick = renderQuick; renderQuick = () => { _renderQuick(); sendButtons(); };
listen('quick-hello', sendButtons); sendButtons();
closeCheckinNotes = async () => hideQuestion();
listen('quick-log', ({ payload: { text, n } }) => {
  const q = question;
  if (q && q.kind === 'timer') { renderTimer(); $('tText').value = text; $('tNote').requestSubmit(); }
  else {
    if (q && q.id) localStorage.setItem(PENDING_KEY, JSON.stringify({ id: q.id, at: Date.now() }));
    logEntry(text);
  }
  hideQuestion();
  emitTo('quick', 'logged', n);   // the box closes only once the log is stored
});
listen('quick-yes', () => {
  const q = question; if (!q) return;
  if (q.kind === 'long') $('tYes').onclick();   // also answers it online
  else { ask.yesAt = Date.now(); saveAsk(); if (q.id) callFn({ id: q.id, answer: 'yes' }).catch(() => {}); }
  hideQuestion();
});
listen('quick-ended', () => { hideQuestion(); invoke('show_main'); showAsk(); });
listen('quick-dismissed', () => { question = null; });

/* ---------- Check-ins ---------- */
const TZ = 'Europe/London';   // same work hours as the server: 09:00-21:00 minus 12-13 and 17-18
const london = ms => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map(x => [x.type, x.value])); return +p.hour * 60 + +p.minute; };
const inWork = m => m >= 540 && m < 1260 && !(m >= 720 && m < 780) && !(m >= 1020 && m < 1080);
const nowState = () => ({ newest: entries.filter(e => e.ts <= Date.now() + 60000).at(-1), main: Rules.counting(entries), endedAt: Rules.lastEnd(entries) });
function wording(kind, st) {
  const e = kind === 'checkin' ? st.newest : st.main || st.newest;
  if (kind === 'timer') return { title: `What have you done in the past ${Rules.pastSpan(e.timer.m)}?`, sub: `${e.timer.m} min on ${e.text}`, button: 'Save' };
  if (kind === 'long') { const s = openCount(e).s; return { title: `Still working on ${e.text}?`, sub: `${Math.floor((Date.now() - s) / 3600000)}h so far, since ${hhmm(s)}`, yes: true, ended: true }; }
  const text = Rules.askAbout(st);
  return text ? { title: `Still on ${text}?`, sub: 'since ' + hhmm(e.ts), yes: true } : { title: 'What are you doing now?', sub: '' };
}
async function showQuestion(kind, st, id = null) {
  const e = kind === 'checkin' ? st.newest : st.main || st.newest;
  // The app itself is in front and already shows this question.
  if (kind === 'checkin' || !(await me.isVisible() && await me.isFocused())) {
    if (!await invoke('quick_ask', { question: wording(kind, st) })) return;   // he is typing in the box: try again shortly
    question = { kind, id, entry_id: e.id, sent: Date.now() };
  }
  ask.at = Date.now(); ask.last = { kind, entry_id: e.id };
  if (kind === 'long') { ask.long = ask.at; ask.longId = e.id; }
  if (id) ask.seen = [...ask.seen, id].slice(-50);
  saveAsk();
}
let ticking = false;
async function tick() {
  if (question && Rules.outdated(question, nowState())) hideQuestion();   // answered or logged on another device
  if (ticking || !nativeCheckinsOn() || !entries.length) return;
  ticking = true;
  try {
    let asked = [], pushOn = false;
    if (syncCfg && navigator.onLine) try {
      const [a, b] = await Promise.all([api('checkins?select=id,entry_id,kind,sent_at,answer,answered_at,superseded_at&order=sent_at.desc&limit=20'), api('push_subs?select=endpoint&limit=1')]);
      asked = (a || []).map(q => ({ ...q, sent: Date.parse(q.sent_at) })); pushOn = !!(b && b.length);
    } catch {}
    const st = nowState(), now = Date.now(); if (!st.newest) return;
    // The server asks browsers that have check-ins on. Show its question here too, so an answer counts for both.
    for (const q of asked) {
      if (q.answer || q.superseded_at || ask.seen.includes(q.id) || now - q.sent > 10 * MIN || Rules.outdated(q, st)) continue;
      if (ask.last && ask.last.kind === q.kind && ask.last.entry_id === q.entry_id && Math.abs(q.sent - ask.at) < 3 * MIN) {   // asked here already
        ask.seen = [...ask.seen, q.id].slice(-50); saveAsk(); if (question) question.id = q.id; continue;
      }
      if (q.kind === 'timer' && !(st.main || st.newest).timer) continue;
      if (q.kind === 'long' && !st.main) continue;
      return await showQuestion(q.kind || 'checkin', st, q.id);
    }
    const max = (...x) => Math.max(0, ...x.filter(Boolean));
    const s = { ...st, askedAt: max(ask.at, ...asked.map(q => q.sent)), yesAt: max(ask.yesAt, ...asked.filter(q => q.answer === 'yes').map(q => Date.parse(q.answered_at))),
      askedLong: st.main ? max(ask.longId === st.main.id && ask.long, ...asked.filter(q => q.kind === 'long' && q.entry_id === st.main.id).map(q => q.sent)) : 0 };
    const at = t => Rules.decide(s, t, inWork(london(t)), london(t));
    // Where the server is asking too, let it go first; a timer is known here and asks right away.
    const kind = at(now) === 'timer' ? 'timer' : at(now - (pushOn ? 90000 : 0));
    if (kind) await showQuestion(kind, st);
  } finally { ticking = false; }
}
listen('tick', tick);
$('ciToggle').onclick = () => { localStorage.setItem(CI_KEY, nativeCheckinsOn() ? 'off' : 'on'); if (!nativeCheckinsOn()) hideQuestion(); renderCheckins(); tick(); };
$('ciTest').onclick = async () => { const st = nowState(); if (st.newest) await invoke('quick_ask', { question: wording('checkin', st) }) && (question = { kind: 'checkin', id: null, entry_id: st.newest.id, sent: Date.now() }); };

/* ---------- Settings ---------- */
addSetting(`<h3>Windows app</h3>
  <div class="switch" style="cursor:default">Open the box with <input id="hotkey" readonly style="width:210px;height:auto;padding:8px;text-align:center"></div>
  <label class="switch">Start with Windows <input type="checkbox" id="autostart"></label>`);
invoke('get_settings').then(s => { $('hotkey').value = s.shortcut_ok ? s.shortcut : s.shortcut + ' (in use)'; $('autostart').checked = s.autostart; });
$('autostart').onchange = () => invoke('set_autostart', { on: $('autostart').checked });
$('hotkey').onfocus = () => { $('hotkey').placeholder = 'Press the keys'; $('hotkey')._old = $('hotkey').value; $('hotkey').value = ''; };
$('hotkey').onblur = () => { if (!$('hotkey').value) $('hotkey').value = $('hotkey')._old; };
$('hotkey').onkeydown = async ev => {
  ev.preventDefault();
  const key = ev.code.replace(/^(Key|Digit)/, '');
  if (/^(Control|Alt|Shift|Meta)/.test(key) || !(ev.ctrlKey || ev.altKey)) return;
  const combo = [ev.ctrlKey && 'Ctrl', ev.altKey && 'Alt', ev.shiftKey && 'Shift', key].filter(Boolean).join('+');
  $('hotkey').value = await invoke('set_shortcut', { shortcut: combo }) ? combo : '';
  if (!$('hotkey').value) $('hotkey').placeholder = 'Already in use'; else $('hotkey').blur();
};
renderCheckins();
