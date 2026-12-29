#!/usr/bin/env node
'use strict';
// stratus - command line helper for a Stratus install. No dependencies.
// Local work (users, keys, backups, checks) uses the panel's own code, so it always matches the installed version.
const fs = require('node:fs'), path = require('node:path'), net = require('node:net'), cp = require('node:child_process'), os = require('node:os');

const HOME = process.env.STRATUS_HOME || '/opt/stratus';
const SERVER = path.join(HOME, 'panel', 'server.js');
const PANEL_CONF = process.env.STRATUS_CONFIG || '/etc/stratus/config.json';
const CLI_CONF = process.env.STRATUS_CLI_CONFIG || '/etc/stratus/cli.json';
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const panelCfg = () => readJSON(PANEL_CONF) || {};
const cliCfg = () => readJSON(CLI_CONF) || {};
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const ICON = { ok: paint('32', '✔'), warn: paint('33', '!'), fail: paint('31', '✘'), skip: paint('90', '–') };
const hasBin = (b) => cp.spawnSync('sh', ['-c', `command -v ${b}`]).status === 0;
const run = (cmd, args, opts = {}) => cp.spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, ...opts });
const dataDir = () => panelCfg().data_dir || '/var/lib/stratus';
const settings = () => {
  const c = cliCfg(), p = panelCfg();
  return { url: process.env.STRATUS_URL || c.panel_url || `http://${p.host || '127.0.0.1'}:${p.port || 8080}`, key: process.env.STRATUS_KEY || c.api_key || '' };
};
function panelAdmin(args, input) {   // run one of the panel's own admin commands
  return run(process.execPath, ['--no-warnings', SERVER, '--admin', ...args], { input, env: { ...process.env, STRATUS_CONFIG: PANEL_CONF } });
}
async function api(method, p, body) {
  const { url, key } = settings();
  if (!key) throw new Error('no API key set. Make one with: stratus keys create USER NAME   then: stratus config set-key KEY');
  const r = await fetch(url + '/api' + p, { method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${j && j.error ? j.error : text}`);
  return j;
}
const table = (rows) => { const w = []; for (const r of rows) r.forEach((c, i) => { w[i] = Math.max(w[i] || 0, String(c).length); }); return rows.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ')).join('\n'); };
const fmtDate = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-');
const freeMB = () => { try { const s = fs.statfsSync(dataDir()); return Math.round(Number(s.bavail) * Number(s.bsize) / 1048576); } catch { return null; } };
// systemd is running only when its runtime folder exists (the systemctl program alone is not enough)
const hasSystemd = () => fs.existsSync('/run/systemd/system');
const serviceState = (unit) => (hasSystemd() ? (run('systemctl', ['is-active', unit]).stdout || '').trim() || 'unknown' : null);

// ---------------- doctor: checks with plain-language fixes ----------------
async function doctor() {
  const out = []; const add = (name, level, msg, hint) => out.push({ name, level, msg, hint });
  const d = dataDir();
  fs.existsSync(PANEL_CONF) ? add('config', 'ok', PANEL_CONF) : add('config', 'fail', `no config file at ${PANEL_CONF}`, 'the installer writes it; or set STRATUS_CONFIG to the right path');
  fs.existsSync(d) ? add('data folder', 'ok', d) : add('data folder', 'fail', `missing ${d}`, 'run the installer again, or check data_dir in the config');
  const dbf = path.join(d, 'stratus.db');
  if (!fs.existsSync(dbf)) add('database', 'fail', 'no database yet', 'create an admin: echo PASSWORD | node ' + SERVER + ' --create-admin NAME');
  else { const r = panelAdmin(['db-check']); (r.status === 0 && /^ok/m.test(r.stdout)) ? add('database', 'ok', r.stdout.trim().split('\n').pop()) : add('database', 'fail', (r.stderr || r.stdout || 'check failed').trim().split('\n')[0], 'back up the data folder first, then run: stratus backup FILE'); }
  const kf = path.join(d, 'secret.key');
  if (!fs.existsSync(kf)) add('encryption key', 'fail', 'secret.key is missing', 'stored tokens cannot be read without it. Restore from a backup');
  else if (fs.statSync(kf).mode & 0o077) add('encryption key', 'warn', 'secret.key is readable by other users', `chmod 600 ${kf}`);
  else add('encryption key', 'ok', 'present, private');
  const { url, key } = settings();
  try { const r = await fetch(url + '/api/public-config', { signal: AbortSignal.timeout(4000) }); r.ok ? add('panel answers', 'ok', url) : add('panel answers', 'fail', `HTTP ${r.status} from ${url}`, 'stratus logs panel'); }
  catch { add('panel answers', 'fail', `nothing answers at ${url}`, 'stratus restart panel, then stratus logs panel'); }
  const ps = serviceState('stratus-panel');
  if (ps === null) add('panel service', 'skip', 'systemd not available here');
  else ps === 'active' ? add('panel service', 'ok', 'running') : add('panel service', 'fail', ps, 'stratus restart panel');
  if (fs.existsSync('/etc/systemd/system/wings.service')) {
    const ws = serviceState('wings');
    ws === 'active' ? add('wings service', 'ok', 'running') : add('wings service', 'fail', ws || 'not running', 'stratus restart wings');
  } else add('wings service', 'skip', 'Wings is not installed on this machine');
  if (!key) add('nodes', 'skip', 'set an API key to check nodes (stratus keys create, stratus config set-key)');
  else { try { for (const n of await api('GET', '/nodes')) n.online ? add(`node ${n.name}`, 'ok', 'online') : add(`node ${n.name}`, 'warn', 'offline', 'check that Wings is running on that machine and its port is open'); } catch (e) { add('nodes', 'warn', e.message); } }
  hasBin('docker') ? (run('docker', ['info']).status === 0 ? add('docker', 'ok', 'running') : add('docker', 'warn', 'installed but not running', 'sudo systemctl start docker')) : add('docker', 'warn', 'not installed', 'Wings runs servers in containers, so memory and CPU limits need Docker');
  if (fs.existsSync('/etc/sudoers.d/stratus')) { if (hasBin('visudo') && run('visudo', ['-cf', '/etc/sudoers.d/stratus']).status === 0) add('sudo rules', 'ok', 'valid'); else if (!hasBin('visudo')) add('sudo rules', 'skip', 'visudo not found'); else add('sudo rules', 'fail', 'invalid', 'rerun the installer to rewrite /etc/sudoers.d/stratus'); }
  if (fs.existsSync('/etc/ssh/sshd_config.d/99-stratus-sftp.conf')) { if (hasBin('sshd') && run('sshd', ['-t']).status === 0) add('SFTP (sshd)', 'ok', 'valid'); else if (!hasBin('sshd')) add('SFTP (sshd)', 'skip', 'sshd not found'); else add('SFTP (sshd)', 'fail', 'sshd rejects the SFTP settings', 'sshd -t shows the line; remove /etc/ssh/sshd_config.d/99-stratus-sftp.conf to turn SFTP off'); }
  const mb = freeMB(); if (mb !== null) mb >= 2048 ? add('disk space', 'ok', `${(mb / 1024).toFixed(1)} GB free`) : mb >= 512 ? add('disk space', 'warn', `${mb} MB free`, 'free space: backups and server files need room') : add('disk space', 'fail', `${mb} MB free`, 'free space now; a full disk stops servers from saving');
  const fm = Math.round(os.freemem() / 1048576); fm >= 512 ? add('memory', 'ok', `${fm} MB free`) : add('memory', 'warn', `${fm} MB free`, 'the machine is short of RAM; lower server memory limits');
  return out;
}
async function cmdDoctor() {
  const checks = await doctor(); let warn = 0, fail = 0;
  for (const c of checks) { if (c.level === 'warn') warn++; if (c.level === 'fail') fail++; console.log(`${ICON[c.level]} ${c.name.padEnd(16)} ${c.msg}`); if (c.hint && c.level !== 'ok' && c.level !== 'skip') console.log(`    → ${c.hint}`); }
  console.log(`\n${checks.length - warn - fail} ok, ${warn} warning(s), ${fail} problem(s)`);
  process.exitCode = fail ? 1 : 0;
}

// ---------------- commands ----------------
async function cmdStatus() {
  for (const [label, unit] of [['panel', 'stratus-panel'], ['wings', 'wings']]) { const s = serviceState(unit); console.log(`${label.padEnd(8)} ${s === null ? 'systemd is not running here' : s}`); }
  const { url, key } = settings(); console.log(`url      ${url}`);
  if (!key) { console.log('api      no key set (stratus config set-key KEY)'); return; }
  try { const nodes = await api('GET', '/nodes'); const servers = await api('GET', '/servers');
    console.log(`nodes    ${nodes.filter((n) => n.online).length}/${nodes.length} online`);
    console.log(`servers  ${servers.length} (${servers.filter((s) => s.status === 'running').length} running)`);
  } catch (e) { console.log('api      ' + e.message); }
}
function cmdLogs(args) {
  const which = args[0] === 'wings' ? 'wings' : 'stratus-panel'; const follow = args.includes('-f'); const n = (args.indexOf('-n') > -1 && args[args.indexOf('-n') + 1]) || '100';
  if (!hasSystemd() || !hasBin('journalctl')) { console.log(`systemd logs are not available here. Panel log file: ${path.join(dataDir(), 'panel.log')}`); return; }
  const r = cp.spawnSync('journalctl', ['-u', which, '-n', n, ...(follow ? ['-f'] : [])], { stdio: 'inherit' }); process.exitCode = r.status || 0;
}
function cmdRestart(args) {
  const map = { panel: 'stratus-panel', wings: 'wings' }; const unit = map[args[0]];
  if (!unit) throw new Error('usage: stratus restart panel|wings');
  if (!hasSystemd()) throw new Error('systemd is not running on this machine, so the service cannot be restarted from here');
  const r = run('systemctl', ['restart', unit]); if (r.status !== 0) throw new Error((r.stderr || 'restart failed').trim() + (process.getuid && process.getuid() !== 0 ? '  (try: sudo stratus restart ' + args[0] + ')' : ''));
  console.log(`${args[0]} restarted`);
}
function cmdBackup(args) {
  if (!args[0]) throw new Error('usage: stratus backup FILE.tar.gz   (backs up the panel database, key and config)');
  const r = run(process.execPath, ['--no-warnings', SERVER, '--export-backup', args[0]], { env: { ...process.env, STRATUS_CONFIG: PANEL_CONF } });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim()); console.log(r.stdout.trim());
}
function cmdUsers(args) {
  const [sub, name, role] = args;
  if (!sub || sub === 'list') { const r = panelAdmin(['list-users']); process.stdout.write(r.stdout || ''); if (r.status) throw new Error(r.stderr.trim()); return; }
  if (sub === 'create') { if (!name) throw new Error('usage: stratus users create NAME   (asks for the password)'); const pw = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, ''); const r = run(process.execPath, ['--no-warnings', SERVER, '--create-admin', name], { input: pw + '\n', env: { ...process.env, STRATUS_CONFIG: PANEL_CONF } }); if (r.status) throw new Error((r.stderr || r.stdout).trim()); console.log(r.stdout.trim()); return; }
  if (sub === 'role') { if (!name || !role) throw new Error('usage: stratus users role NAME admin|user'); const r = panelAdmin(['set-role', name, role]); if (r.status) throw new Error(r.stderr.trim()); console.log(r.stdout.trim()); return; }
  throw new Error('usage: stratus users list | create NAME | role NAME admin|user');
}
function cmdKeys(args) {
  const [sub, a, b] = args;
  if (sub === 'create') { if (!a || !b) throw new Error('usage: stratus keys create USER NAME'); const r = panelAdmin(['create-key', a, b]); if (r.status) throw new Error(r.stderr.trim() || r.stdout.trim()); console.log(r.stdout.trim()); console.log(r.stderr.trim()); return; }
  if (sub === 'list') { if (!a) throw new Error('usage: stratus keys list USER'); const r = panelAdmin(['list-keys', a]); if (r.status) throw new Error(r.stderr.trim()); process.stdout.write(r.stdout); return; }
  if (sub === 'revoke') { if (!a || !b) throw new Error('usage: stratus keys revoke USER ID'); const r = panelAdmin(['revoke-key', a, b]); if (r.status) throw new Error(r.stderr.trim()); console.log(r.stdout.trim()); return; }
  throw new Error('usage: stratus keys list USER | create USER NAME | revoke USER ID');
}
async function cmdNodes() { const ns = await api('GET', '/nodes'); console.log(table([['NAME', 'STATUS', 'MAINTENANCE', 'URL']].concat(ns.map((n) => [n.name, n.online ? 'online' : 'offline', n.maintenance ? 'yes' : 'no', n.url])))); }
async function cmdServers() { const ss = await api('GET', '/servers'); console.log(table([['NAME', 'ID', 'STATUS', 'MEMORY', 'NODE']].concat(ss.map((s) => [s.name, s.id, s.status, `${s.memory} MB`, s.node || '-'])))); }
async function cmdApi(args) {
  const [method, p, body] = args; if (!method || !p) throw new Error('usage: stratus api GET|POST|PUT|PATCH|DELETE /path [JSON body]');
  const j = await api(method.toUpperCase(), p.startsWith('/') ? p : '/' + p, body ? JSON.parse(body) : undefined);
  console.log(typeof j === 'string' ? j : JSON.stringify(j, null, 2));
}
function cmdConfig(args) {
  const [sub, v] = args;
  const cur = cliCfg();
  if (sub === 'set-url') { if (!/^https?:\/\//.test(v || '')) throw new Error('usage: stratus config set-url https://panel.example.com'); cur.panel_url = v.replace(/\/$/, ''); }
  else if (sub === 'set-key') { if (!/^stk_/.test(v || '')) throw new Error('an API key starts with stk_'); cur.api_key = v; }
  else if (sub === 'show') { console.log(JSON.stringify({ ...cur, api_key: cur.api_key ? cur.api_key.slice(0, 8) + '…' : '' }, null, 2)); return; }
  else throw new Error('usage: stratus config show | set-url URL | set-key KEY');
  fs.mkdirSync(path.dirname(CLI_CONF), { recursive: true }); fs.writeFileSync(CLI_CONF, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600 }); fs.chmodSync(CLI_CONF, 0o600); console.log('saved');
}
const HELP = `stratus - manage a Stratus install

  Health
    stratus doctor                 check the install and say how to fix each problem
    stratus status                 services, nodes and server counts
    stratus logs [panel|wings] [-n 100] [-f]

  Service
    stratus restart panel|wings
    stratus backup FILE.tar.gz     back up the panel (database, key, config)

  People and keys
    stratus users list
    stratus users create NAME      (asks for the password)
    stratus users role NAME admin|user
    stratus keys list USER
    stratus keys create USER NAME  (prints the key once)
    stratus keys revoke USER ID

  Through the API (needs an API key)
    stratus nodes
    stratus servers
    stratus api GET|POST|PATCH|DELETE /path [JSON]
    stratus config show | set-url URL | set-key KEY

  stratus version`;
const COMMANDS = {
  help: () => console.log(HELP),
  version: () => { try { console.log(fs.readFileSync(path.join(HOME, 'VERSION'), 'utf8').trim()); } catch { console.log('unknown (no VERSION file in ' + HOME + ')'); } },
  doctor: cmdDoctor, status: cmdStatus, logs: cmdLogs, restart: cmdRestart, backup: cmdBackup,
  users: cmdUsers, keys: cmdKeys, nodes: cmdNodes, servers: cmdServers, api: cmdApi, config: cmdConfig,
};
(async () => {
  const [cmd = 'help', ...args] = process.argv.slice(2);
  const fn = COMMANDS[cmd]; if (!fn) { console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exitCode = 2; return; }
  await fn(args);
})().catch((e) => { console.error(paint('31', 'error: ') + e.message); process.exitCode = 1; });
