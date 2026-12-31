// Installs the real installer on Windows and uses the app like a person would, against the mock server.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './mock-server.mjs';
import { attach, finish, ok, run, signIn, sleep, step, until } from './util.mjs';
const here = dirname(fileURLToPath(import.meta.url)), shots = join(here, 'out'); mkdirSync(shots, { recursive: true });
const ps = (d, a = '') => run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'win.ps1'), d, a]).trim();
const shot = n => ps('shot', join(shots, `windows-${n}.png`));
const { db } = await start();
const setup = process.argv[2], dir = join(process.env.LOCALAPPDATA, 'Time Log App');
let exe, page, box;
const launch = () => spawn(exe, [], { detached: true, stdio: 'ignore', env: { ...process.env, TIMELOG_TEST_PORT: '9222' } }).unref();
const last = () => db.entries.slice().sort((a, b) => b.ts - a.ts)[0];

await step('installs without admin rights', () => { run(setup, ['/S'], { timeout: 120000 }); exe = join(dir, readdirSync(dir).find(f => /\.exe$/.test(f) && !/uninstall/i.test(f))); ok(existsSync(exe), 'no exe'); return (statSync(setup).size / 1e6).toFixed(1) + ' MB installer'; });
await step('starts and signs in', async () => { launch(); page = await attach(9222, /localhost\/(index\.html)?$/); box = await attach(9222, 'quick.html'); await until('ready', () => page('typeof tick === "function"')); await page(signIn); });
if (!page || !box) { shot('0-failed'); console.log(run('tasklist', [])); finish(); }
await step('main window screenshot', async () => { await page(`logEntry('Planning the week'); syncNow()`); await sleep(1500); shot('1-main'); });
await step('shortcut opens the box over another program', async () => {
  spawn('notepad.exe', { detached: true, stdio: 'ignore' }).unref(); await sleep(2500); await until('notepad', () => { const f = ps('front'); if (!/Notepad/.test(f)) { ps('activate', 'Notepad'); throw new Error('front: ' + f); } return true; });
  const r = ps('hotkey'); await sleep(700); ok(ps('visible') === 'True', 'closed by itself; ' + r); shot('2-box'); ok(/^ms=/.test(r), r); return r;
});
await step('typing and Enter logs, the box goes away, the other program is back in front', async () => {
  ps('keys', 'Writing the outreach list{ENTER}');
  await until('entry online', () => last()?.text === 'Writing the outreach list'); await until('hidden', () => ps('visible') === 'False'); await sleep(300);
  ok(/Notepad/.test(ps('front')), 'front: ' + ps('front'));
});
await step('Esc closes the box and logs nothing', async () => { const n = db.entries.length; ok(/^ms=/.test(ps('hotkey')), 'not shown'); ps('keys', '{ESC}'); await until('hidden', () => ps('visible') === 'False'); ok(db.entries.length === n, 'logged'); });
await step('quick button in the box logs', async () => { ps('hotkey'); await box(`[...document.querySelectorAll('#quick button')].find(b => b.textContent === 'Break').click()`); await until('entry', () => last()?.text === 'Break'); });
await step('a question appears without taking the keyboard; Yes answers it', async () => {
  await page(`localStorage.setItem(CI_KEY, 'on')`);
  db.push_subs = [{ endpoint: 'x' }]; db.checkins = [{ id: 'q1', entry_id: last().id, kind: 'checkin', sent_at: new Date().toISOString(), answer: null, answered_at: null, superseded_at: null }];
  await page('tick()'); await until('box', () => ps('visible') === 'True'); await sleep(600); shot('3-question');
  ok(/Notepad/.test(ps('front')), 'took focus: ' + ps('front'));
  await box(`document.getElementById('yes').click()`); await until('answer', () => db.answers.some(a => a.id === 'q1' && a.answer === 'yes')); await until('hidden', () => ps('visible') === 'False');
});
await step('typing something else into a question logs it and answers it', async () => {
  db.checkins.push({ id: 'q2', entry_id: last().id, kind: 'checkin', sent_at: new Date(Date.now() + 1000).toISOString(), answer: null, answered_at: null, superseded_at: null });
  await page('ask.at = 0; tick()'); await until('box', () => ps('visible') === 'True');
  ps('hotkey'); ps('keys', 'Client call{ENTER}'); await until('entry', () => last()?.text === 'Client call'); await until('answer', () => db.answers.some(a => a.id === 'q2' && a.answer === 'new'));
});
await step('a finished timer asks what got done and saves it', async () => {
  db.checkins = [];   // the back-dated timer below must end after the last question
  await page(`ask.at = 0; startTimer(1); changeTimer(e => { e.timer.s -= 61000; }); tick()`); await until('box', () => ps('visible') === 'True').catch(async e => { throw new Error(e.message + ' front=' + ps('front') + ' ' + await page(`(async () => JSON.stringify({ ask, question, ticking, now: Date.now(), focused: await me.isFocused(), vis: await me.isVisible(), main: nowState().main }))()`)); }); await sleep(400); shot('4-timer');
  ps('hotkey'); ps('keys', 'Agreed the scope{ENTER}'); await until('note', () => last()?.notes?.[0]?.t === 'Agreed the scope'); await page(`$('tEnd').onclick()`);
});
await step('logs without a connection and sends it afterwards', async () => {
  db.down = true; setTimeout(() => { db.down = false; }, 25000); ps('hotkey'); ps('keys', 'Offline log{ENTER}'); await until('stored', () => page(`entries.at(-1).text === 'Offline log'`)); await until('hidden', () => ps('visible') === 'False');
  await sleep(500); db.down = false; await page('syncNow()'); await until('entry', () => last()?.text === 'Offline log');
});
await step('reads back what the phone logged', async () => { db.entries.push({ id: 'ph', ts: Date.now(), text: 'From the phone', u: Date.now(), del: false, synced_at: new Date().toISOString() }); await page('syncNow()'); await until('shown', () => page(`$('todayList').textContent.includes('From the phone')`)); });
await step('CSV export lands in Downloads', async () => { await page(`$('csv').click()`); const d = join(process.env.USERPROFILE, 'Downloads'); return until('file', () => existsSync(d) && readdirSync(d).find(f => /^timelog.*\.csv$/.test(f))); });
await step('settings: shortcut can be changed, starts with Windows', async () => {
  await page(`$('menuBtn').click(); $('hotkey').scrollIntoView({ block: 'center' })`); await sleep(500); shot('5-settings');
  ok(await page(`window.__TAURI__.core.invoke('set_shortcut', { shortcut: 'Ctrl+Alt+K' })`), 'refused'); ok(!/^ms=/.test(ps('hotkey')), 'old one still works');
  ok(await page(`window.__TAURI__.core.invoke('set_shortcut', { shortcut: 'Ctrl+Alt+L' })`), 'refused'); ok(/^ms=/.test(ps('hotkey')), 'does not come back'); ps('keys', '{ESC}');
  ok(await page(`$('autostart').checked`), 'autostart off');   // the test machine runs as administrator, so the entry can be in either place
  return ['HKCU', 'HKLM'].flatMap(k => run('reg', ['query', k + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']).split('\n').filter(l => /time.?log/i.test(l)).map(l => k + ' ' + l.trim().replace(/\s+/g, ' '))).join();
});
await step('closing the window keeps it by the clock; opening it again brings it back with the log', async () => {
  ps('close', 'Time Log'); await until('window hidden', async () => !await page(`window.__TAURI__.window.getCurrentWindow().isVisible()`));
  ok(/^ms=/.test(ps('hotkey')), 'box gone'); ps('keys', '{ESC}'); launch(); await until('front', () => ps('front') === 'Time Log');
});
await step('keeps the log after a restart', async () => {
  run('taskkill', ['/F', '/IM', exe.split('\\').pop()]); await sleep(2500); launch(); await sleep(2000); page = await attach(9222, /localhost\/(index\.html)?$/);
  await until('entries', () => page(`entries.some(e => e.text === 'Offline log') && !!syncCfg`));
});
await step('memory', async () => { await sleep(3000); return run('powershell', ['-NoProfile', '-Command', `$ids=@((Get-Process '${exe.split('\\').pop().replace('.exe', '')}').Id); $all=Get-CimInstance Win32_Process; do { $n=$ids.Count; $ids=@($ids + ($all | ? { $ids -contains $_.ParentProcessId }).ProcessId | select -Unique) } while ($ids.Count -gt $n); [math]::Round((Get-Process -Id $ids -ea 0 | measure PrivateMemorySize64 -Sum).Sum/1MB)`]).trim() + ' MB in total'; });
ok(db.badRefresh === 0, 'refresh token reused');
finish();
