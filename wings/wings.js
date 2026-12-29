#!/usr/bin/env node
'use strict';
// Wings - node daemon for Stratus Panel. Zero dependencies, Node >= 18.
// Runs game servers as real processes (or Docker containers), streams consoles
// over SSE, and offers a jailed file manager plus backups.
const http = require('node:http'), https = require('node:https'), fs = require('node:fs'), path = require('node:path');
const os = require('node:os'), crypto = require('node:crypto'), net = require('node:net'), dns = require('node:dns');
const { spawn, execFile } = require('node:child_process');

const VERSION = '2.16.0';
const CFG = JSON.parse(fs.readFileSync(process.env.WINGS_CONFIG || '/etc/wings/config.json', 'utf8'));
const TOKEN = Buffer.from(CFG.token);
const ROOT = path.join(CFG.data_dir || '/var/lib/wings', 'servers');
const BACKUPS = path.join(CFG.data_dir || '/var/lib/wings', 'backups');
const DOCKER = !!CFG.docker;
const MAX_UPLOAD = (CFG.max_upload_mb || 512) * 1048576;
const MAX_EDIT = 512 * 1024, LOG_MAX = 500, MAX_BACKUPS = CFG.max_backups || 10;
const ID_RE = /^[a-z0-9]{1,24}$/;
const MAX_DL = (CFG.max_download_mb || 1024) * 1048576;
const BAD_ENV = /^(PATH|HOME|SHELL|IFS|ENV|BASH_ENV|NODE_OPTIONS|LD_.*)$/;
fs.mkdirSync(ROOT, { recursive: true }); fs.mkdirSync(BACKUPS, { recursive: true });

const servers = new Map();
const startedAt = Date.now();

// ---------------------------------------------------------------- helpers
function splitArgs(s) {                      // minimal shell-like tokenizer (quotes, no expansion)
  const out = []; let cur = '', q = null, has = false;
  for (const ch of String(s)) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) { out.push(cur); cur = ''; has = false; } }
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}
const run = (cmd, args, opts = {}) => new Promise((res) =>
  execFile(cmd, args, { timeout: 15000, ...opts }, (err, stdout, stderr) => res({ err, stdout: String(stdout), stderr: String(stderr) })));

class Srv {
  constructor(id) {
    this.id = id; this.dir = path.join(ROOT, id); this.data = path.join(this.dir, 'data');
    this.cfg = {}; this.proc = null; this.log = []; this.clients = new Set();
    this.stats = { mem: 0, cpu: 0 }; this.lastTicks = null; this.exitWaiters = [];
    fs.mkdirSync(this.data, { recursive: true });
  }
  get running() { return !!this.proc; }
  get containerImage() { return this.cfg.image || CFG.default_image || ''; }
  get dockerMode() { return DOCKER && !!this.containerImage; }
  get container() { return 'stratus-' + this.id; }
  loadCfg() { try { this.cfg = JSON.parse(fs.readFileSync(path.join(this.dir, 'config.json'), 'utf8')); } catch { this.cfg = {}; } }
  saveCfg(c) {
    const env = {};
    for (const [k, v] of Object.entries(c.env || {})) if (/^[A-Z][A-Z0-9_]{0,39}$/.test(k) && !BAD_ENV.test(k)) env[k] = String(v).replace(/\0/g, '').slice(0, 1000);
    const ports = (Array.isArray(c.ports) ? c.ports : []).filter((p) => p && Number.isInteger(p.port) && p.port > 0 && p.port < 65536)
      .map((p) => ({ ip: /^([0-9.]+|[0-9a-fA-F:]+)$/.test(p.ip || '') ? p.ip : '0.0.0.0', port: p.port })).slice(0, 64);
    this.cfg = { ...(c.kind === 'lxc' ? { kind: 'lxc', lxc: { distro: String(c.lxc?.distro || 'debian').slice(0, 32), release: String(c.lxc?.release || 'bookworm').slice(0, 32), arch: String(c.lxc?.arch || 'amd64').slice(0, 16) } } : {}), cmd: String(c.cmd || ''), image: String(c.image || ''), memory: Math.max(64, parseInt(c.memory) || 1024), stop_cmd: String(c.stop_cmd || ''), env, ports, cpu: Math.max(0, parseInt(c.cpu) || 0), disk: Math.max(0, parseInt(c.disk) || 0), pids: Math.max(0, parseInt(c.pids) || 0) };
    fs.writeFileSync(path.join(this.dir, 'config.json'), JSON.stringify(this.cfg));
  }
  say(line) {
    this.log.push(line); if (this.log.length > LOG_MAX) this.log.shift();
    this.broadcast('line', line); this.persistLine(line);
  }
  // console history on disk: buffered appends, rotated at log_rotate_bytes (one previous file is kept)
  persistLine(line) {
    this._pending = (this._pending || '') + line + '\n';
    if (!this._flushing) { this._flushing = setTimeout(() => this.flushLog(), 500); this._flushing.unref(); }
  }
  flushLog() {
    this._flushing = null; const text = this._pending || ''; this._pending = '';
    if (!text) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true }); const f = path.join(this.dir, 'console.log');
      const size = fs.existsSync(f) ? fs.statSync(f).size : 0;
      if (size > 0 && size + text.length > LOG_ROTATE) { fs.renameSync(f, f + '.1'); }
      fs.appendFileSync(f, text);
    } catch (e) { console.error('console history not saved:', e.message); }
  }
  logFiles() { return [path.join(this.dir, 'console.log.1'), path.join(this.dir, 'console.log')].filter((f) => fs.existsSync(f)); }
  searchLog(q, limit) {
    const needle = q.toLowerCase(), hits = [];
    for (const f of this.logFiles()) for (const line of fs.readFileSync(f, 'utf8').split('\n')) if (line && line.toLowerCase().includes(needle)) hits.push(line);
    return hits.slice(-limit);
  }
  broadcast(ev, data) {
    const msg = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const r of this.clients) r.write(msg);
  }
  status() { if (this.cfg.kind === 'lxc') return { status: this.lxcUp ? 'running' : 'offline', mem: this.lxcUp ? this.lxcMem() : 0, cpu: 0 }; return { status: this.running ? 'running' : 'offline', mem: this.stats.mem, cpu: this.stats.cpu }; }

  lxcName() { return 'stratus-' + this.id; }
  lxcCfgFile() { return path.join(CFG.lxc_path || '/var/lib/lxc', this.lxcName(), 'config'); }
  async lxcState() { const r = await run('lxc-info', ['-n', this.lxcName(), '-s'], { timeout: 10000 }); return (r.stdout || '').trim().toUpperCase(); }
  async lxcEnsure() {
    if (!fs.existsSync(this.lxcCfgFile())) {
      const o = this.cfg.lxc || {};
      this.say(`[wings] creating ${o.distro || 'debian'} ${o.release || ''} (first start downloads the image)`);
      const r = await run('lxc-create', ['-n', this.lxcName(), '-t', 'download', '--', '-d', String(o.distro || 'debian'), '-r', String(o.release || 'bookworm'), '-a', String(o.arch || 'amd64')], { timeout: 1800000 });
      if (r.err) throw new Error('lxc-create failed: ' + (r.stderr || r.err.message).trim().split('\n').pop());
    }
    // limits are written on every start, so panel changes apply at the next start
    const kept = fs.readFileSync(this.lxcCfgFile(), 'utf8').split('\n').filter((l) => !/^lxc\.cgroup2\.|^# stratus/.test(l)).join('\n').replace(/\n+$/, '\n');
    const add = ['# stratus limits'];
    if (this.cfg.memory) add.push(`lxc.cgroup2.memory.max = ${this.cfg.memory * 1048576}`);
    if (this.cfg.cpu) add.push(`lxc.cgroup2.cpu.max = ${this.cfg.cpu * 1000} 100000`);
    if (this.cfg.pids) add.push(`lxc.cgroup2.pids.max = ${this.cfg.pids}`);
    fs.writeFileSync(this.lxcCfgFile(), kept + add.join('\n') + '\n');
  }
  async lxcStart() {
    if (this.lxcUp) return;
    try { await this.lxcEnsure(); } catch (e) { return this.say('[wings] ' + e.message); }
    const r = await run('lxc-start', ['-n', this.lxcName(), '-d'], { timeout: 120000 });
    if (r.err) return this.say('[wings] could not start the VPS: ' + (r.stderr || '').trim().split('\n').pop());
    for (let i = 0; i < 60 && (await this.lxcState()) !== 'RUNNING'; i++) await new Promise((res) => setTimeout(res, 1000));
    this.lxcUp = (await this.lxcState()) === 'RUNNING';
    this.say(this.lxcUp ? '[wings] VPS running' : '[wings] VPS did not come up in time');
  }
  async lxcStop(force) {
    if (!this.lxcUp && !force) return;
    this.say(force ? '[wings] killing VPS' : '[wings] stopping VPS...');
    await run('lxc-stop', ['-n', this.lxcName(), ...(force ? ['-k'] : ['-t', '60'])], { timeout: 90000 });
    this.lxcUp = (await this.lxcState()) === 'RUNNING';
    for (const t of [...TERMS.values()]) if (t.server === this.id) closeTerm(t);
    if (!this.lxcUp) this.say('[wings] VPS stopped');
  }
  lxcMem() { try { return Math.round(Number(fs.readFileSync(`/sys/fs/cgroup/lxc.payload.${this.lxcName()}/memory.current`, 'utf8')) / 1048576); } catch { return 0; } }
  async start() {
    if (this.cfg.kind === 'lxc') return this.lxcStart();
    if (this.running) return;
    if (!this.cfg.cmd) return this.say('[wings] no start command configured');
    if (CFG.require_container && !this.dockerMode) return this.say('[wings] not started: this node runs servers in containers so memory, CPU and process limits are enforced. Give the server a Docker image (eggs include one), or set default_image in the Wings config.');
    const argv = splitArgs(this.cfg.cmd), env = this.cfg.env || {}, ports = this.cfg.ports || [];
    if (!this.dockerMode) for (const pt of ports) if (!(await portFree(pt))) return this.say(`[wings] port ${pt.port} is already in use on this machine; not starting`);
    let p;
    try {
      if (this.dockerMode) {
        await run('docker', ['rm', '-f', this.container]);
        const pub = ports.flatMap((pt) => { const ip = pt.ip === '0.0.0.0' ? '' : (pt.ip.includes(':') ? `[${pt.ip}]:` : pt.ip + ':'); return ['-p', `${ip}${pt.port}:${pt.port}/tcp`, '-p', `${ip}${pt.port}:${pt.port}/udp`]; });
        p = spawn('docker', ['run', '-i', '--rm', '--name', this.container, '-m', this.cfg.memory + 'm', '--memory-swap', this.cfg.memory + 'm', '--security-opt', 'no-new-privileges', '--user', `${process.getuid()}:${process.getgid()}`, ...(this.cfg.cpu ? ['--cpus', String(this.cfg.cpu / 100)] : []), ...(this.cfg.pids ? ['--pids-limit', String(this.cfg.pids)] : []), '-v', this.data + ':/data', '-w', '/data',
          ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ...pub, this.containerImage, ...argv], { stdio: ['pipe', 'pipe', 'pipe'] });
      } else {
        p = spawn(argv[0], argv.slice(1), { cwd: this.data, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
          env: { PATH: process.env.PATH, HOME: this.data, LANG: 'C.UTF-8', TERM: 'xterm', ...env } });
      }
    } catch (e) { return this.say('[wings] could not start: ' + e.message); }
    this.proc = p; this.lastTicks = null; this.stats = { mem: 0, cpu: 0 };
    this.say('[wings] server started');
    const pump = (stream) => { let buf = ''; stream.setEncoding('utf8'); stream.on('data', (d) => {
      buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { this.say(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
      if (buf.length > 65536) { this.say(buf); buf = ''; } }); };
    pump(p.stdout); pump(p.stderr);
    p.stdin.on('error', () => {});
    p.on('error', (e) => this.say('[wings] process error: ' + e.message));
    p.on('close', (code, sig) => {
      if (this.proc === p) this.proc = null;
      this.stats = { mem: 0, cpu: 0 };
      this.say(`[wings] process exited (${sig || 'code ' + code})`);
      this.broadcast('stats', this.status());
      for (const w of this.exitWaiters.splice(0)) w();
    });
    this.broadcast('stats', this.status());
  }
  waitExit(ms) {
    return new Promise((res) => { if (!this.running) return res(true);
      const t = setTimeout(() => { const i = this.exitWaiters.indexOf(done); if (i >= 0) this.exitWaiters.splice(i, 1); res(false); }, ms);
      const done = () => { clearTimeout(t); res(true); }; this.exitWaiters.push(done); });
  }
  async stop() {
    if (this.cfg.kind === 'lxc') return this.lxcStop(false);
    if (!this.running) return;
    this.say('[wings] stopping...');
    try {
      if (this.cfg.stop_cmd) this.proc.stdin.write(this.cfg.stop_cmd + '\n');
      else if (this.dockerMode) run('docker', ['stop', '-t', '30', this.container], { timeout: 45000 });
      else process.kill(-this.proc.pid, 'SIGTERM');
    } catch {}
    if (!(await this.waitExit(30000))) { this.say('[wings] did not stop in time, killing'); await this.kill(); }
  }
  async kill() {
    if (this.cfg.kind === 'lxc') return this.lxcStop(true);
    if (!this.running) return;
    try { if (this.dockerMode) await run('docker', ['kill', this.container]); else process.kill(-this.proc.pid, 'SIGKILL'); }
    catch { try { this.proc.kill('SIGKILL'); } catch {} }
    await this.waitExit(10000);
  }
  command(text) {
    if (!this.running) return false;
    try { this.proc.stdin.write(text + '\n'); this.say('> ' + text); return true; } catch { return false; }
  }

  // ---- trash: deleted items are kept for 7 days under <server>/trash
  trashDir() { return path.join(this.dir, 'trash'); }
  trashItems() {
    const out = []; let names = []; try { names = fs.readdirSync(this.trashDir()); } catch { return out; }
    for (const n of names) { if (!TRASH_ID.test(n)) continue; try { const m = JSON.parse(fs.readFileSync(path.join(this.trashDir(), n, 'meta.json'), 'utf8')); out.push({ id: n, rel: m.rel, name: m.name, dir: !!m.dir, deleted: m.deleted }); } catch {} }
    return out.sort((a, b) => b.deleted - a.deleted);
  }
  trashPurge(maxAgeMs) { for (const it of this.trashItems()) if (Date.now() - it.deleted > maxAgeMs) fs.rmSync(path.join(this.trashDir(), it.id), { recursive: true, force: true }); }
  // ---- limits: disk (MB) and processes; CPU needs Docker (see README)
  dirBytes(root, cap) {
    let total = 0; const stack = [root];
    while (stack.length) {
      const d = stack.pop(); let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.isSymbolicLink()) continue;
        const fp = path.join(d, e.name);
        if (e.isDirectory()) stack.push(fp);
        else if (e.isFile()) { try { total += fs.statSync(fp).size; } catch {} }
        if (total > cap) return total;
      }
    }
    return total;
  }
  roomLeft() { if (!this.cfg.disk) return Infinity; const lim = this.cfg.disk * 1048576; return Math.max(0, lim - this.dirBytes(this.dir, lim)); }
  diskInfo() {
    this._dc ||= { at: 0, v: null };
    if (Date.now() - this._dc.at > 5000) { const used = this.dirBytes(this.dir, Infinity); this._dc = { at: Date.now(), v: { used_mb: Math.round(used / 1048576 * 10) / 10, limit_mb: this.cfg.disk || 0 } }; }
    return { used_mb: this._dc.v.used_mb, limit_mb: this.cfg.disk || 0 };   // limit is read live, usage is cached
  }
  // jail: resolve through symlinks and make sure the result stays inside data/
  safe(rel, mustExist = true) {
    const base = fs.realpathSync(this.data);
    const want = path.resolve(base, '.' + path.sep + String(rel || '').replace(/^\/+/, ''));
    let probe = want;
    while (!fs.existsSync(probe)) { if (mustExist) throw httpErr(404, 'not found'); probe = path.dirname(probe); }
    const real = fs.realpathSync(probe);
    if (real !== base && !real.startsWith(base + path.sep)) throw httpErr(400, 'path outside the server folder');
    return { full: path.join(real, path.relative(probe, want)), base, rel: path.relative(base, path.join(real, path.relative(probe, want))).split(path.sep).join('/') };
  }
}
const LOG_ROTATE = CFG.log_rotate_bytes || 5 * 1048576;
const portFree = (pt) => new Promise((res) => {
  const t = net.createServer(); t.once('error', (e) => res(e.code !== 'EADDRINUSE')); t.once('listening', () => t.close(() => res(true)));
  t.listen({ port: pt.port, host: pt.ip === '0.0.0.0' ? undefined : pt.ip, exclusive: true });
});
function isPrivateIp(ip) {
  const m = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i); if (m) ip = m[1];
  if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); }
  const l = ip.toLowerCase(); return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
}
// https-only downloader that refuses private/loopback targets (checked at connect time, so DNS tricks do not help)
function download(urlStr, dest, hops = 0, expect = null) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(urlStr); } catch { return reject(httpErr(400, 'bad download url')); }
    if (u.protocol !== 'https:') return reject(httpErr(400, 'only https downloads are allowed'));
    const lookup = (host, opts, cb) => dns.lookup(host, opts, (err, addr, fam) => {
      if (err) return cb(err);
      for (const a of (Array.isArray(addr) ? addr : [{ address: addr }])) if (!CFG.allow_private_downloads && isPrivateIp(a.address)) return cb(new Error('blocked: private address'));
      cb(null, addr, fam);
    });
    const req = https.get(u, { lookup, headers: { 'User-Agent': 'Stratus-Wings/' + VERSION }, timeout: 30000 }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) { r.resume(); if (hops >= 5) return reject(httpErr(400, 'too many redirects')); return resolve(download(new URL(r.headers.location, u).href, dest, hops + 1, expect)); }
      if (r.statusCode !== 200) { r.resume(); return reject(httpErr(502, `download failed: HTTP ${r.statusCode}`)); }
      let n = 0; const out = fs.createWriteStream(dest + '.part'); const hash = expect ? crypto.createHash(expect.algo) : null;
      const fail = (e) => { out.destroy(); fs.rm(dest + '.part', { force: true }, () => {}); reject(e); };
      r.on('data', (c) => { n += c.length; if (hash) hash.update(c); if (n > MAX_DL) { r.destroy(); fail(httpErr(413, 'download too large')); } });
      r.on('error', () => fail(httpErr(502, 'download interrupted'))); out.on('error', () => fail(httpErr(500, 'write failed')));
      out.on('finish', () => { if (hash && hash.digest('hex') !== expect.value) { fs.rmSync(dest + '.part', { force: true }); return reject(httpErr(502, 'downloaded file failed its checksum and was discarded')); } fs.renameSync(dest + '.part', dest); resolve(n); }); r.pipe(out);
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', (e) => reject(httpErr(502, 'download failed: ' + e.message)));
  });
}
const TRASH_ID = /^[0-9]+-[0-9a-f]{8}$/;
// ---- VPS (LXC system containers) and terminal sessions ----
// A VPS is a container with a full Debian or Ubuntu userspace (its own init and package manager).
// Wings drives it with the LXC tools. Terminals run inside a pseudo-terminal, so editors and full-screen programs work.
const TERMS = new Map(); const TERM_MAX = 4, TERM_IDLE = 15 * 60000, TERM_BUF = 512 * 1024, TERM_INPUT_MAX = 16000;
const PTY_PY = [
  'import os,pty,sys,struct,fcntl,termios,base64,threading',
  'rows,cols=int(sys.argv[1]),int(sys.argv[2]); argv=sys.argv[3:]',
  'pid,fd=pty.fork()',
  'if pid==0:',
  '    os.environ.setdefault("TERM","xterm-256color")',
  '    os.execvp(argv[0],argv)',
  'def setsize(r,c):',
  '    fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",r,c,0,0))',
  'setsize(rows,cols)',
  'def pump():',
  '    while True:',
  '        try:',
  '            d=os.read(fd,4096)',
  '        except OSError:',
  '            break',
  '        if not d:',
  '            break',
  '        sys.stdout.buffer.write(d); sys.stdout.buffer.flush()',
  '    os._exit(0)',
  'threading.Thread(target=pump,daemon=True).start()',
  'for line in sys.stdin.buffer:',
  '    line=line.rstrip(b"\\n")',
  '    if line[:1]==b"I":',
  '        try:',
  '            os.write(fd,base64.b64decode(line[1:]))',
  '        except OSError:',
  '            break',
  '    elif line[:1]==b"R":',
  '        try:',
  '            r,c=line[1:].split(); setsize(int(r),int(c))',
  '        except Exception:',
  '            pass',
  'try:',
  '    os.kill(pid,9)',
  'except Exception:',
  '    pass',
].join('\n');
const clampInt = (v, min, max, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
function termArgv(s) { return CFG.lxc_attach_cmd ? splitArgs(CFG.lxc_attach_cmd.replace(/\{name\}/g, s.lxcName())) : ['lxc-attach', '-n', s.lxcName(), '--', '/bin/bash', '-l']; }
function closeTerm(t) { try { t.proc.kill('SIGKILL'); } catch {} TERMS.delete(t.sid); }
function termAppend(t, d) {
  t.buf = Buffer.concat([t.buf, d]); t.total += d.length;
  if (t.buf.length > TERM_BUF) { const drop = t.buf.length - TERM_BUF; t.buf = t.buf.subarray(drop); t.base += drop; }
}
setInterval(() => { const now = Date.now(); for (const t of [...TERMS.values()]) if (now - t.last > TERM_IDLE || (t.closed && now - t.last > 60000)) closeTerm(t); }, 60000).unref();
async function terminalAction(s, b) {
  if (!s.cfg || s.cfg.kind !== 'lxc') throw httpErr(409, 'this server is not a VPS');
  const act = String(b.action || '');
  if (act === 'open') {
    if (!s.lxcUp) throw httpErr(409, 'start the VPS first');
    if ([...TERMS.values()].filter((t) => t.server === s.id).length >= TERM_MAX) throw httpErr(429, `at most ${TERM_MAX} terminals per VPS`);
    const cols = clampInt(b.cols, 20, 400, 100), rows = clampInt(b.rows, 5, 120, 30), sid = crypto.randomBytes(9).toString('base64url');
    const proc = spawn('python3', ['-I', '-u', '-c', PTY_PY, String(rows), String(cols), ...termArgv(s)], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TERM: 'xterm-256color' } });
    const t = { sid, server: s.id, proc, buf: Buffer.alloc(0), base: 0, total: 0, closed: false, last: Date.now() };
    proc.stdout.on('data', (d) => termAppend(t, d)); proc.stderr.on('data', (d) => termAppend(t, d));
    proc.on('exit', () => { t.closed = true; t.last = Date.now(); }); proc.stdin.on('error', () => {});
    TERMS.set(sid, t); return { sid, cols, rows };
  }
  const t = TERMS.get(String(b.sid || '')); if (!t || t.server !== s.id) throw httpErr(404, 'no such terminal (it may have closed)');
  t.last = Date.now();
  if (act === 'read') {
    const from = Math.max(0, parseInt(b.from, 10) || 0), off = Math.max(from, t.base) - t.base;
    return { data: t.buf.subarray(off).toString('base64'), next: t.total, closed: t.closed, dropped: from < t.base };
  }
  if (act === 'input') {
    if (t.closed) throw httpErr(409, 'the terminal has closed');
    const data = typeof b.data === 'string' ? b.data : ''; if (data.length > TERM_INPUT_MAX) throw httpErr(413, 'input too large');
    t.proc.stdin.write('I' + data + '\n'); return { ok: true };
  }
  if (act === 'resize') { t.proc.stdin.write(`R${clampInt(b.rows, 5, 120, 30)} ${clampInt(b.cols, 20, 400, 100)}\n`);  return { ok: true }; }   // the helper takes rows first
  if (act === 'close') { closeTerm(t); return { ok: true }; }
  throw httpErr(400, 'bad terminal action');
}

// ---- SFTP (OpenSSH) on this node: the root helper does the work; Wings only asks it, through sudo
async function sftpAction(action, id, password) {
  if (!['enable', 'setpass', 'disable', 'reown'].includes(action)) throw httpErr(400, 'bad sftp action');
  if (!ID_RE.test(id)) throw httpErr(400, 'bad server id');
  if (action === 'setpass' && (typeof password !== 'string' || password.length < 12 || password.length > 200 || /[\r\n:]/.test(password))) throw httpErr(400, 'bad password');
  const helper = CFG.sftp_helper || '/usr/local/sbin/stratus-sftp-helper';
  if (!fs.existsSync(helper)) throw httpErr(501, 'SFTP is not set up on this node (run the installer with SFTP enabled)');
  const direct = CFG.sftp_sudo === false;
  await new Promise((res, rej) => {
    const p = spawn(direct ? helper : 'sudo', direct ? [action, id] : ['-n', helper, action, id], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.on('error', () => rej(httpErr(500, 'could not run the SFTP helper')));
    p.on('close', (code) => (code === 0 ? res() : rej(httpErr(500, 'SFTP: ' + (err.trim().split('\n').pop() || 'the helper failed')))));
    p.stdin.on('error', () => {});
    p.stdin.end(action === 'setpass' ? password + '\n' : '');
  });
  return { ok: true };
}
// ownership: every node hands SFTP-created files back to the wings user every few minutes
setInterval(async () => {
  for (const s of servers.values()) await sftpAction('reown', s.id).catch(() => {});
}, CFG.reown_interval_ms || 300000).unref();

const httpErr = (code, message) => Object.assign(new Error(message), { code });
function getSrv(id, create) {
  if (!ID_RE.test(id)) return null;
  let s = servers.get(id);
  if (!s && create) { s = new Srv(id); servers.set(id, s); }
  return s || null;
}

// ----------------------------------------------------------------- stats
const TICKS = 100;
setInterval(() => {
  const nat = [...servers.values()].filter((s) => s.running && !s.dockerMode);
  if (nat.length) {
    const groups = new Map();
    try { for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let st; try { st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { continue; }
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');           // fields after "(comm) "
      const pgrp = +f[2], ticks = +f[11] + +f[12], rss = +f[21];
      const g = groups.get(pgrp) || { ticks: 0, rss: 0, n: 0 }; g.ticks += ticks; g.rss += rss; g.n++; groups.set(pgrp, g);
    } } catch {}
    const now = Date.now();
    for (const s of nat) {
      const g = groups.get(s.proc.pid); if (!g) continue;
      if (s.cfg.pids && g.n > s.cfg.pids) { s.say(`[wings] process limit exceeded (${g.n} processes, limit ${s.cfg.pids}); stopping the server`); s.kill(); continue; }
      if (s.lastTicks) s.stats.cpu = Math.max(0, Math.round(((g.ticks - s.lastTicks.t) / TICKS) / ((now - s.lastTicks.at) / 1000) * 100));
      s.lastTicks = { t: g.ticks, at: now }; s.stats.mem = Math.round(g.rss * 4096 / 1048576);
    }
  }
  for (const s of servers.values()) if (s.running && s.clients.size) s.broadcast('stats', s.status());
}, 2000).unref();
setInterval(async () => {
  for (const s of servers.values()) if (s.running && s.dockerMode) {
    const { stdout } = await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}|{{.CPUPerc}}', s.container]);
    const m = stdout.trim().match(/^([\d.]+)\s*([KMG]?i?B)/), c = stdout.split('|')[1];
    if (m) s.stats.mem = Math.round(parseFloat(m[1]) * ({ B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2]] || 1));
    if (c) s.stats.cpu = Math.round(parseFloat(c) || 0);
  }
}, 5000).unref();

// ------------------------------------------------------------- file ops
function filesOp(s, b) {
  const op = b.op;
  if (op === 'list') {
    const { full, base, rel } = s.safe(b.path);
    if (!fs.statSync(full).isDirectory()) throw httpErr(400, 'not a folder');
    const items = fs.readdirSync(full, { withFileTypes: true }).map((d) => {
      let st = null; try { st = fs.statSync(path.join(full, d.name)); } catch {}
      return { name: d.name, dir: !!st && st.isDirectory(), size: st && st.isFile() ? st.size : 0, mtime: st ? Math.floor(st.mtimeMs) : 0, rel: (rel ? rel + '/' : '') + d.name };
    }).sort((a, c) => (c.dir - a.dir) || a.name.toLowerCase().localeCompare(c.name.toLowerCase()));
    return { path: rel, parent: full === base ? null : (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''), items };
  }
  if (op === 'read') {
    const { full } = s.safe(b.path); const st = fs.statSync(full);
    if (!st.isFile()) throw httpErr(400, 'not a file');
    if (st.size > MAX_EDIT) throw httpErr(413, 'file too large to edit (limit 512 KiB)');
    return { content: fs.readFileSync(full, 'utf8') };
  }
  if (op === 'write') {
    const { full, base } = s.safe(b.path, false); const content = String(b.content ?? '');
    if (full === base || (fs.existsSync(full) && fs.statSync(full).isDirectory())) throw httpErr(400, 'that path is a folder');
    if (Buffer.byteLength(content) > MAX_EDIT) throw httpErr(413, 'content too large (limit 512 KiB)');
    const before = fs.existsSync(full) && fs.statSync(full).isFile() ? fs.statSync(full).size : 0;
    if (s.cfg.disk && Buffer.byteLength(content) - before > s.roomLeft()) throw httpErr(413, 'disk limit reached');
    fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, content); return { ok: true };
  }
  if (op === 'mkdir') { const { full } = s.safe(b.path, false); fs.mkdirSync(full, { recursive: true }); return { ok: true }; }
  if (op === 'delete') {
    const { full, base, rel } = s.safe(b.path); if (full === base) throw httpErr(400, 'cannot delete the server root');
    const id = Date.now() + '-' + crypto.randomBytes(4).toString('hex'), dest = path.join(s.trashDir(), id);
    fs.mkdirSync(dest, { recursive: true }); fs.renameSync(full, path.join(dest, 'item'));
    fs.writeFileSync(path.join(dest, 'meta.json'), JSON.stringify({ rel, name: path.basename(full), dir: fs.statSync(path.join(dest, 'item')).isDirectory(), deleted: Date.now() }));
    return { ok: true, trashed: id };
  }
  if (op === 'trash_list') return { items: s.trashItems() };
  if (op === 'trash_restore') {
    const id = String(b.id || ''); if (!TRASH_ID.test(id)) throw httpErr(400, 'bad id');
    const it = s.trashItems().find((x) => x.id === id); if (!it) throw httpErr(404, 'not in the trash any more');
    const t = s.safe(it.rel, false); if (fs.existsSync(t.full)) throw httpErr(409, 'something with that name is already there; rename or move it first');
    fs.mkdirSync(path.dirname(t.full), { recursive: true }); fs.renameSync(path.join(s.trashDir(), id, 'item'), t.full);
    fs.rmSync(path.join(s.trashDir(), id), { recursive: true, force: true }); return { ok: true };
  }
  if (op === 'trash_empty') {
    if (b.id) { if (!TRASH_ID.test(String(b.id))) throw httpErr(400, 'bad id'); fs.rmSync(path.join(s.trashDir(), String(b.id)), { recursive: true, force: true }); }
    else fs.rmSync(s.trashDir(), { recursive: true, force: true });
    return { ok: true };
  }
  if (op === 'search') {
    const q = String(b.query || '').toLowerCase().slice(0, 100); if (!q) throw httpErr(400, 'query required');
    const base = fs.realpathSync(s.data), out = [];
    const walk = (d, depth) => {
      if (depth > 8) return; let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= 200) return; if (e.isSymbolicLink()) continue;
        const fp = path.join(d, e.name);
        if (e.name.toLowerCase().includes(q)) out.push({ rel: path.relative(base, fp).split(path.sep).join('/'), dir: e.isDirectory() });
        if (e.isDirectory()) walk(fp, depth + 1);
      }
    };
    walk(base, 0); return { results: out };
  }
  if (op === 'rename') {
    const a = s.safe(b.from), t = s.safe(b.to, false); if (a.full === a.base) throw httpErr(400, 'cannot move the server root');
    if (fs.existsSync(t.full)) throw httpErr(409, 'destination exists');
    fs.mkdirSync(path.dirname(t.full), { recursive: true }); fs.renameSync(a.full, t.full); return { ok: true };
  }
  throw httpErr(400, 'bad op');
}

// -------------------------------------------------------------- backups
const bdir = (s) => path.join(BACKUPS, s.id);
const BK_RE = /^[A-Za-z0-9._-]{1,80}\.tar\.gz$/;
function listBackups(s) {
  try { return fs.readdirSync(bdir(s)).filter((f) => BK_RE.test(f)).map((f) => { const st = fs.statSync(path.join(bdir(s), f)); return { file: f, size: st.size, mtime: Math.floor(st.mtimeMs) }; }).sort((a, b) => b.mtime - a.mtime); }
  catch { return []; }
}
async function createBackup(s, label) {
  fs.mkdirSync(bdir(s), { recursive: true });
  if (listBackups(s).length >= MAX_BACKUPS) throw httpErr(409, `backup limit reached (${MAX_BACKUPS}); delete one first`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const safeLabel = String(label || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30);
  const file = `${stamp}${safeLabel ? '-' + safeLabel : ''}.tar.gz`, tmp = path.join(bdir(s), file + '.part');
  const r = await run('tar', ['-czf', tmp, '-C', s.data, '.'], { timeout: 3600000 });
  if (r.err && !fs.existsSync(tmp)) throw httpErr(500, 'tar failed: ' + r.stderr.slice(0, 200));
  fs.renameSync(tmp, path.join(bdir(s), file)); return { file };
}
async function restoreBackup(s, file) {
  if (s.running) throw httpErr(409, 'stop the server before restoring');
  if (!BK_RE.test(file) || !fs.existsSync(path.join(bdir(s), file))) throw httpErr(404, 'backup not found');
  const problem = await checkArchive(path.join(bdir(s), file)); if (problem) throw httpErr(400, problem);
  const need = await archiveBytes(path.join(bdir(s), file)); if (s.cfg.disk && need > s.cfg.disk * 1048576) throw httpErr(413, 'the backup is larger than the disk limit');
  for (const n of fs.readdirSync(s.data)) fs.rmSync(path.join(s.data, n), { recursive: true, force: true });
  const r = await run('tar', ['-xzf', path.join(bdir(s), file), '-C', s.data], { timeout: 3600000 });
  if (r.err) throw httpErr(500, 'restore failed: ' + r.stderr.slice(0, 200));
  return { ok: true };
}

// ---------------------------------------------------------------- server
// total uncompressed size of an archive (from tar's listing)
async function archiveBytes(file) {
  const r = await run('tar', ['-tvzf', file], { timeout: 3600000 }); if (r.err) return 0; let t = 0;
  for (const l of r.stdout.split('\n')) { const f = l.trim().split(/\s+/); if (f.length > 5 && /^-/.test(f[0])) t += Number(f[2]) || 0; }
  return t;
}
// Refuse archives containing symlinks or hard links (they could point outside the server folder).
async function checkArchive(file) {
  const r = await run('tar', ['-tvzf', file], { timeout: 3600000 });
  if (r.err) return 'the archive is damaged or unreadable';
  if (r.stdout.split('\n').some((l) => /^[lh]/.test(l))) return 'the archive contains links, which are not allowed';
  return null;
}
const send = (res, obj, code = 200) => { const d = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) }); res.end(d); };
const readJson = (req, limit = 2 * 1048576) => new Promise((resolve, reject) => {
  let n = 0; const chunks = [];
  req.on('data', (c) => { n += c.length; if (n > limit) { reject(httpErr(413, 'body too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(httpErr(400, 'bad json')); } });
  req.on('error', reject);
});
const authed = (req) => { const got = Buffer.from(req.headers.authorization || ''); const want = Buffer.concat([Buffer.from('Bearer '), TOKEN]);
  return got.length === want.length && crypto.timingSafeEqual(got, want); };

async function handle(req, res) {
  if (!authed(req)) return send(res, { error: 'unauthorized' }, 401);
  const url = new URL(req.url, 'http://x'); const p = url.pathname.split('/').filter(Boolean); const q = url.searchParams, m = req.method;
  if (p[0] === 'health' && m === 'GET') return send(res, { ok: true, version: VERSION, uptime: Math.floor((Date.now() - startedAt) / 1000),
    load: os.loadavg()[0], cpus: os.cpus().length, memTotal: Math.floor(os.totalmem() / 1048576), memFree: Math.floor(os.freemem() / 1048576), servers: servers.size, docker: DOCKER });
  if (p[0] === 'ports' && m === 'POST') {          // which of these ports are already taken on this machine
    const b = await readJson(req);
    const ports = (Array.isArray(b.ports) ? b.ports : []).map(Number).filter((x) => Number.isInteger(x) && x > 0 && x < 65536).slice(0, 2000);
    const inUse = []; for (const port of ports) if (!(await portFree({ port, ip: '0.0.0.0' }))) inUse.push(port);
    return send(res, { in_use: inUse });
  }
  if (p[0] !== 'servers') return send(res, { error: 'not found' }, 404);
  if (p.length === 1 && m === 'GET') return send(res, { servers: [...servers.values()].map((s) => ({ id: s.id, ...s.status() })) });
  if (p.length === 3 && p[2] === 'sftp' && m === 'POST') { const b = await readJson(req); return send(res, await sftpAction(String(b.action || ''), p[1], b.password)); }   // works even after the server is gone
  const s = getSrv(p[1], m === 'POST' && p.length === 2);
  if (!s) return send(res, { error: 'unknown server' }, 404);
  const sub = p[2];

  if (p.length === 2) {
    if (m === 'GET') return send(res, { ...s.status(), disk: s.diskInfo(), lines: s.log.slice(-200) });
    if (m === 'POST') { s.saveCfg(await readJson(req)); return send(res, { ok: true }); }
    if (m === 'DELETE') { await s.kill(); if (q.get('purge') === '1' && s.cfg && s.cfg.kind === 'lxc') await run('lxc-destroy', ['-n', s.lxcName(), '-f'], { timeout: 120000 }); if (q.get('purge') === '1') { fs.rmSync(s.dir, { recursive: true, force: true }); fs.rmSync(bdir(s), { recursive: true, force: true }); } servers.delete(s.id); return send(res, { ok: true }); }
  }
  if (sub === 'console' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`event: backlog\ndata: ${JSON.stringify(s.log)}\n\nevent: stats\ndata: ${JSON.stringify(s.status())}\n\n`);
    s.clients.add(res); const hb = setInterval(() => res.write(': hb\n\n'), 15000);
    req.on('close', () => { clearInterval(hb); s.clients.delete(res); }); return;
  }
  if (sub === 'log' && m === 'GET' && p[3] === 'search') {
    const q = String(url.searchParams.get('q') || '').slice(0, 100); if (!q) throw httpErr(400, 'query required');
    const lim = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 200, 1), 500);
    return send(res, { lines: s.searchLog(q, lim) });
  }
  if (sub === 'log' && m === 'GET' && p[3] === 'download') {
    const files = s.logFiles(); if (!files.length) throw httpErr(404, 'no console output yet');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${s.id}-console.log"` });
    const next = (i) => { if (i >= files.length) return res.end(); const rs = fs.createReadStream(files[i]); rs.on('end', () => next(i + 1)); rs.on('error', () => res.end()); rs.pipe(res, { end: false }); };
    return next(0);
  }
  if (sub === 'terminal' && m === 'POST') { return send(res, await terminalAction(s, await readJson(req))); }
  if (sub === 'power' && m === 'POST') {
    const a = (await readJson(req)).action;
    if (a === 'start') await s.start(); else if (a === 'stop') await s.stop(); else if (a === 'kill') await s.kill();
    else if (a === 'restart') { await s.stop(); await s.start(); } else return send(res, { error: 'bad action' }, 400);
    return send(res, { ok: true });
  }
  if (sub === 'command' && m === 'POST') return s.command(String((await readJson(req)).command || '')) ? send(res, { ok: true }) : send(res, { error: 'server is not running' }, 409);
  if (sub === 'install' && m === 'POST') {
    const list = (await readJson(req)).downloads; if (!Array.isArray(list)) throw httpErr(400, 'downloads must be a list');
    for (const d of list.slice(0, 20)) {
      let host; try { host = new URL(String(d.url)).host; } catch { throw httpErr(400, 'bad download url'); }
      const t = s.safe(String(d.path || ''), false); if (!d.path || t.full === t.base) throw httpErr(400, 'bad download path');
      fs.mkdirSync(path.dirname(t.full), { recursive: true }); s.say(`[wings] downloading from ${host} -> ${t.rel}`);
      const expect = d.hash && ['sha256', 'sha512'].includes(d.hash.algo) ? { algo: d.hash.algo, value: String(d.hash.value || '').toLowerCase() } : null;
      try { const n = await download(String(d.url), t.full, 0, expect); s.say(`[wings] downloaded ${t.rel} (${n} bytes)`); }
      catch (e) { s.say('[wings] download failed: ' + e.message); throw e; }
    }
    return send(res, { ok: true });
  }
  if (sub === 'extract' && m === 'POST') {          // used by clone and node-to-node move
    if (s.running) throw httpErr(409, 'stop the server first');
    const name = (await readJson(req)).file;
    if (name !== '.stratus-import.tar.gz') throw httpErr(400, 'bad file');
    const src = path.join(s.data, name);
    if (!fs.existsSync(src)) throw httpErr(404, 'import file not found');
    const problem = await checkArchive(src);
    if (problem) { fs.rmSync(src, { force: true }); throw httpErr(400, problem); }
    const need = await archiveBytes(src); if (s.cfg.disk && need > s.cfg.disk * 1048576) { fs.rmSync(src, { force: true }); throw httpErr(413, `the files are ${Math.ceil(need / 1048576)} MB, over the disk limit of ${s.cfg.disk} MB`); }
    for (const n of fs.readdirSync(s.data)) if (n !== name) fs.rmSync(path.join(s.data, n), { recursive: true, force: true });
    const r = await run('tar', ['-xzf', src, '-C', s.data], { timeout: 3600000 });
    fs.rmSync(src, { force: true });
    if (r.err) throw httpErr(500, 'extract failed: ' + r.stderr.slice(0, 200));
    return send(res, { ok: true });
  }
  if (sub === 'sftp' && m === 'POST') { const b = await readJson(req); return send(res, await sftpAction(String(b.action || ''), s.id, b.password)); }
  if (sub === 'files' && m === 'POST') return send(res, filesOp(s, await readJson(req)));
  if (sub === 'upload' && m === 'PUT') {
    const name = String(q.get('name') || '').replace(/[\\/]/g, ''); if (!name || name === '.' || name === '..') throw httpErr(400, 'bad file name');
    const dir = s.safe(q.get('path') || '', true); const target = s.safe((dir.rel ? dir.rel + '/' : '') + name, false);
    const room = s.roomLeft(); let n = 0, over = null; const out = fs.createWriteStream(target.full);
    return new Promise((resolve) => {
      out.on('error', () => { over = over || 'write failed'; });
      req.on('data', (c) => { n += c.length; if (!over && (n > MAX_UPLOAD || n > room)) { over = n > room ? 'disk limit reached' : 'file too large'; req.unpipe(out); out.destroy(); req.resume(); } });
      req.on('error', () => { over = over || 'upload aborted'; out.destroy(); fs.rm(target.full, { force: true }, () => {}); resolve(); });
      req.on('end', () => {
        const finish = () => {
          if (over) { fs.rmSync(target.full, { force: true }); send(res, { error: over }, over === 'disk limit reached' || over === 'file too large' ? 413 : 500); }
          else send(res, { ok: true, size: n });
          resolve();
        };
        if (over) return finish(); out.end(finish);
      });
      req.pipe(out);
    });
  }
  if (sub === 'download' && m === 'GET') {
    const { full } = s.safe(q.get('path')); const st = fs.statSync(full); if (!st.isFile()) throw httpErr(400, 'not a file');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${path.basename(full).replace(/["\r\n]/g, '')}"` });
    return fs.createReadStream(full).pipe(res);
  }
  if (sub === 'backups') {
    if (m === 'GET' && !p[3]) return send(res, { backups: listBackups(s), limit: MAX_BACKUPS });
    if (m === 'POST' && !p[3]) return send(res, await createBackup(s, (await readJson(req)).label));
    if (m === 'POST' && p[3] === 'restore') return send(res, await restoreBackup(s, String((await readJson(req)).file || '')));
    if (m === 'DELETE') { const f = String(q.get('file') || ''); if (!BK_RE.test(f)) throw httpErr(400, 'bad file'); fs.rmSync(path.join(bdir(s), f), { force: true }); return send(res, { ok: true }); }
    if (m === 'GET' && p[3] === 'download') { const f = String(q.get('file') || ''); if (!BK_RE.test(f) || !fs.existsSync(path.join(bdir(s), f))) throw httpErr(404, 'not found');
      const full = path.join(bdir(s), f); res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': fs.statSync(full).size, 'Content-Disposition': `attachment; filename="${f}"` }); return fs.createReadStream(full).pipe(res); }
  }
  send(res, { error: 'not found' }, 404);
}
async function watchDisk() {
  for (const s of servers.values()) {
    if (!s.running || !s.cfg.disk) continue;
    const limit = s.cfg.disk * 1048576;
    if (s.dirBytes(s.dir, limit) > limit) { s.say(`[wings] disk limit exceeded (${s.cfg.disk} MB); stopping the server`); await s.stop(); }
  }
}
setInterval(() => watchDisk().catch(() => {}), CFG.watch_interval_ms || 30000).unref();
setInterval(() => { for (const s of servers.values()) { try { s.trashPurge(7 * 864e5); } catch {} } }, CFG.trash_check_ms || 3600000).unref();
const onRequest = (req, res) => handle(req, res).catch((e) => { if (!res.headersSent) send(res, { error: e.message || 'error' }, e.code >= 400 && e.code < 600 ? e.code : (e.code === 'ENOENT' ? 404 : 500)); else res.end(); });

for (const id of fs.readdirSync(ROOT)) if (ID_RE.test(id) && fs.statSync(path.join(ROOT, id)).isDirectory()) getSrv(id, true).loadCfg();
const server = CFG.tls ? https.createServer({ cert: fs.readFileSync(CFG.tls.cert), key: fs.readFileSync(CFG.tls.key) }, onRequest) : http.createServer(onRequest);
server.keepAliveTimeout = 65000; server.requestTimeout = 0;
server.listen(CFG.port || 9090, CFG.host || '127.0.0.1', () => console.log(`Wings ${VERSION} listening on ${CFG.host || '127.0.0.1'}:${CFG.port || 9090} (docker=${DOCKER}, tls=${!!CFG.tls})`));

let closing = false;
async function shutdown() {
  if (closing) return; closing = true; console.log('Shutting down: stopping servers...');
  await Promise.all([...servers.values()].map((s) => s.stop().catch(() => {}))); process.exit(0);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
