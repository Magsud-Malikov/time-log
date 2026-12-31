import { execFileSync } from 'node:child_process';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function until(what, fn, ms = 15000) {
  const t = Date.now(); let last;
  while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; last = v; } catch (e) { last = e.message; } await sleep(200); }
  throw new Error('Timed out: ' + what + ' (last: ' + JSON.stringify(last) + ')');
}
let failed = 0;
export const failedCount = () => failed;
export async function step(name, fn) {
  try { const r = await fn(); console.log('PASS ' + name + (r === undefined ? '' : ' [' + r + ']')); }
  catch (e) { failed++; console.log('FAIL ' + name + ': ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' | ')); }
}
export const finish = () => { console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0); };
export const ok = (v, m) => { if (!v) throw new Error(m); };
export const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 5e7, ...opts });
// Evaluate code in a web view over its debugging port.
export async function attach(port, match) {
  const t = await until('page ' + match, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => (match instanceof RegExp ? match.test(p.url) : p.url.includes(match)) && p.webSocketDebuggerUrl), 40000);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
  let n = 0; const wait = new Map(); ws.onmessage = m => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  return code => new Promise((res, rej) => {
    const id = ++n; wait.set(id, d => d.result?.exceptionDetails ? rej(new Error(d.result.exceptionDetails.exception?.description || 'eval')) : res(d.result?.result?.value));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true, userGesture: true } }));
    setTimeout(() => rej(new Error('no answer from page')), 20000).unref();
  });
}
export const signIn = `(async () => { syncCfg = { url: 'http://127.0.0.1:9999', key: 'k' }; await authCall('password', {}); setSyncStatus(); await syncNow(); return 1; })()`;
