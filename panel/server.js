#!/usr/bin/env node
'use strict';
// Stratus Panel - zero-dependency Node.js (>= 22.5) game server panel.
// One process, built-in SQLite (WAL), SSE console streaming, scrypt passwords, TOTP 2FA,
// eggs/nests, port allocations, per-server databases, API keys, fine-grained permissions, SMTP email.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const net = require('node:net'), tls = require('node:tls'), os = require('node:os'), zlib = require('node:zlib');
const { Readable } = require('node:stream'), { promisify } = require('node:util'), { once } = require('node:events');
const { execFile, execFileSync, spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const CFG = (() => { try { return JSON.parse(fs.readFileSync(process.env.STRATUS_CONFIG || '/etc/stratus/config.json', 'utf8')); } catch { return {}; } })();
const DATA = CFG.data_dir || process.env.STRATUS_DATA || './data';
const HOST = CFG.host || '127.0.0.1', PORT = CFG.port || 8080, TRUST_PROXY = !!CFG.trust_proxy;
fs.mkdirSync(DATA, { recursive: true });

// ------------------------------------------------------------ encryption at rest
const KEYFILE = path.join(DATA, 'secret.key');
if (!fs.existsSync(KEYFILE)) fs.writeFileSync(KEYFILE, crypto.randomBytes(32), { mode: 0o600 });
const KEY = fs.readFileSync(KEYFILE);
const enc = (v) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]); return 'enc1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
const dec = (v) => { if (typeof v !== 'string' || !v.startsWith('enc1:')) return v; const b = Buffer.from(v.slice(5), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };

// ------------------------------------------------------------------ database
if (process.argv[2] === '--import-backup') {          // restore: runs before the database is opened
  const file = process.argv[3], force = process.argv.includes('--force');
  if (!file || !fs.existsSync(file)) { console.error('usage: node server.js --import-backup FILE [--force]'); process.exit(2); }
  if (fs.existsSync(path.join(DATA, 'stratus.db')) && !force) { console.error('a database already exists in ' + DATA + '; add --force to replace it (the old one is kept as stratus.db.before-restore)'); process.exit(1); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stratus-restore-'));
  try { execFileSync('tar', ['-xzf', file, '-C', tmp]); } catch (e) { console.error('could not read the backup: ' + e.message); process.exit(1); }
  for (const f of ['stratus.db', 'secret.key']) if (!fs.existsSync(path.join(tmp, f))) { console.error(`the backup has no ${f}; it is not a Stratus backup`); process.exit(1); }
  if (fs.existsSync(path.join(DATA, 'stratus.db'))) fs.renameSync(path.join(DATA, 'stratus.db'), path.join(DATA, 'stratus.db.before-restore'));
  fs.copyFileSync(path.join(tmp, 'stratus.db'), path.join(DATA, 'stratus.db'));
  fs.copyFileSync(path.join(tmp, 'secret.key'), path.join(DATA, 'secret.key')); fs.chmodSync(path.join(DATA, 'secret.key'), 0o600);
  if (fs.existsSync(path.join(tmp, 'config.json'))) fs.copyFileSync(path.join(tmp, 'config.json'), path.join(DATA, 'backup-config.json'));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('restored. Start the panel as usual. ' + (fs.existsSync(path.join(DATA, 'backup-config.json')) ? 'The old config is saved as backup-config.json in the data folder; copy its settings (host, port, trust_proxy) into your config file.' : ''));
  process.exit(0);
}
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
CREATE TABLE IF NOT EXISTS nests(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS eggs(id INTEGER PRIMARY KEY, nest_id INTEGER NOT NULL REFERENCES nests(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', cmd TEXT NOT NULL, image TEXT NOT NULL DEFAULT '', stop_cmd TEXT NOT NULL DEFAULT '', memory INTEGER NOT NULL DEFAULT 1024, variables TEXT NOT NULL DEFAULT '[]', downloads TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS allocations(id INTEGER PRIMARY KEY, node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, ip TEXT NOT NULL, port INTEGER NOT NULL, server_id TEXT REFERENCES servers(id) ON DELETE SET NULL, UNIQUE(node_id, ip, port));
CREATE TABLE IF NOT EXISTS dbhosts(id INTEGER PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 3306, public_host TEXT NOT NULL DEFAULT '', admin_user TEXT NOT NULL, admin_pass TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS server_dbs(id INTEGER PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, host_id INTEGER NOT NULL REFERENCES dbhosts(id), db_name TEXT UNIQUE NOT NULL, db_user TEXT UNIQUE NOT NULL, db_pass TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, hash TEXT UNIQUE NOT NULL, prefix TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'full', allowed_ips TEXT NOT NULL DEFAULT '', last_used INTEGER, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reset_tokens(hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
`);
const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const addCol = (t, c, def) => { if (!colsOf(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };   // upgrades from older versions
addCol('users', 'email', "TEXT NOT NULL DEFAULT ''");
addCol('servers', 'egg_id', 'INTEGER'); addCol('nodes', 'maintenance', 'INTEGER NOT NULL DEFAULT 0');
addCol('servers', 'expires_at', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'reminded', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'env', "TEXT NOT NULL DEFAULT '{}'"); addCol('servers', 'alloc_id', 'INTEGER'); addCol('servers', 'db_limit', 'INTEGER NOT NULL DEFAULT 2');
addCol('subusers', 'permissions', "TEXT NOT NULL DEFAULT ''");
addCol('servers', 'auto_restart', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'expected', "TEXT NOT NULL DEFAULT 'offline'"); addCol('servers', 'restarts', 'INTEGER NOT NULL DEFAULT 0');
addCol('servers', 'cpu_limit', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'disk_limit', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'pids_limit', 'INTEGER NOT NULL DEFAULT 0');
addCol('servers', 'tags', "TEXT NOT NULL DEFAULT '[]'"); addCol('servers', 'join_info', "TEXT NOT NULL DEFAULT ''"); addCol('servers', 'query_type', "TEXT NOT NULL DEFAULT ''");
addCol('servers', 'players', "TEXT NOT NULL DEFAULT ''"); addCol('servers', 'idle_minutes', 'INTEGER NOT NULL DEFAULT 0');
addCol('servers', 'public_status', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'show_join', 'INTEGER NOT NULL DEFAULT 0'); addCol('schedules', 'keep', 'INTEGER NOT NULL DEFAULT 0');
const SCHED_MS = CFG.schedule_unit_ms || 60000;   // one schedule 'minute' (shorter only in tests)
db.exec('CREATE TABLE IF NOT EXISTS samples(server_id TEXT NOT NULL, ts INTEGER NOT NULL, cpu INTEGER NOT NULL, mem INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS samples_s ON samples(server_id, ts);');
db.exec(`
CREATE TABLE IF NOT EXISTS recovery_codes(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS login_log(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ts INTEGER NOT NULL, ip TEXT NOT NULL, agent TEXT NOT NULL, ok INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ts INTEGER NOT NULL, text TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS webhooks(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_groups(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, perms TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS user_group_members(group_id INTEGER NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(group_id,user_id));
`);
db.exec(`
CREATE TABLE IF NOT EXISTS discord_links(discord_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, linked INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS link_codes(code TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_links(provider TEXT NOT NULL, subject TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, PRIMARY KEY(provider, subject));
CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, pubkey TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS installed_mods(id INTEGER PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, path TEXT NOT NULL, project_id TEXT NOT NULL, version_id TEXT NOT NULL, version_name TEXT NOT NULL, sha512 TEXT NOT NULL, loader TEXT NOT NULL, game TEXT NOT NULL, UNIQUE(server_id, path));
`);
addCol('user_groups', 'max_servers', 'INTEGER NOT NULL DEFAULT 0');
addCol('servers', 'kind', "TEXT NOT NULL DEFAULT 'server'"); addCol('servers', 'vps_os', "TEXT NOT NULL DEFAULT ''");
addCol('servers', 'expires_at', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'remind_stage', 'INTEGER NOT NULL DEFAULT 0'); addCol('servers', 'expired', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS templates(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT NOT NULL DEFAULT '', node_id INTEGER NOT NULL, server_id TEXT NOT NULL, file TEXT NOT NULL, config TEXT NOT NULL, created INTEGER NOT NULL);`); addCol('user_groups', 'max_memory', 'INTEGER NOT NULL DEFAULT 0'); addCol('user_groups', 'max_disk', 'INTEGER NOT NULL DEFAULT 0'); addCol('samples', 'disk_mb', 'INTEGER NOT NULL DEFAULT 0');
for (const n of db.prepare("SELECT id, token FROM nodes WHERE token NOT LIKE 'enc1:%'").all()) db.prepare('UPDATE nodes SET token=? WHERE id=?').run(enc(n.token), n.id);
const stmts = new Map();
const Q = (sql) => { let s = stmts.get(sql); if (!s) { s = db.prepare(sql); stmts.set(sql, s); } return s; };
const one = (sql, ...a) => Q(sql).get(...a), all = (sql, ...a) => Q(sql).all(...a), exec = (sql, ...a) => Q(sql).run(...a);
const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
const getSetting = (k, d = '') => { const r = one('SELECT value FROM settings WHERE key=?', k); return r ? r.value : d; };
const setSetting = (k, v) => exec('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));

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
const rnd = (n = 16) => crypto.randomBytes(n).toString('hex');
const str = (v, max = 200, name = 'field') => { if (typeof v !== 'string') throw bad(`${name} is required`); v = v.trim(); if (!v || v.length > max) throw bad(`${name} is required (max ${max} characters)`); return v; };
const optStr = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const USER_RE = /^[A-Za-z0-9_.-]{3,32}$/, EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$/;
const checkUser = (u) => { if (!USER_RE.test(u)) throw bad('username must be 3-32 characters: letters, digits, _ . -'); return u; };
const checkPass = (p) => { if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw bad('password must be at least 8 characters'); return p; };
const checkEmail = (e, allowEmpty = true) => { e = optStr(e, 254); if (!e && allowEmpty) return ''; if (!EMAIL_RE.test(e)) throw bad('that does not look like an email address'); return e; };
const jparse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

// TOTP (RFC 6238, SHA-1, 6 digits, 30s)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32dec = (s) => { let bits = ''; for (const c of s.replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
function hotp(secret, counter) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter)); const h = crypto.createHmac('sha1', b32dec(secret)).update(b).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); }
const totpOk = (secret, code) => { const t = Math.floor(Date.now() / 30000); code = String(code || '').replace(/\s/g, ''); return [-1, 0, 1].some((d) => hotp(secret, t + d) === code); };

const record = (userId, serverId, text) => exec('INSERT INTO activity(ts,user_id,server_id,text) VALUES(?,?,?,?)', Date.now(), userId, serverId, String(text).slice(0, 300));

// ----------------------------------------------------------------------- email
const mailCfg = () => { const host = getSetting('smtp_host'); if (!host) return null;
  return { host, port: +getSetting('smtp_port', '587'), secure: getSetting('smtp_secure', 'starttls'), user: getSetting('smtp_user'), pass: dec(getSetting('smtp_pass')), from: getSetting('smtp_from'), verify: getSetting('smtp_verify', '1') === '1' }; };
const appUrl = () => getSetting('app_url');
const mailReady = () => { const c = mailCfg(); return !!(c && c.from && appUrl()); };
function mkReader(sock) {
  let buf = '', pending = null, error = null;
  const tick = () => { if (!pending) return; const lines = buf.split('\n');
    for (let i = 0; i < lines.length - 1; i++) if (/^\d{3}( |\r?$)/.test(lines[i])) { const used = lines.slice(0, i + 1).map((l) => l.replace(/\r$/, '')); buf = lines.slice(i + 1).join('\n'); const p = pending; pending = null; return p.res({ code: +used[used.length - 1].slice(0, 3), text: used }); }
    if (error) { const p = pending; pending = null; p.rej(error); } };
  const onData = (d) => { buf += d.toString('utf8'); tick(); }, onErr = (e) => { error = e; tick(); }, onClose = () => { error = error || new Error('connection closed'); tick(); };
  sock.on('data', onData); sock.on('error', onErr); sock.on('close', onClose);
  return { reply: () => new Promise((res, rej) => { pending = { res, rej }; tick(); }), detach: () => { sock.off('data', onData); sock.off('error', onErr); sock.off('close', onClose); } };
}
async function smtpSend(cfg, to, subject, text) {
  const addr = (cfg.from.match(/<([^<>\s]+)>/) || [null, cfg.from])[1].trim(); if (!EMAIL_RE.test(addr) || !EMAIL_RE.test(to)) throw new Error('invalid sender or recipient address');
  if (cfg.user && cfg.secure === 'none' && !['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) throw new Error('refusing to send the SMTP password without encryption (choose SSL/TLS or STARTTLS)');
  let sock = cfg.secure === 'ssl' ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, rejectUnauthorized: cfg.verify }) : net.connect({ host: cfg.host, port: cfg.port });
  const timer = setTimeout(() => sock.destroy(new Error('SMTP timeout')), 25000);
  try {
    await once(sock, cfg.secure === 'ssl' ? 'secureConnect' : 'connect'); let rd = mkReader(sock);
    const cmd = async (line, ok) => { sock.write(line + '\r\n'); const r = await rd.reply(); if (!ok.includes(Math.floor(r.code / 100))) throw new Error('SMTP: ' + r.text.join(' ').slice(0, 200)); return r; };
    const hello = (os.hostname() || 'localhost').replace(/[^A-Za-z0-9.-]/g, '') || 'localhost';
    let r = await rd.reply(); if (r.code !== 220) throw new Error('SMTP: ' + r.text.join(' ').slice(0, 200));
    let ehlo = await cmd('EHLO ' + hello, [2]);
    if (cfg.secure === 'starttls') {
      if (!ehlo.text.some((l) => /STARTTLS/i.test(l))) throw new Error('the server does not offer STARTTLS');
      await cmd('STARTTLS', [2]); rd.detach(); sock = tls.connect({ socket: sock, servername: cfg.host, rejectUnauthorized: cfg.verify }); await once(sock, 'secureConnect'); rd = mkReader(sock); ehlo = await cmd('EHLO ' + hello, [2]);
    }
    if (cfg.user) await cmd('AUTH PLAIN ' + Buffer.from('\0' + cfg.user + '\0' + cfg.pass).toString('base64'), [2]);
    await cmd(`MAIL FROM:<${addr}>`, [2]); await cmd(`RCPT TO:<${to}>`, [2]); await cmd('DATA', [3]);
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64'), clean = (s) => String(s).replace(/[\r\n]+/g, ' ');
    const body = b64(text).replace(/.{1,76}/g, '$&\r\n');
    sock.write([`From: ${clean(cfg.from)}`, `To: ${to}`, `Subject: =?UTF-8?B?${b64(clean(subject))}?=`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${rnd(12)}@${hello}>`, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body].join('\r\n') + '\r\n.\r\n');
    r = await rd.reply(); if (Math.floor(r.code / 100) !== 2) throw new Error('SMTP: ' + r.text.join(' ').slice(0, 200));
    try { await cmd('QUIT', [2]); } catch {} sock.end();
  } finally { clearTimeout(timer); sock.destroy(); }
}
const sendMail = (to, subject, text) => { const c = mailCfg(); if (!c || !c.from) return Promise.reject(new Error('email is not configured')); return smtpSend(c, to, subject, text); };
const mailLater = (to, subject, text) => { if (to && mailReady()) sendMail(to, subject, text).catch((e) => console.error('mail to', to, 'failed:', e.message)); };
function makeToken(userId, ttlMs) { const t = rnd(32); exec('DELETE FROM reset_tokens WHERE user_id=?', userId); exec('INSERT INTO reset_tokens(hash,user_id,expires) VALUES(?,?,?)', sha(t), userId, Date.now() + ttlMs); return t; }

// --------------------------------------------------------------------- Wings
const nodeOf = (r) => r && { id: r.id, name: r.name, url: r.url, token: dec(r.token), maintenance: !!r.maintenance };
const getNode = (id) => nodeOf(one('SELECT * FROM nodes WHERE id=?', id));
const listNodes = () => all('SELECT * FROM nodes ORDER BY id').map(nodeOf);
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
const nodeCache = new Map();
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
  if (!s) { const row = one('SELECT * FROM sessions WHERE token=?', key); if (!row) return null; s = { key, user_id: row.user_id, csrf: row.csrf, expires: row.expires, user: null, at: 0 }; sessionCache.set(key, s); }
  if (s.expires < Date.now()) { destroySession(key); return null; }
  if (!s.user || Date.now() - s.at > 30000) { s.user = one('SELECT id,username,email,role,totp_on,created FROM users WHERE id=?', s.user_id); s.at = Date.now(); }
  if (!s.user) { destroySession(key); return null; }
  return s;
}
const destroySession = (key) => { sessionCache.delete(key); exec('DELETE FROM sessions WHERE token=?', key); };
const dropUserSessions = (uid) => { for (const [k, s] of sessionCache) if (s.user_id === uid) sessionCache.delete(k); exec('DELETE FROM sessions WHERE user_id=?', uid); };
const refreshUser = (uid) => { for (const s of sessionCache.values()) if (s.user_id === uid) s.at = 0; for (const k of keyCache.values()) if (k.user && k.user.id === uid) k.at = 0; };
function newSession(userId) { const token = rnd(32), csrf = rnd(18), expires = Date.now() + 7 * 864e5; exec('INSERT INTO sessions(token,user_id,csrf,expires) VALUES(?,?,?,?)', sha(token), userId, csrf, expires); return { token, csrf }; }
const attempts = new Map();
function throttle(key, max = 10, win = 300000) { const now = Date.now(); let a = attempts.get(key); if (!a || a.reset < now) a = { n: 0, reset: now + win }; a.n++; attempts.set(key, a); if (a.n > max) throw new HttpError(429, 'too many attempts, try again later'); }
setInterval(() => { const now = Date.now(); for (const [k, a] of attempts) if (a.reset < now) attempts.delete(k); exec('DELETE FROM sessions WHERE expires<?', now); exec('DELETE FROM reset_tokens WHERE expires<?', now); }, 600000).unref();

// ------------------------------------------------------------------ API keys
const keyCache = new Map();    // hash -> {row, user, at}
function keyAuth(secret, ip, method) {
  const h = sha(secret); const row = one('SELECT * FROM api_keys WHERE hash=?', h);   // always checked, so a revoked key stops at once
  if (!row) { keyCache.delete(h); return null; }
  let k = keyCache.get(h);
  if (!k || Date.now() - k.at > 30000) { k = { row, user: one('SELECT id,username,email,role,totp_on,created FROM users WHERE id=?', row.user_id), at: Date.now() }; keyCache.set(h, k); }
  else k.row = row;
  if (!k.user) return null;
  if (k.row.allowed_ips && !k.row.allowed_ips.split(',').map((x) => x.trim()).includes(ip)) throw new HttpError(403, 'this API key is not allowed from your IP address');
  if (k.row.scope === 'read' && method !== 'GET' && method !== 'HEAD') throw new HttpError(403, 'this API key is read-only');
  if (Date.now() - (k.row.last_used || 0) > 60000) { k.row.last_used = Date.now(); exec('UPDATE api_keys SET last_used=? WHERE id=?', Date.now(), k.row.id); }
  return k.user;
}

// -------------------------------------------------------------- permissions
const PERMS = [
  ['console.read', 'Console', 'View the console'], ['console.send', 'Console', 'Send commands'],
  ['power.start', 'Power', 'Start'], ['power.stop', 'Power', 'Stop'], ['power.restart', 'Power', 'Restart'], ['power.kill', 'Power', 'Kill'],
  ['files.read', 'Files', 'Browse, read and download'], ['files.write', 'Files', 'Create, edit, upload, rename'], ['files.delete', 'Files', 'Delete'], ['sftp.access', 'Files', 'SFTP login (FileZilla, WinSCP)'], ['vps.terminal', 'VPS', 'Terminal (VPS)'],
  ['backups.read', 'Backups', 'List and download'], ['backups.create', 'Backups', 'Create'], ['backups.restore', 'Backups', 'Restore'], ['backups.delete', 'Backups', 'Delete'],
  ['startup.edit', 'Startup', 'Edit startup variables'], ['network.manage', 'Network', 'Manage allocations'], ['schedules.manage', 'Schedules', 'Manage schedules'],
  ['databases.read', 'Databases', 'View databases and passwords'], ['databases.manage', 'Databases', 'Create, rotate, delete'], ['users.manage', 'Sharing', 'Manage who has access'],
].map(([key, group, label]) => ({ key, group, label }));
const PERM_KEYS = new Set(PERMS.map((p) => p.key));
const LEGACY_SUB = ['console.read', 'console.send', 'power.start', 'power.stop', 'power.restart', 'power.kill', 'files.read', 'files.write', 'files.delete', 'backups.read', 'backups.create'];
const cleanPerms = (v) => { if (!Array.isArray(v)) throw bad('permissions must be a list'); const out = [...new Set(v.map(String))]; for (const p of out) if (!PERM_KEYS.has(p)) throw bad('unknown permission: ' + p); return out; };

function serverFor(ctx, id, perm) {
  const s = one('SELECT s.*, n.name AS node_name, u.username AS owner FROM servers s JOIN nodes n ON n.id=s.node_id JOIN users u ON u.id=s.owner_id WHERE s.id=?', id);
  if (!s) throw new HttpError(404, 'server not found');
  const u = ctx.user, full = hasGlobal(u, 'servers.all') || s.owner_id === u.id; let perms = ['*'];
  if (!full) { const sub = one('SELECT permissions FROM subusers WHERE server_id=? AND user_id=?', id, u.id); if (!sub) throw new HttpError(404, 'server not found'); perms = sub.permissions ? jparse(sub.permissions, []) : LEGACY_SUB; }
  if (perm === 'owner' && !full) throw new HttpError(403, 'only the owner or an admin can do this');
  if (perm && perm !== 'owner' && !full && !perms.includes(perm)) throw new HttpError(403, 'you do not have permission for this (' + perm + ')');
  s.node = getNode(s.node_id); s.permissions = perms; s.is_owner = full; return s;
}
const needAdmin = (ctx) => { if (ctx.user.role !== 'admin') throw new HttpError(403, 'admin only'); };

// --------------------------------------------- startup config: variables, ports
const SAFE_VAL = /^[A-Za-z0-9_.:\/@=,+-]{0,200}$/, RESERVED = new Set(['SERVER_IP', 'SERVER_PORT', 'SERVER_MEMORY', 'SERVER_ID', 'MEMORY', 'PORT']);
const cleanVal = (v) => { v = String(v ?? ''); if (v.length > 500 || /[\x00-\x1f]/.test(v)) throw bad('variable values must be under 500 characters with no control characters'); return v; };
function serverVars(s) {
  const prim = one('SELECT * FROM allocations WHERE id=?', s.alloc_id) || one('SELECT * FROM allocations WHERE server_id=? ORDER BY id LIMIT 1', s.id);
  return { ...jparse(s.env, {}), SERVER_MEMORY: String(s.memory), MEMORY: String(s.memory), SERVER_ID: s.id, ...(prim ? { SERVER_IP: prim.ip, SERVER_PORT: String(prim.port), PORT: String(prim.port) } : {}) };
}
function fillTemplate(tpl, vars, what) {
  return tpl.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (m, k) => {
    if (!(k in vars)) throw bad(`${what} uses {{${k}}}, which is not defined (is a port allocated?)`);
    if (!SAFE_VAL.test(String(vars[k]))) throw bad(`variable ${k} has characters that are not allowed inside the ${what}; use letters, digits and _ . : / @ = , + -`);
    return String(vars[k]);
  });
}
function buildConfig(s) {
  const vars = serverVars(s), ports = all('SELECT ip,port FROM allocations WHERE server_id=? ORDER BY id', s.id).map((a) => ({ ip: a.ip, port: a.port }));
  return { cmd: fillTemplate(s.cmd, vars, 'start command'), image: s.image, memory: s.memory, stop_cmd: s.stop_cmd, env: vars, ports, cpu: s.cpu_limit || 0, disk: s.disk_limit || 0, pids: s.pids_limit || 0, ...(s.kind === 'vps' ? { kind: 'lxc', lxc: jparse(s.vps_os, {}) } : {}) };
}
const pushConfig = (s) => wings(s.node || getNode(s.node_id), 'POST', '/servers/' + s.id, buildConfig(s));
const rawServer = (id) => one('SELECT * FROM servers WHERE id=?', id);

// ----------------------------------------------------------------- eggs/nests
const eggOut = (e) => e && { ...e, variables: jparse(e.variables, []), downloads: jparse(e.downloads, []) };
function cleanVars(v) {
  if (v === undefined) return []; if (!Array.isArray(v) || v.length > 40) throw bad('variables must be a list of at most 40'); const seen = new Set();
  return v.map((x) => { const key = String(x.key || '').trim(); if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(key)) throw bad(`bad variable name "${key}" (use A-Z, 0-9 and _; start with a letter)`);
    if (RESERVED.has(key) || seen.has(key)) throw bad(`variable name "${key}" is reserved or duplicated`); seen.add(key);
    return { key, name: optStr(x.name, 60) || key, description: optStr(x.description, 200), default: cleanVal(x.default), editable: !!x.editable }; });
}
function cleanDownloads(v) {
  if (v === undefined) return []; if (!Array.isArray(v) || v.length > 20) throw bad('downloads must be a list of at most 20');
  return v.map((d) => { const url = optStr(d.url, 500), p = optStr(d.path, 200);
    if (!/^https:\/\/[^\s]+$/.test(url)) throw bad('download URLs must start with https://'); if (!p || p.startsWith('/') || p.split('/').includes('..')) throw bad('download paths must be relative, without ..'); return { url, path: p }; });
}
function cleanEgg(b) {
  return { name: str(b.name, 60, 'name'), description: optStr(b.description, 300), cmd: str(b.cmd, 500, 'start command'), image: optStr(b.image, 200), stop_cmd: optStr(b.stop_cmd, 100),
    memory: Math.min(Math.max(parseInt(b.memory) || 1024, 64), 1048576), variables: cleanVars(b.variables), downloads: cleanDownloads(b.downloads) };
}
function seedEggs() {
  if (one('SELECT 1 AS x FROM nests LIMIT 1')) return;
  const add = (nest, desc, eggs) => { const n = exec('INSERT INTO nests(name,description) VALUES(?,?)', nest, desc).lastInsertRowid;
    for (const e of eggs) exec('INSERT INTO eggs(nest_id,name,description,cmd,image,stop_cmd,memory,variables,downloads) VALUES(?,?,?,?,?,?,?,?,?)', n, e.name, e.description, e.cmd, e.image || '', e.stop_cmd || '', e.memory, JSON.stringify(e.variables || []), JSON.stringify(e.downloads || [])); };
  add('Minecraft', 'Minecraft servers', [{ name: 'Java Edition (JAR)', description: 'Runs any Minecraft server JAR (Vanilla, Paper, Fabric...). Upload the jar in Files, then start.', cmd: 'java -Xms128M -Xmx{{MEMORY}}M -jar {{JARFILE}} nogui', image: 'eclipse-temurin:21-jre', stop_cmd: 'stop', memory: 2048,
    variables: [{ key: 'JARFILE', name: 'Server jar', description: 'File name of the server jar', default: 'server.jar', editable: true }] }]);
  add('Generic', 'General purpose', [
    { name: 'Node.js app', description: 'Runs a Node.js script or bot.', cmd: 'node {{MAIN_FILE}}', image: 'node:22-slim', memory: 512, variables: [{ key: 'MAIN_FILE', name: 'Main file', description: 'Script to run', default: 'index.js', editable: true }] },
    { name: 'Python app', description: 'Runs a Python script or bot.', cmd: 'python3 {{MAIN_FILE}}', image: 'python:3-slim', memory: 512, variables: [{ key: 'MAIN_FILE', name: 'Main file', description: 'Script to run', default: 'main.py', editable: true }] }]);
}
seedEggs();

// --------------------------------------------------------------- allocations
function parsePorts(spec) {
  const out = new Set(); for (const part of String(spec || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d{1,5})(?:-(\d{1,5}))?$/); if (!m) throw bad(`bad port "${part}" (use 25565, 25565-25575 or 25565,25570)`);
    const a = +m[1], b = m[2] ? +m[2] : a; if (a < 1024 || b > 65535 || b < a) throw bad('ports must be between 1024 and 65535'); for (let p = a; p <= b; p++) { out.add(p); if (out.size > 2000) throw bad('at most 2000 ports at a time'); }
  } if (!out.size) throw bad('give at least one port'); return [...out];
}
const checkIp = (ip) => { ip = optStr(ip, 64) || '0.0.0.0'; if (!net.isIP(ip)) throw bad('that is not a valid IP address'); return ip; };
const allocFree = (nodeId) => all('SELECT id,ip,port FROM allocations WHERE node_id=? AND server_id IS NULL ORDER BY port', nodeId);

// ---------------------------------------------------------------- DB hosts
let sqlBin; const mysqlBin = () => (sqlBin ??= ['mariadb', 'mysql'].find((b) => spawnSync('which', [b]).status === 0) || null);
function sqlRun(host, sql) {
  const bin = mysqlBin(); if (!bin) throw new HttpError(501, 'the mysql/mariadb command-line client is not installed on the panel machine');
  const f = path.join(os.tmpdir(), 'stratus-' + rnd(8) + '.cnf'), q = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  fs.writeFileSync(f, `[client]\nhost="${q(host.host)}"\nport=${+host.port}\nuser="${q(host.admin_user)}"\npassword="${q(dec(host.admin_pass))}"\n`, { mode: 0o600 });
  return new Promise((res, rej) => execFile(bin, ['--defaults-extra-file=' + f, '--batch', '--connect-timeout=8', '-e', sql], { timeout: 20000 }, (err, so, se) => {
    fs.rmSync(f, { force: true }); if (err) return rej(new HttpError(502, 'database host error: ' + String(se || err.message).split('\n')[0].slice(0, 200))); res(so);
  }));
}
const IDENT = /^[A-Za-z0-9_]{1,40}$/;
const dbCreateSql = (n, u, p) => { if (!IDENT.test(n) || !IDENT.test(u) || !/^[a-f0-9]+$/.test(p)) throw new Error('unsafe identifier'); return `CREATE DATABASE \`${n}\` CHARACTER SET utf8mb4; CREATE USER '${u}'@'%' IDENTIFIED BY '${p}'; GRANT ALL PRIVILEGES ON \`${n}\`.* TO '${u}'@'%'; FLUSH PRIVILEGES;`; };
const dbDropSql = (n, u) => { if (!IDENT.test(n) || !IDENT.test(u)) throw new Error('unsafe identifier'); return `DROP DATABASE IF EXISTS \`${n}\`; DROP USER IF EXISTS '${u}'@'%'; FLUSH PRIVILEGES;`; };
const dbOut = (d, h) => ({ id: d.id, name: d.db_name, user: d.db_user, password: dec(d.db_pass), host: h.public_host || h.host, port: h.port });

// -------------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler, o = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...o });
route('GET', '/healthz', (c) => c.json({ ok: true }), { public: true });

// --- auth & account
route('POST', '/api/login', async (c) => {
  throttle('login:' + c.ip); const b = await c.body();
  const u = one('SELECT * FROM users WHERE username=?', optStr(b.username, 64));
  const ok = u ? await checkPw(String(b.password || ''), u.pass) : (await checkPw(String(b.password || ''), await DUMMY), false);
  if (!ok) { if (u) logLogin(u.id, c, false); throw new HttpError(401, 'wrong username or password'); }
  if (u.totp_on) { if (!b.code) return c.json({ need_code: true }, 401); if (!(totpOk(u.totp, b.code) || useRecovery(u.id, b.code))) { logLogin(u.id, c, false); throw new HttpError(401, 'wrong 2FA code or recovery code'); } }
  attempts.delete('login:' + c.ip); const { token, csrf } = newSession(u.id); record(u.id, null, 'logged in'); logLogin(u.id, c, true);
  c.setCookie(token); c.json({ user: { id: u.id, username: u.username, email: u.email, role: u.role, totp_on: u.totp_on, perms: globalPermsOf(u) }, csrf });
}, { public: true });
route('POST', '/api/forgot', async (c) => {
  throttle('forgot:' + c.ip, 5, 3600000); const login = optStr((await c.body()).login, 254);
  const u = login && one('SELECT id,username,email FROM users WHERE username=? OR (email<>\'\' AND email=? COLLATE NOCASE)', login, login);
  if (u && u.email && mailReady()) { const t = makeToken(u.id, 3600000);
    mailLater(u.email, 'Reset your Stratus password', `Hi ${u.username},\n\nSomeone (hopefully you) asked to reset your password. Open this link within one hour:\n\n${appUrl()}/#/reset/${t}\n\nIf you did not ask for this, ignore this email; your password stays unchanged.\n`); }
  c.json({ ok: true });
}, { public: true });
route('POST', '/api/reset', async (c) => {
  throttle('reset:' + c.ip, 10); const b = await c.body(); const t = one('SELECT * FROM reset_tokens WHERE hash=?', sha(String(b.token || '')));
  if (!t || t.expires < Date.now()) throw bad('this link is invalid or has expired');
  exec('UPDATE users SET pass=? WHERE id=?', await hashPw(checkPass(b.password)), t.user_id); exec('DELETE FROM reset_tokens WHERE user_id=?', t.user_id); dropUserSessions(t.user_id); record(t.user_id, null, 'set a new password via email link'); c.json({ ok: true });
}, { public: true });
route('POST', '/api/logout', (c) => { destroySession(c.session.key); c.clearCookie(); c.json({ ok: true }); }, { sessionOnly: true });
route('GET', '/api/me', (c) => c.json({ user: { ...c.user, perms: globalPermsOf(c.user) }, csrf: c.session ? c.session.csrf : undefined, mail: mailReady() }));
route('GET', '/api/permissions', (c) => c.json(PERMS));
route('POST', '/api/account/password', async (c) => {
  const b = await c.body(); const u = one('SELECT * FROM users WHERE id=?', c.user.id);
  if (!(await checkPw(String(b.old || ''), u.pass))) throw new HttpError(403, 'current password is wrong');
  exec('UPDATE users SET pass=? WHERE id=?', await hashPw(checkPass(b.new)), u.id);
  for (const [k, s] of sessionCache) if (s.user_id === u.id && k !== c.session.key) sessionCache.delete(k);
  exec('DELETE FROM sessions WHERE user_id=? AND token<>?', u.id, c.session.key); record(u.id, null, 'changed password'); c.json({ ok: true });
}, { sessionOnly: true });
route('POST', '/api/account/email', async (c) => {
  const b = await c.body(); const u = one('SELECT * FROM users WHERE id=?', c.user.id); if (!(await checkPw(String(b.password || ''), u.pass))) throw new HttpError(403, 'password is wrong');
  exec('UPDATE users SET email=? WHERE id=?', checkEmail(b.email), u.id); refreshUser(u.id); record(u.id, null, 'changed email'); c.json({ ok: true });
}, { sessionOnly: true });
route('POST', '/api/account/2fa/setup', (c) => {
  const secret = b32enc(crypto.randomBytes(20)); exec('UPDATE users SET totp=?, totp_on=0 WHERE id=?', secret, c.user.id); refreshUser(c.user.id);
  c.json({ secret, uri: `otpauth://totp/Stratus:${encodeURIComponent(c.user.username)}?secret=${secret}&issuer=Stratus` });
}, { sessionOnly: true });
route('POST', '/api/account/2fa/enable', async (c) => {
  const u = one('SELECT totp FROM users WHERE id=?', c.user.id); if (!u.totp || !totpOk(u.totp, (await c.body()).code)) throw bad('that code is not valid');
  exec('UPDATE users SET totp_on=1 WHERE id=?', c.user.id); refreshUser(c.user.id); record(c.user.id, null, 'enabled 2FA'); c.json({ ok: true, recovery_codes: makeRecoveryCodes(c.user.id) });
}, { sessionOnly: true });
route('POST', '/api/account/2fa/disable', async (c) => {
  const u = one('SELECT * FROM users WHERE id=?', c.user.id); if (!(await checkPw(String((await c.body()).password || ''), u.pass))) throw new HttpError(403, 'password is wrong');
  exec('UPDATE users SET totp=NULL, totp_on=0 WHERE id=?', u.id); exec('DELETE FROM recovery_codes WHERE user_id=?', u.id); refreshUser(u.id); record(u.id, null, 'disabled 2FA'); c.json({ ok: true });
}, { sessionOnly: true });

// --- API keys (each key acts as its owner; 'read' keys can only GET)
route('GET', '/api/keys', (c) => c.json(all('SELECT id,name,prefix,scope,allowed_ips,last_used,created FROM api_keys WHERE user_id=? ORDER BY id', c.user.id)), { sessionOnly: true });
route('POST', '/api/keys', async (c) => {
  const b = await c.body(); const ips = optStr(b.allowed_ips, 300).split(',').map((x) => x.trim()).filter(Boolean); for (const ip of ips) if (!net.isIP(ip)) throw bad('allowed IPs must be a comma-separated list of IP addresses');
  if (one('SELECT COUNT(*) AS n FROM api_keys WHERE user_id=?', c.user.id).n >= 25) throw bad('you can have at most 25 API keys');
  const secret = 'stk_' + rnd(24); const r = exec('INSERT INTO api_keys(user_id,name,hash,prefix,scope,allowed_ips,created) VALUES(?,?,?,?,?,?,?)', c.user.id, str(b.name, 60, 'name'), sha(secret), secret.slice(0, 8), b.scope === 'read' ? 'read' : 'full', ips.join(','), Date.now());
  record(c.user.id, null, `created API key ${b.name}`); c.json({ id: Number(r.lastInsertRowid), key: secret, note: 'Copy this key now; it cannot be shown again.' }, 201);
}, { sessionOnly: true });
route('DELETE', '/api/keys/:id', (c) => { const k = one('SELECT hash FROM api_keys WHERE id=? AND user_id=?', +c.params.id, c.user.id); if (!k) throw new HttpError(404, 'no such key'); keyCache.delete(k.hash); exec('DELETE FROM api_keys WHERE id=?', +c.params.id); c.json({ ok: true }); }, { sessionOnly: true });

// --- users (admin)
route('GET', '/api/users', (c) => { needPerm(c, 'users.manage'); c.json(all('SELECT id,username,email,role,totp_on,created FROM users ORDER BY id')); });
route('POST', '/api/users', async (c) => {
  needPerm(c, 'users.manage'); const b = await c.body(); const name = checkUser(str(b.username, 32, 'username')), email = checkEmail(b.email);
  if (b.role === 'admin' && c.user.role !== 'admin') throw new HttpError(403, 'only admins can make admins');
  if (one('SELECT 1 AS x FROM users WHERE username=?', name)) throw new HttpError(409, 'username taken');
  if (b.invite && (!email || !mailReady())) throw bad('to send an invite you need an email address and working email settings (Settings page)');
  const r = exec('INSERT INTO users(username,pass,email,role,created) VALUES(?,?,?,?,?)', name, await hashPw(b.invite && !b.password ? rnd(24) : checkPass(b.password)), email, b.role === 'admin' ? 'admin' : 'user', Date.now());
  const id = Number(r.lastInsertRowid); record(c.user.id, null, `created user ${name}`); let invite_sent = false;
  if (b.invite) { const t = makeToken(id, 3 * 864e5); mailLater(email, 'You have been invited to Stratus', `Hi ${name},\n\n${c.user.username} created an account for you. Choose your password here (the link works for 3 days):\n\n${appUrl()}/#/reset/${t}\n\nYour username is: ${name}\n`); invite_sent = true; }
  c.json({ id, invite_sent }, 201);
});
route('PATCH', '/api/users/:id', async (c) => {
  needPerm(c, 'users.manage'); const id = +c.params.id, b = await c.body(); const u = one('SELECT * FROM users WHERE id=?', id); if (!u) throw new HttpError(404, 'no such user');
  if ((b.role || b.password || b.email !== undefined) && u.role === 'admin' && c.user.role !== 'admin') throw new HttpError(403, 'only admins can change an admin account');
  if (b.role === 'admin' && c.user.role !== 'admin') throw new HttpError(403, 'only admins can make admins');
  if (b.role && id === c.user.id && b.role !== 'admin') throw bad('you cannot demote yourself');
  if (b.role) exec('UPDATE users SET role=? WHERE id=?', b.role === 'admin' ? 'admin' : 'user', id);
  if (b.email !== undefined) exec('UPDATE users SET email=? WHERE id=?', checkEmail(b.email), id);
  if (b.password) { exec('UPDATE users SET pass=? WHERE id=?', await hashPw(checkPass(b.password)), id); dropUserSessions(id); }
  if (b.disable_2fa) exec('UPDATE users SET totp=NULL,totp_on=0 WHERE id=?', id);
  refreshUser(id); record(c.user.id, null, `updated user ${u.username}`); c.json({ ok: true });
});
route('DELETE', '/api/users/:id', (c) => {
  needPerm(c, 'users.manage'); const id = +c.params.id; if (id === c.user.id) throw bad('you cannot delete yourself');
  const u = one('SELECT username, role FROM users WHERE id=?', id); if (!u) throw new HttpError(404, 'no such user'); if (u.role === 'admin' && c.user.role !== 'admin') throw new HttpError(403, 'only admins can delete admins');
  if (one('SELECT 1 AS x FROM servers WHERE owner_id=?', id)) throw new HttpError(409, 'this user still owns servers');
  dropUserSessions(id); exec('DELETE FROM users WHERE id=?', id); record(c.user.id, null, `deleted user ${u.username}`); c.json({ ok: true });
});

// --- nodes + allocations (admin)
route('GET', '/api/nodes', async (c) => {
  needPerm(c, 'nodes.manage');
  c.json(await Promise.all(listNodes().map(async (n) => {
    let h = null; try { h = await wings(n, 'GET', '/health', undefined, { timeout: 3000 }); } catch {}
    return { id: n.id, name: n.name, url: n.url, online: !!h, health: h, servers: one('SELECT COUNT(*) AS c FROM servers WHERE node_id=?', n.id).c, allocations: one('SELECT COUNT(*) AS c FROM allocations WHERE node_id=?', n.id).c, free_allocations: one('SELECT COUNT(*) AS c FROM allocations WHERE node_id=? AND server_id IS NULL', n.id).c };
  })));
});
route('POST', '/api/nodes', async (c) => {
  needPerm(c, 'nodes.manage'); const b = await c.body(); const url = str(b.url, 200, 'url');
  if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(url)) throw bad('url must look like http://host:port');
  const r = exec('INSERT INTO nodes(name,url,token) VALUES(?,?,?)', str(b.name, 60, 'name'), url.replace(/\/$/, ''), enc(str(b.token, 200, 'token')));
  record(c.user.id, null, `added node ${b.name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('DELETE', '/api/nodes/:id', (c) => {
  needPerm(c, 'nodes.manage'); const id = +c.params.id; if (one('SELECT 1 AS x FROM servers WHERE node_id=?', id)) throw new HttpError(409, 'this node still has servers');
  exec('DELETE FROM nodes WHERE id=?', id); record(c.user.id, null, `removed node ${id}`); c.json({ ok: true });
});
route('GET', '/api/nodes/:id/allocations', (c) => { needPerm(c, 'nodes.manage'); c.json(all('SELECT a.id,a.ip,a.port,a.server_id,s.name AS server FROM allocations a LEFT JOIN servers s ON s.id=a.server_id WHERE a.node_id=? ORDER BY a.port, a.ip', +c.params.id)); });
route('POST', '/api/nodes/:id/allocations', async (c) => {
  needPerm(c, 'nodes.manage'); const nid = +c.params.id; if (!one('SELECT 1 AS x FROM nodes WHERE id=?', nid)) throw new HttpError(404, 'no such node'); const b = await c.body(); const ip = checkIp(b.ip), ports = parsePorts(b.ports);
  const conflicts = ports.filter((p) => all('SELECT ip FROM allocations WHERE node_id=? AND port=?', nid, p).some((r) => r.ip === ip || r.ip === '0.0.0.0' || ip === '0.0.0.0'));
  const toAdd = ports.filter((p) => !conflicts.includes(p));
  const added = tx(() => { let n = 0; for (const p of toAdd) n += exec('INSERT OR IGNORE INTO allocations(node_id,ip,port) VALUES(?,?,?)', nid, ip, p).changes; return n; });
  record(c.user.id, null, `added ${added} allocations on node ${nid}`); c.json({ added, skipped: ports.length - added, conflicts }, 201);
});
route('DELETE', '/api/nodes/:id/allocations/:aid', (c) => {
  needPerm(c, 'nodes.manage'); const a = one('SELECT * FROM allocations WHERE id=? AND node_id=?', +c.params.aid, +c.params.id); if (!a) throw new HttpError(404, 'no such allocation'); if (a.server_id) throw new HttpError(409, 'this allocation is in use by a server');
  exec('DELETE FROM allocations WHERE id=?', a.id); record(c.user.id, a.server_id, `removed allocation ${a.ip}:${a.port} from node ${a.node_id}`); c.json({ ok: true });
});

// --- nests & eggs (admin)
route('GET', '/api/nests', (c) => { needPerm(c, 'eggs.manage'); c.json(all('SELECT * FROM nests ORDER BY name').map((n) => ({ ...n, eggs: all('SELECT id,name,description FROM eggs WHERE nest_id=? ORDER BY name', n.id) }))); });
route('POST', '/api/nests', async (c) => { needPerm(c, 'eggs.manage'); const b = await c.body(); try { const r = exec('INSERT INTO nests(name,description) VALUES(?,?)', str(b.name, 60, 'name'), optStr(b.description, 300)); c.json({ id: Number(r.lastInsertRowid) }, 201); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(409, 'a nest with that name exists'); } });
route('DELETE', '/api/nests/:id', (c) => { needPerm(c, 'eggs.manage'); if (one('SELECT 1 AS x FROM eggs WHERE nest_id=?', +c.params.id)) throw new HttpError(409, 'delete the eggs in this nest first'); exec('DELETE FROM nests WHERE id=?', +c.params.id); c.json({ ok: true }); });
route('GET', '/api/eggs', (c) => { needPerm(c, 'eggs.manage'); c.json(all('SELECT e.*, n.name AS nest FROM eggs e JOIN nests n ON n.id=e.nest_id ORDER BY n.name, e.name').map(eggOut)); });
route('GET', '/api/eggs/:id', (c) => { needPerm(c, 'eggs.manage'); const e = one('SELECT * FROM eggs WHERE id=?', +c.params.id); if (!e) throw new HttpError(404, 'no such egg'); c.json(eggOut(e)); });
route('GET', '/api/eggs/:id/export', (c) => {
  needPerm(c, 'eggs.manage'); const e = eggOut(one('SELECT * FROM eggs WHERE id=?', +c.params.id)); if (!e) throw new HttpError(404, 'no such egg');
  c.json({ stratus_egg: 1, name: e.name, description: e.description, cmd: e.cmd, image: e.image, stop_cmd: e.stop_cmd, memory: e.memory, variables: e.variables, downloads: e.downloads });
});
route('POST', '/api/eggs', async (c) => {
  needPerm(c, 'eggs.manage'); const b = await c.body(), e = cleanEgg(b); if (!one('SELECT 1 AS x FROM nests WHERE id=?', +b.nest_id)) throw bad('pick a nest');
  const r = exec('INSERT INTO eggs(nest_id,name,description,cmd,image,stop_cmd,memory,variables,downloads) VALUES(?,?,?,?,?,?,?,?,?)', +b.nest_id, e.name, e.description, e.cmd, e.image, e.stop_cmd, e.memory, JSON.stringify(e.variables), JSON.stringify(e.downloads));
  record(c.user.id, null, `created egg ${e.name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('PUT', '/api/eggs/:id', async (c) => {
  needPerm(c, 'eggs.manage'); const b = await c.body(), e = cleanEgg(b), id = +c.params.id; if (!one('SELECT 1 AS x FROM eggs WHERE id=?', id)) throw new HttpError(404, 'no such egg');
  const nest = b.nest_id ? +b.nest_id : one('SELECT nest_id FROM eggs WHERE id=?', id).nest_id; if (!one('SELECT 1 AS x FROM nests WHERE id=?', nest)) throw bad('pick a nest');
  exec('UPDATE eggs SET nest_id=?,name=?,description=?,cmd=?,image=?,stop_cmd=?,memory=?,variables=?,downloads=? WHERE id=?', nest, e.name, e.description, e.cmd, e.image, e.stop_cmd, e.memory, JSON.stringify(e.variables), JSON.stringify(e.downloads), id);
  record(c.user.id, null, `updated egg ${e.name}`); c.json({ ok: true });
});
route('DELETE', '/api/eggs/:id', (c) => { needPerm(c, 'eggs.manage'); exec('UPDATE servers SET egg_id=NULL WHERE egg_id=?', +c.params.id); exec('DELETE FROM eggs WHERE id=?', +c.params.id); c.json({ ok: true }); });
route('POST', '/api/eggs/import', async (c) => {
  needPerm(c, 'eggs.manage'); const b = await c.body(); const src = b.egg; if (!src || typeof src !== 'object') throw bad('paste an egg JSON'); const e = cleanEgg(src);
  if (!one('SELECT 1 AS x FROM nests WHERE id=?', +b.nest_id)) throw bad('pick a nest');
  const r = exec('INSERT INTO eggs(nest_id,name,description,cmd,image,stop_cmd,memory,variables,downloads) VALUES(?,?,?,?,?,?,?,?,?)', +b.nest_id, e.name, e.description, e.cmd, e.image, e.stop_cmd, e.memory, JSON.stringify(e.variables), JSON.stringify(e.downloads));
  record(c.user.id, null, `imported egg ${e.name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});

// --- servers
route('GET', '/api/servers', async (c) => {
  const sel = 'SELECT s.id,s.name,s.memory,s.node_id,u.username AS owner,(SELECT ip||\':\'||port FROM allocations a WHERE a.id=s.alloc_id) AS addr,(SELECT name FROM eggs e WHERE e.id=s.egg_id) AS egg, s.tags, s.players, s.join_info, s.query_type FROM servers s JOIN users u ON u.id=s.owner_id';
  const rows = hasGlobal(c.user, 'servers.all') ? all(sel + ' ORDER BY s.name') : all(sel + ' WHERE s.owner_id=? OR EXISTS(SELECT 1 FROM subusers x WHERE x.server_id=s.id AND x.user_id=?) ORDER BY s.name', c.user.id, c.user.id);
  const nodes = new Map(listNodes().map((n) => [n.id, n])); const st = new Map();
  await Promise.all([...new Set(rows.map((r) => r.node_id))].map(async (nid) => st.set(nid, await nodeStatuses(nodes.get(nid)))));
  c.json(rows.map((r) => { const m = st.get(r.node_id); const s = m && m[r.id];
    return { id: r.id, name: r.name, owner: r.owner, memory: r.memory, node: nodes.get(r.node_id).name, addr: r.addr, egg: r.egg, tags: jparse(r.tags, []), players: r.players, join_info: r.join_info, query_type: r.query_type, status: !m ? 'unknown' : (s ? s.status : 'offline'), mem: s ? s.mem : 0, cpu: s ? s.cpu : 0 }; }));
});
const buildEnv = (egg, given) => {
  const defs = egg ? jparse(egg.variables, []) : [], out = {}; given = given && typeof given === 'object' ? given : {};
  for (const k of Object.keys(given)) if (!defs.some((d) => d.key === k)) throw bad(`unknown variable ${k}`);
  for (const d of defs) out[d.key] = cleanVal(given[d.key] ?? d.default); return out;
};
async function runInstall(s, egg) {
  const dl = egg ? jparse(egg.downloads, []) : []; if (!dl.length) return false; const vars = serverVars(s);
  const downloads = dl.map((d) => ({ url: fillTemplate(d.url, vars, 'download URL'), path: fillTemplate(d.path, vars, 'download path') }));
  await wings(s.node || getNode(s.node_id), 'POST', `/servers/${s.id}/install`, { downloads }, { timeout: 1800000 }); return true;
}
route('POST', '/api/servers', async (c) => {
  needPerm(c, 'servers.create'); const b = await c.body();
  const owner = one('SELECT id FROM users WHERE username=?', str(b.owner, 32, 'owner')); if (!owner) throw bad('owner does not exist');
  const node = getNode(+b.node_id); if (!node) throw bad('pick a node'); if (node.maintenance) throw new HttpError(409, `${node.name} is in maintenance mode; pick another node`);
  const egg = b.egg_id ? one('SELECT * FROM eggs WHERE id=?', +b.egg_id) : null; if (b.egg_id && !egg) throw bad('no such egg');
  const s = { id: rnd(5), name: str(b.name, 60, 'name'), owner_id: owner.id, node_id: node.id, egg_id: egg ? egg.id : null,
    memory: Math.min(Math.max(parseInt(b.memory) || (egg ? egg.memory : 1024), 64), 1048576), cmd: optStr(b.cmd, 500) || (egg ? egg.cmd : ''), image: b.image !== undefined ? optStr(b.image, 200) : (egg ? egg.image : ''),
    stop_cmd: b.stop_cmd !== undefined ? optStr(b.stop_cmd, 100) : (egg ? egg.stop_cmd : ''), env: JSON.stringify(buildEnv(egg, b.env)), alloc_id: null, db_limit: Math.min(Math.max(parseInt(b.db_limit) || 2, 0), 50), created: Date.now() };
  s.kind = b.kind === 'vps' ? 'vps' : 'server'; s.vps_os = '';
  if (s.kind === 'vps') { const os = VPS_IMAGES.find((x) => x.id === b.vps_os); if (!os) throw bad('pick a Debian or Ubuntu version for the VPS'); s.vps_os = JSON.stringify({ distro: os.distro, release: os.release, arch: 'amd64' }); if (!s.cmd) s.cmd = 'vps'; }
  if (!s.cmd) throw bad('a start command is required (or pick an egg)');
  checkQuota(owner.id, { memory: s.memory, disk: limitsFrom(b, {}).disk_limit });
  let alloc = null; if (b.alloc_id) { alloc = one('SELECT * FROM allocations WHERE id=? AND node_id=? AND server_id IS NULL', +b.alloc_id, node.id); if (!alloc) throw new HttpError(409, 'that allocation is not free on this node'); }
  else if (!b.no_alloc) { alloc = one('SELECT * FROM allocations WHERE node_id=? AND server_id IS NULL ORDER BY port LIMIT 1', node.id); if (!alloc && one('SELECT 1 AS x FROM allocations WHERE node_id=?', node.id)) throw new HttpError(409, 'this node has no free ports left; add allocations in Nodes'); }
  s.alloc_id = alloc ? alloc.id : null;
  fillTemplate(s.cmd, { ...jparse(s.env, {}), SERVER_MEMORY: '1', MEMORY: '1', SERVER_ID: s.id, ...(alloc ? { SERVER_IP: alloc.ip, SERVER_PORT: String(alloc.port), PORT: String(alloc.port) } : {}) }, 'start command');
  tx(() => { exec('INSERT INTO servers(id,name,owner_id,node_id,egg_id,memory,cmd,image,stop_cmd,env,alloc_id,db_limit,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', s.id, s.name, s.owner_id, s.node_id, s.egg_id, s.memory, s.cmd, s.image, s.stop_cmd, s.env, s.alloc_id, s.db_limit, s.created);
    if (alloc) exec('UPDATE allocations SET server_id=? WHERE id=?', s.id, alloc.id); });
  const lim = limitsFrom(b, {}); exec('UPDATE servers SET cpu_limit=?,disk_limit=?,pids_limit=? WHERE id=?', lim.cpu_limit, lim.disk_limit, lim.pids_limit, s.id);
  if (s.kind === 'vps') exec('UPDATE servers SET kind=?, vps_os=? WHERE id=?', 'vps', s.vps_os, s.id);
  try { await pushConfig(rawServer(s.id)); } catch (e) { exec('DELETE FROM servers WHERE id=?', s.id); throw e; }
  let install_error = null, installed = false; try { installed = await runInstall(rawServer(s.id), egg); } catch (e) { install_error = e.message; }
  record(c.user.id, s.id, `created server ${s.name}${egg ? ' (egg: ' + egg.name + ')' : ''}`); c.json({ id: s.id, installed, install_error }, 201);
});
route('GET', '/api/servers/:id', async (c) => {
  const s = serverFor(c, c.params.id); let live = { status: 'unknown', mem: 0, cpu: 0 };
  try { live = await wings(s.node, 'GET', '/servers/' + s.id, undefined, { timeout: 4000 }); delete live.lines; } catch {}
  const addr = one('SELECT ip,port FROM allocations WHERE id=?', s.alloc_id);
  c.json({ id: s.id, name: s.name, owner: s.owner, node: s.node.name, memory: s.memory, egg: (one('SELECT name FROM eggs WHERE id=?', s.egg_id) || {}).name || null, addr: addr ? `${addr.ip}:${addr.port}` : null,
    cmd: s.is_owner ? s.cmd : undefined, image: s.image, stop_cmd: s.stop_cmd, db_limit: s.db_limit, expires_at: s.expires_at || 0, expired: !!s.expired, kind: s.kind, vps_os: s.vps_os, cpu_limit: s.cpu_limit, disk_limit: s.disk_limit, pids_limit: s.pids_limit, tags: jparse(s.tags, []), join_info: s.join_info, query_type: s.query_type, idle_minutes: s.idle_minutes, players: s.players, expires_at: s.expires_at || 0, expired: !!s.expired, kind: s.kind, vps_os: s.vps_os, public_status: !!s.public_status, show_join: !!s.show_join, auto_restart: !!s.auto_restart, restarts: s.restarts, can_manage: s.is_owner, permissions: s.permissions, ...live });
});
route('PATCH', '/api/servers/:id', async (c) => {
  needPerm(c, 'servers.all'); const s = serverFor(c, c.params.id, 'owner'), b = await c.body();
  const n = { name: b.name ? str(b.name, 60) : s.name, memory: b.memory ? Math.min(Math.max(parseInt(b.memory) || s.memory, 64), 1048576) : s.memory, cmd: b.cmd ? str(b.cmd, 500) : s.cmd,
    image: b.image !== undefined ? optStr(b.image, 200) : s.image, stop_cmd: b.stop_cmd !== undefined ? optStr(b.stop_cmd, 100) : s.stop_cmd, owner_id: s.owner_id, db_limit: b.db_limit !== undefined ? Math.min(Math.max(parseInt(b.db_limit) || 0, 0), 50) : s.db_limit };
  if (b.owner) { const o = one('SELECT id FROM users WHERE username=?', String(b.owner)); if (!o) throw bad('owner does not exist'); n.owner_id = o.id; }
  checkQuota(n.owner_id, { memory: n.memory, disk: limitsFrom(b, s).disk_limit }, s.id);
  const row = { ...rawServer(s.id), ...n }; buildConfig(row);                       // validates the command template before saving
  exec('UPDATE servers SET name=?,memory=?,cmd=?,image=?,stop_cmd=?,owner_id=?,db_limit=? WHERE id=?', n.name, n.memory, n.cmd, n.image, n.stop_cmd, n.owner_id, n.db_limit, s.id);
  const lim = limitsFrom(b, s); exec('UPDATE servers SET cpu_limit=?,disk_limit=?,pids_limit=? WHERE id=?', lim.cpu_limit, lim.disk_limit, lim.pids_limit, s.id);
  const meta = metaFrom(b, s); exec('UPDATE servers SET tags=?,join_info=?,query_type=?,idle_minutes=? WHERE id=?', meta.tags, meta.join_info, meta.query_type, meta.idle_minutes, s.id);
  if (b.public_status !== undefined || b.show_join !== undefined) exec('UPDATE servers SET public_status=?, show_join=? WHERE id=?', b.public_status !== undefined ? (b.public_status ? 1 : 0) : (s.public_status ? 1 : 0), b.show_join !== undefined ? (b.show_join ? 1 : 0) : (s.show_join ? 1 : 0), s.id);
  statusCache.at = 0;
  await pushConfig({ ...rawServer(s.id), node: s.node }); record(c.user.id, s.id, 'changed server settings'); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id', async (c) => {
  needPerm(c, 'servers.all'); const s = serverFor(c, c.params.id, 'owner');
  if (one('SELECT 1 AS x FROM templates WHERE server_id=?', s.id)) throw new HttpError(409, 'a template uses this server\'s files; delete the template first');
  for (const d of all('SELECT d.*, h.host, h.port, h.admin_user, h.admin_pass FROM server_dbs d JOIN dbhosts h ON h.id=d.host_id WHERE d.server_id=?', s.id)) { try { await sqlRun(d, dbDropSql(d.db_name, d.db_user)); } catch (e) { if (c.q.get('force') !== '1') throw new HttpError(502, `could not drop database ${d.db_name}: ${e.message} (use force to ignore)`); } }
  try { await wings(s.node, 'DELETE', '/servers/' + s.id + (c.q.get('purge') === '1' ? '?purge=1' : ''), undefined, { timeout: 40000 }); }
  catch (e) { if (c.q.get('force') !== '1' && e.code !== 404) throw e; }
  await runSftp(s.node, 'disable', s.id).catch(() => {});
  exec('DELETE FROM servers WHERE id=?', s.id); record(c.user.id, null, `deleted server ${s.name}`); c.json({ ok: true });
});
route('POST', '/api/servers/:id/install', async (c) => {
  const s = serverFor(c, c.params.id, 'owner'); const egg = one('SELECT * FROM eggs WHERE id=?', s.egg_id);
  if (!egg || !jparse(egg.downloads, []).length) throw bad("this server's egg has no downloads to run");
  await pushConfig(s); await runInstall(s, egg); record(c.user.id, s.id, 'ran the egg install step'); c.json({ ok: true });
});
route('POST', '/api/servers/:id/power', async (c) => {
  const a = (await c.body()).action; if (!['start', 'stop', 'restart', 'kill'].includes(a)) throw bad('bad action');
  const s = serverFor(c, c.params.id, 'power.' + a);
  if (s.expired && (a === 'start' || a === 'restart')) throw new HttpError(409, 'this server has expired; renew it first');
  if (a === 'start' || a === 'restart') await pushConfig(s);                       // always start with the current config
  await wings(s.node, 'POST', `/servers/${s.id}/power`, { action: a }, { timeout: 60000 }); nodeCache.delete(s.node.id); await setExpected(s, a);
  record(c.user.id, s.id, `power: ${a}`); c.json({ ok: true });
});
route('POST', '/api/servers/:id/command', async (c) => {
  const s = serverFor(c, c.params.id, 'console.send'), cmd = str((await c.body()).command, 500, 'command');
  await wings(s.node, 'POST', `/servers/${s.id}/command`, { command: cmd }); record(c.user.id, s.id, `command: ${cmd}`); c.json({ ok: true });
});
route('GET', '/api/servers/:id/console', async (c) => {
  const s = serverFor(c, c.params.id, 'console.read'), ac = new AbortController(); c.req.on('close', () => ac.abort());
  let r; try { r = await fetch(s.node.url + `/servers/${s.id}/console`, { headers: { Authorization: 'Bearer ' + s.node.token }, signal: ac.signal }); } catch { throw new HttpError(502, 'node is unreachable'); }
  if (!r.ok) throw new HttpError(502, 'node refused the console stream');
  c.res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  try { for await (const chunk of r.body) c.res.write(chunk); } catch {} c.res.end();
});
const FILE_PERM = { list: 'files.read', read: 'files.read', write: 'files.write', mkdir: 'files.write', rename: 'files.write', delete: 'files.delete', search: 'files.read', trash_list: 'files.read', trash_restore: 'files.write', trash_empty: 'files.delete' };
route('POST', '/api/servers/:id/files', async (c) => {
  const b = await c.body(); if (!FILE_PERM[b.op]) throw bad('bad op'); const s = serverFor(c, c.params.id, FILE_PERM[b.op]); const r = await wings(s.node, 'POST', `/servers/${s.id}/files`, b);
  if (['write', 'delete', 'mkdir', 'rename'].includes(b.op)) record(c.user.id, s.id, `files ${b.op}: ${String(b.path || b.from).slice(0, 120)}`); c.json(r);
});
route('PUT', '/api/servers/:id/upload', async (c) => {
  const s = serverFor(c, c.params.id, 'files.write'); const qs = new URLSearchParams({ path: c.q.get('path') || '', name: c.q.get('name') || '' });
  let r; try { r = await fetch(s.node.url + `/servers/${s.id}/upload?` + qs, { method: 'PUT', headers: { Authorization: 'Bearer ' + s.node.token }, body: Readable.toWeb(c.req), duplex: 'half', signal: AbortSignal.timeout(3600000) }); }
  catch { throw new HttpError(502, 'upload failed (node unreachable)'); }
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new HttpError(r.status, j.error || 'upload failed'); record(c.user.id, s.id, `uploaded ${c.q.get('name')}`); c.json(j);
});
async function pipeDownload(c, s, p) {
  const r = await wings(s.node, 'GET', p, undefined, { raw: true, timeout: 3600000 }); if (!r.ok) throw new HttpError(r.status, 'download failed');
  const h = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': r.headers.get('content-disposition') || 'attachment' }; if (r.headers.get('content-length')) h['Content-Length'] = r.headers.get('content-length');
  c.res.writeHead(200, h); try { for await (const ch of r.body) c.res.write(ch); } catch {} c.res.end();
}
route('GET', '/api/servers/:id/download', (c) => pipeDownload(c, serverFor(c, c.params.id, 'files.read'), `/servers/${c.params.id}/download?path=` + encodeURIComponent(c.q.get('path') || '')));

// --- startup variables
route('GET', '/api/servers/:id/startup', (c) => {
  const s = serverFor(c, c.params.id), egg = one('SELECT * FROM eggs WHERE id=?', s.egg_id), env = jparse(s.env, {}), defs = egg ? jparse(egg.variables, []) : [];
  const canEdit = s.permissions.includes('*') || s.permissions.includes('startup.edit');
  c.json({ egg: egg ? egg.name : null, can_edit: canEdit, variables: defs.map((d) => ({ ...d, value: env[d.key] ?? d.default, editable: d.editable || c.user.role === 'admin' })), command: s.is_owner ? s.cmd : undefined });
});
route('POST', '/api/servers/:id/startup', async (c) => {
  const s = serverFor(c, c.params.id, 'startup.edit'), egg = one('SELECT * FROM eggs WHERE id=?', s.egg_id), defs = egg ? jparse(egg.variables, []) : [], given = (await c.body()).env || {}, env = jparse(s.env, {});
  for (const [k, v] of Object.entries(given)) { const d = defs.find((x) => x.key === k); if (!d) throw bad(`unknown variable ${k}`); if (!d.editable && c.user.role !== 'admin') throw new HttpError(403, `${k} can only be changed by an admin`); env[k] = cleanVal(v); }
  const row = { ...rawServer(s.id), env: JSON.stringify(env) }; buildConfig(row);
  exec('UPDATE servers SET env=? WHERE id=?', row.env, s.id); await pushConfig({ ...row, node: s.node }); record(c.user.id, s.id, 'changed startup variables'); c.json({ ok: true });
});

// --- network (port allocations)
route('GET', '/api/servers/:id/network', (c) => { const s = serverFor(c, c.params.id); c.json({ primary: s.alloc_id, allocations: all('SELECT id,ip,port FROM allocations WHERE server_id=? ORDER BY id', s.id) }); });
route('GET', '/api/servers/:id/network/free', (c) => c.json(allocFree(serverFor(c, c.params.id, 'network.manage').node_id)));
route('POST', '/api/servers/:id/network', async (c) => {
  const s = serverFor(c, c.params.id, 'network.manage'); const aid = +(await c.body()).allocation_id;
  const r = exec('UPDATE allocations SET server_id=? WHERE id=? AND node_id=? AND server_id IS NULL', s.id, aid, s.node_id); if (!r.changes) throw new HttpError(409, 'that allocation is not free on this node');
  if (!s.alloc_id) exec('UPDATE servers SET alloc_id=? WHERE id=?', aid, s.id);
  await pushConfig({ ...rawServer(s.id), node: s.node }); record(c.user.id, s.id, 'added a port allocation'); c.json({ ok: true });
});
route('POST', '/api/servers/:id/network/:aid/primary', async (c) => {
  const s = serverFor(c, c.params.id, 'network.manage'); const a = one('SELECT id FROM allocations WHERE id=? AND server_id=?', +c.params.aid, s.id); if (!a) throw new HttpError(404, 'no such allocation');
  exec('UPDATE servers SET alloc_id=? WHERE id=?', a.id, s.id); await pushConfig({ ...rawServer(s.id), node: s.node }); record(c.user.id, s.id, 'changed the primary allocation'); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id/network/:aid', async (c) => {
  const s = serverFor(c, c.params.id, 'network.manage'); const a = one('SELECT id FROM allocations WHERE id=? AND server_id=?', +c.params.aid, s.id); if (!a) throw new HttpError(404, 'no such allocation');
  if (a.id === s.alloc_id) throw bad('make another allocation primary first'); exec('UPDATE allocations SET server_id=NULL WHERE id=?', a.id);
  await pushConfig({ ...rawServer(s.id), node: s.node }); record(c.user.id, s.id, 'removed a port allocation'); c.json({ ok: true });
});

// --- backups
route('GET', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id, 'backups.read'); c.json(await wings(s.node, 'GET', `/servers/${s.id}/backups`)); });
route('POST', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id, 'backups.create'); const r = await wings(s.node, 'POST', `/servers/${s.id}/backups`, { label: optStr((await c.body()).label, 30) }, { timeout: 3600000 }); record(c.user.id, s.id, 'created backup ' + r.file); c.json(r); });
route('POST', '/api/servers/:id/backups/restore', async (c) => { const s = serverFor(c, c.params.id, 'backups.restore'), f = str((await c.body()).file, 100); await wings(s.node, 'POST', `/servers/${s.id}/backups/restore`, { file: f }, { timeout: 3600000 }); record(c.user.id, s.id, 'restored backup ' + f); c.json({ ok: true }); });
route('DELETE', '/api/servers/:id/backups', async (c) => { const s = serverFor(c, c.params.id, 'backups.delete'), f = c.q.get('file') || ''; await wings(s.node, 'DELETE', `/servers/${s.id}/backups?file=` + encodeURIComponent(f)); record(c.user.id, s.id, 'deleted backup ' + f); c.json({ ok: true }); });
route('GET', '/api/servers/:id/backups/download', (c) => pipeDownload(c, serverFor(c, c.params.id, 'backups.read'), `/servers/${c.params.id}/backups/download?file=` + encodeURIComponent(c.q.get('file') || '')));

// --- databases (per server, on admin-defined MySQL/MariaDB hosts)
route('GET', '/api/dbhosts', (c) => { needPerm(c, 'settings.manage'); c.json(all('SELECT id,name,host,port,public_host,admin_user FROM dbhosts ORDER BY id').map((h) => ({ ...h, databases: one('SELECT COUNT(*) AS n FROM server_dbs WHERE host_id=?', h.id).n }))); });
route('POST', '/api/dbhosts', async (c) => {
  needPerm(c, 'settings.manage'); const b = await c.body(); const h = { host: str(b.host, 200, 'host'), port: parseInt(b.port) || 3306, admin_user: str(b.admin_user, 80, 'admin user'), admin_pass: enc(String(b.admin_pass || '')) };
  if (!/^[A-Za-z0-9.:_-]+$/.test(h.host)) throw bad('bad host name'); await sqlRun(h, 'SELECT 1');          // prove the credentials work before saving
  const r = exec('INSERT INTO dbhosts(name,host,port,public_host,admin_user,admin_pass) VALUES(?,?,?,?,?,?)', str(b.name, 60, 'name'), h.host, h.port, optStr(b.public_host, 200), h.admin_user, h.admin_pass);
  record(c.user.id, null, `added database host ${b.name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('DELETE', '/api/dbhosts/:id', (c) => { needPerm(c, 'settings.manage'); if (one('SELECT 1 AS x FROM server_dbs WHERE host_id=?', +c.params.id)) throw new HttpError(409, 'databases still exist on this host'); exec('DELETE FROM dbhosts WHERE id=?', +c.params.id); c.json({ ok: true }); });
const dbRow = (sid, id) => { const d = one('SELECT d.*, h.host, h.port, h.public_host, h.admin_user, h.admin_pass FROM server_dbs d JOIN dbhosts h ON h.id=d.host_id WHERE d.id=? AND d.server_id=?', id, sid); if (!d) throw new HttpError(404, 'no such database'); return d; };
route('GET', '/api/servers/:id/databases', (c) => { const s = serverFor(c, c.params.id, 'databases.read'); c.json({ limit: s.db_limit, databases: all('SELECT d.*, h.host, h.port, h.public_host FROM server_dbs d JOIN dbhosts h ON h.id=d.host_id WHERE d.server_id=? ORDER BY d.id', s.id).map((d) => dbOut(d, d)) }); });
route('POST', '/api/servers/:id/databases', async (c) => {
  const s = serverFor(c, c.params.id, 'databases.manage'), b = await c.body(); const h = b.host_id ? one('SELECT * FROM dbhosts WHERE id=?', +b.host_id) : one('SELECT * FROM dbhosts ORDER BY id LIMIT 1');
  if (!h) throw new HttpError(409, 'no database host is configured (an admin can add one in Settings)');
  if (one('SELECT COUNT(*) AS n FROM server_dbs WHERE server_id=?', s.id).n >= s.db_limit) throw new HttpError(409, `database limit reached (${s.db_limit})`);
  const name = `s${s.id}_${rnd(2)}`, user = `u${s.id}_${rnd(2)}`, pass = rnd(16);
  await sqlRun(h, dbCreateSql(name, user, pass));
  const r = exec('INSERT INTO server_dbs(server_id,host_id,db_name,db_user,db_pass,created) VALUES(?,?,?,?,?,?)', s.id, h.id, name, user, enc(pass), Date.now());
  record(c.user.id, s.id, `created database ${name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('POST', '/api/servers/:id/databases/:did/rotate', async (c) => {
  const s = serverFor(c, c.params.id, 'databases.manage'), d = dbRow(s.id, +c.params.did), pass = rnd(16);
  if (!IDENT.test(d.db_user)) throw bad('bad user'); await sqlRun(d, `ALTER USER '${d.db_user}'@'%' IDENTIFIED BY '${pass}'; FLUSH PRIVILEGES;`);
  exec('UPDATE server_dbs SET db_pass=? WHERE id=?', enc(pass), d.id); record(c.user.id, s.id, `rotated password of ${d.db_name}`); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id/databases/:did', async (c) => {
  const s = serverFor(c, c.params.id, 'databases.manage'), d = dbRow(s.id, +c.params.did); await sqlRun(d, dbDropSql(d.db_name, d.db_user));
  exec('DELETE FROM server_dbs WHERE id=?', d.id); record(c.user.id, s.id, `deleted database ${d.db_name}`); c.json({ ok: true });
});

// --- sharing (fine-grained)
const subOut = (r) => ({ id: r.id, username: r.username, permissions: r.permissions ? jparse(r.permissions, []) : LEGACY_SUB });
route('GET', '/api/servers/:id/subusers', (c) => { serverFor(c, c.params.id, 'users.manage'); c.json(all('SELECT u.id,u.username,x.permissions FROM subusers x JOIN users u ON u.id=x.user_id WHERE x.server_id=? ORDER BY u.username', c.params.id).map(subOut)); });
route('POST', '/api/servers/:id/subusers', async (c) => {
  const s = serverFor(c, c.params.id, 'users.manage'), b = await c.body(); const u = one('SELECT id,username,email FROM users WHERE username=?', str(b.username, 32, 'username')); if (!u) throw bad('no such user');
  if (u.id === s.owner_id) throw bad('that user already owns this server'); const perms = cleanPerms(b.permissions || LEGACY_SUB);
  exec('INSERT INTO subusers(server_id,user_id,permissions) VALUES(?,?,?) ON CONFLICT(server_id,user_id) DO UPDATE SET permissions=excluded.permissions', s.id, u.id, JSON.stringify(perms));
  record(c.user.id, s.id, `shared with ${u.username}`); mailLater(u.email, `You now have access to "${s.name}"`, `Hi ${u.username},\n\n${c.user.username} gave you access to the server "${s.name}".\nOpen it here: ${appUrl()}/#/s/${s.id}\n`); c.json({ ok: true });
});
route('PATCH', '/api/servers/:id/subusers/:uid', async (c) => {
  const s = serverFor(c, c.params.id, 'users.manage'); const r = exec('UPDATE subusers SET permissions=? WHERE server_id=? AND user_id=?', JSON.stringify(cleanPerms((await c.body()).permissions)), s.id, +c.params.uid);
  if (!r.changes) throw new HttpError(404, 'that user does not have access'); record(c.user.id, s.id, 'changed shared permissions'); c.json({ ok: true });
});
route('DELETE', '/api/servers/:id/subusers/:uid', (c) => { const s = serverFor(c, c.params.id, 'users.manage'); exec('DELETE FROM subusers WHERE server_id=? AND user_id=?', s.id, +c.params.uid); record(c.user.id, s.id, 'removed a shared user'); c.json({ ok: true }); });

// --- schedules
const SCHED_TYPES = { power: ['start', 'stop', 'restart', 'kill'], command: null, backup: null };
route('GET', '/api/servers/:id/schedules', (c) => { serverFor(c, c.params.id, 'schedules.manage'); c.json(all('SELECT * FROM schedules WHERE server_id=? ORDER BY id', c.params.id)); });
route('POST', '/api/servers/:id/schedules', async (c) => {
  const s = serverFor(c, c.params.id, 'schedules.manage'), b = await c.body(); const every = parseInt(b.every_min);
  if (!(every >= 1 && every <= 525600)) throw bad('interval must be 1-525600 minutes'); if (!(b.type in SCHED_TYPES)) throw bad('bad type');
  const payload = optStr(b.payload, 300); if (SCHED_TYPES[b.type] && !SCHED_TYPES[b.type].includes(payload)) throw bad('bad power action'); if (b.type === 'command' && !payload) throw bad('command is required');
  const keep = Math.min(Math.max(parseInt(b.keep) || 0, 0), 1000);
  exec('INSERT INTO schedules(server_id,name,every_min,type,payload,keep,next_run) VALUES(?,?,?,?,?,?,?)', s.id, str(b.name, 60, 'name'), every, b.type, payload, keep, Date.now() + every * SCHED_MS);
  record(c.user.id, s.id, `added schedule ${b.name}`); c.json({ ok: true }, 201);
});
route('PATCH', '/api/servers/:id/schedules/:sid', async (c) => { serverFor(c, c.params.id, 'schedules.manage'); exec('UPDATE schedules SET enabled=? WHERE id=? AND server_id=?', (await c.body()).enabled ? 1 : 0, +c.params.sid, c.params.id); c.json({ ok: true }); });
route('DELETE', '/api/servers/:id/schedules/:sid', (c) => { serverFor(c, c.params.id, 'schedules.manage'); exec('DELETE FROM schedules WHERE id=? AND server_id=?', +c.params.sid, c.params.id); c.json({ ok: true }); });
async function runSchedules() {
  for (const sc of all('SELECT * FROM schedules WHERE enabled=1 AND next_run<=?', Date.now())) {
    exec('UPDATE schedules SET next_run=? WHERE id=?', Date.now() + sc.every_min * SCHED_MS, sc.id);
    const s = rawServer(sc.server_id); if (!s) continue; const node = getNode(s.node_id);
    try {
      if (sc.type === 'power') { if (sc.payload === 'start' || sc.payload === 'restart') await pushConfig({ ...s, node }); await wings(node, 'POST', `/servers/${s.id}/power`, { action: sc.payload }, { timeout: 60000 }); await setExpected({ ...s, node }, sc.payload); }
      else if (sc.type === 'command') await wings(node, 'POST', `/servers/${s.id}/command`, { command: sc.payload });
      else if (sc.type === 'backup') { await wings(node, 'POST', `/servers/${s.id}/backups`, { label: 'sched' }, { timeout: 3600000 }); if (sc.keep > 0) await pruneBackups(node, s.id, sc.keep); }
      record(null, s.id, `schedule "${sc.name}" ran`);
    } catch (e) { record(null, s.id, `schedule "${sc.name}" failed: ${e.message}`); notify(s.owner_id, `Schedule "${sc.name}" on ${s.name} failed`); }
  }
}
setInterval(() => runSchedules().catch(() => {}), CFG.schedule_check_ms || 15000).unref();

// ============================ server features ============================
// "expected" is what the panel last asked for: a crash is a server that should be running but is not.
async function setExpected(s, action) {
  if (action === 'stop' || action === 'kill') return exec('UPDATE servers SET expected=? WHERE id=?', 'offline', s.id);
  const node = s.node || getNode(s.node_id);
  const live = await wings(node, 'GET', '/servers/' + s.id).catch(() => ({ status: 'offline' }));
  exec('UPDATE servers SET expected=? WHERE id=?', live.status === 'running' ? 'running' : 'offline', s.id);
  if (live.status !== 'running') notify(s.owner_id, `${s.name} did not start. Check its console: a port may be in use or the start command may be wrong.`);
}
const crashLog = new Map();
const alertOwner = (row, subject, text) => { notify(row.owner_id, subject); const o = one('SELECT email FROM users WHERE id=?', row.owner_id); if (o) mailLater(o.email, subject, text); };
const panelLink = (id) => (appUrl() ? `\n${appUrl()}/#/s/${id}\n` : '');
async function monitorTick() {
  for (const row of all('SELECT * FROM servers')) {
    const node = getNode(row.node_id); if (!node) continue;
    const st = await nodeStatuses(node); const live = st && st[row.id]; if (!live) continue;
    if (live.status === 'running' && row.expected !== 'running') exec('UPDATE servers SET expected=? WHERE id=?', 'running', row.id);
    if (live.status !== 'offline' || row.expected !== 'running') continue;
    const recent = (crashLog.get(row.id) || []).filter((t) => Date.now() - t < 3600000);
    if (row.auto_restart && recent.length < 5) {
      recent.push(Date.now()); crashLog.set(row.id, recent);
      try {
        await pushConfig({ ...row, node }); await wings(node, 'POST', `/servers/${row.id}/power`, { action: 'start' }, { timeout: 60000 });
        exec('UPDATE servers SET restarts=restarts+1 WHERE id=?', row.id); record(null, row.id, 'crashed - restarted automatically');
        alertOwner(row, `${row.name} crashed and was restarted`, `"${row.name}" stopped unexpectedly, so Stratus started it again.\nCheck its console for the cause.\n${panelLink(row.id)}`);
      } catch (e) { record(null, row.id, 'crashed - automatic restart failed: ' + e.message); }
    } else {
      exec('UPDATE servers SET expected=? WHERE id=?', 'offline', row.id);
      const why = row.auto_restart ? ' - too many restarts in one hour, not trying again' : '';
      record(null, row.id, 'crashed' + why);
      alertOwner(row, `${row.name} stopped unexpectedly`, `"${row.name}" stopped and is not running.${why}\n${panelLink(row.id)}`);
    }
    nodeCache.delete(node.id);
  }
}
async function sampleTick() {
  const now = Date.now();
  for (const row of all('SELECT id, node_id FROM servers')) {
    const node = getNode(row.node_id); if (!node) continue;
    const live = await wings(node, 'GET', '/servers/' + row.id, undefined, { timeout: 4000 }).catch(() => null); if (!live) continue;
    const on = live.status === 'running';
    exec('INSERT INTO samples(server_id,ts,cpu,mem,disk_mb) VALUES(?,?,?,?,?)', row.id, now, on ? live.cpu || 0 : 0, on ? live.mem || 0 : 0, live.disk ? Math.round(live.disk.used_mb) : 0);
  }
  exec('DELETE FROM samples WHERE ts<?', now - 7 * 864e5); exec('DELETE FROM samples WHERE server_id NOT IN (SELECT id FROM servers)');
}
setInterval(() => monitorTick().catch((e) => console.error('monitor:', e.message)), CFG.monitor_interval_ms || 15000).unref();
setInterval(() => sampleTick().catch((e) => console.error('sampler:', e.message)), CFG.sample_interval_ms || 60000).unref();

// copy a server's files between two nodes through a backup archive (the source must be stopped)
async function moveFiles(srcNode, srcId, dstNode, dstId) {
  const made = await wings(srcNode, 'POST', `/servers/${srcId}/backups`, { label: 'move' }, { timeout: 3600000 });
  const q = encodeURIComponent(made.file);
  try {
    const r = await wings(srcNode, 'GET', `/servers/${srcId}/backups/download?file=${q}`, undefined, { raw: true, timeout: 3600000 });
    if (!r.ok) throw new HttpError(502, 'could not read the archive on the source node');
    const put = await fetch(`${dstNode.url}/servers/${dstId}/upload?path=&name=.stratus-import.tar.gz`, { method: 'PUT', headers: { Authorization: 'Bearer ' + dstNode.token },
      body: r.body, duplex: 'half', signal: AbortSignal.timeout(3600000) }).catch(() => null);
    if (!put || !put.ok) throw new HttpError(502, 'could not send the files to the target node');
    await wings(dstNode, 'POST', `/servers/${dstId}/extract`, { file: '.stratus-import.tar.gz' }, { timeout: 3600000 });
  } finally { await wings(srcNode, 'DELETE', `/servers/${srcId}/backups?file=${q}`).catch(() => {}); }
}
const liveStatus = (s) => wings(s.node, 'GET', '/servers/' + s.id).then((x) => x.status, () => 'unknown');

route('GET', '/api/servers/:id/history', (c) => {
  const s = serverFor(c, c.params.id); const hours = Math.min(Math.max(+c.q.get('hours') || 24, 1), 168);
  const rows = all('SELECT ts,cpu,mem FROM samples WHERE server_id=? AND ts>=? ORDER BY ts', s.id, Date.now() - hours * 36e5);
  const step = Math.max(1, Math.ceil(rows.length / 600)); c.json({ hours, memory: s.memory, points: rows.filter((_, i) => i % step === 0) });
});
route('POST', '/api/servers/:id/autorestart', async (c) => {
  const s = serverFor(c, c.params.id, 'owner'); const on = (await c.body()).enabled ? 1 : 0;
  exec('UPDATE servers SET auto_restart=? WHERE id=?', on, s.id); record(c.user.id, s.id, 'auto-restart ' + (on ? 'on' : 'off')); c.json({ ok: true });
});
route('POST', '/api/servers/:id/clone', async (c) => {
  needPerm(c, 'servers.all'); const src = serverFor(c, c.params.id, 'owner'); const b = await c.body();
  if ((await liveStatus(src)) !== 'offline') throw new HttpError(409, 'stop the server before cloning it');
  const name = str(b.name, 60, 'name'); const node = b.node_id ? getNode(+b.node_id) : src.node; if (!node) throw bad('pick a node');
  const id = rnd(5), alloc = one('SELECT * FROM allocations WHERE node_id=? AND server_id IS NULL ORDER BY port LIMIT 1', node.id);
  const row = { id, name, owner_id: src.owner_id, node_id: node.id, egg_id: src.egg_id, memory: src.memory, cmd: src.cmd, image: src.image, stop_cmd: src.stop_cmd, env: src.env, alloc_id: alloc ? alloc.id : null, db_limit: src.db_limit, created: Date.now() };
  const cols = Object.keys(row);
  tx(() => { exec(`INSERT INTO servers(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((k) => row[k])); if (alloc) exec('UPDATE allocations SET server_id=? WHERE id=?', id, alloc.id); });
  try { await pushConfig({ ...row, node }); await moveFiles(src.node, src.id, node, id); }
  catch (e) { await wings(node, 'DELETE', `/servers/${id}?purge=1`).catch(() => {}); exec('DELETE FROM servers WHERE id=?', id); throw e; }
  record(c.user.id, id, `cloned from ${src.name}`); notify(c.user.id, `Cloned ${src.name} to ${name}`); c.json({ id }, 201);
});
async function moveServer(s, target, actorId) {
  if (!target) throw bad('pick a target node');
  if (target.id === s.node_id) throw bad('the server is already on that node');
  if (target.maintenance) throw new HttpError(409, `${target.name} is in maintenance mode`);
  if ((await liveStatus(s)) !== 'offline') throw new HttpError(409, 'stop the server before moving it');
  const oldAllocs = all('SELECT id FROM allocations WHERE server_id=?', s.id).map((x) => x.id), oldPrimary = s.alloc_id, oldNode = s.node;
  const alloc = one('SELECT * FROM allocations WHERE node_id=? AND server_id IS NULL ORDER BY port LIMIT 1', target.id);
  const claim = (nodeId, primary, ids) => tx(() => { exec('UPDATE allocations SET server_id=NULL WHERE server_id=?', s.id); for (const a of ids) exec('UPDATE allocations SET server_id=? WHERE id=?', s.id, a); exec('UPDATE servers SET node_id=?, alloc_id=? WHERE id=?', nodeId, primary, s.id); });
  claim(target.id, alloc ? alloc.id : null, alloc ? [alloc.id] : []);
  try { await pushConfig({ ...rawServer(s.id), node: target }); await moveFiles(oldNode, s.id, target, s.id); }
  catch (e) { claim(oldNode.id, oldPrimary, oldAllocs); await wings(target, 'DELETE', `/servers/${s.id}?purge=1`).catch(() => {}); throw e; }
  await wings(oldNode, 'DELETE', `/servers/${s.id}?purge=1`).catch(() => {});
  record(actorId, s.id, `moved to node ${target.name}`); notify(actorId, `Moved ${s.name} to ${target.name}`);
  return { released_ports: Math.max(0, oldAllocs.length - 1) };
}
route('POST', '/api/servers/:id/transfer', async (c) => {
  needPerm(c, 'servers.all'); const s = serverFor(c, c.params.id, 'owner');
  const r = await moveServer(s, getNode(+(await c.body()).node_id), c.user.id); c.json({ ok: true, ...r });
});

// ---- node maintenance: no new servers land on it, and drain moves everything off it
route('PUT', '/api/nodes/:id/maintenance', async (c) => {
  needPerm(c, 'nodes.manage'); const n = getNode(+c.params.id); if (!n) throw new HttpError(404, 'no such node');
  const on = (await c.body()).on ? 1 : 0; exec('UPDATE nodes SET maintenance=? WHERE id=?', on, n.id);
  record(c.user.id, null, `${on ? 'put' : 'took'} ${n.name} ${on ? 'into' : 'out of'} maintenance`); c.json({ ok: true, maintenance: !!on });
});
route('POST', '/api/nodes/:id/drain', async (c) => {
  needPerm(c, 'nodes.manage'); const n = getNode(+c.params.id); if (!n) throw new HttpError(404, 'no such node');
  const b = await c.body(); exec('UPDATE nodes SET maintenance=1 WHERE id=?', n.id);
  let target = b.target_id ? getNode(+b.target_id) : null;
  if (!target) { for (const t of listNodes()) if (t.id !== n.id && !t.maintenance && await wings(t, 'GET', '/health', undefined, { timeout: 3000 }).then(() => true, () => false)) { target = t; break; } }
  if (!target) throw new HttpError(409, 'no other node is available to take the servers');
  const results = [];
  for (const row of all('SELECT s.*, u.username AS owner FROM servers s JOIN users u ON u.id=s.owner_id WHERE s.node_id=? ORDER BY s.name', n.id)) {
    const s = { ...row, node: n };
    try {
      if ((await liveStatus(s)) === 'running') { await wings(n, 'POST', `/servers/${s.id}/power`, { action: 'stop' }, { timeout: 60000 }); await setExpected(s, 'stop'); }
      await moveServer(s, target, c.user.id); results.push({ server: row.name, ok: true, to: target.name });
    } catch (e) { results.push({ server: row.name, ok: false, error: e.message }); }
  }
  record(c.user.id, null, `drained ${n.name} to ${target.name}`); c.json({ target: target.name, results });
});

// ============================ per-server limits ============================
// cpu_limit: percent of one core (100 = one core, 0 = unlimited). Enforced by Docker (--cpus) only.
// disk_limit: MB of files in the server folder. Enforced on panel writes, uploads and imports, and by a Wings watchdog that stops the server.
// pids_limit: max processes. Docker (--pids-limit), or the Wings watchdog without Docker.
function limitsFrom(b, cur) {
  const pick = (k, max) => {
    if (b[k] === undefined || b[k] === null || b[k] === '') return cur[k] || 0;
    const v = Number(b[k]); if (!Number.isInteger(v) || v < 0 || v > max) throw bad(`${k.replace('_', ' ')} must be a whole number from 0 to ${max}`); return v;
  };
  return { cpu_limit: pick('cpu_limit', 10000), disk_limit: pick('disk_limit', 10000000), pids_limit: pick('pids_limit', 100000) };
}

// ============================ panel & account features ============================
const GLOBAL_PERMS = [['servers.create', 'Create servers'], ['servers.all', 'Full control of every server'], ['nodes.manage', 'Manage nodes and ports'],
  ['eggs.manage', 'Manage eggs and nests'], ['users.manage', 'Create and edit users'], ['settings.manage', 'Change panel settings and database hosts'], ['activity.all', "See everyone's activity"]];
const GP = new Set(GLOBAL_PERMS.map((x) => x[0]));
function groupPermSet(uid) { const out = new Set(); for (const r of all('SELECT g.perms FROM user_group_members m JOIN user_groups g ON g.id=m.group_id WHERE m.user_id=?', uid)) for (const p of jparse(r.perms, [])) out.add(p); return out; }
function hasGlobal(u, perm) { return u.role === 'admin' || groupPermSet(u.id).has(perm); }
const globalPermsOf = (u) => (u.role === 'admin' ? GLOBAL_PERMS.map((x) => x[0]) : [...groupPermSet(u.id)]);
function needPerm(c, perm) { if (!hasGlobal(c.user, perm)) throw new HttpError(403, `you need the "${perm}" permission (ask an admin)`); }
const logLogin = (uid, c, ok) => {
  exec('INSERT INTO login_log(user_id,ts,ip,agent,ok) VALUES(?,?,?,?,?)', uid, Date.now(), String(c.ip).slice(0, 64), String(c.req.headers['user-agent'] || '').slice(0, 160), ok ? 1 : 0);
  exec('DELETE FROM login_log WHERE user_id=? AND id NOT IN (SELECT id FROM login_log WHERE user_id=? ORDER BY id DESC LIMIT 100)', uid, uid);
};
const normCode = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function makeRecoveryCodes(uid) {
  exec('DELETE FROM recovery_codes WHERE user_id=?', uid); const codes = [];
  for (let i = 0; i < 8; i++) { const c = rnd(5); const f = c.slice(0, 5) + '-' + c.slice(5, 10); codes.push(f); exec('INSERT INTO recovery_codes(user_id,hash,used) VALUES(?,?,0)', uid, sha(normCode(f))); }
  return codes;
}
function useRecovery(uid, code) {
  if (!normCode(code)) return false;
  const r = exec('UPDATE recovery_codes SET used=1 WHERE user_id=? AND hash=? AND used=0', uid, sha(normCode(code)));
  if (!r.changes) return false;
  notify(uid, 'A recovery code was used to sign in. If that was not you, change your password and generate new codes.'); return true;
}
const HOOK_RE = { discord: /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\S+$/, slack: /^https:\/\/hooks\.slack\.com\/services\/\S+$/ };
const maskUrl = (u) => { try { return new URL(u).host + ' / ...' + u.slice(-6); } catch { return '...'; } };
function sendHook(w, text) {
  const msg = '🔔 Stratus: ' + String(text).replace(/@/g, '@\u200b');             // no @everyone pings from panel text
  const body = JSON.stringify(w.kind === 'slack' ? { text: msg } : { content: msg });
  fetch(w.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(8000) }).catch((e) => console.error('webhook failed:', e.message));
}
function notify(uid, text) {
  if (!uid) return;
  exec('INSERT INTO notifications(user_id,ts,text,read) VALUES(?,?,?,0)', uid, Date.now(), String(text).slice(0, 300));
  exec('DELETE FROM notifications WHERE user_id=? AND id NOT IN (SELECT id FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 200)', uid, uid);
  for (const w of all('SELECT * FROM webhooks WHERE user_id=?', uid)) sendHook(w, text);
}
route('GET', '/api/global-perms', (c) => c.json(GLOBAL_PERMS.map(([key, label]) => ({ key, label }))));
route('GET', '/api/notifications', (c) => c.json({ unread: one('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read=0', c.user.id).n,
  items: all('SELECT id,ts,text,read FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', c.user.id) }));
route('POST', '/api/notifications/read', (c) => { exec('UPDATE notifications SET read=1 WHERE user_id=?', c.user.id); c.json({ ok: true }); });
route('GET', '/api/webhooks', (c) => c.json(all('SELECT id,kind,url FROM webhooks WHERE user_id=? ORDER BY id', c.user.id).map((w) => ({ id: w.id, kind: w.kind, masked: maskUrl(w.url) }))));
route('POST', '/api/webhooks', async (c) => {
  const b = await c.body(), kind = b.kind === 'slack' ? 'slack' : 'discord', url = optStr(b.url, 300);
  if (!HOOK_RE[kind].test(url)) throw bad(kind === 'slack' ? 'use a Slack Incoming Webhook address (https://hooks.slack.com/services/...)' : 'use a Discord webhook address (https://discord.com/api/webhooks/...)');
  if (one('SELECT COUNT(*) AS n FROM webhooks WHERE user_id=?', c.user.id).n >= 5) throw bad('at most 5 webhooks');
  exec('INSERT INTO webhooks(user_id,kind,url) VALUES(?,?,?)', c.user.id, kind, url); c.json({ ok: true }, 201);
});
route('DELETE', '/api/webhooks/:id', (c) => { exec('DELETE FROM webhooks WHERE id=? AND user_id=?', +c.params.id, c.user.id); c.json({ ok: true }); });
route('POST', '/api/webhooks/:id/test', (c) => { const w = one('SELECT * FROM webhooks WHERE id=? AND user_id=?', +c.params.id, c.user.id); if (!w) throw new HttpError(404, 'no such webhook'); sendHook(w, 'Test message: webhooks are working.'); c.json({ ok: true }); });
route('GET', '/api/groups', (c) => { needAdmin(c); c.json(all('SELECT * FROM user_groups ORDER BY name').map((g) => ({ id: g.id, name: g.name, perms: jparse(g.perms, []), max_servers: g.max_servers, max_memory: g.max_memory, max_disk: g.max_disk,
  members: all('SELECT u.username FROM user_group_members m JOIN users u ON u.id=m.user_id WHERE m.group_id=? ORDER BY u.username', g.id).map((x) => x.username) }))); });
route('POST', '/api/groups', async (c) => {
  needAdmin(c); const b = await c.body(), name = str(b.name, 40, 'name'), perms = [...new Set(Array.isArray(b.perms) ? b.perms.map(String) : [])];
  for (const p of perms) if (!GP.has(p)) throw bad('unknown permission: ' + p);
  if (one('SELECT 1 AS x FROM user_groups WHERE name=?', name)) throw new HttpError(409, 'a group with that name exists');
  const q = quotaFrom(b, null);
  const r = exec('INSERT INTO user_groups(name,perms,max_servers,max_memory,max_disk) VALUES(?,?,?,?,?)', name, JSON.stringify(perms), q.max_servers, q.max_memory, q.max_disk); record(c.user.id, null, `created group ${name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('DELETE', '/api/groups/:id', (c) => { needAdmin(c); exec('DELETE FROM user_groups WHERE id=?', +c.params.id); c.json({ ok: true }); });
route('POST', '/api/groups/:id/members', async (c) => {
  needAdmin(c); const u = one('SELECT id FROM users WHERE username=?', str((await c.body()).username, 32, 'username')); if (!u) throw bad('no such user');
  exec('INSERT OR IGNORE INTO user_group_members(group_id,user_id) VALUES(?,?)', +c.params.id, u.id); c.json({ ok: true });
});
route('DELETE', '/api/groups/:id/members/:uid', (c) => { needAdmin(c); exec('DELETE FROM user_group_members WHERE group_id=? AND user_id=?', +c.params.id, +c.params.uid); c.json({ ok: true }); });
route('GET', '/api/account/logins', (c) => c.json(all('SELECT ts,ip,agent,ok FROM login_log WHERE user_id=? ORDER BY id DESC LIMIT 30', c.user.id)), { sessionOnly: true });
route('POST', '/api/account/recovery/regenerate', async (c) => {
  const u = one('SELECT * FROM users WHERE id=?', c.user.id), b = await c.body();
  if (!(await checkPw(String(b.password || ''), u.pass))) throw new HttpError(403, 'password is wrong');
  if (!u.totp_on) throw bad('turn on 2FA first'); const codes = makeRecoveryCodes(u.id); record(u.id, null, 'generated new recovery codes'); c.json({ codes });
}, { sessionOnly: true });

// ============================ tags, players, alerts, idle stop, bulk, catalog ============================
function metaFrom(b, cur) {
  let tags = cur.tags ? jparse(cur.tags, []) : [];
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length > 8) throw bad('tags must be a list of at most 8');
    tags = b.tags.map((t) => String(t).trim().toLowerCase()); for (const t of tags) if (!/^[a-z0-9][a-z0-9-]{0,19}$/.test(t)) throw bad(`bad tag "${t}" (letters, digits and dashes, max 20)`);
    tags = [...new Set(tags)];
  }
  const qt = b.query_type !== undefined ? String(b.query_type) : (cur.query_type || '');
  if (!['', 'minecraft', 'source'].includes(qt)) throw bad('query type must be none, minecraft or source');
  const idle = b.idle_minutes !== undefined ? Number(b.idle_minutes) : Number(cur.idle_minutes || 0);
  if (!Number.isInteger(idle) || idle < 0 || idle > 10080) throw bad('idle minutes must be 0 (off) to 10080');
  return { tags: JSON.stringify(tags), join_info: b.join_info !== undefined ? optStr(b.join_info, 200) : (cur.join_info || ''), query_type: qt, idle_minutes: idle };
}

// --- player counts (Minecraft Server List Ping and Source A2S_INFO, implemented directly on sockets)
const dgram = require('node:dgram');
function varint(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
function readVarint(buf, off) { let n = 0, shift = 0, i = off; for (;;) { const b = buf[i++]; if (b === undefined) throw new Error('short'); n |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; if (shift > 35) throw new Error('bad varint'); } return { value: n, next: i }; }
function minecraftStatus(host, port, timeout = 4000) {
  return new Promise((res, rej) => {
    const sock = net.connect({ host, port }); let buf = Buffer.alloc(0); const t = setTimeout(() => { sock.destroy(); rej(new Error('timeout')); }, timeout);
    const str = (x) => { const b = Buffer.from(x, 'utf8'); return Buffer.concat([varint(b.length), b]); };
    sock.on('connect', () => {
      const port16 = Buffer.alloc(2); port16.writeUInt16BE(port);
      const hs = Buffer.concat([varint(0), varint(767), str(host), port16, varint(1)]);
      sock.write(Buffer.concat([varint(hs.length), hs, Buffer.from([1, 0])]));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        const len = readVarint(buf, 0); if (buf.length < len.next + len.value) return;
        const pkt = buf.subarray(len.next, len.next + len.value), id = readVarint(pkt, 0), sl = readVarint(pkt, id.next);
        const json = JSON.parse(pkt.subarray(sl.next, sl.next + sl.value).toString('utf8'));
        clearTimeout(t); sock.destroy(); res({ online: Number(json.players.online), max: Number(json.players.max) });
      } catch (e) { if (!/short/.test(e.message) && !(e instanceof RangeError)) { clearTimeout(t); sock.destroy(); rej(e); } }
    });
    sock.on('error', (e) => { clearTimeout(t); rej(e); });
  });
}
function sourceInfo(host, port, timeout = 3000) {
  return new Promise((res, rej) => {
    const sock = dgram.createSocket('udp4'), req = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]), Buffer.from('Source Engine Query\0')]);
    const done = (fn, v) => { clearTimeout(t); try { sock.close(); } catch {} fn(v); };
    const t = setTimeout(() => done(rej, new Error('timeout')), timeout);
    sock.on('message', (m) => {
      if (m.length >= 9 && m[4] === 0x41) return sock.send(Buffer.concat([req, m.subarray(5, 9)]), port, host);   // challenge: answer it
      if (m.length >= 6 && m[4] === 0x49) {
        try {
          let o = 6; for (let k = 0; k < 4; k++) o = m.indexOf(0, o) + 1;   // name, map, folder, game
          o += 2; done(res, { online: m[o], max: m[o + 1] });
        } catch (e) { done(rej, e); }
      }
    });
    sock.on('error', (e) => done(rej, e));
    sock.send(req, port, host, (e) => { if (e) done(rej, e); });
  });
}
const emptySince = new Map(), alertSent = new Map();
const IDLE_MS = CFG.idle_unit_ms || 60000;   // one 'idle minute' (shorter only in tests)
const nodeHost = (node) => new URL(node.url).hostname;
async function playersOf(node, s) {
  const a = one('SELECT ip,port FROM allocations WHERE id=?', s.alloc_id); if (!a) throw new Error('no port');
  const host = nodeHost(node); return s.query_type === 'minecraft' ? minecraftStatus(host, a.port) : sourceInfo(host, a.port);
}
async function queryTick() {
  for (const row of all("SELECT * FROM servers WHERE query_type<>''")) {
    const node = getNode(row.node_id); if (!node) continue;
    const st = await nodeStatuses(node); const live = st && st[row.id];
    if (!live || live.status !== 'running') { exec("UPDATE servers SET players='' WHERE id=?", row.id); emptySince.delete(row.id); continue; }
    let online = null;
    try { const p = await playersOf(node, row); online = p.online; exec('UPDATE servers SET players=? WHERE id=?', `${p.online}/${p.max}`, row.id); }
    catch { exec("UPDATE servers SET players='?' WHERE id=?", row.id); }
    if (online === null || !row.idle_minutes) { emptySince.delete(row.id); continue; }
    if (online > 0) { emptySince.delete(row.id); continue; }
    const since = emptySince.get(row.id) || Date.now(); emptySince.set(row.id, since);
    if (Date.now() - since >= row.idle_minutes * IDLE_MS) {
      await wings(node, 'POST', `/servers/${row.id}/power`, { action: 'stop' }, { timeout: 60000 }).catch(() => {});
      exec('UPDATE servers SET expected=? WHERE id=?', 'offline', row.id); emptySince.delete(row.id);
      record(null, row.id, `stopped after ${row.idle_minutes} minutes with no players`);
      notify(row.owner_id, `${row.name} was stopped because nobody was online for ${row.idle_minutes} minutes.`);
    }
  }
}
// --- resource alerts (once per 6 hours per kind)
function alertOnce(id, kind, ownerId, text) {
  const key = id + ':' + kind, last = alertSent.get(key) || 0;
  if (Date.now() - last < 6 * 36e5) return; alertSent.set(key, Date.now()); notify(ownerId, text);
}
async function resourceTick() {
  for (const row of all('SELECT * FROM servers')) {
    const node = getNode(row.node_id); if (!node) continue;
    const live = await wings(node, 'GET', '/servers/' + row.id, undefined, { timeout: 4000 }).catch(() => null);
    if (!live || live.status !== 'running') continue;
    if (row.disk_limit && live.disk && live.disk.limit_mb) {
      const pct = Math.round(live.disk.used_mb / live.disk.limit_mb * 100);
      if (pct >= 90) alertOnce(row.id, 'disk', row.owner_id, `${row.name} is using ${pct}% of its disk limit (${live.disk.used_mb} of ${live.disk.limit_mb} MB).`);
    }
    if (row.memory && live.mem >= row.memory * 0.95) alertOnce(row.id, 'memory', row.owner_id, `${row.name} is using ${live.mem} of ${row.memory} MB of memory (95% or more).`);
  }
}
setInterval(() => queryTick().catch((e) => console.error('players:', e.message)), CFG.query_interval_ms || 60000).unref();
setInterval(() => resourceTick().catch((e) => console.error('alerts:', e.message)), CFG.alert_interval_ms || 60000).unref();

// --- bulk actions (each server is checked on its own; one failure does not stop the rest)
route('POST', '/api/servers/bulk', async (c) => {
  const b = await c.body(); const ids = Array.isArray(b.ids) ? b.ids.slice(0, 100).map(String) : [], action = String(b.action || '');
  if (!['start', 'stop', 'restart', 'kill', 'backup'].includes(action)) throw bad('bad action');
  const results = [];
  for (const id of ids) {
    try {
      if (action === 'backup') { const s = serverFor(c, id, 'backups.create'); await wings(s.node, 'POST', `/servers/${s.id}/backups`, { label: 'bulk' }, { timeout: 3600000 }); record(c.user.id, s.id, 'bulk backup'); }
      else {
        const s = serverFor(c, id, 'power.' + action);
        if (action === 'start' || action === 'restart') await pushConfig(s);
        await wings(s.node, 'POST', `/servers/${s.id}/power`, { action }, { timeout: 60000 }); await setExpected(s, action); record(c.user.id, s.id, `bulk ${action}`);
      }
      results.push({ id, ok: true });
    } catch (e) { results.push({ id, ok: false, error: e.message }); }
  }
  c.json({ results });
});

// --- software catalog: Paper, Fabric and Modrinth. Versions are read from the vendors' public APIs;
// downloads are checksummed by Wings before they are kept.
const CAT = () => ({ paper: 'https://api.papermc.io', fabric: 'https://meta.fabricmc.net', modrinth: 'https://api.modrinth.com', ...(CFG.catalog_base || {}) });
async function catGet(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Stratus-Panel/2.0' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new HttpError(502, `the software catalog answered HTTP ${r.status}`); return r.json();
}
route('GET', '/api/catalog/paper', async (c) => { const p = await catGet(`${CAT().paper}/v2/projects/paper`); c.json({ versions: p.versions.slice(-25).reverse() }); });
route('GET', '/api/catalog/fabric', async (c) => {
  const C = CAT(), [game, loader, inst] = await Promise.all([catGet(`${C.fabric}/v2/versions/game`), catGet(`${C.fabric}/v2/versions/loader`), catGet(`${C.fabric}/v2/versions/installer`)]);
  c.json({ game: game.filter((g) => g.stable).slice(0, 25).map((g) => g.version), loader: loader[0].version, installer: inst.find((x) => x.stable).version });
});
route('GET', '/api/catalog/modrinth/search', async (c) => {
  const q = optStr(c.q.get('q'), 80), kind = c.q.get('kind') === 'mod' ? 'mod' : 'plugin', loader = c.q.get('loader') || (kind === 'plugin' ? 'paper' : 'fabric'), game = optStr(c.q.get('game'), 12);
  const facets = [[`project_type:${kind === 'plugin' ? 'plugin' : 'mod'}`], [`categories:${loader}`]]; if (game) facets.push([`versions:${game}`]);
  const r = await catGet(`${CAT().modrinth}/v2/search?query=${encodeURIComponent(q)}&limit=12&facets=${encodeURIComponent(JSON.stringify(facets))}`);
  c.json({ hits: r.hits.map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, downloads: h.downloads })) });
});
route('GET', '/api/catalog/modrinth/versions', async (c) => {
  const id = optStr(c.q.get('id'), 40), loader = c.q.get('loader') || 'paper', game = optStr(c.q.get('game'), 12);
  let url = `${CAT().modrinth}/v2/project/${encodeURIComponent(id)}/version?loaders=${encodeURIComponent(JSON.stringify([loader]))}`; if (game) url += `&game_versions=${encodeURIComponent(JSON.stringify([game]))}`;
  const vs = await catGet(url); c.json({ versions: vs.slice(0, 8).map((v) => ({ id: v.id, name: v.name, version: v.version_number, game_versions: v.game_versions })) });
});
route('POST', '/api/servers/:id/catalog-install', async (c) => {
  const s = serverFor(c, c.params.id, 'files.write'), b = await c.body(), C = CAT(); let downloads, modMeta = null;
  if (b.kind === 'paper') {
    const v = optStr(b.version, 12); const meta = await catGet(`${C.paper}/v2/projects/paper/versions/${encodeURIComponent(v)}`);
    const build = meta.builds[meta.builds.length - 1]; const info = await catGet(`${C.paper}/v2/projects/paper/versions/${encodeURIComponent(v)}/builds/${build}`);
    const file = info.downloads.application;
    downloads = [{ url: `${C.paper}/v2/projects/paper/versions/${encodeURIComponent(v)}/builds/${build}/downloads/${file.name}`, path: 'server.jar', hash: { algo: 'sha256', value: file.sha256 } }];
  } else if (b.kind === 'fabric') {
    const game = optStr(b.game, 12), loader = await catGet(`${C.fabric}/v2/versions/loader`), inst = await catGet(`${C.fabric}/v2/versions/installer`);
    // Fabric's launcher endpoint does not publish a checksum, so this file is not verified (see README).
    downloads = [{ url: `${C.fabric}/v2/versions/loader/${encodeURIComponent(game)}/${encodeURIComponent(loader[0].version)}/${encodeURIComponent(inst.find((x) => x.stable).version)}/server/jar`, path: 'server.jar' }];
  } else if (b.kind === 'modrinth') {
    const plan = await modrinthPlan(C, optStr(b.version_id, 40), b.folder === 'mods' ? 'mods' : 'plugins'); downloads = plan.downloads; modMeta = plan.meta;
  } else throw bad('kind must be paper, fabric or modrinth');
  await wings(s.node, 'POST', `/servers/${s.id}/install`, { downloads }, { timeout: 1800000 });
  if (modMeta) recordMod(s.id, modMeta);
  record(c.user.id, s.id, `installed ${b.kind} ${b.version || b.version_id || ''}`.trim()); c.json({ ok: true, files: downloads.map((d) => d.path) });
});

// ============================ SFTP (OpenSSH) ============================
// All privileged work happens in stratus-sftp-helper, run through sudo with fixed arguments.
// The password goes to the helper on stdin and is shown to the user once; the panel does not store it.
// SFTP actions run on the server's own node: Wings asks its root helper. The password travels to that node in the request
// (use HTTPS for remote nodes, see README).
const runSftp = (node, action, id, password) => wings(node, 'POST', `/servers/${id}/sftp`, { action, password }, { timeout: 60000 });
const sftpHost = (node) => CFG.sftp_host || new URL(node.url).hostname;
route('POST', '/api/servers/:id/sftp', async (c) => {
  const s = serverFor(c, c.params.id, 'sftp.access');
  const password = crypto.randomBytes(18).toString('base64url');   // 24 characters, no spaces or colons
  await runSftp(s.node, 'enable', s.id); await runSftp(s.node, 'setpass', s.id, password);
  record(c.user.id, s.id, 'created or reset the SFTP login'); c.json({ username: 'sf' + s.id, password, host: sftpHost(s.node), port: CFG.sftp_port || 22 });
});
route('DELETE', '/api/servers/:id/sftp', async (c) => {
  const s = serverFor(c, c.params.id, 'sftp.access'); await runSftp(s.node, 'disable', s.id);
  record(c.user.id, s.id, 'turned off SFTP login'); c.json({ ok: true });
});

// ============================ Discord bot (built in) ============================
// Slash commands arrive as signed HTTP requests to /api/discord/interactions (Ed25519, checked here).
// The live status panel is one message the bot edits on a timer. No gateway connection or extra packages are needed.
const DISCORD_API = () => CFG.discord_api || 'https://discord.com/api/v10';
const discordKeyHex = () => getSetting('discord_public_key');
const discordToken = () => { const t = getSetting('discord_token'); return t ? dec(t) : ''; };
async function discordCall(method, p, body) {
  const token = discordToken(); if (!token) throw new HttpError(409, 'the Discord bot token is not set');
  const r = await fetch(DISCORD_API() + p, { method, headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
  if (r.status === 204) return null; const j = await r.json().catch(() => null);
  if (!r.ok) throw new HttpError(502, 'Discord said: ' + ((j && (j.message || j.error)) || 'HTTP ' + r.status));
  return j;
}
const BOT_COMMANDS = [
  { name: 'servers', description: 'List the servers you can access' },
  { name: 'status', description: 'Show one server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'start', description: 'Start a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'stop', description: 'Stop a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'restart', description: 'Restart a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'players', description: 'Player count of a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'join', description: 'Join information for a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'link', description: 'Link your panel account (code from the panel Account page)', options: [{ type: 3, name: 'code', description: '6-digit code', required: true }] },
  { name: 'unlink', description: 'Unlink your panel account' },
  { name: 'help', description: 'Show the commands' },
  { name: 'kill', description: '(admin) Force-stop a server', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'backup', description: '(admin) Back up a server now', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }] },
  { name: 'command', description: '(admin) Send a console command', options: [{ type: 3, name: 'server', description: 'Server name or id', required: true }, { type: 3, name: 'text', description: 'Command text', required: true }] },
  { name: 'nodes', description: '(admin) Node health' },
];
async function registerCommands() {
  const app = getSetting('discord_app_id'); if (!app) throw new HttpError(409, 'the application id is not set');
  const guild = getSetting('discord_guild');
  const p = guild ? `/applications/${app}/guilds/${guild}/commands` : `/applications/${app}/commands`;
  await discordCall('PUT', p, BOT_COMMANDS); setSetting('discord_registered', new Date().toISOString()); return BOT_COMMANDS.length;
}
// the signature check: Discord signs timestamp + raw body with the application's Ed25519 key
function verifyDiscord(raw, sig, ts, hex) {
  if (!sig || !ts || !hex || !/^[0-9a-f]{64}$/i.test(hex) || !/^[0-9a-f]+$/i.test(sig)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(ts + raw), key, Buffer.from(sig, 'hex'));
}
const rawBody = (req) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > 262144) { no(new HttpError(413, 'too large')); req.destroy(); } else ch.push(d); }); req.on('end', () => ok(Buffer.concat(ch).toString('utf8'))); req.on('error', no); });
const linkedUser = (discordId) => one('SELECT u.id,u.username,u.role FROM discord_links l JOIN users u ON u.id=l.user_id WHERE l.discord_id=? AND l.linked=1', discordId);
// server lookup with the same access rules as the panel (owner, admin, sharing and group permissions)
function accessServer(u, key, perm) {
  const s = one('SELECT s.*, n.name AS node_name, n.url AS node_url, n.token AS node_token, u.username AS owner FROM servers s JOIN nodes n ON n.id=s.node_id JOIN users u ON u.id=s.owner_id WHERE s.id=? OR s.name=? COLLATE NOCASE', key, key);
  if (!s) throw new HttpError(404, `no server called "${key}"`);
  if (!(hasGlobal(u, 'servers.all') || s.owner_id === u.id)) {
    const sub = one('SELECT permissions FROM subusers WHERE server_id=? AND user_id=?', s.id, u.id);
    if (!sub) throw new HttpError(404, `no server called "${key}"`);
    const perms = sub.permissions ? jparse(sub.permissions, []) : LEGACY_SUB;
    if (perm && !perms.includes(perm)) throw new HttpError(403, `you do not have the "${perm}" permission on ${s.name}`);
  }
  s.node = getNode(s.node_id); return s;
}
async function botPower(u, key, action) {
  const s = accessServer(u, key, 'power.' + action);
  if (action === 'start' || action === 'restart') await pushConfig(s);
  await wings(s.node, 'POST', `/servers/${s.id}/power`, { action }, { timeout: 60000 }); await setExpected(s, action);
  record(u.id, s.id, `discord: ${action}`); return `${action} sent to **${s.name}**.`;
}
async function serverLine(s) {
  const live = await wings(s.node, 'GET', '/servers/' + s.id, undefined, { timeout: 4000 }).catch(() => ({ status: 'unknown', mem: 0 }));
  return `${live.status === 'running' ? '🟢' : live.status === 'offline' ? '🔴' : '🟡'} **${s.name}** · ${live.status} · ${live.mem || 0}/${s.memory} MB${s.players ? ' · players ' + s.players : ''}`;
}
async function runBotCommand(name, opts, u) {
  const ADMIN = ['kill', 'backup', 'command', 'nodes'];
  if (ADMIN.includes(name) && u.role !== 'admin') throw new HttpError(403, 'that command is for admins');
  if (name === 'help') return 'Commands: `/servers` `/status` `/start` `/stop` `/restart` `/players` `/join` `/link` `/unlink`' + '\nAdmins also: `/kill` `/backup` `/command` `/nodes`.';
  if (name === 'servers') {
    const rows = u.role === 'admin' || hasGlobal(u, 'servers.all') ? all('SELECT id FROM servers ORDER BY name') : all('SELECT id FROM servers WHERE owner_id=? OR id IN (SELECT server_id FROM subusers WHERE user_id=?) ORDER BY name', u.id, u.id);
    if (!rows.length) return 'You have no servers yet.';
    const lines = []; for (const r of rows) lines.push(await serverLine(accessServer(u, r.id)));
    return lines.join('\n').slice(0, 1900);
  }
  if (name === 'status') return serverLine(accessServer(u, opts.server, 'console.read'));
  if (['start', 'stop', 'restart', 'kill'].includes(name)) return botPower(u, opts.server, name);
  if (name === 'players') { const s = accessServer(u, opts.server); return s.players ? `**${s.name}**: players ${s.players}` : `**${s.name}** has no player count (set one in its settings).`; }
  if (name === 'join') { const s = accessServer(u, opts.server); return s.join_info ? `**${s.name}**: ${s.join_info}` : `**${s.name}** has no join info.`; }
  if (name === 'backup') { const s = accessServer(u, opts.server, 'backups.create'); await wings(s.node, 'POST', `/servers/${s.id}/backups`, { label: 'discord' }, { timeout: 3600000 }); record(u.id, s.id, 'discord: backup'); return `Backup of **${s.name}** created.`; }
  if (name === 'command') { const s = accessServer(u, opts.server, 'console.send'); await wings(s.node, 'POST', `/servers/${s.id}/command`, { command: String(opts.text).slice(0, 500) }); record(u.id, s.id, 'discord: command ' + opts.text); return `Sent to **${s.name}**: \`${String(opts.text).slice(0, 200)}\``; }
  if (name === 'nodes') {
    const rows = []; for (const n of listNodes()) { const h = await wings(n, 'GET', '/health', undefined, { timeout: 3000 }).catch(() => null); rows.push(`${h ? '🟢' : '🔴'} **${n.name}**${h ? ` · load ${h.load.toFixed(2)} · RAM free ${h.memFree}/${h.memTotal} MB` : ' · unreachable'}`); }
    return rows.join('\n') || 'No nodes yet.';
  }
  throw new HttpError(400, 'unknown command');
}
async function followUp(app, token, content) {
  await fetch(`${DISCORD_API()}/webhooks/${app}/${token}/messages/@original`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: String(content).slice(0, 1990) }), signal: AbortSignal.timeout(10000) }).catch((e) => console.error('discord follow-up failed:', e.message));
}
async function handleInteraction(i) {
  const app = getSetting('discord_app_id'), did = String((i.member && i.member.user ? i.member.user : i.user || {}).id || '');
  const opts = {}; for (const o of (i.data && i.data.options) || []) opts[o.name] = o.value;
  const name = i.data && i.data.name;
  let content;
  try {
    if (name === 'link') {
      const code = String(opts.code || '').replace(/\s/g, ''); const row = one('SELECT * FROM link_codes WHERE code=? AND expires>?', code, Date.now());
      if (!row) throw new HttpError(400, 'that code is wrong or has expired. Create a new one on the panel Account page.');
      exec('DELETE FROM link_codes WHERE code=?', code); exec('INSERT INTO discord_links(discord_id,user_id,linked) VALUES(?,?,1) ON CONFLICT(discord_id) DO UPDATE SET user_id=excluded.user_id, linked=1', did, row.user_id);
      content = 'Linked. Your panel permissions now apply to these commands.';
    } else if (name === 'unlink') { exec('DELETE FROM discord_links WHERE discord_id=?', did); content = 'Unlinked.'; }
    else if (name === 'help') content = await runBotCommand('help', {}, { role: 'user', id: 0 });
    else {
      const u = linkedUser(did);
      if (!u) throw new HttpError(403, 'link your panel account first: panel → Account → Link Discord, then /link CODE');
      content = await runBotCommand(name, opts, u);
    }
  } catch (e) { content = e instanceof HttpError ? e.message : 'something went wrong: ' + e.message; }
  return content;
}
// live status: one message, edited on a timer
const statusMsg = () => getSetting('discord_status_message');
async function statusTick() {
  const channel = getSetting('discord_status_channel'); if (!channel || !discordToken()) return;
  const fields = [];
  for (const n of listNodes()) { const h = await wings(n, 'GET', '/health', undefined, { timeout: 3000 }).catch(() => null); fields.push({ name: `Node ${n.name}`, value: h ? `🟢 online · load ${h.load.toFixed(2)} · ${h.servers} servers` : '🔴 unreachable', inline: true }); }
  const rows = all('SELECT id,name,memory,players FROM servers ORDER BY name LIMIT 22');
  for (const r of rows) {
    const s = one('SELECT s.*, n.name AS node_name, n.url AS node_url, n.token AS node_token FROM servers s JOIN nodes n ON n.id=s.node_id WHERE s.id=?', r.id); if (!s) continue;
    const live = await wings({ id: s.node_id, name: s.node_name, url: s.node_url, token: dec(s.node_token) }, 'GET', '/servers/' + s.id, undefined, { timeout: 4000 }).catch(() => ({ status: 'unknown', mem: 0 }));
    fields.push({ name: s.name, value: `${live.status === 'running' ? '🟢 running' : live.status === 'offline' ? '🔴 offline' : '🟡 unknown'} · ${live.mem || 0}/${s.memory} MB${s.players ? ' · 👥 ' + s.players : ''}`, inline: true });
  }
  const embed = { title: 'Stratus live status', color: 0x5b8cff, fields: fields.slice(0, 25), footer: { text: 'Updated ' + new Date().toUTCString() } };
  const id = statusMsg();
  if (id) { try { await discordCall('PATCH', `/channels/${channel}/messages/${id}`, { embeds: [embed] }); return; } catch (e) { if (!/Unknown Message|404/i.test(e.message)) return; } }
  const m = await discordCall('POST', `/channels/${channel}/messages`, { embeds: [embed] }); setSetting('discord_status_message', m.id);
}
setInterval(() => statusTick().catch((e) => console.error('discord status:', e.message)), CFG.discord_status_interval_ms || 60000).unref();

route('POST', '/api/discord/interactions', async (c) => {
  const raw = await rawBody(c.req);
  if (!verifyDiscord(raw, c.req.headers['x-signature-ed25519'], c.req.headers['x-signature-timestamp'], discordKeyHex())) throw new HttpError(401, 'bad request signature');
  const i = JSON.parse(raw);
  if (i.type === 1) return c.json({ type: 1 });                               // Discord's endpoint check (PING)
  if (i.type !== 2) return c.json({ type: 4, data: { content: 'unsupported', flags: 64 } });
  // answer at once ("thinking"), then fill in the result (Discord allows 15 minutes)
  c.json({ type: 5, data: { flags: 64 } });
  handleInteraction(i).then((content) => followUp(getSetting('discord_app_id'), i.token, content));
}, { public: true });
route('GET', '/api/discord', (c) => { needPerm(c, 'settings.manage'); c.json({ app_id: getSetting('discord_app_id'), public_key: discordKeyHex(), guild: getSetting('discord_guild'), status_channel: getSetting('discord_status_channel'), token_set: !!getSetting('discord_token'), registered: getSetting('discord_registered') || '', status_message: statusMsg() || '' }); });
route('PUT', '/api/discord', async (c) => {
  needPerm(c, 'settings.manage'); const b = await c.body();
  const app = optStr(b.app_id, 25), key = optStr(b.public_key, 64).toLowerCase(), guild = optStr(b.guild, 25), chan = optStr(b.status_channel, 25);
  if (app && !/^\d{17,20}$/.test(app)) throw bad('the application id is a number of 17 to 20 digits');
  if (key && !/^[0-9a-f]{64}$/.test(key)) throw bad('the public key is 64 hex characters (from the Developer Portal)');
  if (guild && !/^\d{17,20}$/.test(guild)) throw bad('the server (guild) id is 17 to 20 digits');
  if (chan && !/^\d{17,20}$/.test(chan)) throw bad('the status channel id is 17 to 20 digits');
  setSetting('discord_app_id', app); setSetting('discord_public_key', key); setSetting('discord_guild', guild); setSetting('discord_status_channel', chan);
  if (typeof b.token === 'string' && b.token.trim()) { setSetting('discord_token', enc(b.token.trim())); setSetting('discord_status_message', ''); }
  if (b.clear_token) setSetting('discord_token', '');
  record(c.user.id, null, 'changed the Discord bot settings'); c.json({ ok: true });
});
route('POST', '/api/discord/register', async (c) => { needPerm(c, 'settings.manage'); c.json({ commands: await registerCommands() }); });
route('POST', '/api/discord/status-now', async (c) => { needPerm(c, 'settings.manage'); await statusTick(); c.json({ ok: true }); });
route('POST', '/api/account/discord-link', (c) => {
  const code = String(100000 + (crypto.randomInt(900000))); exec('DELETE FROM link_codes WHERE user_id=? OR expires<?', c.user.id, Date.now());
  exec('INSERT INTO link_codes(code,user_id,expires) VALUES(?,?,?)', code, c.user.id, Date.now() + 10 * 60000); c.json({ code, minutes: 10 });
}, { sessionOnly: true });
route('GET', '/api/account/discord', (c) => { const l = one('SELECT discord_id FROM discord_links WHERE user_id=? AND linked=1', c.user.id); c.json({ linked: !!l, discord_id: l ? l.discord_id : null }); }, { sessionOnly: true });
route('DELETE', '/api/account/discord', (c) => { exec('DELETE FROM discord_links WHERE user_id=?', c.user.id); c.json({ ok: true }); }, { sessionOnly: true });

// ============================ public status page, backup retention, audit export ============================
// Public status page: only servers that were switched on, and join info only when shown too.
const statusCache = { at: 0, items: null };
async function publicStatusItems() {
  if (statusCache.items && Date.now() - statusCache.at < 10000) return statusCache.items;
  const items = [];
  for (const r of all('SELECT s.id,s.name,s.memory,s.players,s.join_info,s.show_join,s.node_id FROM servers s WHERE s.public_status=1 ORDER BY s.name')) {
    const node = getNode(r.node_id); const st = node && (await nodeStatuses(node)); const live = st && st[r.id];
    items.push({ name: r.name, status: live ? live.status : 'unknown', players: r.players || '', join: r.show_join ? r.join_info || '' : '' });
  }
  statusCache.at = Date.now(); statusCache.items = items; return items;
}
const htmlEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
route('GET', '/api/public/status', async (c) => c.json({ updated: new Date().toISOString(), servers: await publicStatusItems() }), { public: true });
route('GET', '/status', async (c) => {
  const items = await publicStatusItems(), dot = { running: '#2fd27d', offline: '#ff5d5d', unknown: '#f5b546' };
  const rows = items.map((x) => `<tr><td><span class="d" style="background:${dot[x.status] || dot.unknown}"></span>${htmlEsc(x.name)}</td><td>${htmlEsc(x.status)}</td><td>${htmlEsc(x.players || '-')}</td><td>${x.join ? htmlEsc(x.join) : '-'}</td></tr>`).join('') || '<tr><td colspan="4">No servers are published yet.</td></tr>';
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>Server status</title>
<style>body{margin:0;font:15px system-ui,sans-serif;background:#0a0d12;color:#e6eaf0}main{max-width:820px;margin:40px auto;padding:0 18px}h1{font-size:24px}table{width:100%;border-collapse:collapse;background:#131a23;border:1px solid #222c39;border-radius:12px;overflow:hidden}td,th{padding:12px 14px;text-align:left;border-bottom:1px solid #222c39}th{color:#8a96a8;font-size:12px;text-transform:uppercase;letter-spacing:.6px}.d{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:10px}.meta{color:#8a96a8;font-size:12px;margin-top:12px}</style></head>
<body><main><h1>Server status</h1><table><thead><tr><th>Server</th><th>Status</th><th>Players</th><th>Join</th></tr></thead><tbody>${rows}</tbody></table>
<p class="meta">Updated ${new Date().toUTCString()} · refreshes every 30 seconds</p></main><div style="position:fixed;right:12px;bottom:8px;font:12px/1.2 system-ui,sans-serif;color:#8a96a8;opacity:.75">©2026 Kova LLC / Nibir Baruah</div></body></html>`;
  c.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  c.res.end(page);
}, { public: true });
// Retention for scheduled backups: keep the newest N "sched" backups of a server (manual backups are never touched)
async function pruneBackups(node, sid, keep) {
  const list = (await wings(node, 'GET', `/servers/${sid}/backups`)).backups.filter((b) => /-sched\.tar\.gz$/.test(b.file));
  for (const old of list.slice(keep)) await wings(node, 'DELETE', `/servers/${sid}/backups?file=${encodeURIComponent(old.file)}`).catch(() => {});
}
// Audit export: every recorded action, as CSV (cells starting with = + - @ are neutralised against spreadsheet formulas)
const csvCell = (v) => { let t = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
route('GET', '/api/audit.csv', (c) => {
  needPerm(c, 'activity.all');
  const rows = all('SELECT a.ts, u.username, a.server_id, s.name AS server, a.text FROM activity a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN servers s ON s.id=a.server_id ORDER BY a.id DESC LIMIT 50000');
  const lines = ['time,user,server_id,server,action'].concat(rows.map((r) => [new Date(r.ts).toISOString(), r.username || 'system', r.server_id || '', r.server || '', r.text].map(csvCell).join(',')));
  c.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stratus-audit.csv"', 'Cache-Control': 'no-store' });
  c.res.end(lines.join('\r\n') + '\r\n');
});

// ============================ port planner, console search, metrics ============================
const rangesOf = (list) => { const out = []; let a = null, b = null; for (const p of list) { if (a === null) { a = b = p; } else if (p === b + 1) b = p; else { out.push(a === b ? `${a}` : `${a}-${b}`); a = b = p; } } if (a !== null) out.push(a === b ? `${a}` : `${a}-${b}`); return out; };
route('GET', '/api/nodes/:id/ports', async (c) => {
  needPerm(c, 'nodes.manage'); const nid = +c.params.id; const node = getNode(nid); if (!node) throw new HttpError(404, 'no such node');
  const rows = all('SELECT ip,port,server_id FROM allocations WHERE node_id=? ORDER BY port', nid);
  const freeRows = rows.filter((r) => !r.server_id), byPort = new Map();
  for (const r of rows) byPort.set(r.port, [...(byPort.get(r.port) || []), r.ip]);
  const conflicts = [...byPort].filter(([, ips]) => ips.length > 1 && (ips.includes('0.0.0.0') || new Set(ips).size < ips.length)).map(([port, ips]) => ({ port, ips }));
  const ports = [...new Set(rows.map((r) => r.port))].slice(0, 2000);
  let inUse = null, live = false;
  try { inUse = (await wings(node, 'POST', '/ports', { ports }, { timeout: 15000 })).in_use; live = true; } catch {}
  c.json({ total: rows.length, used: rows.length - freeRows.length, free: freeRows.length, free_ranges: rangesOf([...new Set(freeRows.map((r) => r.port))]),
    conflicts, in_use_on_node: inUse, live, note: live ? 'in_use_on_node lists ports currently taken on the machine (including by Stratus servers that are running)' : 'the node is unreachable, so live port usage is unknown' });
});
// Console search and download (needs the console.read permission on the server)
route('GET', '/api/servers/:id/log/search', async (c) => {
  const s = serverFor(c, c.params.id, 'console.read'); const q = optStr(c.q.get('q'), 100); if (!q) throw bad('type something to search for');
  const lim = Math.min(Math.max(parseInt(c.q.get('limit')) || 200, 1), 500);
  c.json(await wings(s.node, 'GET', `/servers/${s.id}/log/search?q=${encodeURIComponent(q)}&limit=${lim}`));
});
route('GET', '/api/servers/:id/log/download', (c) => pipeDownload(c, serverFor(c, c.params.id, 'console.read'), `/servers/${c.params.id}/log/download`));
// Prometheus metrics (disabled unless metrics_token is set in the panel config)
const sameSecret = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const promLabel = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
route('GET', '/metrics', async (c) => {
  if (!CFG.metrics_token) return c.json({ error: 'metrics are disabled (set metrics_token in the panel config)' }, 404);
  if (!sameSecret(c.req.headers.authorization || '', 'Bearer ' + CFG.metrics_token)) throw new HttpError(401, 'bad token');
  const out = ['# HELP stratus_panel_info Panel version', '# TYPE stratus_panel_info gauge', 'stratus_panel_info{version="2.16.0"} 1',
    '# HELP stratus_node_up 1 if the node answers its health check', '# TYPE stratus_node_up gauge', '# TYPE stratus_node_memory_free_mb gauge', '# TYPE stratus_node_load gauge', '# TYPE stratus_node_servers gauge',
    '# TYPE stratus_server_up gauge', '# TYPE stratus_server_memory_mb gauge', '# TYPE stratus_server_memory_limit_mb gauge', '# TYPE stratus_server_cpu_percent gauge', '# TYPE stratus_server_players gauge'];
  for (const n of listNodes()) {
    const h = await wings(n, 'GET', '/health', undefined, { timeout: 3000 }).catch(() => null), nl = `node="${promLabel(n.name)}"`;
    out.push(`stratus_node_up{${nl}} ${h ? 1 : 0}`);
    if (h) { out.push(`stratus_node_memory_free_mb{${nl}} ${h.memFree}`, `stratus_node_load{${nl}} ${h.load}`, `stratus_node_servers{${nl}} ${h.servers}`); }
    const st = await nodeStatuses(n) || {};
    for (const r of all('SELECT id,name,memory,players FROM servers WHERE node_id=?', n.id)) {
      const live = st[r.id] || { status: 'unknown', mem: 0, cpu: 0 }, sl = `server="${promLabel(r.name)}",${nl}`;
      out.push(`stratus_server_up{${sl}} ${live.status === 'running' ? 1 : 0}`, `stratus_server_memory_mb{${sl}} ${live.mem || 0}`, `stratus_server_memory_limit_mb{${sl}} ${r.memory}`, `stratus_server_cpu_percent{${sl}} ${live.cpu || 0}`);
      const online = parseInt(String(r.players).split('/')[0]); if (!Number.isNaN(online)) out.push(`stratus_server_players{${sl}} ${online}`);
    }
  }
  c.res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
  c.res.end(out.join('\n') + '\n');
}, { public: true });

route('PATCH', '/api/groups/:id', async (c) => { needAdmin(c); const g = one('SELECT * FROM user_groups WHERE id=?', +c.params.id); if (!g) throw new HttpError(404, 'no such group'); const q = quotaFrom(await c.body(), g); exec('UPDATE user_groups SET max_servers=?, max_memory=?, max_disk=? WHERE id=?', q.max_servers, q.max_memory, q.max_disk, g.id); record(c.user.id, null, `changed the plan of group ${g.name}`); c.json({ ok: true }); });

// ============================ Batch B: whitelist/bans, plan quotas, usage reports, mod updates ============================
// ---- plan quotas per permission group (0 = unlimited). A user's limit is the most generous of their groups;
// any group without a limit makes it unlimited.
const QUOTA_KEYS = ['max_servers', 'max_memory', 'max_disk'];
function quotaFrom(b, cur) {
  const out = {};
  for (const k of QUOTA_KEYS) { const v = b[k] === undefined ? (cur ? cur[k] || 0 : 0) : Number(b[k]); if (!Number.isInteger(v) || v < 0 || v > 10000000) throw bad(`${k.replace('max_', 'max ')} must be a whole number, 0 for unlimited`); out[k] = v; }
  return out;
}
function userQuota(uid) {
  const groups = all('SELECT g.max_servers, g.max_memory, g.max_disk FROM user_group_members m JOIN user_groups g ON g.id=m.group_id WHERE m.user_id=?', uid);
  const q = { max_servers: 0, max_memory: 0, max_disk: 0 };
  if (!groups.length) return q;
  for (const k of QUOTA_KEYS) { const vals = groups.map((g) => g[k]); q[k] = vals.includes(0) ? 0 : Math.max(...vals); }
  return q;
}
// add: the server being created or changed (memory, disk); exclude: the server being changed (not counted twice)
function checkQuota(ownerId, add, exclude) {
  const q = userQuota(ownerId); if (!QUOTA_KEYS.some((k) => q[k])) return;
  const owned = all('SELECT id, memory, disk_limit FROM servers WHERE owner_id=?', ownerId).filter((r) => r.id !== exclude);
  if (q.max_servers && owned.length + (exclude ? 0 : 1) > q.max_servers) throw new HttpError(409, `this user's plan allows ${q.max_servers} server(s)`);
  const mem = owned.reduce((a, r) => a + r.memory, 0) + add.memory;
  if (q.max_memory && mem > q.max_memory) throw new HttpError(409, `this user's plan allows ${q.max_memory} MB of memory in total (${mem} MB would be used)`);
  const disk = owned.reduce((a, r) => a + (r.disk_limit || 0), 0) + (add.disk || 0);
  if (q.max_disk && !add.disk) throw new HttpError(409, `this user's plan needs a disk limit on each server (set one, up to ${q.max_disk} MB in total)`);
  if (q.max_disk && disk > q.max_disk) throw new HttpError(409, `this user's plan allows ${q.max_disk} MB of disk in total (${disk} MB would be used)`);
}

// ---- Modrinth: one place that turns a version into a download plan (used by install and update)
async function modrinthPlan(C, versionId, folder) {
  const v = await catGet(`${C.modrinth}/v2/version/${encodeURIComponent(versionId)}`);
  const f = v.files.find((x) => x.primary) || v.files[0]; if (!f || !f.hashes || !f.hashes.sha512) throw new HttpError(502, 'the catalog gave no checksum for that file');
  const p = `${folder}/${path.basename(f.filename).replace(/[^A-Za-z0-9._-]/g, '_')}`;
  return { downloads: [{ url: f.url, path: p, hash: { algo: 'sha512', value: f.hashes.sha512 } }],
    meta: { path: p, project_id: v.project_id, version_id: v.id, version_name: v.version_number, sha512: f.hashes.sha512, loader: (v.loaders || [''])[0], game: (v.game_versions || [''])[0] } };
}
const recordMod = (sid, m) => exec('INSERT OR REPLACE INTO installed_mods(server_id,path,project_id,version_id,version_name,sha512,loader,game) VALUES(?,?,?,?,?,?,?,?)', sid, String(m.path), String(m.project_id || ''), String(m.version_id || ''), String(m.version_name || ''), String(m.sha512 || ''), String(m.loader || ''), String(m.game || ''));
async function latestFor(C, row) {
  const vs = await catGet(`${C.modrinth}/v2/project/${encodeURIComponent(row.project_id)}/version?loaders=${encodeURIComponent(JSON.stringify([row.loader]))}&game_versions=${encodeURIComponent(JSON.stringify([row.game]))}`);
  return vs[0] || null;
}
route('GET', '/api/servers/:id/mods/updates', async (c) => {
  const s = serverFor(c, c.params.id, 'files.read'), C = CAT();
  const rows = all('SELECT * FROM installed_mods WHERE server_id=? ORDER BY path', s.id); const mods = [];
  for (const row of rows) {
    try { const latest = await latestFor(C, row); mods.push({ path: row.path, current: row.version_name, latest: latest ? latest.version_number : null, latest_id: latest ? latest.id : null, update: !!latest && latest.id !== row.version_id }); }
    catch (e) { mods.push({ path: row.path, current: row.version_name, error: e.message }); }
  }
  c.json({ mods });
});
route('POST', '/api/servers/:id/mods/update', async (c) => {
  const s = serverFor(c, c.params.id, 'files.write'), b = await c.body(), C = CAT();
  const row = one('SELECT * FROM installed_mods WHERE server_id=? AND path=?', s.id, String(b.path || '')); if (!row) throw new HttpError(404, 'that file was not installed from Modrinth');
  if ((await liveStatus(s)) !== 'offline') throw new HttpError(409, 'stop the server before updating');
  const plan = await modrinthPlan(C, optStr(b.version_id, 40), row.path.split('/')[0]);
  if (plan.meta.project_id !== row.project_id) throw new HttpError(400, 'that version belongs to a different project');
  await wings(s.node, 'POST', `/servers/${s.id}/files`, { op: 'delete', path: row.path }).catch(() => {});   // the old file goes to the trash
  await wings(s.node, 'POST', `/servers/${s.id}/install`, { downloads: plan.downloads }, { timeout: 1800000 });
  exec('DELETE FROM installed_mods WHERE server_id=? AND path=?', s.id, row.path); recordMod(s.id, plan.meta);
  record(c.user.id, s.id, `updated ${plan.meta.path} to ${plan.meta.version_name}`); c.json({ ok: true, path: plan.meta.path, version: plan.meta.version_name });
});

// ---- whitelist and bans (Minecraft files). Offline: the JSON files are edited. Running: the server's own commands are used.
const MC_NAME = /^[A-Za-z0-9_]{3,16}$/;
async function mojangLookup(name) {
  if (!MC_NAME.test(name)) throw bad('a Minecraft name is 3 to 16 letters, digits or underscores');
  const r = await fetch(`${CFG.mojang_base || 'https://api.mojang.com'}/users/profiles/minecraft/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(10000) });
  if (r.status === 404) throw bad(`no Minecraft player called "${name}"`);
  if (!r.ok) throw new HttpError(502, 'the Mojang name lookup is unavailable right now; try again later');
  const j = await r.json(); const id = j.id;
  return { name: j.name, uuid: `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}` };
}
async function readJsonFile(s, file, fallback) {
  try { const r = await wings(s.node, 'POST', `/servers/${s.id}/files`, { op: 'read', path: file }); return JSON.parse(r.content || 'null') ?? fallback; }
  catch (e) { return fallback; }
}
const writeJsonFile = (s, file, value) => wings(s.node, 'POST', `/servers/${s.id}/files`, { op: 'write', path: file, content: JSON.stringify(value, null, 2) + '\n' });
route('GET', '/api/servers/:id/players', async (c) => {
  const s = serverFor(c, c.params.id, 'files.read');
  c.json({ whitelist: await readJsonFile(s, 'whitelist.json', []), banned: await readJsonFile(s, 'banned-players.json', []) });
});
route('POST', '/api/servers/:id/players/whitelist', async (c) => {
  const s = serverFor(c, c.params.id, 'files.write'), b = await c.body(), action = b.action, name = String(b.name || '').trim();
  if (!['add', 'remove'].includes(action)) throw bad('action must be add or remove');
  const live = (await liveStatus(s)) === 'running';
  if (live) { await wings(s.node, 'POST', `/servers/${s.id}/command`, { command: `whitelist ${action} ${name}` }); }
  else {
    const list = await readJsonFile(s, 'whitelist.json', []);
    if (action === 'add') { const p = await mojangLookup(name); if (list.some((x) => x.uuid === p.uuid)) throw bad(`${p.name} is already whitelisted`); list.push({ uuid: p.uuid, name: p.name }); }
    else { const before = list.length; const kept = list.filter((x) => x.name.toLowerCase() !== name.toLowerCase()); if (kept.length === before) throw bad(`${name} is not on the whitelist`); list.splice(0, list.length, ...kept); }
    await writeJsonFile(s, 'whitelist.json', list);
  }
  record(c.user.id, s.id, `whitelist ${action} ${name}`); c.json({ ok: true, live });
});
route('POST', '/api/servers/:id/players/ban', async (c) => {
  const s = serverFor(c, c.params.id, 'files.write'), b = await c.body(), action = b.action, name = String(b.name || '').trim();
  if (!['add', 'remove'].includes(action)) throw bad('action must be add or remove');
  const reason = optStr(b.reason, 200).replace(/[\r\n]/g, ' ') || 'Banned from the panel';
  const live = (await liveStatus(s)) === 'running';
  if (live) { await wings(s.node, 'POST', `/servers/${s.id}/command`, { command: action === 'add' ? `ban ${name} ${reason}` : `pardon ${name}` }); }
  else {
    const list = await readJsonFile(s, 'banned-players.json', []);
    if (action === 'add') {
      const p = await mojangLookup(name); if (list.some((x) => x.uuid === p.uuid)) throw bad(`${p.name} is already banned`);
      const d = new Date(), stamp = d.toISOString().replace('T', ' ').slice(0, 19) + ' +0000';
      list.push({ uuid: p.uuid, name: p.name, created: stamp, source: 'Stratus', expires: 'forever', reason });
    } else { const kept = list.filter((x) => x.name.toLowerCase() !== name.toLowerCase()); if (kept.length === list.length) throw bad(`${name} is not banned`); list.splice(0, list.length, ...kept); }
    await writeJsonFile(s, 'banned-players.json', list);
  }
  record(c.user.id, s.id, `${action === 'add' ? 'banned' : 'unbanned'} ${name}`); c.json({ ok: true, live });
});

// ---- usage reports (CPU-hours, memory GB-hours, disk). Bandwidth is not measured.
const round1 = (x) => Math.round(x * 10000) / 10000;   // four decimals, so small test or short-window values are not shown as zero
route('GET', '/api/reports/usage', (c) => {
  needAdmin(c); const days = Math.min(Math.max(+c.q.get('days') || 30, 1), 365), since = Date.now() - days * 864e5, stepH = (CFG.sample_interval_ms || 60000) / 36e5;
  const agg = new Map(); for (const r of all('SELECT server_id, COUNT(*) AS n, SUM(cpu) AS c, SUM(mem) AS m, AVG(disk_mb) AS d FROM samples WHERE ts>=? GROUP BY server_id', since)) agg.set(r.server_id, r);
  const totals = (servers) => { let cpu = 0, mem = 0, disk = 0, n = 0; for (const sv of servers) { const a = agg.get(sv.id); if (!a) continue; n += a.n; cpu += a.c * stepH / 100; mem += a.m * stepH / 1024; disk += (a.d || 0) / 1024; } return { samples: n, cpu_hours: round1(cpu), memory_gb_hours: round1(mem), disk_gb_avg: round1(disk) }; };
  const users = all('SELECT id,username FROM users ORDER BY username').map((u) => { const sv = all('SELECT id FROM servers WHERE owner_id=?', u.id); return { user: u.username, servers: sv.length, ...totals(sv) }; });
  const groups = all('SELECT id,name FROM user_groups ORDER BY name').map((g) => { const sv = all('SELECT DISTINCT s.id FROM servers s JOIN user_group_members m ON m.user_id=s.owner_id WHERE m.group_id=?', g.id); return { group: g.name, servers: sv.length, ...totals(sv) }; });
  const note = `Per ${Math.round(stepH * 60)} minute sample while servers run, over ${days} days. Disk is the average size. Bandwidth is not measured.`;
  if (c.q.get('format') === 'csv') {
    const esc = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const lines = ['scope,name,servers,cpu_hours,memory_gb_hours,disk_gb_avg'].concat(users.map((r) => ['user', r.user, r.servers, r.cpu_hours, r.memory_gb_hours, r.disk_gb_avg].map(esc).join(',')), groups.map((r) => ['group', r.group, r.servers, r.cpu_hours, r.memory_gb_hours, r.disk_gb_avg].map(esc).join(',')));
    c.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stratus-usage.csv"' }); return c.res.end(lines.join('\r\n') + '\r\n');
  }
  c.json({ days, users, groups, note });
});

// ============================ expiry & renewal, server templates ============================
const DAY_MS = CFG.day_unit_ms || 86400000;   // one 'day' (shorter only in tests)
// Expiry: admins set a date; reminders go out at 7, 3 and 1 day(s) before; at expiry a running server is stopped
// and cannot be started until it is renewed.
function expiryText(s, days) { return `${s.name} expires in ${days} day(s). Renew it in the panel to keep it running.`; }
async function expiryTick() {
  const now = Date.now();
  for (const s of all('SELECT s.*, u.email, u.username FROM servers s JOIN users u ON u.id=s.owner_id WHERE s.expires_at>0')) {
    const left = s.expires_at - now, days = left / DAY_MS;
    const stage = s.remind_stage || 0;
    if (left > 0) {
      const next = days <= 1 ? 3 : days <= 3 ? 2 : days <= 7 ? 1 : 0;
      if (next > stage) {
        exec('UPDATE servers SET remind_stage=? WHERE id=?', next, s.id);
        const d = Math.max(1, Math.ceil(days)); notify(s.owner_id, expiryText(s, d)); mailLater(s.email, `${s.name} expires soon`, expiryText(s, d) + '\n' + (appUrl() ? appUrl() + '/#/s/' + s.id : ''));
      }
    } else if (!s.expired) {
      exec('UPDATE servers SET expired=1, expected=? WHERE id=?', 'offline', s.id);
      const node = getNode(s.node_id); if (node) await wings(node, 'POST', `/servers/${s.id}/power`, { action: 'stop' }, { timeout: 60000 }).catch(() => {});
      record(null, s.id, 'expired: stopped until renewed'); notify(s.owner_id, `${s.name} has expired and was stopped. Renew it in the panel to start it again.`);
      mailLater(s.email, `${s.name} has expired`, `${s.name} expired and was stopped. An admin can renew it in the panel.\n`);
    }
  }
}
setInterval(() => expiryTick().catch((e) => console.error('expiry:', e.message)), CFG.expiry_check_ms || 300000).unref();
route('POST', '/api/servers/:id/expiry', async (c) => {
  needPerm(c, 'servers.all'); const s = serverFor(c, c.params.id, 'owner'), b = await c.body();
  let at = 0;
  if (b.expires_at === null || b.expires_at === '') at = 0;
  else { at = Date.parse(String(b.expires_at)); if (Number.isNaN(at)) throw bad('expires_at must be a date, for example 2027-03-01'); }
  exec('UPDATE servers SET expires_at=?, remind_stage=0 WHERE id=?', at, s.id);
  record(c.user.id, s.id, at ? `set expiry to ${new Date(at).toISOString().slice(0, 10)}` : 'removed the expiry date'); c.json({ ok: true });
});
route('POST', '/api/servers/:id/renew', async (c) => {
  needPerm(c, 'servers.all'); const s = serverFor(c, c.params.id, 'owner'), days = Math.min(Math.max(parseInt((await c.body()).days) || 30, 1), 3650);
  const base = Math.max(Date.now(), s.expires_at || 0);
  exec('UPDATE servers SET expires_at=?, remind_stage=0, expired=0 WHERE id=?', base + days * DAY_MS, s.id);
  record(c.user.id, s.id, `renewed for ${days} day(s)`); c.json({ ok: true, expires_at: base + days * DAY_MS });
});

// Templates: a saved server (settings + files). The files come from a backup kept on the source node, so the
// source server cannot be deleted while a template uses it.
route('GET', '/api/templates', (c) => { needPerm(c, 'servers.create'); c.json(all('SELECT id,name,description,node_id,server_id,file,created FROM templates ORDER BY name')); });
route('POST', '/api/templates', async (c) => {
  needPerm(c, 'servers.create'); const b = await c.body(); const src = serverFor(c, b.server_id, 'owner');
  const name = str(b.name, 60, 'name');
  if ((await liveStatus(src)) !== 'offline') throw new HttpError(409, 'stop the server before saving it as a template');
  const made = await wings(src.node, 'POST', `/servers/${src.id}/backups`, { label: 'template' }, { timeout: 3600000 });
  const cfg = { cmd: src.cmd, image: src.image, stop_cmd: src.stop_cmd, memory: src.memory, env: src.env, cpu_limit: src.cpu_limit, disk_limit: src.disk_limit, pids_limit: src.pids_limit, tags: src.tags, join_info: src.join_info, query_type: src.query_type, idle_minutes: src.idle_minutes, egg_id: src.egg_id };
  const r = exec('INSERT INTO templates(name,description,node_id,server_id,file,config,created) VALUES(?,?,?,?,?,?,?)', name, optStr(b.description, 300), src.node_id, src.id, made.file, JSON.stringify(cfg), Date.now());
  record(c.user.id, src.id, `saved as template ${name}`); c.json({ id: Number(r.lastInsertRowid) }, 201);
});
route('DELETE', '/api/templates/:id', async (c) => {
  needPerm(c, 'servers.create'); const t = one('SELECT * FROM templates WHERE id=?', +c.params.id); if (!t) throw new HttpError(404, 'no such template');
  const node = getNode(t.node_id); if (node) await wings(node, 'DELETE', `/servers/${t.server_id}/backups?file=${encodeURIComponent(t.file)}`).catch(() => {});
  exec('DELETE FROM templates WHERE id=?', t.id); record(c.user.id, null, `deleted template ${t.name}`); c.json({ ok: true });
});
route('POST', '/api/templates/:id/create', async (c) => {
  needPerm(c, 'servers.create'); const t = one('SELECT * FROM templates WHERE id=?', +c.params.id); if (!t) throw new HttpError(404, 'no such template');
  const b = await c.body(), cfg = jparse(t.config, {}), owner = one('SELECT id FROM users WHERE username=?', str(b.owner, 32, 'owner')); if (!owner) throw bad('owner does not exist');
  const node = getNode(+b.node_id); if (!node) throw bad('pick a node'); if (node.maintenance) throw new HttpError(409, `${node.name} is in maintenance mode`);
  const srcNode = getNode(t.node_id); if (!srcNode) throw new HttpError(409, 'the node the template was saved on no longer exists');
  checkQuota(owner.id, { memory: cfg.memory, disk: cfg.disk_limit });
  const alloc = one('SELECT * FROM allocations WHERE node_id=? AND server_id IS NULL ORDER BY port LIMIT 1', node.id);
  const id = rnd(5), row = { id, name: str(b.name || t.name, 60, 'name'), owner_id: owner.id, node_id: node.id, egg_id: cfg.egg_id || null, memory: cfg.memory, cmd: cfg.cmd, image: cfg.image || '', stop_cmd: cfg.stop_cmd || '', env: cfg.env || '{}', alloc_id: alloc ? alloc.id : null, db_limit: 2, created: Date.now(), expires_at: 0, remind_stage: 0, expired: 0 };
  const cols = Object.keys(row);
  tx(() => { exec(`INSERT INTO servers(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((k) => row[k])); if (alloc) exec('UPDATE allocations SET server_id=? WHERE id=?', id, alloc.id); exec('UPDATE servers SET cpu_limit=?,disk_limit=?,pids_limit=?,tags=?,join_info=?,query_type=?,idle_minutes=? WHERE id=?', cfg.cpu_limit || 0, cfg.disk_limit || 0, cfg.pids_limit || 0, cfg.tags || '[]', cfg.join_info || '', cfg.query_type || '', cfg.idle_minutes || 0, id); });
  try {
    await pushConfig({ ...rawServer(id), node });
    // copy the template's files: download the saved archive from the source node and extract it on the new one
    const r = await wings(srcNode, 'GET', `/servers/${t.server_id}/backups/download?file=${encodeURIComponent(t.file)}`, undefined, { raw: true, timeout: 3600000 });
    if (!r.ok) throw new HttpError(502, 'the template archive could not be read from its node');
    const put = await fetch(`${node.url}/servers/${id}/upload?path=&name=.stratus-import.tar.gz`, { method: 'PUT', headers: { Authorization: 'Bearer ' + node.token }, body: r.body, duplex: 'half', signal: AbortSignal.timeout(3600000) }).catch(() => null);
    if (!put || !put.ok) throw new HttpError(502, 'the template files could not be sent to the node');
    await wings(node, 'POST', `/servers/${id}/extract`, { file: '.stratus-import.tar.gz' }, { timeout: 3600000 });
  } catch (e) { await wings(node, 'DELETE', `/servers/${id}?purge=1`).catch(() => {}); exec('DELETE FROM servers WHERE id=?', id); throw e; }
  record(c.user.id, id, `created from template ${t.name}`); c.json({ id }, 201);
});

// ============================ self sign-up and passkeys (WebAuthn) ============================
// Sign-up is off until an admin turns it on. Passkeys need the panel URL (the site identity comes from it).
const registrationOpen = () => getSetting('registration', '0') === '1';
route('GET', '/api/public-config', (c) => c.json({ registration: registrationOpen(), passkeys: !!appUrl(), oauth: oauthProviders() }), { public: true });
route('PUT', '/api/public-config', async (c) => { needPerm(c, 'settings.manage'); setSetting('registration', (await c.body()).registration ? '1' : '0'); record(c.user.id, null, 'changed the account sign-up setting'); c.json({ ok: true, registration: registrationOpen() }); });
route('POST', '/api/register', async (c) => {
  if (!registrationOpen()) throw new HttpError(403, 'account creation is turned off on this panel');
  throttle('register:' + c.ip, 5, 3600000);
  const b = await c.body(); const name = checkUser(str(b.username, 32, 'username')), email = checkEmail(b.email);
  if (one('SELECT 1 AS x FROM users WHERE username=?', name)) throw new HttpError(409, 'that username is taken');
  if (email && one('SELECT 1 AS x FROM users WHERE email<>\'\' AND email=? COLLATE NOCASE', email)) throw new HttpError(409, 'that email is already used');
  const r = exec('INSERT INTO users(username,pass,email,role,created) VALUES(?,?,?,?,?)', name, await hashPw(checkPass(b.password)), email, 'user', Date.now());
  record(Number(r.lastInsertRowid), null, 'created an account from the sign-up page');
  if (email) mailLater(email, 'Welcome to Stratus', `Hi ${name}, your account is ready. Sign in at ${appUrl() || 'the panel'}.\n`);
  c.json({ ok: true, username: name }, 201);
}, { public: true });

// --- minimal CBOR (only what WebAuthn needs: maps, arrays, byte/text strings, integers)
function cborDecode(buf) {
  let off = 0;
  const head = () => { const ib = buf[off++], major = ib >> 5, info = ib & 31; let len;
    if (info < 24) len = info; else if (info === 24) len = buf[off++]; else if (info === 25) { len = buf.readUInt16BE(off); off += 2; }
    else if (info === 26) { len = buf.readUInt32BE(off); off += 4; } else throw new Error('unsupported CBOR length');
    return { major, len }; };
  const item = () => { const { major, len } = head();
    switch (major) {
      case 0: return len; case 1: return -1 - len;
      case 2: { const v = buf.subarray(off, off + len); off += len; return Buffer.from(v); }
      case 3: { const v = buf.toString('utf8', off, off + len); off += len; return v; }
      case 4: { const a = []; for (let i = 0; i < len; i++) a.push(item()); return a; }
      case 5: { const m = new Map(); for (let i = 0; i < len; i++) { const k = item(); m.set(k, item()); } return m; }
      case 7: if (len === 20) return false; if (len === 21) return true; if (len === 22) return null; throw new Error('unsupported CBOR value');
      default: throw new Error('unsupported CBOR type');
    } };
  const v = item(); return { value: v, rest: buf.subarray(off) };
}
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');
const sha256b = (buf) => crypto.createHash('sha256').update(buf).digest();
const challenges = new Map();   // challenge -> { at, user_id, kind }
function newChallenge(kind, user_id) { const c = b64u(crypto.randomBytes(32)); challenges.set(c, { at: Date.now(), user_id: user_id || null, kind }); return c; }
function takeChallenge(c, kind) { const v = challenges.get(c); challenges.delete(c); if (!v || v.kind !== kind || Date.now() - v.at > 5 * 60000) throw new HttpError(400, 'this sign-in or sign-up expired; start again'); return v; }
setInterval(() => { const now = Date.now(); for (const [k, v] of challenges) if (now - v.at > 5 * 60000) challenges.delete(k); }, 60000).unref();
function rpIdentity() {
  if (!appUrl()) throw new HttpError(409, 'set the panel URL in Settings first (passkeys need it)');
  const u = new URL(appUrl()); return { id: u.hostname, origin: u.origin };
}
// parse the authenticator data block: rpIdHash(32) flags(1) signCount(4) [attested credential]
function parseAuthData(ad, needCred) {
  const rpIdHash = ad.subarray(0, 32), flags = ad[32], signCount = ad.readUInt32BE(33); const out = { rpIdHash, flags, signCount };
  if (needCred) {
    if (!(flags & 0x40)) throw new HttpError(400, 'the passkey did not include its credential');
    const idLen = ad.readUInt16BE(53), credId = ad.subarray(55, 55 + idLen); const key = cborDecode(ad.subarray(55 + idLen)).value;
    if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1) throw new HttpError(400, 'only ES256 (P-256) passkeys are supported');
    const x = key.get(-2), y = key.get(-3); const der = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), Buffer.from([4]), x, y]);
    out.credId = credId; out.pubkey = der.toString('base64');
  }
  return out;
}
function checkClient(cdJSON, type, challenge, origin) {
  const cd = JSON.parse(cdJSON.toString('utf8'));
  if (cd.type !== type) throw new HttpError(400, 'wrong kind of passkey response');
  if (cd.challenge !== challenge) throw new HttpError(400, 'the passkey challenge did not match');
  if (cd.origin !== origin) throw new HttpError(400, `the passkey was made for ${cd.origin}, not this site`);
  return sha256b(cdJSON);
}
route('POST', '/api/account/passkeys/begin', (c) => {
  const rp = rpIdentity(); const ch = newChallenge('register', c.user.id);
  const existing = all('SELECT id FROM passkeys WHERE user_id=?', c.user.id).map((x) => ({ type: 'public-key', id: x.id }));
  c.json({ challenge: ch, rp: { id: rp.id, name: 'Stratus' }, user: { id: b64u(Buffer.from(String(c.user.id))), name: c.user.username, displayName: c.user.username },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' }, excludeCredentials: existing, timeout: 300000, attestation: 'none' });
}, { sessionOnly: true });
route('POST', '/api/account/passkeys/finish', async (c) => {
  const rp = rpIdentity(), b = await c.body(); const ch = takeChallenge(String(b.challenge || ''), 'register');
  if (ch.user_id !== c.user.id) throw new HttpError(400, 'that passkey request belongs to another session');
  const cdHash = checkClient(fromB64u(b.clientDataJSON), 'webauthn.create', String(b.challenge), rp.origin);
  const att = cborDecode(fromB64u(b.attestationObject)).value; if (att.get('fmt') !== 'none') throw new HttpError(400, 'this passkey type is not supported (use a built-in or standard one)');
  const ad = parseAuthData(att.get('authData'), true);
  if (!ad.rpIdHash.equals(sha256b(Buffer.from(rp.id)))) throw new HttpError(400, 'the passkey belongs to another site');
  if (!(ad.flags & 0x01)) throw new HttpError(400, 'the passkey did not confirm that you are present');
  const id = b64u(ad.credId); if (one('SELECT 1 AS x FROM passkeys WHERE id=?', id)) throw new HttpError(409, 'that passkey is already added');
  exec('INSERT INTO passkeys(id,user_id,name,pubkey,sign_count,created) VALUES(?,?,?,?,?,?)', id, c.user.id, optStr(b.name, 60) || 'Passkey', ad.pubkey, ad.signCount, Date.now());
  record(c.user.id, null, 'added a passkey'); c.json({ ok: true, id }, 201);
}, { sessionOnly: true });
route('GET', '/api/account/passkeys', (c) => c.json(all('SELECT id,name,created FROM passkeys WHERE user_id=? ORDER BY created', c.user.id)), { sessionOnly: true });
route('DELETE', '/api/account/passkeys/:id', (c) => { const r = exec('DELETE FROM passkeys WHERE id=? AND user_id=?', c.params.id, c.user.id); if (!r.changes) throw new HttpError(404, 'no such passkey'); record(c.user.id, null, 'removed a passkey'); c.json({ ok: true }); }, { sessionOnly: true });
route('POST', '/api/passkeys/login/begin', (c) => {
  throttle('pklogin:' + c.ip, 30, 300000); rpIdentity();
  c.json({ challenge: newChallenge('login', null), rp_id: rpIdentity().id, timeout: 300000, userVerification: 'preferred' });
}, { public: true });
route('POST', '/api/passkeys/login/finish', async (c) => {
  throttle('pklogin:' + c.ip, 30, 300000); const rp = rpIdentity(), b = await c.body();
  takeChallenge(String(b.challenge || ''), 'login');
  const credId = String(b.id || ''), pk = one('SELECT * FROM passkeys WHERE id=?', credId);
  if (!pk) throw new HttpError(401, 'that passkey is not registered here');
  const cdJSON = fromB64u(b.clientDataJSON), cdHash = checkClient(cdJSON, 'webauthn.get', String(b.challenge), rp.origin);
  const ad = fromB64u(b.authenticatorData); const info = parseAuthData(ad, false);
  if (!info.rpIdHash.equals(sha256b(Buffer.from(rp.id)))) throw new HttpError(400, 'the passkey belongs to another site');
  if (!(info.flags & 0x01)) throw new HttpError(401, 'the passkey did not confirm that you are present');
  const key = crypto.createPublicKey({ key: Buffer.from(pk.pubkey, 'base64'), format: 'der', type: 'spki' });
  if (!crypto.verify('sha256', Buffer.concat([ad, cdHash]), key, fromB64u(b.signature))) throw new HttpError(401, 'the passkey signature is not valid');
  // a counter that goes backwards means the key was copied: refuse it
  if ((pk.sign_count || info.signCount) && info.signCount && info.signCount <= pk.sign_count) throw new HttpError(401, 'this passkey looks copied; remove it and add it again');
  exec('UPDATE passkeys SET sign_count=?, last_used=? WHERE id=?', info.signCount, Date.now(), credId);
  const u = one('SELECT * FROM users WHERE id=?', pk.user_id); if (!u) throw new HttpError(401, 'account not found');
  attempts.delete('login:' + c.ip); const { token, csrf } = newSession(u.id); record(u.id, null, 'signed in with a passkey'); logLogin(u.id, c, true);
  c.setCookie(token); c.json({ user: { id: u.id, username: u.username, email: u.email, role: u.role, totp_on: u.totp_on, perms: globalPermsOf(u) }, csrf });
}, { public: true });

// ============================ sign in with Google and Discord (optional) ============================
// Each provider is off until its client ID and secret are set. Accounts are linked by the provider's stable user ID.
// An existing account is matched by email only when the provider says that email is verified.
const OAUTH = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', userinfo: 'https://openidconnect.googleapis.com/v1/userinfo', scope: 'openid email profile',
    profile: (j) => ({ sid: String(j.sub || ''), email: j.email || '', verified: j.email_verified === true || j.email_verified === 'true', name: j.name || '' }) },
  discord: { authorize: 'https://discord.com/oauth2/authorize', token: 'https://discord.com/api/oauth2/token', userinfo: 'https://discord.com/api/users/@me', scope: 'identify email',
    profile: (j) => ({ sid: String(j.id || ''), email: j.email || '', verified: j.verified === true, name: j.username || '' }) },
};
const oauthOn = (p) => !!(OAUTH[p] && getSetting(`oauth_${p}_id`) && getSetting(`oauth_${p}_secret`));
const oauthProviders = () => Object.keys(OAUTH).filter(oauthOn);
const oauthUrls = (p) => ({ ...OAUTH[p], ...((CFG.oauth_urls || {})[p] || {}) });
const oauthBack = (p) => `${appUrl()}/api/oauth/${p}/callback`;
const oauthFail = (c, why) => c.redirect(`${appUrl() || ''}/#/?oauth_error=${encodeURIComponent(why)}`);
route('GET', '/api/oauth-config', (c) => { needPerm(c, 'settings.manage'); const o = {}; for (const p of Object.keys(OAUTH)) o[p] = { client_id: getSetting(`oauth_${p}_id`) || '', secret_set: !!getSetting(`oauth_${p}_secret`), redirect_uri: appUrl() ? oauthBack(p) : '' }; c.json(o); });
route('PUT', '/api/oauth-config', async (c) => {
  needPerm(c, 'settings.manage'); const b = await c.body();
  for (const p of Object.keys(OAUTH)) { const cfg = b[p]; if (!cfg) continue;
    const id = optStr(cfg.client_id, 200), secret = typeof cfg.client_secret === 'string' ? cfg.client_secret.trim() : '';
    if (cfg.clear) { setSetting(`oauth_${p}_id`, ''); setSetting(`oauth_${p}_secret`, ''); continue; }
    if (id) setSetting(`oauth_${p}_id`, id); if (secret) setSetting(`oauth_${p}_secret`, enc(secret)); }
  record(c.user.id, null, 'changed the sign-in with Google/Discord settings'); c.json({ ok: true, providers: oauthProviders() });
});
route('GET', '/api/oauth/:p/start', (c) => {
  const p = c.params.p; if (!OAUTH[p] || !oauthOn(p)) throw new HttpError(404, 'that sign-in option is not set up');
  if (!appUrl()) throw new HttpError(409, 'set the panel URL in Settings first');
  throttle('oauth:' + c.ip, 40, 300000);
  const u = new URL(oauthUrls(p).authorize);
  for (const [k, v] of Object.entries({ client_id: getSetting(`oauth_${p}_id`), redirect_uri: oauthBack(p), response_type: 'code', scope: OAUTH[p].scope, state: newChallenge('oauth:' + p, null), prompt: 'select_account' })) u.searchParams.set(k, v);
  c.redirect(u.toString());
}, { public: true });
route('GET', '/api/oauth/:p/callback', async (c) => {
  const p = c.params.p; if (!OAUTH[p] || !oauthOn(p)) return oauthFail(c, 'not set up');
  if (c.q.get('error')) return oauthFail(c, 'cancelled');
  try { takeChallenge(String(c.q.get('state') || ''), 'oauth:' + p); } catch (e) { return oauthFail(c, 'expired, try again'); }
  const code = String(c.q.get('code') || ''); if (!code) return oauthFail(c, 'no code');
  const U = oauthUrls(p); let access;
  try {
    const t = await fetch(U.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ client_id: getSetting(`oauth_${p}_id`), client_secret: dec(getSetting(`oauth_${p}_secret`)), code, grant_type: 'authorization_code', redirect_uri: oauthBack(p) }), signal: AbortSignal.timeout(10000) });
    const tj = await t.json().catch(() => ({})); if (!t.ok || !tj.access_token) return oauthFail(c, 'the provider refused the sign-in');
    access = tj.access_token;
  } catch (e) { return oauthFail(c, 'could not reach the provider'); }
  let prof;
  try { const r = await fetch(U.userinfo, { headers: { Authorization: 'Bearer ' + access, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }); if (!r.ok) return oauthFail(c, 'could not read your profile'); prof = OAUTH[p].profile(await r.json()); }
  catch (e) { return oauthFail(c, 'could not read your profile'); }
  if (!prof.sid) return oauthFail(c, 'no account id from the provider');
  if (!prof.email || !prof.verified) return oauthFail(c, 'your email is not verified with the provider');
  let user = null; const link = one('SELECT user_id FROM oauth_links WHERE provider=? AND subject=?', p, prof.sid);
  if (link) user = one('SELECT * FROM users WHERE id=?', link.user_id);
  if (!user) user = one('SELECT * FROM users WHERE email<>\'\' AND email=? COLLATE NOCASE', prof.email);
  if (!user) {
    if (!registrationOpen()) return oauthFail(c, 'no account for this login, and account creation is off');
    const base = (prof.name || prof.email.split('@')[0]).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 26) || 'user';
    let name = base, n = 1; while (one('SELECT 1 AS x FROM users WHERE username=?', name)) name = base.slice(0, 26) + (++n);
    const id = Number(exec('INSERT INTO users(username,pass,email,role,created) VALUES(?,?,?,?,?)', name, await hashPw(rnd(32)), prof.email, 'user', Date.now()).lastInsertRowid);
    user = one('SELECT * FROM users WHERE id=?', id); record(id, null, `created an account with ${p}`);
  }
  if (!link) exec('INSERT OR IGNORE INTO oauth_links(provider,subject,user_id,created) VALUES(?,?,?,?)', p, prof.sid, user.id, Date.now());
  const { token } = newSession(user.id); record(user.id, null, `signed in with ${p}`);
  c.setCookie(token); c.redirect(`${appUrl()}/#/`);
}, { public: true });

// ============================ VPS (LXC containers) and terminals ============================
const VPS_IMAGES = [
  { id: 'debian-12', distro: 'debian', release: 'bookworm', label: 'Debian 12 (Bookworm)' },
  { id: 'debian-13', distro: 'debian', release: 'trixie', label: 'Debian 13 (Trixie)' },
  { id: 'ubuntu-2204', distro: 'ubuntu', release: 'jammy', label: 'Ubuntu 22.04 LTS (Jammy)' },
  { id: 'ubuntu-2404', distro: 'ubuntu', release: 'noble', label: 'Ubuntu 24.04 LTS (Noble)' },
];
route('GET', '/api/vps/images', (c) => { needPerm(c, 'servers.create'); c.json(VPS_IMAGES.map(({ id, label }) => ({ id, label }))); });
// Terminal: the panel checks the permission and forwards to the node. Keystrokes are not logged; opening and closing are.
route('POST', '/api/servers/:id/terminal', async (c) => {
  const s = serverFor(c, c.params.id, 'vps.terminal'); const b = await c.body();
  if (!['open', 'read', 'input', 'resize', 'close'].includes(b.action)) throw bad('bad terminal action');
  if (b.action === 'open' && s.kind !== 'vps') throw new HttpError(409, 'this server is not a VPS');
  const r = await wings(s.node, 'POST', `/servers/${s.id}/terminal`, b, { timeout: 20000 });
  if (b.action === 'open') record(c.user.id, s.id, 'opened a terminal');
  if (b.action === 'close') record(c.user.id, s.id, 'closed a terminal');
  c.json(r);
});

// --- activity
route('GET', '/api/activity', (c) => {
  const before = +c.q.get('before') || 9e15, lim = Math.min(+c.q.get('limit') || 50, 200), sid = c.q.get('server');
  const sel = 'SELECT a.id,a.ts,a.text,a.server_id,u.username,s.name AS server FROM activity a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN servers s ON s.id=a.server_id';
  if (sid) { serverFor(c, sid); return c.json(all(sel + ' WHERE a.server_id=? AND a.id<? ORDER BY a.id DESC LIMIT ?', sid, before, lim)); }
  if (hasGlobal(c.user, 'activity.all')) return c.json(all(sel + ' WHERE a.id<? ORDER BY a.id DESC LIMIT ?', before, lim));
  c.json(all(sel + ' WHERE a.id<? AND (a.user_id=? OR a.server_id IN (SELECT id FROM servers WHERE owner_id=? UNION SELECT server_id FROM subusers WHERE user_id=?)) ORDER BY a.id DESC LIMIT ?', before, c.user.id, c.user.id, c.user.id, lim));
});

// --- settings (admin): app URL + email
route('GET', '/api/settings', (c) => {
  needPerm(c, 'settings.manage'); c.json({ app_url: appUrl(), smtp_host: getSetting('smtp_host'), smtp_port: +getSetting('smtp_port', '587'), smtp_secure: getSetting('smtp_secure', 'starttls'), smtp_user: getSetting('smtp_user'), smtp_has_pass: !!getSetting('smtp_pass'), smtp_from: getSetting('smtp_from'), smtp_verify: getSetting('smtp_verify', '1') === '1', mail_ready: mailReady() });
});
route('PUT', '/api/settings', async (c) => {
  needPerm(c, 'settings.manage'); const b = await c.body(); const url = optStr(b.app_url, 200).replace(/\/$/, '');
  if (url && !/^https?:\/\/[^\s/]+$/.test(url)) throw bad('the panel URL must look like https://panel.example.com (no path)');
  const secure = ['ssl', 'starttls', 'none'].includes(b.smtp_secure) ? b.smtp_secure : 'starttls'; const from = optStr(b.smtp_from, 200);
  if (from && !EMAIL_RE.test((from.match(/<([^<>\s]+)>/) || [null, from])[1])) throw bad('the From address looks wrong (use name@example.com or Name <name@example.com>)');
  if (/[\r\n]/.test(from)) throw bad('bad From address');
  setSetting('app_url', url); setSetting('smtp_host', optStr(b.smtp_host, 200)); setSetting('smtp_port', Math.min(Math.max(parseInt(b.smtp_port) || 587, 1), 65535)); setSetting('smtp_secure', secure);
  setSetting('smtp_user', optStr(b.smtp_user, 200)); if (typeof b.smtp_pass === 'string' && b.smtp_pass !== '') setSetting('smtp_pass', enc(b.smtp_pass)); if (b.clear_smtp_pass) setSetting('smtp_pass', '');
  setSetting('smtp_from', from); setSetting('smtp_verify', b.smtp_verify === false ? '0' : '1'); record(c.user.id, null, 'changed email settings'); c.json({ ok: true, mail_ready: mailReady() });
});
route('POST', '/api/settings/test-email', async (c) => {
  needPerm(c, 'settings.manage'); const to = checkEmail((await c.body()).to, false); try { await sendMail(to, 'Stratus test email', 'If you can read this, email from Stratus works.\n'); } catch (e) { throw new HttpError(502, 'sending failed: ' + e.message); } c.json({ ok: true });
});

// -------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const statics = new Map(), PUB = path.join(__dirname, 'public');
for (const f of fs.existsSync(PUB) ? fs.readdirSync(PUB) : []) { const buf = fs.readFileSync(path.join(PUB, f)); statics.set('/' + f, { buf, gz: zlib.gzipSync(buf, { level: 9 }), type: MIME[path.extname(f)] || 'application/octet-stream', etag: '"' + sha(buf).slice(0, 16) + '"' }); }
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
  const secure = !!req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https'); const cookies = [];
  const ctx = { req, res, q: url.searchParams, ip, params: {}, user: null, session: null, viaKey: false,
    json(obj, code = 200) { const d = JSON.stringify(obj); res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d), 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) }); res.end(d); },
    setCookie(t) { cookies.push(`stratus_session=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${secure ? '; Secure' : ''}`); },
    clearCookie() { cookies.push('stratus_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'); },
    redirect(url) { res.writeHead(302, { ...SEC, Location: url, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) }); res.end(); },
    body() { return new Promise((ok, no) => { let n = 0; const ch = []; let big = false; req.on('data', (d) => { if (big) return; n += d.length; if (n > 1048576) { big = true; no(new HttpError(413, 'body too large')); } else ch.push(d); });
      req.on('end', () => { try { ok(ch.length ? JSON.parse(Buffer.concat(ch)) : {}); } catch { no(bad('invalid JSON')); } }); req.on('error', no); }); } };
  let r = null;
  for (const x of routes) { if (x.method !== req.method) continue; const m = x.re.exec(p); if (m) { r = x; ctx.params = { ...m.groups }; break; } }
  if (!r) throw new HttpError(404, 'not found');
  if (!r.public) {
    const authz = req.headers.authorization || '';
    if (/^Bearer stk_[a-f0-9]{48}$/.test(authz)) {                                  // API key
      throttle('key:' + ip, 600, 60000); const u = keyAuth(authz.slice(7), ip, req.method); if (!u) throw new HttpError(401, 'invalid API key');
      if (r.sessionOnly) throw new HttpError(403, 'this endpoint cannot be used with an API key'); ctx.user = u; ctx.viaKey = true;
    } else { const s = getSession(cookieOf(req, 'stratus_session')); if (!s) throw new HttpError(401, 'not signed in'); ctx.session = s; ctx.user = s.user; }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && !ctx.viaKey) {                // CSRF: same-origin + token (cookie sessions only)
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
    const name = checkUser(a[1] || ''), pw = checkPass(await readStdin()), hash = await hashPw(pw); const ex = one('SELECT id FROM users WHERE username=?', name);
    if (!ex && a[0] === '--reset-password') throw new Error('no such user: ' + name);
    if (ex) { exec('UPDATE users SET pass=?, role=CASE WHEN ?=1 THEN \'admin\' ELSE role END WHERE id=?', hash, a[0] === '--create-admin' ? 1 : 0, ex.id); dropUserSessions(ex.id); console.log('updated user ' + name); }
    else { exec('INSERT INTO users(username,pass,role,created) VALUES(?,?,?,?)', name, hash, 'admin', Date.now()); console.log('created admin ' + name); }
    return true;
  }
  if (a[0] === '--export-backup') {                 // database + encryption key + config, in one file
    const file = a[1]; if (!file) throw new Error('usage: --export-backup FILE.tar.gz');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stratus-backup-'));
    db.exec(`VACUUM INTO '${path.join(tmp, 'stratus.db')}'`);
    fs.copyFileSync(KEYFILE, path.join(tmp, 'secret.key'));
    if (process.env.STRATUS_CONFIG && fs.existsSync(process.env.STRATUS_CONFIG)) fs.copyFileSync(process.env.STRATUS_CONFIG, path.join(tmp, 'config.json'));
    execFileSync('tar', ['-czf', file, '-C', tmp, '.']); fs.chmodSync(file, 0o600); fs.rmSync(tmp, { recursive: true, force: true });
    console.log('backup written to ' + file + ' (keep it safe: it contains the encryption key)'); return true;
  }
  if (a[0] === '--add-node') { if (!a[3]) throw new Error('usage: --add-node NAME URL TOKEN'); exec('INSERT INTO nodes(name,url,token) VALUES(?,?,?)', a[1], a[2].replace(/\/$/, ''), enc(a[3])); console.log('added node ' + a[1]); return true; }
  if (a[0] === '--set-app-url') { if (!/^https?:\/\/[^\s/]+$/.test(a[1] || '')) throw new Error('usage: --set-app-url https://panel.example.com'); setSetting('app_url', a[1]); console.log('panel URL set'); return true; }
  if (a[0] === '--add-dbhost') { if (!a[4]) throw new Error('usage: --add-dbhost NAME HOST PORT ADMIN_USER  (password on stdin)'); exec('INSERT INTO dbhosts(name,host,port,admin_user,admin_pass) VALUES(?,?,?,?,?)', a[1], a[2], +a[3], a[4], enc(await readStdin())); console.log('added database host ' + a[1]); return true; }
  if (a[0] === '--admin') {
    const [sub, ...args] = a.slice(1); const user = (n) => { const u = one('SELECT id,username FROM users WHERE username=?', n || ''); if (!u) throw new Error('no such user: ' + n); return u; };
    const need = (n) => { if (args.length < n) throw new Error('missing arguments; see: stratus help'); };
    if (sub === 'list-users') { for (const u of all('SELECT id,username,role,email,created FROM users ORDER BY id')) console.log([u.id, u.username, u.role, u.email || '-', new Date(u.created).toISOString().slice(0, 10)].join('\t')); return true; }
    if (sub === 'set-role') { need(2); if (!['admin', 'user'].includes(args[1])) throw new Error('role must be admin or user'); const u = user(args[0]); exec('UPDATE users SET role=? WHERE id=?', args[1], u.id); dropUserSessions(u.id); console.log(`${u.username} is now ${args[1]}`); return true; }
    if (sub === 'list-keys') { need(1); const u = user(args[0]); for (const k of all('SELECT id,name,prefix,scope,last_used FROM api_keys WHERE user_id=? ORDER BY id', u.id)) console.log([k.id, k.name, k.prefix + '…', k.scope, k.last_used ? new Date(k.last_used).toISOString() : 'never'].join('\t')); return true; }
    if (sub === 'create-key') { need(2); const u = user(args[0]); if (one('SELECT COUNT(*) AS n FROM api_keys WHERE user_id=?', u.id).n >= 25) throw new Error('that user already has 25 API keys'); const secret = 'stk_' + rnd(24); exec('INSERT INTO api_keys(user_id,name,hash,prefix,scope,allowed_ips,created) VALUES(?,?,?,?,?,?,?)', u.id, str(args[1], 60, 'name'), sha(secret), secret.slice(0, 8), 'full', '', Date.now()); console.log(secret); console.error('Copy this key now; it cannot be shown again.'); return true; }
    if (sub === 'revoke-key') { need(2); const u = user(args[0]); const k = one('SELECT hash FROM api_keys WHERE user_id=? AND id=?', u.id, +args[1]); if (!k) throw new Error('no such key'); keyCache.delete(k.hash); exec('DELETE FROM api_keys WHERE hash=?', k.hash); console.log('revoked key ' + args[1]); return true; }
    if (sub === 'servers') { for (const r of all('SELECT s.id,s.name,s.expired,n.name AS node,u.username AS owner FROM servers s JOIN nodes n ON n.id=s.node_id JOIN users u ON u.id=s.owner_id ORDER BY s.name')) console.log([r.id, r.name, r.owner, r.node, r.expired ? 'expired' : 'active'].join('\t')); return true; }
    if (sub === 'db-check') { console.log(Object.values(db.prepare('PRAGMA integrity_check').get())[0]); const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; console.log(`users ${n('users')}, servers ${n('servers')}, nodes ${n('nodes')}`); return true; }
    throw new Error('unknown admin command. Try: list-users, set-role, list-keys, create-key, revoke-key, servers, db-check');
  }
  return false;
}
cli().then((did) => {
  if (did) return process.exit(0);
  if (!one('SELECT 1 AS x FROM users LIMIT 1')) console.log('No users yet. Create an admin:  echo "PASSWORD" | node server.js --create-admin NAME');
  server.listen(PORT, HOST, () => console.log(`Stratus Panel listening on http://${HOST}:${PORT}`));
}).catch((e) => { console.error(e.message); process.exit(1); });
const bye = () => { server.close(); db.close(); process.exit(0); }; process.on('SIGTERM', bye); process.on('SIGINT', bye);
