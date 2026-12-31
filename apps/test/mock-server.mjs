// Stands in for Supabase in tests, so nothing reaches the real log. State: GET /_state, POST /_set.
// Refresh tokens work once, as on Supabase, to catch two parts of an app refreshing against each other.
import { createServer } from 'node:http';
export function start(port = 9999) {
  const db = { entries: [], checkins: [], push_subs: [], answers: [], refresh: 'r0', n: 0, badRefresh: 0, ttl: 3600, down: false };
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', d => raw += d); req.on('end', () => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*, authorization, apikey, content-type, prefer', 'Access-Control-Allow-Methods': '*', 'Access-Control-Allow-Private-Network': 'true' };
      const send = (o, s = 200) => { res.writeHead(s, { ...cors, 'Content-Type': 'application/json' }); res.end(o === undefined ? '' : JSON.stringify(o)); };
      if (req.method === 'OPTIONS') return send();
      const u = new URL(req.url, 'http://x'), body = raw ? JSON.parse(raw) : null, q = u.searchParams;
      if (u.pathname === '/_state') return send(db);
      if (u.pathname === '/_set') { Object.assign(db, body); return send(db); }
      if (db.down) return req.socket.destroy();
      if (u.pathname === '/auth/v1/token') {
        if (q.get('grant_type') === 'refresh_token' && body.refresh_token !== db.refresh) { db.badRefresh++; return send({ msg: 'Invalid Refresh Token: Already Used' }, 400); }
        db.n++; db.refresh = 'r' + db.n;
        return send({ access_token: 'a' + db.n, refresh_token: db.refresh, expires_in: db.ttl });
      }
      if (u.pathname === '/functions/v1/checkin') {
        if (body.answer) { db.answers.push(body); const c = db.checkins.find(c => c.id === body.id); if (c) { c.answer = body.answer; c.answered_at = new Date().toISOString(); } return send({ ok: true }); }
        return send({ current: true });
      }
      if (!/^Bearer a\d+$/.test(req.headers.authorization || '')) return send({ message: 'JWT' }, 401);
      const table = u.pathname.replace('/rest/v1/', '');
      if (req.method === 'POST' && table === 'entries') {
        for (const r of [].concat(body)) {
          const old = db.entries.find(e => e.id === r.id);
          if (old && r.u < old.u) continue;
          const row = { ...old, ...r, synced_at: new Date().toISOString() };
          if (old) Object.assign(old, row); else db.entries.push(row);
        }
        return send(undefined, 201);
      }
      let rows = [...(db[table] || [])];
      for (const [k, v] of q) {
        const m = /^(eq|gt|lte|not\.is|is)\.(.*)$/.exec(v); if (!m || ['select', 'order', 'limit', 'offset'].includes(k)) continue;
        rows = rows.filter(r => m[1] === 'eq' ? String(r[k]) === m[2] : m[1] === 'gt' ? r[k] > m[2] : m[1] === 'lte' ? r[k] <= +m[2] : m[1] === 'is' ? r[k] == null : r[k] != null);
      }
      const [col, dir] = (q.get('order') || 'id.asc').split(',')[0].split('.');
      rows.sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (dir === 'desc' ? -1 : 1));
      const off = +(q.get('offset') || 0); send(rows.slice(off, off + +(q.get('limit') || 1000)));
    });
  });
  return new Promise(r => server.listen(port, '0.0.0.0', () => r({ db, server })));
}
if (process.argv[1]?.endsWith('mock-server.mjs')) start().then(() => console.log('mock on 9999'));
