// Installs the app on an emulator and uses its widget, box, notifications and page, against the mock server.
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './mock-server.mjs';
import { attach, finish, ok, run, signIn, sleep, step, until, failedCount } from './util.mjs';
const shots = join(dirname(fileURLToPath(import.meta.url)), 'out'); mkdirSync(shots, { recursive: true });
const [, , debugApk, releaseApk] = process.argv, P = 'app.timelog.lite.test', C = 'app.timelog.lite';
const adb = (...a) => run('adb', a), sh = c => adb('shell', c).trim();
const shot = n => writeFileSync(join(shots, `android-${n}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 5e7 }));
const nodes = () => { sh('uiautomator dump /sdcard/u.xml'); return [...sh('cat /sdcard/u.xml').matchAll(/<node [^>]*>/g)].map(m => { const g = k => (new RegExp(` ${k}="([^"]*)"`).exec(m[0]) || [])[1] || '', [a, b, c, d] = g('bounds').match(/\d+/g).map(Number); return { text: g('text'), desc: g('content-desc'), pkg: g('package'), cls: g('class'), x: (a + c) >> 1, y: (b + d) >> 1 }; }); };
// The emulator's own launcher is slow to start and Android offers to close it: wait instead.
const screen = () => { const l = nodes(), w = l.some(n => /isn't responding/.test(n.text)) && l.find(n => n.text === 'Wait'); if (w) { sh(`input tap ${w.x} ${w.y}`); return []; } return l; };
const find = (t, ms = 25000) => until(`"${t}" on screen`, () => screen().find(n => t instanceof RegExp ? t.test(n.text) || t.test(n.desc) : n.text === t || n.desc === t), ms);
const tap = async (t, ms) => { const n = await find(t, ms); sh(`input tap ${n.x} ${n.y}`); };
const { db } = await start();
const last = () => db.entries.slice().sort((a, b) => b.ts - a.ts)[0], online = t => until(`"${t}" online`, () => last()?.text === t, 20000);
const setClock = ms => sh(`date -u @${Math.floor(ms / 1000)} && am broadcast -a android.intent.action.TIME_SET`);
const phoneNow = () => +sh('date +%s') * 1000, home = () => sh('input keyevent HOME');
const note = () => sh('dumpsys notification --noredact');
let page;
async function openPage() { sh(`am start -n ${P}/${C}.MainActivity`); const pid = await until('process', () => sh(`pidof ${P}`)); adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`); page = await attach(9333, 'index.html'); await until('ready', () => page('typeof nativeDrain === "function"')); }

const root = async () => { await until('adb root', () => { adb('root'); return true; }, 60000); await sleep(3000); adb('wait-for-device'); await until('shell', () => sh('id -u') === '0', 30000); };   // the connection drops for a moment
await root(); adb('reverse', 'tcp:9999', 'tcp:9999');
sh('settings put global auto_time 0; settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; setprop persist.sys.timezone Europe/London');
const T0 = Date.UTC(2027, 0, 4, 13, 0, 0); setClock(T0);   // a working Monday, 13:00 London: the test hours stay clear of lunch and dinner

home(); await sleep(8000); await until('home screen ready', () => screen().some(n => /launcher/.test(n.pkg)), 90000).catch(e => console.log(e.message)); await sleep(3000);
await step('installs and opens', async () => { adb('install', '-r', debugApk); await openPage(); await page(signIn); await page(`logEntry('Planning the week')`); await online('Planning the week'); await sleep(800); shot('1-main'); });
await step('adds the widget from the menu', async () => {
  await page(`$('menuBtn').click(); $('addWidget').scrollIntoView({ block: 'center' })`); await sleep(400); shot('2-settings'); await page(`$('addWidget').click()`);
  await tap(/^(Add automatically|Add to home screen|Add)$/i); await sleep(1000); home(); await find('What are you doing now?'); await sleep(500); shot('3-widget');
});
await step('widget button logs at once', async () => { await tap('Break'); await online('Break'); await find(/Break$/); });
await step('widget button logs with the app fully closed', async () => { sh(`am kill ${P}`); sh(`pidof ${P} | xargs -r kill -9`); await sleep(1500); await tap('Call'); await online('Call'); });
await step('widget box: type and log', async () => { await tap('What are you doing now?'); await find('Log'); await sleep(1200); shot('4-box'); sh('input text "Writing%sthe%slist"'); sh('input keyevent ENTER'); await online('Writing the list'); await find('What are you doing now?'); shot('5-widget-after'); });
await step('a double tap on the widget is one log', async () => { const n = db.entries.length, t = await find('Break'); sh(`input tap ${t.x} ${t.y}; input tap ${t.x} ${t.y}`); await online('Break'); await sleep(1500); ok(db.entries.length === n + 1, db.entries.length - n + ' logs'); });
await step('the page has everything the widget logged, once', async () => { await openPage(); await until('merged', () => page(`['Break','Call','Writing the list'].every(t => entries.filter(e => e.text === t).length === (t === 'Break' ? 2 : 1)) && JSON.parse(Native.inbox()).length === 0`)).catch(async e => { console.log('page', await page(`JSON.stringify([entries.map(e => [e.id, hhmm(e.ts), e.text]), !!syncCfg, Native.inbox()])`), 'online', JSON.stringify(db.entries.map(e => [e.id, e.ts, e.text]))); throw e; }); });
await step('logs without a connection and sends it afterwards', async () => { home(); await find('Food'); db.down = true; try { await tap('Food'); await sleep(2500); } finally { setTimeout(() => { db.down = false; }, 500); } ok(last().text !== 'Food', 'sent while down'); await sleep(600); await until('online', () => { try { sh(`cmd jobscheduler run -f ${P} 1`); } catch {} return last()?.text === 'Food'; }, 30000); });
await step('widget and page refresh the sign-in without clashing', async () => {
  await openPage(); await page(`(() => { const c = JSON.parse(Native.getCfg()); c.exp = 0; Native.setCfg(JSON.stringify(c)); syncCfg.exp = 0; syncNow(); })()`); home(); await tap('Talk'); await online('Talk'); await openPage(); await page('syncNow()'); await until('synced', () => page(`/^Synced/.test($('syncStatus').textContent)`));
  ok(db.badRefresh === 0, 'a refresh token was used twice');
});
await step('check-ins turn on and set an alarm one hour after the last log', async () => {
  sh(`pm grant ${P} android.permission.POST_NOTIFICATIONS`); db.push_subs = []; await page(`$('ciToggle').click()`); await until('on', () => page(`nativeCheckinsOn()`));
  const want = last().ts + 3600000, got = await until('alarm', () => { const m = /name="alarm" value="(\d+)"/.exec(sh(`cat /data/data/${P}/shared_prefs/core.xml`)); return m && +m[1] >= want && +m[1]; });
  ok(got - want <= 16000, 'late by ' + (got - want)); ok(sh(`dumpsys alarm`).includes(P), 'no alarm'); return `${(got - want) / 1000}s after the hour`;
});
await step('the phone itself asks when the hour is up, with the app closed', async () => {
  home(); sh(`pidof ${P} | xargs -r kill -9`); setClock(last().ts + 3600000 - 5000); await until('notification', () => note().includes('Still on Talk?'), 60000);
  sh('cmd statusbar expand-notifications'); await find('Still on Talk?'); await sleep(800); shot('6-reminder');
});
await step('Yes closes it, and it asks again an hour later', async () => {
  await tap(/^yes$/i); await until('gone', () => !note().includes('Still on Talk?')); sh('cmd statusbar collapse');
  setClock(phoneNow() + 3600000 + 5000); await until('notification', () => note().includes('Still on Talk?'), 60000);
});
await step('typing an answer in the notification logs it', async () => {
  sh('cmd statusbar expand-notifications'); await tap(/^something else$/i); await sleep(1500); sh('input text "Client%scall"'); await sleep(300); shot('7-reply'); await tap(/^send$/i).catch(() => sh('input keyevent ENTER')); await online('Client call'); sh('cmd statusbar collapse');
});
await step('a log made on the laptop meanwhile stops the reminder', async () => {
  const t = last().ts + 1800000; db.entries.push({ id: 'lap', ts: t, text: 'On the laptop', u: t, del: false, timer: null, notes: null, counts: null, kind: null, synced_at: new Date().toISOString() });
  setClock(last().ts > t ? t : t + 1800000 + 5000); await until('pulled', () => sh(`cat /data/data/${P}/shared_prefs/core.xml`).includes('On the laptop'), 60000); await sleep(1500); ok(!/Still on/.test(note()), 'asked anyway');
});
await step('a question the server asked is reused, so the answer counts online', async () => {
  await sleep(4000);   // Android removes the 'Logged' confirmation 2.5 s after a reply; questions really come an hour later
  db.push_subs = [{ endpoint: 'x' }]; db.checkins = [{ id: 'q1', entry_id: 'lap', kind: 'checkin', sent_at: new Date(last().ts + 3600000).toISOString(), answer: null, answered_at: null, superseded_at: null }];
  setClock(last().ts + 3600000 + 100000); await until('notification', () => note().includes('Still on On the laptop?'), 30000).catch(e => { console.log(sh('date'), sh(`grep -vE '"(cfg|known|quick)"' /data/data/${P}/shared_prefs/core.xml`), '\n', sh('logcat -d -s TimeLog | tail -20'), JSON.stringify(db.checkins), sh('dumpsys alarm | grep -A3 timelog | head -12')); throw e; }); sh('cmd statusbar expand-notifications'); await tap(/^yes$/i); await until('answer', () => db.answers.some(a => a.id === 'q1' && a.answer === 'yes')); sh('cmd statusbar collapse');
});
await step('a finished timer asks what got done; the answer lands on the task', async () => {
  await openPage(); await page(`(async () => { await syncNow(); logEntry('Scope'); startTimer(1); })()`); await online('Scope'); await until('timer', () => last()?.timer); home(); sh(`am kill ${P}`); setClock(last().timer.s + 62000);
  await until('notification', () => /What have you done in the past minute/.test(note()), 60000); sh('cmd statusbar expand-notifications'); await tap(/^answer$/i); await sleep(1200); sh('input text "Agreed"'); await tap(/^send$/i).catch(() => sh('input keyevent ENTER'));
  await until('note', () => last()?.notes?.[0]?.t === 'Agreed' && !last().timer); sh('cmd statusbar collapse');
});
await step('no crashes before the restart', () => { const l = adb('logcat', '-d', '-s', 'AndroidRuntime:E'); ok(!l.includes('timelog'), l.slice(-1500)); });
await step('reminders survive a restart of the phone', async () => {
  setClock(Date.now()); await openPage(); await page(`logEntry('Before the restart')`); await sleep(1500);   // the emulator goes back to the real time when it restarts
  adb('reboot'); await sleep(5000); adb('wait-for-device'); await until('boot', () => sh('getprop sys.boot_completed') === '1', 180000); await root(); await until('alarm', () => sh('dumpsys alarm').split('\n').some(l => l.includes('Alarm{') && l.includes(P)) , 90000).catch(e => { throw new Error(e.message + ' ' + sh('date') + ' ' + sh('dumpsys alarm').split('\n').filter(l => l.includes('timelog')).slice(0, 5).join(' / ')); }); });
if (failedCount()) console.log(adb('logcat', '-d', '-s', 'TimeLog').slice(-3000));
await step('no crashes', () => { const l = adb('logcat', '-d', '-s', 'AndroidRuntime:E'); ok(!l.includes('timelog'), l.slice(-1500)); });
await step('the release version installs and opens', async () => { adb('logcat', '-c'); adb('install', '-r', releaseApk); sh(`am start -n ${C}/.MainActivity`); await sleep(6000); ok(sh(`pidof ${C}`), 'not running'); ok(!adb('logcat', '-d', '-s', 'AndroidRuntime:E').includes('timelog'), 'crashed'); shot('8-release'); });
finish();
