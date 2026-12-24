#!/usr/bin/env node
'use strict';
// Stratus Panel - zero-dependency Node.js (>= 22.5) game server panel.
// One process, built-in SQLite (WAL), SSE console streaming, scrypt passwords, TOTP 2FA.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const zlib = require('node:zlib'), { Readable } = require('node:stream'), { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');

const CFG = (() => { try { return JSON.parse(fs.readFileSync(process.env.STRATUS_CONFIG || '/etc/stratus/config.json', 'utf8')); } catch { return {}; } })();
const DATA = CFG.data_dir || process.env.STRATUS_DATA || './data';
const HOST = CFG.host || '127.0.0.1', PORT = CFG.port || 8080, TRUST_PROXY = !!CFG.trust_proxy;
fs.mkdirSync(DATA, { recursive: true });

// ------------------------------------------------------------------ database
const db = new DatabaseSync(path.join(DATA, 'stratus.db'));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, pass TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', totp TEXT, totp_on INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS nodes(id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, token TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS servers(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id), node_id INTEGER NOT NULL REFERENCES nodes(id), memory INTEGER NOT NULL, cmd TEXT NOT NULL, image TEXT NOT NULL DEFAULT '', stop_cmd TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS subusers(server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(server_id,user_id));
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, user_id INTEGER, server_id TEXT, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS activity_server ON activity(server_id, id);
CREATE TABLE IF NOT EXISTS schedules(id INTEGER PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, every_min INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, next_run INTEGER NOT NULL);
`);
const stmts = new Map();
const Q = (sql) => { let s = stmts.get(sql); if (!s) { s = db.prepare(sql); stmts.set(sql, s); } return s; };
const one = (sql, ...a) => Q(sql).get(...a), all = (sql, ...a) => Q(sql).all(...a), exec = (sql, ...a) => Q(sql).run(...a);

// ------------------------------------------------------------------- helpers
class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
const bad = (msg) => new HttpError(400, msg);
const scrypt = promisify(crypto.scrypt);
async function hashPw(pw) { const salt = crypto.randomBytes(16); const h = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }); return `s1$${salt.toString('base64')}$${h.toString('base64')}`; }
async function checkPw(pw, stored) {
  const [v, s, h] = String(stored).split('$'); if (v !== 's1') return false;
  const got = await scrypt(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 }); const want = Buffer.from(h, 'base64');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const DUMMY = hashPw('dummy-password-for-timing');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, max = 200, name = 'field') => { if (typeof v !== 'string') throw bad(`${name} is required`); v = v.trim(); if (!v || v.length > max) throw bad(`${name} is required (max ${max} characters)`); return v; };
const optStr = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const USER_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const checkUser = (u) => { if (!USER_RE.test(u)) throw bad('username must be 3-32 characters: letters, digits, _ . -'); return u; };
const checkPass = (p) => { if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw bad('password must be at least 8 characters'); return p; };

// TOTP (RFC 6238, SHA-1, 6 digits, 30s)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32dec = (s) => { let bits = ''; for (const c of s.replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
function hotp(secret, counter) {
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter)); const h = crypto.createHmac('sha1', b32dec(secret)).update(b).digest();
  const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}
const totpOk = (secret, code) => { const t = Math.floor(Date.now() / 30000); code = String(code || '').replace(/\s/g, ''); return [-1, 0, 1].some((d) => hotp(secret, t + d) === code); };

const record = (userId, serverId, text) => exec('INSERT INTO activity(ts,user_id,server_id,text) VALUES(?,?,?,?)', Date.now(), userId, serverId, String(text).slice(0, 300));

// --------------------------------------------------------------------- Wings
async function wings(node, method, p, body, o = {}) {
  let r;
  try {
    r = await fetch(node.url.replace(/\/$/, '') + p, { method, headers: { Authorization: 'Bearer ' + node.token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(o.timeout || 10000) });
  } catch { throw new HttpError(502, `node "${node.name}" is unreachable`); }
  if (o.raw) return r;
  let json = null; try { json = await r.json(); } catch {}
  if (!r.ok) throw new HttpError(r.status === 401 ? 502 : r.status, json?.error || `node returned HTTP ${r.status}`);
  return json;
}
const nodeCache = new Map();     // node id -> {at, data}  (cheap status fan-out: one call per node, cached 2s)
async function nodeStatuses(node) {
  const c = nodeCache.get(node.id); if (c && Date.now() - c.at < 2000) return c.data;
  let data = null; try { data = Object.fromEntries((await wings(node, 'GET', '/servers', undefined, { timeout: 3000 })).servers.map((s) => [s.id, s])); } catch {}
  nodeCache.set(node.id, { at: Date.now(), data }); return data;
}

// ------------------------------------------------------------------ sessions
const sessionCache = new Map();
function getSession(token) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const key = sha(token); let s = sessionCache.get(key);
  if (!s) {
    const row = one('SELECT * FROM sessions WHERE token=?', key); if (!row) return null;
    s = { key, user_id: row.user_id, csrf: row.csrf, expires: row.expires, user: null, at: 0 }; sessionCache.set(key, s);
  }
  if (s.expires < Date.now()) { destroySession(key); return null; }
  if (!s.user || Date.now() - s.at > 30000) { s.user = one('SELECT id,username,role,totp_on,created FROM users WHERE id=?', s.user_id); s.at = Date.now(); }
  if (!s.user) { destroySession(key); return null; }
  return s;
}
const destroySession = (key) => { sessionCache.delete(key); exec('DELETE FROM sessions WHERE token=?', key); };
const dropUserSessions = (uid) => { for (const [k, s] of sessionCache) if (s.user_id === uid) sessionCache.delete(k); exec('DELETE FROM sessions WHERE user_id=?', uid); };
const refreshUser = (uid) => { for (const s of sessionCache.values()) if (s.user_id === uid) s.at = 0; };
function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex'), csrf = crypto.randomBytes(18).toString('hex'), expires = Date.now() + 7 * 864e5;
  exec('INSERT INTO sessions(token,user_id,csrf,expires) VALUES(?,?,?,?)', sha(token), userId, csrf, expires); return { token, csrf };
}
const attempts = new Map();     // ip -> {n, reset}
function throttle(ip) { const now = Date.now(); let a = attempts.get(ip); if (!a || a.reset < now) a = { n: 0, reset: now + 300000 }; a.n++; attempts.set(ip, a); if (a.n > 10) throw new HttpError(429, 'too many attempts, try again in a few minutes'); }
setInterval(() => { const now = Date.now(); for (const [k, a] of attempts) if (a.reset < now) attempts.delete(k); exec('DELETE FROM sessions WHERE expires<?', now); }, 600000).unref();

// ------------------------------------------------------------------- access
function serverFor(ctx, id, manage) {
  const s = one('SELECT s.*, n.name AS node_name, n.url AS node_url, n.token AS node_token, u.username AS owner FROM servers s JOIN nodes n ON n.id=s.node_id JOIN users u ON u.id=s.owner_id WHERE s.id=?', id);
  const u = ctx.user; if (!s) throw new HttpError(404, 'server not found');
  const isOwner = u.role === 'admin' || s.owner_id === u.id;
  if (!isOwner && !(!manage && one('SELECT 1 AS x FROM subusers WHERE server_id=? AND user_id=?', id, u.id))) throw new HttpError(404, 'server not found');
  s.node = { id: s.node_id, name: s.node_name, url: s.node_url, token: s.node_token }; s.can_manage = isOwner; return s;
}
const cfgOf = (s) => ({ cmd: s.cmd, image: s.image, memory: s.memory, stop_cmd: s.stop_cmd });
const needAdmin = (ctx) => { if (ctx.user.role !== 'admin') throw new HttpError(403, 'admin only'); };

// -------------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler, o = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...o });

route('GET', '/healthz', (c) => c.json({ ok: true }), { public: true });

// --- auth & account
route('POST', '/api/login', async (c) => {
  throttle(c.ip); const b = await c.body();
  const u = one('SELECT * FROM users WHERE username=?', optStr(b.username, 64));
  const ok = u ? await checkPw(String(b.password || ''), u.pass) : (await checkPw(String(b.password || ''), await DUMMY), false);
  if (!ok) throw new HttpError(401, 'wrong username or password');
  if (u.totp_on) { if (!b.code) return c.json({ need_code: true }, 401); if (!totpOk(u.totp, b.code)) throw new HttpError(401, 'wrong 2FA code'); }
  attempts.delete(c.ip);
  const { token, csrf } = newSession(u.id); record(u.id, null, 'logged in');
  c.setCookie(token); c.json({ user: { id: u.id, username: u.username, role: u.role, totp_on: u.totp_on }, csrf });
}, { public: true });
route('POST', '/api/logout', (c) => { destroySession(c.session.key); c.clearCookie(); c.json({ ok: true }); });
route('GET', '/api/me', (c) => c.json({ user: c.user, csrf: c.session.csrf }));
route('POST', '/api/account/password', async (c) => {
  const b = await c.body(); const u = one('SELECT * FROM users WHERE id=?', c.user.id);
  if (!(await checkPw(String(b.old || ''), u.pass))) throw new HttpError(403, 'current password is wrong');
  exec('UPDATE users SET pass=? WHERE id=?', await hashPw(checkPass(b.new)), u.id);
  for (const [k, s] of sessionCache) if (s.user_id === u.id && k !== c.session.key) sessionCache.delete(k);
  exec('DELETE FROM sessions WHERE user_id=? AND token<>?', u.id, c.session.key); record(u.id, null, 'changed password'); c.json({ ok: true });
});
route('POST', '/api/account/2fa/setup', (c) => {
  const secret = b32enc(crypto.randomBytes(20)); exec('UPDATE users SET totp=?, totp_on=0 WHERE id=?', secret, c.user.id); refreshUser(c.user.id);
  c.json({ secret, uri: `otpauth://totp/Stratus:${encodeURIComponent(c.user.username)}?secret=${secret}&issuer=Stratus` });
});
route('POST', '/api/account/2fa/enable', async (c) => {
  const u = one('SELECT totp FROM users WHERE id=?', c.user.id); if (!u.totp || !totpOk(u.totp, (await c.body()).code)) throw bad('that code is not valid');
  exec('UPDATE users SET totp_on=1 WHERE id=?', c.user.id); refreshUser(c.user.id); record(c.user.id, null, 'enabled 2FA'); c.json({ ok: true });
});
route('POST', '/api/account/2fa/disable', async (c) => {
  const u = one('SELECT * FROM users WHERE id=?', c.user.id); if (!(await checkPw(String((await c.body()).password || ''), u.pass))) throw new HttpError(403, 'password is wrong');
  exec('UPDATE users SET totp=NULL, totp_on=0 WHERE id=?', u.id); refreshUser(u.id); record(u.id, null, 'disabled 2FA'); c.json({ ok: true });
});

// --- users (admin)
route('GET', '/api/users', (c) => { needAdmin(c); c.json(all('SELECT id,username,role,totp_on,created FROM users ORDER BY id')); });
route('POST', '/api/users', async (c) => {
  needAdmin(c); const b = await c.body(); const name = checkUser(str(b.username, 32, 'username'));
  if (one('SELECT 1 AS x FROM users WHERE username=?', name)) throw new HttpError(409, 'username taken');
  const r = exec('INSERT INTO users(username,pass,role,created) VALUES(?,?,?,?)', name, await hashPw(checkPass(b.password)), b.role === 'admin' ? 'admin' : 'user', Date.now());
  record(c.user.id, null, `created user ${name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('PATCH', '/api/users/:id', async (c) => {
  needAdmin(c); const id = +c.params.id, b = await c.body(); const u = one('SELECT * FROM users WHERE id=?', id); if (!u) throw new HttpError(404, 'no such user');
  if (b.role && id === c.user.id && b.role !== 'admin') throw bad('you cannot demote yourself');
  if (b.role) exec('UPDATE users SET role=? WHERE id=?', b.role === 'admin' ? 'admin' : 'user', id);
  if (b.password) { exec('UPDATE users SET pass=? WHERE id=?', await hashPw(checkPass(b.password)), id); dropUserSessions(id); }
  if (b.disable_2fa) exec('UPDATE users SET totp=NULL,totp_on=0 WHERE id=?', id);
  refreshUser(id); record(c.user.id, null, `updated user ${u.username}`); c.json({ ok: true });
});
route('DELETE', '/api/users/:id', (c) => {
  needAdmin(c); const id = +c.params.id; if (id === c.user.id) throw bad('you cannot delete yourself');
  const u = one('SELECT username FROM users WHERE id=?', id); if (!u) throw new HttpError(404, 'no such user');
  if (one('SELECT 1 AS x FROM servers WHERE owner_id=?', id)) throw new HttpError(409, 'this user still owns servers');
  dropUserSessions(id); exec('DELETE FROM users WHERE id=?', id); record(c.user.id, null, `deleted user ${u.username}`); c.json({ ok: true });
});

// --- nodes (admin)
route('GET', '/api/nodes', async (c) => {
  needAdmin(c);
  c.json(await Promise.all(all('SELECT * FROM nodes ORDER BY id').map(async (n) => {
    let h = null; try { h = await wings(n, 'GET', '/health', undefined, { timeout: 3000 }); } catch {}
    return { id: n.id, name: n.name, url: n.url, online: !!h, health: h, servers: one('SELECT COUNT(*) AS c FROM servers WHERE node_id=?', n.id).c };
  })));
});
route('POST', '/api/nodes', async (c) => {
  needAdmin(c); const b = await c.body(); const url = str(b.url, 200, 'url');
  if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(url)) throw bad('url must look like http://host:port');
  const r = exec('INSERT INTO nodes(name,url,token) VALUES(?,?,?)', str(b.name, 60, 'name'), url.replace(/\/$/, ''), str(b.token, 200, 'token'));
  record(c.user.id, null, `added node ${b.name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('DELETE', '/api/nodes/:id', (c) => {
  needAdmin(c); const id = +c.params.id; if (one('SELECT 1 AS x FROM servers WHERE node_id=?', id)) throw new HttpError(409, 'this node still has servers');
  exec('DELETE FROM nodes WHERE id=?', id); record(c.user.id, null, `removed node ${id}`); c.json({ ok: true });
});

// --- servers
route('GET', '/api/servers', async (c) => {
  const rows = c.user.role === 'admin' ? all('SELECT s.id,s.name,s.memory,s.node_id,u.username AS owner FROM servers s JOIN users u ON u.id=s.owner_id ORDER BY s.name')
    : all('SELECT s.id,s.name,s.memory,s.node_id,u.username AS owner FROM servers s JOIN users u ON u.id=s.owner_id WHERE s.owner_id=? OR EXISTS(SELECT 1 FROM subusers x WHERE x.server_id=s.id AND x.user_id=?) ORDER BY s.name', c.user.id, c.user.id);
  const nodes = new Map(all('SELECT * FROM nodes').map((n) => [n.id, n])); const st = new Map();
  await Promise.all([...new Set(rows.map((r) => r.node_id))].map(async (nid) => st.set(nid, await nodeStatuses(nodes.get(nid)))));
  c.json(rows.map((r) => { const m = st.get(r.node_id); const s = m && m[r.id];
    return { id: r.id, name: r.name, owner: r.owner, memory: r.memory, node: nodes.get(r.node_id).name, status: !m ? 'unknown' : (s ? s.status : 'offline'), mem: s ? s.mem : 0, cpu: s ? s.cpu : 0 }; }));
});
route('POST', '/api/servers', async (c) => {
  needAdmin(c); const b = await c.body();
  const owner = one('SELECT id FROM users WHERE username=?', str(b.owner, 32, 'owner')); if (!owner) throw bad('owner does not exist');
  const node = one('SELECT * FROM nodes WHERE id=?', +b.node_id); if (!node) throw bad('pick a node');
  const s = { id: crypto.randomBytes(5).toString('hex'), name: str(b.name, 60, 'name'), memory: Math.min(Math.max(parseInt(b.memory) || 1024, 64), 1048576), cmd: str(b.cmd, 500, 'start command'), image: optStr(b.image, 200), stop_cmd: optStr(b.stop_cmd, 100) };
  await wings(node, 'POST', '/servers/' + s.id, cfgOf(s));
  exec('INSERT INTO servers(id,name,owner_id,node_id,memory,cmd,image,stop_cmd,created) VALUES(?,?,?,?,?,?,?,?,?)', s.id, s.name, owner.id, node.id, s.memory, s.cmd, s.image, s.stop_cmd, Date.now());
  record(c.user.id, s.id, `created server ${s.name}`); c.json({ id: s.id }, 201);
});
route('GET', '/api/servers/:id', async (c) => {
  const s = serverFor(c, c.params.id); let live = { status: 'unknown', mem: 0, cpu: 0 };
  try { live = await wings(s.node, 'GET', '/servers/' + s.id, undefined, { timeout: 4000 }); delete live.lines; } catch {}
  c.json({ id: s.id, name: s.name, owner: s.owner, node: s.node.name, memory: s.memory, cmd: s.can_manage ? s.cmd : undefined, image: s.image, stop_cmd: s.stop_cmd, can_manage: s.can_manage, ...live });
});
route('PATCH', '/api/servers/:id', async (c) => {
  needAdmin(c); const s = serverFor(c, c.params.id, true), b = await c.body();
  const n = { name: b.name ? str(b.name, 60) : s.name, memory: b.memory ? Math.min(Math.max(parseInt(b.memory) || s.memory, 64), 1048576) : s.memory,
    cmd: b.cmd ? str(b.cmd, 500) : s.cmd, image: b.image !== undefined ? optStr(b.image, 200) : s.image, stop_cmd: b.stop_cmd !== undefined ? optStr(b.stop_cmd, 100) : s.stop_cmd, owner_id: s.owner_id };
  if (b.owner) { const o = one('SELECT id FROM users WHERE username=?', String(b.owner)); if (!o) throw bad('owner does not exist'); n.owner_id = o.id; }
  await wings(s.node, 'POST', '/servers/' + s.id, cfgOf(n));
  exec('UPDATE servers SET name=?,memory=?,cmd=?,image=?,stop_cmd=?,owner_id=? WHERE id=?', n.name, n.memory, n.cmd, n.image, n.stop_cmd, n.owner_id, s.id);
  record(c.user.id, s.id, 'changed server settings'); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id', async (c) => {
  needAdmin(c); const s = serverFor(c, c.params.id, true);
  try { await wings(s.node, 'DELETE', '/servers/' + s.id + (c.q.get('purge') === '1' ? '?purge=1' : ''), undefined, { timeout: 40000 }); }
  catch (e) { if (c.q.get('force') !== '1' && e.code !== 404) throw e; }
  exec('DELETE FROM servers WHERE id=?', s.id); record(c.user.id, null, `deleted server ${s.name}`); c.json({ ok: true });
});
route('POST', '/api/servers/:id/power', async (c) => {
  const s = serverFor(c, c.params.id), a = (await c.body()).action;
  if (!['start', 'stop', 'restart', 'kill'].includes(a)) throw bad('bad action');
  if (a === 'start' || a === 'restart') await wings(s.node, 'POST', '/servers/' + s.id, cfgOf(s));   // always start with the current config
  await wings(s.node, 'POST', `/servers/${s.id}/power`, { action: a }, { timeout: 60000 }); nodeCache.delete(s.node.id);
  record(c.user.id, s.id, `power: ${a}`); c.json({ ok: true });
});
route('POST', '/api/servers/:id/command', async (c) => {
  const s = serverFor(c, c.params.id), cmd = str((await c.body()).command, 500, 'command');
  await wings(s.node, 'POST', `/servers/${s.id}/command`, { command: cmd }); record(c.user.id, s.id, `command: ${cmd}`); c.json({ ok: true });
});
// live console: SSE passthrough from Wings
route('GET', '/api/servers/:id/console', async (c) => {
  const s = serverFor(c, c.params.id), ac = new AbortController(); c.req.on('close', () => ac.abort());
  let r; try { r = await fetch(s.node.url + `/servers/${s.id}/console`, { headers: { Authorization: 'Bearer ' + s.node.token }, signal: ac.signal }); } catch { throw new HttpError(502, 'node is unreachable'); }
  if (!r.ok) throw new HttpError(502, 'node refused the console stream');
  c.res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  try { for await (const chunk of r.body) c.res.write(chunk); } catch {} c.res.end();
});
route('POST', '/api/servers/:id/files', async (c) => {
  const s = serverFor(c, c.params.id), b = await c.body(); const r = await wings(s.node, 'POST', `/servers/${s.id}/files`, b);
  if (['write', 'delete', 'mkdir', 'rename'].includes(b.op)) record(c.user.id, s.id, `files ${b.op}: ${String(b.path || b.from).slice(0, 120)}`); c.json(r);
});
route('PUT', '/api/servers/:id/upload', async (c) => {
  const s = serverFor(c, c.params.id); const qs = new URLSearchParams({ path: c.q.get('path') || '', name: c.q.get('name') || '' });
  let r; try { r = await fetch(s.node.url + `/servers/${s.id}/upload?` + qs, { method: 'PUT', headers: { Authorization: 'Bearer ' + s.node.token }, body: Readable.toWeb(c.req), duplex: 'half', signal: AbortSignal.timeout(3600000) }); }
  catch { throw new HttpError(502, 'upload failed (node unreachable)'); }
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new HttpError(r.status, j.error || 'upload failed');
  record(c.user.id, s.id, `uploaded ${c.q.get('name')}`); c.json(j);
});
async function pipeDownload(c, s, p) {
  const r = await wings(s.node, 'GET', p, undefined, { raw: true, timeout: 3600000 }); if (!r.ok) throw new HttpError(r.status, 'download failed');
  const h = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': r.headers.get('content-disposition') || 'attachment' }; if (r.headers.get('content-length')) h['Content-Length'] = r.headers.get('content-length');
  c.res.writeHead(200, h); try { for await (const ch of r.body) c.res.write(ch); } catch {} c.res.end();
}
route('GET', '/api/servers/:id/download', (c) => pipeDownload(c, serverFor(c, c.params.id), `/servers/${c.params.id}/download?path=` + encodeURIComponent(c.q.get('path') || '')));

// --- backups
route('GET', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id); c.json(await wings(s.node, 'GET', `/servers/${s.id}/backups`)); });
route('POST', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id); const r = await wings(s.node, 'POST', `/servers/${s.id}/backups`, { label: optStr((await c.body()).label, 30) }, { timeout: 3600000 }); record(c.user.id, s.id, 'created backup ' + r.file); c.json(r); });
route('POST', '/api/servers/:id/backups/restore', async (c) => { const s = serverFor(c, c.params.id, true), f = str((await c.body()).file, 100); await wings(s.node, 'POST', `/servers/${s.id}/backups/restore`, { file: f }, { timeout: 3600000 }); record(c.user.id, s.id, 'restored backup ' + f); c.json({ ok: true }); });
route('DELETE', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id, true), f = c.q.get('file') || ''; await wings(s.node, 'DELETE', `/servers/${s.id}/backups?file=` + encodeURIComponent(f)); record(c.user.id, s.id, 'deleted backup ' + f); c.json({ ok: true }); });
route('GET', '/api/servers/:id/backups/download', (c) => pipeDownload(c, serverFor(c, c.params.id), `/servers/${c.params.id}/backups/download?file=` + encodeURIComponent(c.q.get('file') || '')));

// --- subusers
route('GET', '/api/servers/:id/subusers', (c) => { serverFor(c, c.params.id, true); c.json(all('SELECT u.id,u.username FROM subusers x JOIN users u ON u.id=x.user_id WHERE x.server_id=? ORDER BY u.username', c.params.id)); });
route('POST', '/api/servers/:id/subusers', async (c) => {
  const s = serverFor(c, c.params.id, true); const u = one('SELECT id,username FROM users WHERE username=?', str((await c.body()).username, 32, 'username')); if (!u) throw bad('no such user');
  if (u.id === s.owner_id) throw bad('that user already owns this server'); exec('INSERT OR IGNORE INTO subusers(server_id,user_id) VALUES(?,?)', s.id, u.id); record(c.user.id, s.id, `shared with ${u.username}`); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id/subusers/:uid', (c) => { const s = serverFor(c, c.params.id, true); exec('DELETE FROM subusers WHERE server_id=? AND user_id=?', s.id, +c.params.uid); record(c.user.id, s.id, 'removed a shared user'); c.json({ ok: true }); });

// --- schedules
const SCHED_TYPES = { power: ['start', 'stop', 'restart', 'kill'], command: null, backup: null };
route('GET', '/api/servers/:id/schedules', (c) => { serverFor(c, c.params.id, true); c.json(all('SELECT * FROM schedules WHERE server_id=? ORDER BY id', c.params.id)); });
route('POST', '/api/servers/:id/schedules', async (c) => {
  const s = serverFor(c, c.params.id, true), b = await c.body(); const every = parseInt(b.every_min);
  if (!(every >= 1 && every <= 525600)) throw bad('interval must be 1-525600 minutes'); if (!(b.type in SCHED_TYPES)) throw bad('bad type');
  const payload = optStr(b.payload, 300); if (SCHED_TYPES[b.type] && !SCHED_TYPES[b.type].includes(payload)) throw bad('bad power action'); if (b.type === 'command' && !payload) throw bad('command is required');
  exec('INSERT INTO schedules(server_id,name,every_min,type,payload,next_run) VALUES(?,?,?,?,?,?)', s.id, str(b.name, 60, 'name'), every, b.type, payload, Date.now() + every * 60000);
  record(c.user.id, s.id, `added schedule ${b.name}`); c.json({ ok: true }, 201);
});
route('PATCH', '/api/servers/:id/schedules/:sid', async (c) => { serverFor(c, c.params.id, true); exec('UPDATE schedules SET enabled=? WHERE id=? AND server_id=?', (await c.body()).enabled ? 1 : 0, +c.params.sid, c.params.id); c.json({ ok: true }); });
route('DELETE', '/api/servers/:id/schedules/:sid', (c) => { serverFor(c, c.params.id, true); exec('DELETE FROM schedules WHERE id=? AND server_id=?', +c.params.sid, c.params.id); c.json({ ok: true }); });
async function runSchedules() {
  const due = all('SELECT * FROM schedules WHERE enabled=1 AND next_run<=?', Date.now());
  for (const sc of due) {
    exec('UPDATE schedules SET next_run=? WHERE id=?', Date.now() + sc.every_min * 60000, sc.id);
    const s = one('SELECT s.*, n.name AS nn, n.url AS nu, n.token AS nt FROM servers s JOIN nodes n ON n.id=s.node_id WHERE s.id=?', sc.server_id); if (!s) continue;
    const node = { id: s.node_id, name: s.nn, url: s.nu, token: s.nt };
    try {
      if (sc.type === 'power') { if (sc.payload === 'start' || sc.payload === 'restart') await wings(node, 'POST', '/servers/' + s.id, cfgOf(s)); await wings(node, 'POST', `/servers/${s.id}/power`, { action: sc.payload }, { timeout: 60000 }); }
      else if (sc.type === 'command') await wings(node, 'POST', `/servers/${s.id}/command`, { command: sc.payload });
      else if (sc.type === 'backup') await wings(node, 'POST', `/servers/${s.id}/backups`, { label: 'sched' }, { timeout: 3600000 });
      record(null, s.id, `schedule "${sc.name}" ran`);
    } catch (e) { record(null, s.id, `schedule "${sc.name}" failed: ${e.message}`); }
  }
}
setInterval(() => runSchedules().catch(() => {}), 15000).unref();

// --- activity
route('GET', '/api/activity', (c) => {
  const before = +c.q.get('before') || 9e15, lim = Math.min(+c.q.get('limit') || 50, 200), sid = c.q.get('server');
  const sel = 'SELECT a.id,a.ts,a.text,a.server_id,u.username,s.name AS server FROM activity a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN servers s ON s.id=a.server_id';
  if (sid) { serverFor(c, sid); return c.json(all(sel + ' WHERE a.server_id=? AND a.id<? ORDER BY a.id DESC LIMIT ?', sid, before, lim)); }
  if (c.user.role === 'admin') return c.json(all(sel + ' WHERE a.id<? ORDER BY a.id DESC LIMIT ?', before, lim));
  c.json(all(sel + ' WHERE a.id<? AND (a.user_id=? OR a.server_id IN (SELECT id FROM servers WHERE owner_id=? UNION SELECT server_id FROM subusers WHERE user_id=?)) ORDER BY a.id DESC LIMIT ?', before, c.user.id, c.user.id, c.user.id, lim));
});

// -------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const statics = new Map();
const PUB = path.join(__dirname, 'public');
for (const f of fs.existsSync(PUB) ? fs.readdirSync(PUB) : []) {
  const buf = fs.readFileSync(path.join(PUB, f)); statics.set('/' + f, { buf, gz: zlib.gzipSync(buf, { level: 9 }), type: MIME[path.extname(f)] || 'application/octet-stream', etag: '"' + sha(buf).slice(0, 16) + '"' });
}
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
function serveStatic(req, res, p) {
  const f = statics.get(p === '/' ? '/index.html' : p); if (!f) return false;
  const h = { ...SEC, 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': p === '/' || p === '/index.html' ? 'no-cache' : 'public, max-age=300, must-revalidate', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, h); res.end(); return true; }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || ''); if (gz) h['Content-Encoding'] = 'gzip';
  const body = gz ? f.gz : f.buf; h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); return true;
}

// ------------------------------------------------------------------- server
const cookieOf = (req, n) => { const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + n + '=([^;]+)')); return m && m[1]; };
async function handle(req, res) {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/') && serveStatic(req, res, p)) return;
  const ip = TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  const secure = !!req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');
  const cookies = [];
  const ctx = { req, res, q: url.searchParams, ip, params: {}, user: null, session: null,
    json(obj, code = 200) { const d = JSON.stringify(obj); res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d), 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) }); res.end(d); },
    setCookie(t) { cookies.push(`stratus_session=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${secure ? '; Secure' : ''}`); },
    clearCookie() { cookies.push('stratus_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'); },
    body() { return new Promise((ok, no) => { let n = 0; const ch = []; req.on('data', (d) => { n += d.length; if (n > 1048576) { no(new HttpError(413, 'body too large')); req.destroy(); } else ch.push(d); });
      req.on('end', () => { try { ok(ch.length ? JSON.parse(Buffer.concat(ch)) : {}); } catch { no(bad('invalid JSON')); } }); req.on('error', no); }); } };
  let r = null;
  for (const x of routes) { if (x.method !== req.method) continue; const m = x.re.exec(p); if (m) { r = x; ctx.params = { ...m.groups }; break; } }
  if (!r) throw new HttpError(404, 'not found');
  if (!r.public) {
    const s = getSession(cookieOf(req, 'stratus_session')); if (!s) throw new HttpError(401, 'not signed in');
    ctx.session = s; ctx.user = s.user;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {                               // CSRF: same-origin + token
    const origin = req.headers.origin; const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host;
    if (origin) { let oh = ''; try { oh = new URL(origin).host; } catch {} if (oh !== host) throw new HttpError(403, 'cross-origin request blocked'); }
    if (ctx.session && req.headers['x-csrf-token'] !== ctx.session.csrf) throw new HttpError(403, 'missing or wrong CSRF token');
  }
  await r.handler(ctx);
}
const server = http.createServer((req, res) => handle(req, res).catch((e) => {
  if (!(e instanceof HttpError)) console.error(e);
  if (res.headersSent) return res.end();
  const code = e instanceof HttpError ? e.code : 500, d = JSON.stringify({ error: e instanceof HttpError ? e.message : 'internal error', ...(e.extra || {}) });
  res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) }); res.end(d);
}));
server.keepAliveTimeout = 65000; server.requestTimeout = 0; server.headersTimeout = 30000;

// ----------------------------------------------------------------------- CLI
async function cli() {
  const a = process.argv.slice(2); const readStdin = () => new Promise((r) => { let d = ''; process.stdin.on('data', (c) => d += c); process.stdin.on('end', () => r(d.replace(/\r?\n$/, ''))); });
  if (a[0] === '--create-admin' || a[0] === '--reset-password') {
    const name = checkUser(a[1] || ''), pw = checkPass(await readStdin()), hash = await hashPw(pw);
    const ex = one('SELECT id FROM users WHERE username=?', name);
    if (!ex && a[0] === '--reset-password') throw new Error('no such user: ' + name);
    if (ex) { exec('UPDATE users SET pass=?, role=CASE WHEN ?=1 THEN \'admin\' ELSE role END WHERE id=?', hash, a[0] === '--create-admin' ? 1 : 0, ex.id); dropUserSessions(ex.id); console.log('updated user ' + name); }
    else { exec('INSERT INTO users(username,pass,role,created) VALUES(?,?,?,?)', name, hash, 'admin', Date.now()); console.log('created admin ' + name); }
    return true;
  }
  if (a[0] === '--add-node') { if (!a[3]) throw new Error('usage: --add-node NAME URL TOKEN'); exec('INSERT INTO nodes(name,url,token) VALUES(?,?,?)', a[1], a[2].replace(/\/$/, ''), a[3]); console.log('added node ' + a[1]); return true; }
  return false;
}
cli().then((did) => {
  if (did) return process.exit(0);
  if (!one('SELECT 1 AS x FROM users LIMIT 1')) console.log('No users yet. Create an admin:  echo "PASSWORD" | node server.js --create-admin NAME');
  server.listen(PORT, HOST, () => console.log(`Stratus Panel listening on http://${HOST}:${PORT}`));
}).catch((e) => { console.error(e.message); process.exit(1); });
const bye = () => { server.close(); db.close(); process.exit(0); }; process.on('SIGTERM', bye); process.on('SIGINT', bye);
