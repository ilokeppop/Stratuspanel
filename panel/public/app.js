'use strict';
// Stratus Panel UI - vanilla JS, no build step. User data is only ever inserted via textContent.
const $app = document.getElementById('app');
let ME = null, CSRF = '', MAIL = false, es = null, timer = null, PERMS = null, UNREAD = 0;
let LANG = localStorage.getItem('stratus.lang') || 'en';
const THEMES = ['system', 'dark', 'light'];
function applyPrefs() {
  const d = document.documentElement, th = localStorage.getItem('stratus.theme') || 'system';
  if (th === 'system') d.removeAttribute('data-theme'); else d.setAttribute('data-theme', th);
  d.setAttribute('data-accent', localStorage.getItem('stratus.accent') || 'blue'); d.lang = LANG;
}
function cycleTheme() { const cur = localStorage.getItem('stratus.theme') || 'system'; localStorage.setItem('stratus.theme', THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]); applyPrefs(); route(); }
const I18N = {
  en: { 'nav.servers': 'Servers', 'nav.nodes': 'Nodes', 'nav.eggs': 'Eggs', 'nav.users': 'Users', 'nav.settings': 'Settings', 'nav.activity': 'Activity', 'nav.alerts': 'Alerts', 'nav.logout': 'Logout', 'servers.title': 'Servers', 'servers.welcome': 'Welcome back, {name}. Here is what is running.', 'account.title': 'Account' },
  es: { 'nav.servers': 'Servidores', 'nav.nodes': 'Nodos', 'nav.eggs': 'Plantillas', 'nav.users': 'Usuarios', 'nav.settings': 'Ajustes', 'nav.activity': 'Actividad', 'nav.alerts': 'Avisos', 'nav.logout': 'Salir', 'servers.title': 'Servidores', 'servers.welcome': 'Bienvenido de nuevo, {name}. Esto es lo que está en marcha.', 'account.title': 'Cuenta' },
  de: { 'nav.servers': 'Server', 'nav.nodes': 'Nodes', 'nav.eggs': 'Vorlagen', 'nav.users': 'Benutzer', 'nav.settings': 'Einstellungen', 'nav.activity': 'Aktivität', 'nav.alerts': 'Hinweise', 'nav.logout': 'Abmelden', 'servers.title': 'Server', 'servers.welcome': 'Willkommen zurück, {name}. Das läuft gerade.', 'account.title': 'Konto' },
};
function T(k, vars) { let s = (I18N[LANG] && I18N[LANG][k]) || I18N.en[k] || k; for (const [a, b] of Object.entries(vars || {})) s = s.replace('{' + a + '}', b); return s; }
const fromB64u = (x) => { let s = String(x).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const toB64u = (buf) => { let bin = ''; for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const passkeysSupported = () => !!(window.PublicKeyCredential && navigator.credentials);
const hasG = (p) => !!(ME && ME.perms && ME.perms.includes(p));
applyPrefs();

// ---------- tiny DOM helpers ----------
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v; else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const toast = (msg, bad) => { const t = h('div', { class: 'toast ' + (bad ? 'err' : 'ok') }, msg); document.body.append(t); setTimeout(() => t.remove(), 4000); };
async function api(method, url, body) {
  const r = await fetch('/api' + url, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'X-CSRF-Token': CSRF }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  if (r.status === 401 && ME && !url.startsWith('/login')) { ME = null; route(); }
  if (!r.ok) { const e = new Error((j && j.error) || 'HTTP ' + r.status); e.status = r.status; e.data = j; throw e; }
  return j;
}
const act = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const fmtSize = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
const fmtTime = (t) => new Date(t).toLocaleString();
const stop = () => { if (es) { es.close(); es = null; } clearInterval(timer); timer = null; };
const field = (ph, o = {}) => h('input', { placeholder: ph, ...o });
const can = (s, p) => s.permissions.includes('*') || s.permissions.includes(p);
const check = (label, on) => { const i = h('input', { type: 'checkbox', class: 'cb' }); i.checked = !!on; return { input: i, el: h('label', { class: 'chk' }, i, ' ', label) }; };
const copy = (text) => act(async () => { await navigator.clipboard.writeText(text); toast('Copied'); });
async function perms() { return PERMS || (PERMS = await api('GET', '/permissions')); }

// ---------- shell ----------
function shell(active, ...content) {
  const link = (href, label, key, extra) => h('a', { href, class: active === key ? 'on' : '' }, label, extra || null);
  const th = localStorage.getItem('stratus.theme') || 'system';
  return h('div', {}, h('nav', {}, h('b', { class: 'brand' }, '☁ Stratus'), link('#/', T('nav.servers'), 'servers'),
    hasG('nodes.manage') ? link('#/nodes', T('nav.nodes'), 'nodes') : null, hasG('eggs.manage') ? link('#/eggs', T('nav.eggs'), 'eggs') : null,
    hasG('users.manage') ? link('#/users', T('nav.users'), 'users') : null, hasG('settings.manage') ? link('#/settings', T('nav.settings'), 'settings') : null,
    link('#/activity', T('nav.activity'), 'activity'), link('#/alerts', T('nav.alerts'), 'alerts', UNREAD ? h('span', { class: 'badge' }, String(UNREAD)) : null),
    h('span', { class: 'sp' }), h('button', { class: 'g sm icon', title: 'Theme: ' + th, onclick: () => cycleTheme() }, th === 'dark' ? '🌙' : th === 'light' ? '☀' : '◐'),
    link('#/account', ME.username, 'account'),
    h('a', { href: '#', onclick: act(async (e) => { e.preventDefault(); await api('POST', '/logout', {}); ME = null; route(); }) }, T('nav.logout'))), h('main', {}, ...content));
}
const mount = (node) => $app.replaceChildren(node);
// motion helpers: restart a CSS class animation on an element, and keep the page quiet for reduced-motion users
function fx(el, cls, ms = 1000) { if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); setTimeout(() => el.classList.remove(cls), ms); }
function busy(btn, on) { if (btn) btn.classList.toggle('busy', !!on); if (btn) btn.disabled = !!on; }
const skeletonRows = (n = 3) => [...Array(n)].map(() => h('div', { class: 'skel' }));

// ---------- login / forgot / reset ----------
function loginView(needCode, creds) {
  const u = field('Username', { autocomplete: 'username', value: creds?.username || '' }), p = field('Password', { type: 'password', autocomplete: 'current-password' });
  const c = needCode ? field('6-digit code or recovery code', { inputmode: 'numeric', autocomplete: 'one-time-code' }) : null; const msg = h('p', { class: 'err' });
  const go = async (ev) => { ev.preventDefault(); msg.textContent = '';
    try { const r = await api('POST', '/login', { username: u.value, password: p.value, code: c ? c.value : undefined }); ME = r.user; CSRF = r.csrf; location.hash = '#/'; route(); }
    catch (e) { if (e.data && e.data.need_code) return mount(loginView(true, { username: u.value })); msg.textContent = e.message; } };
  mount(h('form', { class: 'card login', onsubmit: go }, h('h2', {}, 'Sign in'), u, p, c, msg, h('button', {}, 'Login'), h('p', { class: 'meta' }, h('a', { href: '#/forgot' }, 'Forgot your password?'))));
  (c || (u.value ? p : u)).focus();
  enhanceLogin();
}
async function enhanceLogin() {
  const form = document.querySelector('form.login'), cfg = await api('GET', '/public-config').catch(() => null); if (!form || !cfg) return;
  if (cfg.registration) form.append(h('p', { class: 'meta' }, 'No account yet? ', h('a', { href: '#/register' }, 'Create one')));
  if (cfg.passkeys && passkeysSupported()) form.append(h('button', { type: 'button', class: 'g', onclick: act(passkeySignIn) }, 'Sign in with a passkey'));
}
async function passkeySignIn() {
  const b = await api('POST', '/passkeys/login/begin', {});
  const cred = await navigator.credentials.get({ publicKey: { challenge: fromB64u(b.challenge), rpId: b.rp_id, timeout: b.timeout, userVerification: b.userVerification } });
  const r = await api('POST', '/passkeys/login/finish', { id: cred.id, challenge: b.challenge, clientDataJSON: toB64u(cred.response.clientDataJSON), authenticatorData: toB64u(cred.response.authenticatorData), signature: toB64u(cred.response.signature) });
  ME = r.user; CSRF = r.csrf; location.hash = '#/'; route();
}
function registerView() {
  const u = field('Username (3 to 32 letters, digits, _ . -)'), e = field('Email (optional, for reset links)', { type: 'email' }), p = field('Password (at least 8 characters)', { type: 'password', autocomplete: 'new-password' }), p2 = field('Repeat password', { type: 'password', autocomplete: 'new-password' }), msg = h('p', { class: 'err' });
  mount(h('form', { class: 'card login', onsubmit: act(async (ev) => { ev.preventDefault(); msg.textContent = '';
    if (p.value !== p2.value) { msg.textContent = 'The two passwords do not match.'; return; }
    try { await api('POST', '/register', { username: u.value, email: e.value, password: p.value }); const r = await api('POST', '/login', { username: u.value, password: p.value }); ME = r.user; CSRF = r.csrf; toast('Welcome to Stratus!'); location.hash = '#/'; route(); }
    catch (x) { msg.textContent = x.message; } }) }, h('h2', {}, 'Create account'), u, e, p, p2, msg, h('button', {}, 'Create account'), h('p', { class: 'meta' }, h('a', { href: '#/' }, '← Back to sign in'))));
  u.focus();
}
async function passkeysCard(box) {
  if (!passkeysSupported()) { box.append(h('div', { class: 'card' }, h('h3', {}, 'Passkeys'), h('p', { class: 'meta' }, 'This browser does not support passkeys.'))); return; }
  const draw = async () => {
    const list = await api('GET', '/account/passkeys');
    const add = act(async () => {
      const name = prompt('Name for this passkey (for example "Work laptop")', 'My passkey') || 'Passkey';
      const b = await api('POST', '/account/passkeys/begin', {});
      const cred = await navigator.credentials.create({ publicKey: { challenge: fromB64u(b.challenge), rp: b.rp, user: { id: fromB64u(b.user.id), name: b.user.name, displayName: b.user.displayName }, pubKeyCredParams: b.pubKeyCredParams, authenticatorSelection: b.authenticatorSelection, excludeCredentials: (b.excludeCredentials || []).map((x) => ({ type: x.type, id: fromB64u(x.id) })), timeout: b.timeout, attestation: b.attestation } });
      await api('POST', '/account/passkeys/finish', { challenge: b.challenge, name, clientDataJSON: toB64u(cred.response.clientDataJSON), attestationObject: toB64u(cred.response.attestationObject) });
      toast('Passkey added'); await draw();
    });
    box.replaceChildren(h('h3', {}, 'Passkeys'), h('p', { class: 'meta' }, 'Sign in with your fingerprint, face or device PIN instead of a password. Each passkey is tied to this panel.'),
      ...(list.length ? list.map((x) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, x.name), h('div', { class: 'meta' }, 'added ' + fmtTime(x.created))), h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Remove this passkey?')) { await api('DELETE', '/account/passkeys/' + x.id); await draw(); } }) }, 'Remove'))) : [h('div', { class: 'meta' }, 'No passkeys yet.')]),
      h('div', { class: 'bar' }, h('button', { onclick: add }, 'Add a passkey')));
  };
  await act(draw)();
}
async function signupCard(box) {
  if (!box || !hasG('settings.manage')) return;
  const cfg = await api('GET', '/public-config'); const on = h('input', { type: 'checkbox', class: 'cb' }); on.checked = !!cfg.registration;
  box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Accounts'), h('label', { class: 'chk' }, on, ' Allow people to create an account from the sign-in page'),
    h('p', { class: 'meta' }, 'New accounts get a normal user role and no servers. Passkeys need the panel URL set above.'),
    h('button', { onclick: act(async () => { const now = document.querySelector('#signup input[type=checkbox]'); await api('PUT', '/public-config', { registration: !!(now && now.checked) }); toast('Saved'); }) }, 'Save')));
}
function forgotView() {
  const u = field('Username or email'), msg = h('p', { class: 'meta' });
  mount(h('form', { class: 'card login', onsubmit: act(async (e) => { e.preventDefault(); await api('POST', '/forgot', { login: u.value }); msg.textContent = 'If that account has an email address and the panel can send email, a reset link is on its way.'; }) },
    h('h2', {}, 'Reset password'), u, h('button', {}, 'Send reset link'), msg, h('p', { class: 'meta' }, h('a', { href: '#/' }, '← Back to sign in'))));
}
function resetView(token) {
  const p = field('New password (min 8)', { type: 'password', autocomplete: 'new-password' }), msg = h('p', { class: 'err' });
  mount(h('form', { class: 'card login', onsubmit: async (e) => { e.preventDefault(); try { await api('POST', '/reset', { token, password: p.value }); location.hash = '#/'; toast('Password set. You can sign in now.'); route(); } catch (x) { msg.textContent = x.message; } } },
    h('h2', {}, 'Choose a new password'), p, msg, h('button', {}, 'Set password')));
}

// ---------- servers list + creation ----------
async function serversView() {
  const greet = h('p', { class: 'greet' }, T('servers.welcome', { name: ME.username }));
  const selected = new Set(); const filter = field('Search by name, owner or tag');
  const list = h('div', { class: 'card' }, [0, 1, 2].map(() => h('div', { class: 'skel' })));
  const bulk = (action, label, cls) => h('button', { class: cls || 'g', onclick: act(async () => {
    if (!selected.size) throw new Error('Select one or more servers first (tick the boxes).');
    const r = await api('POST', '/servers/bulk', { ids: [...selected], action }); const bad = r.results.filter((x) => !x.ok);
    toast(bad.length ? `${r.results.length - bad.length} done, ${bad.length} failed: ${bad[0].error}` : `${action} done for ${r.results.length} server(s)`, bad.length > 0); await draw(); }) }, label);
  const draw = async () => {
    const rows = await api('GET', '/servers'), q = filter.value.trim().toLowerCase();
    const shown = rows.filter((s) => !q || s.name.toLowerCase().includes(q) || s.owner.toLowerCase().includes(q) || (s.tags || []).some((t) => t.includes(q)));
    list.replaceChildren(...(shown.length ? shown.map((s) => h('div', { class: 'row' },
      h('input', { type: 'checkbox', class: 'cb', checked: selected.has(s.id) ? '' : null, onchange: (e) => { e.target.checked ? selected.add(s.id) : selected.delete(s.id); } }),
      h('div', { class: 'grow' }, h('span', { class: 'dot ' + s.status }), h('b', {}, s.name), s.addr ? h('span', { class: 'pill addr' }, s.addr) : null,
        (s.tags || []).map((t) => h('span', { class: 'pill' }, t)),
        h('div', { class: 'meta' }, `${s.node}${s.egg ? ' · ' + s.egg : ''} · owner ${s.owner} · ${s.mem}/${s.memory} MB${s.status === 'running' ? ' · CPU ' + s.cpu + '%' : ''}${s.players ? ' · players ' + s.players : ''}`)),
      h('a', { class: 'btn', href: '#/s/' + s.id }, 'Manage'))) : [h('div', { class: 'empty' }, h('div', { class: 'empty-ico' }, '☁'), h('div', { class: 'meta' }, rows.length ? 'Nothing matches that search.' : 'No servers yet. Create one below.'))]));
  };
  filter.addEventListener('input', () => draw());
  mount(shell('servers', h('h2', {}, T('servers.title')), greet, h('div', { class: 'bar' }, filter), h('div', { class: 'bar' }, bulk('start', 'Start selected', 's'), bulk('restart', 'Restart selected'), bulk('stop', 'Stop selected', 'k'), bulk('backup', 'Back up selected')), list));
  await act(draw)(); timer = setInterval(act(draw), 5000);
  if (hasG('servers.create')) $app.querySelector('main').append(await newServerForm());
  if (hasG('servers.create')) $app.querySelector('main').append(await vpsCard());
  if (hasG('servers.create')) $app.querySelector('main').append(await templatesCard());
}
async function newServerForm() {
  const [nodes, eggs] = await Promise.all([api('GET', '/nodes'), api('GET', '/eggs')]);
  if (!nodes.length) return h('div', { class: 'card' }, 'Add a ', h('a', { href: '#/nodes' }, 'node'), ' before creating servers.');
  const f = { name: field('Server name'), owner: field('Owner username', { value: ME.username }), memory: field('Memory limit MB', { value: '1024' }), cmd: field('Start command, e.g. java -Xmx{{MEMORY}}M -jar {{JARFILE}} nogui'), image: field('Docker image (optional)'), stop_cmd: field('Console stop command (optional, e.g. stop)'), cpu: field('CPU limit, % of one core (100 = one core, 0 = unlimited)', { value: '0' }), disk: field('Disk limit MB (0 = unlimited)', { value: '0' }), pids: field('Process limit (0 = unlimited)', { value: '0' }) };
  const eggSel = h('select', {}, h('option', { value: '' }, '— custom (no egg) —'), eggs.map((e) => h('option', { value: e.id }, `${e.nest} / ${e.name}`)));
  const nodeSel = h('select', {}, nodes.map((n) => h('option', { value: n.id }, n.name + (n.online ? '' : ' (offline)'))));
  const allocSel = h('select'), vars = h('div'); let varInputs = {};
  const loadAllocs = act(async () => { const a = (await api('GET', `/nodes/${nodeSel.value}/allocations`)).filter((x) => !x.server_id);
    allocSel.replaceChildren(h('option', { value: 'auto' }, a.length ? 'Port: first free (automatic)' : 'No ports defined on this node'), ...(a.length ? [h('option', { value: 'none' }, 'No port')] : []), ...a.map((x) => h('option', { value: x.id }, `${x.ip}:${x.port}`))); });
  nodeSel.addEventListener('change', loadAllocs);
  eggSel.addEventListener('change', () => { const e = eggs.find((x) => String(x.id) === eggSel.value); varInputs = {}; vars.replaceChildren();
    if (!e) return; f.memory.value = e.memory; f.cmd.value = e.cmd; f.image.value = e.image; f.stop_cmd.value = e.stop_cmd;
    for (const v of e.variables) { varInputs[v.key] = field(v.name, { value: v.default }); vars.append(h('label', { class: 'meta' }, `${v.name} (${v.key})${v.description ? ' - ' + v.description : ''}`), varInputs[v.key]); } });
  await loadAllocs();
  return h('div', { class: 'card' }, h('h3', {}, 'New server'), f.name, f.owner, h('label', { class: 'meta' }, 'Egg (template)'), eggSel, h('label', { class: 'meta' }, 'Node'), nodeSel, allocSel, f.memory, f.cmd, f.image, f.stop_cmd, h('div', { class: 'meta' }, 'Limits (CPU and process limits need Docker mode)'), f.cpu, f.disk, f.pids, vars,
    h('button', { onclick: act(async () => {
      const body = { name: f.name.value, owner: f.owner.value, node_id: +nodeSel.value, memory: f.memory.value, cmd: f.cmd.value, image: f.image.value, stop_cmd: f.stop_cmd.value, cpu_limit: f.cpu.value, disk_limit: f.disk.value, pids_limit: f.pids.value };
      if (eggSel.value) { body.egg_id = +eggSel.value; body.env = Object.fromEntries(Object.entries(varInputs).map(([k, i]) => [k, i.value])); }
      if (allocSel.value === 'none') body.no_alloc = true; else if (allocSel.value !== 'auto') body.alloc_id = +allocSel.value;
      const r = await api('POST', '/servers', body); if (r.install_error) toast('Server created, but the egg install step failed: ' + r.install_error, true); location.hash = '#/s/' + r.id; }) }, 'Create'));
}

// ---------- one server ----------
async function serverView(id, tab) {
  mount(shell('servers', h('div', { class: 'skel head' }), skeletonRows(4)));
  const s = await api('GET', '/servers/' + id);
  const tabs = [];
  if (can(s, 'console.read') || can(s, 'power.start') || can(s, 'power.stop') || can(s, 'power.restart') || can(s, 'power.kill') || can(s, 'console.send')) tabs.push(['console', 'Console']);
  tabs.push(['stats', 'Stats']); if (can(s, 'files.read')) tabs.push(['files', 'Files']); if (can(s, 'files.read')) tabs.push(['players', 'Players']); if (s.kind === 'vps' && can(s, 'vps.terminal')) tabs.push(['terminal', 'Terminal']); if (can(s, 'files.write')) tabs.push(['software', 'Software']); if (can(s, 'backups.read')) tabs.push(['backups', 'Backups']); tabs.push(['startup', 'Startup'], ['network', 'Network']);
  if (can(s, 'databases.read')) tabs.push(['databases', 'Databases']); if (can(s, 'schedules.manage')) tabs.push(['schedules', 'Schedules']); if (can(s, 'users.manage')) tabs.push(['sharing', 'Sharing']); if (hasG('servers.all')) tabs.push(['settings', 'Settings']);
  tab = tabs.some((t) => t[0] === tab) ? tab : tabs[0][0];
  const body = h('div'); mount(shell('servers', h('a', { href: '#/' }, '← Servers'), h('h2', {}, s.name, s.addr ? h('span', { class: 'pill addr' }, s.addr) : null, s.join_info ? h('button', { class: 'g sm', onclick: copy(s.join_info) }, 'Copy join info') : null),
    h('div', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { location.hash = `#/s/${id}/${k}`; } }, l))), body));
  await ({ console: consoleTab, stats: statsTab, files: filesTab, software: softwareTab, players: playersTab, terminal: terminalTab, backups: backupsTab, startup: startupTab, network: networkTab, databases: databasesTab, schedules: schedulesTab, sharing: sharingTab, settings: settingsTab })[tab](body, s);
}

function consoleTab(body, s) {
  const con = h('div', { id: 'con' }), cpuC = h('canvas'), memC = h('canvas'), status = h('span'), memT = h('span', { class: 'meta' }); const hist = { cpu: [], mem: [] };
  const power = (a) => can(s, 'power.' + a) ? h('button', { class: { start: 's', restart: 'g', stop: 'k', kill: 'k' }[a] + ' pw pw-' + a, onclick: async (ev) => { const btn = ev.currentTarget, card = status.closest('.card'); fx(status, 'fx-' + a, 1200); if (a === 'kill') fx(card, 'fx-shake', 600); busy(btn, true); try { await api('POST', `/servers/${s.id}/power`, { action: a }); if (a === 'start') confetti(btn); } catch (e) { toast(e.message, true); } finally { busy(btn, false); } } }, a[0].toUpperCase() + a.slice(1)) : null;
  body.append(h('div', { class: 'card' }, h('div', { class: 'bar' }, status, ' ', memT, h('span', { class: 'sp grow' }), ['start', 'restart', 'stop', 'kill'].map(power))));
  if (!can(s, 'console.read')) { body.append(h('div', { class: 'card meta' }, 'You do not have permission to view the console.')); status.textContent = s.status; return; }
  const cmd = field('Type a command and press Enter', { autocomplete: 'off' }); const ansi = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
  if (can(s, 'console.send')) cmd.addEventListener('keydown', act(async (e) => { if (e.key !== 'Enter' || !cmd.value.trim()) return; const v = cmd.value; cmd.value = ''; await api('POST', `/servers/${s.id}/command`, { command: v }); }));
  const add = (lines) => { const stick = con.scrollTop + con.clientHeight >= con.scrollHeight - 30; for (const l of lines) con.append(h('span', { class: 'ln' }, l.replace(ansi, '') + '\n')); while (con.childNodes.length > 400) con.firstChild.remove(); if (stick) con.scrollTop = con.scrollHeight; };
  const draw = (cv, data, max, color) => { const w = cv.clientWidth * devicePixelRatio, ht = cv.clientHeight * devicePixelRatio; cv.width = w; cv.height = ht; const x = cv.getContext('2d'); x.strokeStyle = color; x.lineWidth = 2 * devicePixelRatio; x.beginPath();
    data.forEach((v, i) => { const px = (i / 59) * w, py = ht - (Math.min(v, max) / max) * (ht - 4) - 2; i ? x.lineTo(px, py) : x.moveTo(px, py); }); x.stroke(); };
  body.append(logCard(s));
  body.append(h('div', { class: 'card' }, con, can(s, 'console.send') ? cmd : null), h('div', { class: 'grid' }, h('div', { class: 'card' }, h('div', { class: 'meta' }, 'CPU %'), cpuC), h('div', { class: 'card' }, h('div', { class: 'meta' }, 'Memory MB'), memC)));
  es = new EventSource(`/api/servers/${s.id}/console`);
  es.addEventListener('backlog', (e) => { con.textContent = ''; add(JSON.parse(e.data)); }); es.addEventListener('line', (e) => add([JSON.parse(e.data)]));
  es.addEventListener('stats', (e) => { const d = JSON.parse(e.data); if (status.dataset.s && status.dataset.s !== d.status) fx(status, 'fx-change', 900); status.dataset.s = d.status; status.replaceChildren(h('span', { class: 'dot ' + d.status }), d.status); memT.textContent = `${d.mem}/${s.memory} MB · CPU ${d.cpu}%`;
    hist.cpu.push(d.cpu); hist.mem.push(d.mem); for (const k in hist) while (hist[k].length > 60) hist[k].shift(); draw(cpuC, hist.cpu, Math.max(100, ...hist.cpu), '#3b82f6'); draw(memC, hist.mem, Math.max(s.memory, ...hist.mem), '#22c55e'); });
  es.onerror = () => status.replaceChildren(h('span', { class: 'dot unknown' }), 'reconnecting...');
}

async function filesTab(body, s) {
  let dir = ''; const box = h('div'); body.append(box); const call = (b) => api('POST', `/servers/${s.id}/files`, b); const join = (a, b) => (a ? a + '/' : '') + b; const W = can(s, 'files.write'), D = can(s, 'files.delete');
  async function list(d) {
    dir = d; const r = await call({ op: 'list', path: d }); const crumbs = [h('span', { class: 'crumb', onclick: act(() => list('')) }, 'root')]; let acc = '';
    for (const part of r.path ? r.path.split('/') : []) { acc = join(acc, part); const a = acc; crumbs.push(' / ', h('span', { class: 'crumb', onclick: act(() => list(a)) }, part)); }
    const up = h('input', { type: 'file', multiple: true }); up.hidden = true;
    up.addEventListener('change', act(async () => { for (const f of up.files) { toast('Uploading ' + f.name + '...'); const rr = await fetch(`/api/servers/${s.id}/upload?path=${encodeURIComponent(r.path)}&name=${encodeURIComponent(f.name)}`, { method: 'PUT', headers: { 'X-CSRF-Token': CSRF }, body: f });
      if (!rr.ok) throw new Error((await rr.json().catch(() => ({}))).error || 'upload failed'); } toast('Uploaded'); await list(dir); }));
    box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'bar' }, h('div', { class: 'grow' }, crumbs),
      W ? [h('button', { class: 'g sm', onclick: () => up.click() }, 'Upload'), up, h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('New file name'); if (n) await openFile(join(r.path, n), true); }) }, 'New file'),
        h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('New folder name'); if (n) { await call({ op: 'mkdir', path: join(r.path, n) }); await list(dir); } }) }, 'New folder')] : null),
      r.parent !== null ? h('div', { class: 'row link', onclick: act(() => list(r.parent)) }, '↑ ..') : null,
      r.items.length ? r.items.map((i) => h('div', { class: 'row' }, h('div', { class: 'grow link', onclick: act(() => i.dir ? list(i.rel) : openFile(i.rel)) }, (i.dir ? '📁 ' : '📄 ') + i.name),
        h('span', { class: 'meta' }, i.dir ? '' : fmtSize(i.size)), h('span', { class: 'meta' }, i.mtime ? fmtTime(i.mtime) : ''),
        i.dir ? null : h('a', { class: 'btn g sm', href: `/api/servers/${s.id}/download?path=${encodeURIComponent(i.rel)}` }, '⬇'),
        W ? h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('Rename / move to:', i.rel); if (n && n !== i.rel) { await call({ op: 'rename', from: i.rel, to: n }); await list(dir); } }) }, 'Rename') : null,
        D ? h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete ' + i.name + '?')) { await call({ op: 'delete', path: i.rel }); await list(dir); } }) }, 'Delete') : null)) : h('div', { class: 'meta' }, 'Empty folder')));
  }
  async function openFile(p, isNew) {
    let content = ''; if (!isNew) content = (await call({ op: 'read', path: p })).content; const ta = h('textarea', { spellcheck: 'false' }); ta.value = content;
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, '/' + p), ta, h('div', { class: 'bar' }, W ? h('button', { class: 's', onclick: act(async () => { await call({ op: 'write', path: p, content: ta.value }); toast('Saved'); }) }, 'Save') : h('span', { class: 'meta' }, 'Read-only (no write permission)'), h('button', { class: 'g', onclick: act(() => list(dir)) }, 'Back'))));
  }
  await list('');
  body.append(searchCard(s, list)); body.append(await trashCard(s, () => list(dir))); if (can(s, 'sftp.access')) body.append(sftpCard(s));
}

async function backupsTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const r = await api('GET', `/servers/${s.id}/backups`); const label = field('Label (optional)');
    box.replaceChildren(h('div', { class: 'card' }, can(s, 'backups.create') ? h('div', { class: 'bar' }, label, h('button', { onclick: act(async (ev) => { ev.target.disabled = true; toast('Creating backup...'); try { await api('POST', `/servers/${s.id}/backups`, { label: label.value }); } finally { await draw(); } }) }, 'Create backup')) : null,
      h('div', { class: 'meta' }, `${r.backups.length} of ${r.limit} backups used`),
      r.backups.map((b) => h('div', { class: 'row' }, h('div', { class: 'grow' }, b.file, h('div', { class: 'meta' }, fmtSize(b.size) + ' · ' + fmtTime(b.mtime))), h('a', { class: 'btn g sm', href: `/api/servers/${s.id}/backups/download?file=${encodeURIComponent(b.file)}` }, 'Download'),
        can(s, 'backups.restore') ? h('button', { class: 'sm', onclick: act(async () => { if (confirm('Restore this backup? Current server files will be REPLACED.')) { await api('POST', `/servers/${s.id}/backups/restore`, { file: b.file }); toast('Restored'); } }) }, 'Restore') : null,
        can(s, 'backups.delete') ? h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete this backup?')) { await api('DELETE', `/servers/${s.id}/backups?file=${encodeURIComponent(b.file)}`); await draw(); } }) }, 'Delete') : null))));
  }; await draw();
}

async function startupTab(body, s) {
  const r = await api('GET', `/servers/${s.id}/startup`); const inputs = {};
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Startup', r.egg ? h('span', { class: 'pill' }, r.egg) : null), r.command ? [h('div', { class: 'meta' }, 'Start command'), h('code', {}, r.command)] : null,
    r.variables.length ? r.variables.map((v) => { inputs[v.key] = field(v.name, { value: v.value }); inputs[v.key].disabled = !(r.can_edit && v.editable);
      return h('div', {}, h('label', { class: 'meta' }, `${v.name} (${v.key})${v.description ? ' - ' + v.description : ''}${v.editable ? '' : ' - locked'}`), inputs[v.key]); }) : h('p', { class: 'meta' }, 'This server has no startup variables.'),
    r.can_edit && r.variables.some((v) => v.editable) ? h('div', {}, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/startup`, { env: Object.fromEntries(Object.entries(inputs).filter(([, i]) => !i.disabled).map(([k, i]) => [k, i.value])) }); toast('Saved. Restart the server to apply.'); }) }, 'Save')) : null,
    h('p', { class: 'meta' }, 'Changes apply the next time the server starts.')));
}

async function networkTab(body, s) {
  const box = h('div'); body.append(box); const M = can(s, 'network.manage');
  const draw = async () => { const r = await api('GET', `/servers/${s.id}/network`); const free = M ? await api('GET', `/servers/${s.id}/network/free`) : []; const sel = h('select', {}, free.map((a) => h('option', { value: a.id }, `${a.ip}:${a.port}`)));
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Port allocations'), r.allocations.length ? r.allocations.map((a) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, `${a.ip}:${a.port}`), ' ', a.id === r.primary ? h('span', { class: 'pill' }, 'primary') : null),
      M && a.id !== r.primary ? [h('button', { class: 'g sm', onclick: act(async () => { await api('POST', `/servers/${s.id}/network/${a.id}/primary`); await draw(); }) }, 'Make primary'), h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/servers/${s.id}/network/${a.id}`); await draw(); }) }, 'Remove')] : null)) : h('div', { class: 'meta' }, 'No ports allocated.'),
      M && free.length ? h('div', { class: 'bar' }, sel, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/network`, { allocation_id: +sel.value }); await draw(); }) }, 'Add allocation')) : (M ? h('p', { class: 'meta' }, 'No free ports left on this node (an admin can add more in Nodes).') : null),
      h('p', { class: 'meta' }, 'The primary allocation is available in the start command as {{PORT}} and {{SERVER_IP}}. Changes apply on the next start.')));
  }; await draw();
}

async function databasesTab(body, s) {
  const box = h('div'); body.append(box); const M = can(s, 'databases.manage');
  const draw = async () => { const r = await api('GET', `/servers/${s.id}/databases`);
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Databases', h('span', { class: 'pill' }, `${r.databases.length} of ${r.limit}`)),
      r.databases.length ? r.databases.map((d) => { const pw = h('input', { type: 'password', value: d.password, readonly: true });
        return h('div', { class: 'row dbrow' }, h('div', { class: 'grow' }, h('b', {}, d.name), h('div', { class: 'meta' }, `host ${d.host}:${d.port} · user ${d.user}`), pw),
          h('button', { class: 'g sm', onclick: () => { pw.type = pw.type === 'password' ? 'text' : 'password'; } }, 'Show'), h('button', { class: 'g sm', onclick: copy(d.password) }, 'Copy'),
          M ? [h('button', { class: 'g sm', onclick: act(async () => { if (confirm('Rotate the password? Apps using the old one will stop working.')) { await api('POST', `/servers/${s.id}/databases/${d.id}/rotate`); await draw(); } }) }, 'Rotate'),
            h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete database ' + d.name + ' and ALL its data?')) { await api('DELETE', `/servers/${s.id}/databases/${d.id}`); await draw(); } }) }, 'Delete')] : null); }) : h('div', { class: 'meta' }, 'No databases yet.'),
      M ? h('div', {}, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/databases`, {}); await draw(); }) }, 'Create database')) : null));
  }; await draw();
}

async function schedulesTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const rows = await api('GET', `/servers/${s.id}/schedules`);
    const name = field('Name'), every = field('Every N minutes', { type: 'number', min: '1', value: '60' }), type = h('select', {}, ['power', 'command', 'backup'].map((t) => h('option', { value: t }, t))), payload = field('start / stop / restart / kill, or the console command'), keep = field('Keep the newest N scheduled backups (0 = keep all)', { type: 'number', min: '0', value: '0' });
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Schedules'), rows.length ? rows.map((r) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, r.name), h('div', { class: 'meta' }, `every ${r.every_min} min · ${r.type}${r.payload ? ': ' + r.payload : ''} · next ${fmtTime(r.next_run)}`)),
      h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', `/servers/${s.id}/schedules/${r.id}`, { enabled: !r.enabled }); await draw(); }) }, r.enabled ? 'Disable' : 'Enable'),
      h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/servers/${s.id}/schedules/${r.id}`); await draw(); }) }, 'Delete'))) : h('div', { class: 'meta' }, 'No schedules.')),
      h('div', { class: 'card' }, h('h3', {}, 'New schedule'), name, every, type, payload, keep, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/schedules`, { name: name.value, every_min: every.value, type: type.value, payload: payload.value, keep: keep.value }); await draw(); }) }, 'Add')));
  }; await draw();
}

// permission picker: grouped checkboxes + presets
async function permPicker(selected) {
  const cat = await perms(), boxes = new Map(), groups = new Map(); for (const p of cat) { const c = check(p.label, selected.includes(p.key)); boxes.set(p.key, c.input); (groups.get(p.group) || groups.set(p.group, []).get(p.group)).push(c.el); }
  const set = (keys) => boxes.forEach((i, k) => { i.checked = keys === 'all' || keys.includes(k); });
  return { el: h('div', { class: 'perms' }, h('div', { class: 'bar' }, h('button', { class: 'g sm', onclick: () => set('all') }, 'Everything'), h('button', { class: 'g sm', onclick: () => set(['console.read', 'console.send', 'power.start', 'power.stop', 'power.restart']) }, 'Console + power'), h('button', { class: 'g sm', onclick: () => set(['console.read', 'files.read', 'backups.read']) }, 'Read-only'), h('button', { class: 'g sm', onclick: () => set([]) }, 'Nothing')),
    h('div', { class: 'grid' }, [...groups].map(([g, els]) => h('div', {}, h('div', { class: 'meta' }, g), els)))), get: () => [...boxes].filter(([, i]) => i.checked).map(([k]) => k) };
}
async function sharingTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const rows = await api('GET', `/servers/${s.id}/subusers`), u = field('Username to share with'), np = await permPicker(['console.read', 'console.send', 'power.start', 'power.stop', 'power.restart']); const items = [];
    for (const r of rows) { const pp = await permPicker(r.permissions); items.push(h('div', { class: 'card sub' }, h('div', { class: 'bar' }, h('b', { class: 'grow' }, r.username), h('button', { class: 's sm', onclick: act(async () => { await api('PATCH', `/servers/${s.id}/subusers/${r.id}`, { permissions: pp.get() }); toast('Permissions saved'); }) }, 'Save'),
      h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/servers/${s.id}/subusers/${r.id}`); await draw(); }) }, 'Remove')), pp.el)); }
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Shared with'), rows.length ? null : h('div', { class: 'meta' }, 'Nobody yet.')), ...items, h('div', { class: 'card' }, h('h3', {}, 'Share this server'), u, np.el, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/subusers`, { username: u.value, permissions: np.get() }); await draw(); }) }, 'Share')));
  }; await draw();
}

async function settingsTab(body, s) {
  await automationCards(body, s); await metaCard(body, s); expiryCard(body, s); templateSaveCard(body, s);
  const f = { name: field('Name', { value: s.name }), owner: field('Owner', { value: s.owner }), memory: field('Memory MB', { value: s.memory }), cmd: field('Start command', { value: s.cmd || '' }), image: field('Docker image', { value: s.image || '' }), stop_cmd: field('Stop command', { value: s.stop_cmd || '' }), db_limit: field('Database limit', { value: s.db_limit }), cpu_limit: field('CPU limit, % of one core (0 = unlimited; Docker mode only)', { value: s.cpu_limit || 0 }), disk_limit: field('Disk limit MB (0 = unlimited)', { value: s.disk_limit || 0 }), pids_limit: field('Process limit (0 = unlimited; Docker mode or watchdog)', { value: s.pids_limit || 0 }) };
  const purge = h('input', { type: 'checkbox' });
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Settings'), ...Object.values(f), h('p', { class: 'meta' }, 'Command, image and memory apply the next time the server starts. Use {{PORT}}, {{MEMORY}}, {{SERVER_IP}} and egg variables like {{JARFILE}} in the command.'),
    h('button', { onclick: act(async () => { await api('PATCH', '/servers/' + s.id, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value]))); toast('Saved'); }) }, 'Save')),
    s.egg ? h('div', { class: 'card' }, h('h3', {}, 'Egg: ' + s.egg), h('button', { class: 'g', onclick: act(async () => { await api('POST', `/servers/${s.id}/install`); toast('Install step finished'); }) }, 'Re-run install downloads')) : null,
    h('div', { class: 'card' }, h('h3', {}, 'Danger zone'), h('label', {}, purge, ' also delete all server files and backups'), h('div', {}, h('button', { class: 'k', onclick: act(async () => { if (confirm('Delete this server?')) { await api('DELETE', `/servers/${s.id}${purge.checked ? '?purge=1' : ''}`); location.hash = '#/'; } }) }, 'Delete server'))));
}

// ---------- admin: nodes + allocations ----------
async function nodesView() {
  if (!hasG('nodes.manage')) return (location.hash = '#/'); const box = h('div'); mount(shell('nodes', h('h2', {}, 'Nodes'), box)); const open = new Set();
  const draw = async () => { const rows = await api('GET', '/nodes'); const f = { name: field('Name'), url: field('Wings URL, e.g. http://10.0.0.5:9090'), token: field('Token', { type: 'password' }) }; const cards = [];
    for (const n of rows) { const det = h('div'); if (open.has(n.id)) det.append(await allocPanel(n, draw));
      cards.push(h('div', {}, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('span', { class: 'dot ' + (n.online ? 'running' : 'offline') }), h('b', {}, n.name), n.maintenance ? h('span', { class: 'pill' }, 'maintenance') : null, ' ', h('span', { class: 'pill' }, n.servers + ' servers'), ' ', h('span', { class: 'pill' }, `${n.free_allocations}/${n.allocations} ports free`),
        h('div', { class: 'meta' }, n.url + (n.health ? ` · Wings ${n.health.version} · load ${n.health.load.toFixed(2)} · RAM free ${n.health.memFree}/${n.health.memTotal} MB${n.health.docker ? ' · docker' : ''}` : ' · unreachable'))),
        h('button', { class: n.maintenance ? 'k sm' : 'g sm', onclick: act(async () => { await api('PUT', `/nodes/${n.id}/maintenance`, { on: !n.maintenance }); toast(n.maintenance ? 'Node is taking servers again' : 'Maintenance on: no new servers land here'); await draw(); }) }, n.maintenance ? 'Leave maintenance' : 'Maintenance'), h('button', { class: 'g sm', onclick: act(async () => { if (!confirm(`Move every server off ${n.name} to another node? Running servers are stopped first.`)) return; const r = await api('POST', `/nodes/${n.id}/drain`, {}); const bad = r.results.filter((x) => !x.ok); toast(bad.length ? `${r.results.length - bad.length} moved, ${bad.length} failed: ${bad[0].error}` : `${r.results.length} server(s) moved to ${r.target}`, bad.length > 0); await draw(); }) }, 'Drain'), h('button', { class: 'g sm', onclick: act(async () => { open.has(n.id) ? open.delete(n.id) : open.add(n.id); await draw(); }) }, 'Ports'), h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Remove node?')) { await api('DELETE', '/nodes/' + n.id); await draw(); } }) }, 'Remove')), det)); }
    box.replaceChildren(h('div', { class: 'card' }, cards.length ? cards : h('div', { class: 'meta' }, 'No nodes yet.')), h('div', { class: 'card' }, h('h3', {}, 'Add node'), f.name, f.url, f.token, h('button', { onclick: act(async () => { await api('POST', '/nodes', { name: f.name.value, url: f.url.value, token: f.token.value }); await draw(); }) }, 'Add node')));
  }; await act(draw)(); timer = setInterval(act(draw), 15000);
}
async function allocPanel(n, redraw) {
  const rows = await api('GET', `/nodes/${n.id}/allocations`), ip = field('IP (default 0.0.0.0 = all)'), ports = field('Ports, e.g. 25565-25575 or 27015,27016');
  const plan = await api('GET', `/nodes/${n.id}/ports`).catch(() => null);
  return h('div', { class: 'card sub' }, h('h3', {}, 'Port allocations'), planView(plan), rows.length ? h('div', { class: 'allocs' }, rows.map((a) => h('span', { class: 'pill alloc' + (a.server_id ? ' used' : '') }, `${a.ip}:${a.port}`, a.server_id ? ' → ' + a.server : h('a', { class: 'x', href: '#', title: 'Delete', onclick: act(async (e) => { e.preventDefault(); await api('DELETE', `/nodes/${n.id}/allocations/${a.id}`); await redraw(); }) }, ' ×')))) : h('div', { class: 'meta' }, 'No ports yet.'),
    h('div', { class: 'bar' }, ip, ports, h('button', { onclick: act(async () => { const r = await api('POST', `/nodes/${n.id}/allocations`, { ip: ip.value, ports: ports.value }); toast(`Added ${r.added} (skipped ${r.skipped} duplicates)`); await redraw(); }) }, 'Add ports')));
}

// ---------- admin: eggs ----------
async function eggsView() {
  if (!hasG('eggs.manage')) return (location.hash = '#/'); const box = h('div'); mount(shell('eggs', h('h2', {}, 'Eggs & nests'), box));
  const draw = async () => { const nests = await api('GET', '/nests'); const nn = field('New nest name'), nd = field('Description (optional)'), imp = h('textarea', { placeholder: 'Paste an exported egg JSON here', rows: 6 }), impNest = h('select', {}, nests.map((n) => h('option', { value: n.id }, n.name)));
    box.replaceChildren(h('p', { class: 'meta' }, 'An egg is a template for a kind of server: start command, Docker image, variables and optional downloads. Nests group eggs.'),
      ...nests.map((n) => h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, n.name, n.description ? h('span', { class: 'meta' }, '  ' + n.description) : null), h('button', { class: 'sm', onclick: () => eggEditor(null, n.id, draw) }, 'New egg'),
        h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete nest ' + n.name + '?')) { await api('DELETE', '/nests/' + n.id); await draw(); } }) }, 'Delete')),
        n.eggs.length ? n.eggs.map((e) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, e.name), h('div', { class: 'meta' }, e.description)), h('button', { class: 'g sm', onclick: () => eggEditor(e.id, n.id, draw) }, 'Edit'),
          h('button', { class: 'g sm', onclick: act(async () => { const j = await api('GET', `/eggs/${e.id}/export`); box.prepend(h('div', { class: 'card' }, h('h3', {}, 'Export: ' + e.name), h('textarea', { rows: 10, readonly: true, value: JSON.stringify(j, null, 2) }), h('button', { class: 'g', onclick: copy(JSON.stringify(j, null, 2)) }, 'Copy'))); }) }, 'Export'),
          h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete egg ' + e.name + '? Servers made from it keep working.')) { await api('DELETE', '/eggs/' + e.id); await draw(); } }) }, 'Delete'))) : h('div', { class: 'meta' }, 'No eggs in this nest.'))),
      h('div', { class: 'card' }, h('h3', {}, 'New nest'), nn, nd, h('button', { onclick: act(async () => { await api('POST', '/nests', { name: nn.value, description: nd.value }); await draw(); }) }, 'Create nest')),
      h('div', { class: 'card' }, h('h3', {}, 'Import egg'), h('label', { class: 'meta' }, 'Into nest'), impNest, imp, h('button', { onclick: act(async () => { let egg; try { egg = JSON.parse(imp.value); } catch { throw new Error('that is not valid JSON'); } await api('POST', '/eggs/import', { nest_id: +impNest.value, egg }); imp.value = ''; toast('Imported'); await draw(); }) }, 'Import')));
  }; await act(draw)();
  async function eggEditor(id, nestId, back) {
    const e = id ? await api('GET', '/eggs/' + id) : { name: '', description: '', cmd: '', image: '', stop_cmd: '', memory: 1024, variables: [], downloads: [] }; const nests = await api('GET', '/nests');
    const f = { name: field('Name', { value: e.name }), description: field('Description', { value: e.description }), cmd: field('Start command, e.g. java -Xmx{{MEMORY}}M -jar {{JARFILE}} nogui', { value: e.cmd }), image: field('Docker image (optional)', { value: e.image }), stop_cmd: field('Console stop command (optional)', { value: e.stop_cmd }), memory: field('Default memory MB', { value: e.memory }) };
    const nestSel = h('select', {}, nests.map((n) => h('option', { value: n.id }, n.name))); nestSel.value = nestId; const vrows = h('div'), drows = h('div');
    const addVar = (v = {}) => { const r = { key: field('KEY', { value: v.key || '' }), name: field('Label', { value: v.name || '' }), description: field('Description', { value: v.description || '' }), default: field('Default value', { value: v.default || '' }), ed: check('users can edit', v.editable) }; r.el = h('div', { class: 'row varrow' }, r.key, r.name, r.description, r.default, r.ed.el, h('button', { class: 'k sm', onclick: () => { r.el.remove(); vars.splice(vars.indexOf(r), 1); } }, '×')); vars.push(r); vrows.append(r.el); };
    const addDl = (d = {}) => { const r = { url: field('https://... (may use {{VARIABLES}})', { value: d.url || '' }), path: field('Save as (relative path)', { value: d.path || '' }) }; r.el = h('div', { class: 'row varrow' }, r.url, r.path, h('button', { class: 'k sm', onclick: () => { r.el.remove(); dls.splice(dls.indexOf(r), 1); } }, '×')); dls.push(r); drows.append(r.el); };
    const vars = [], dls = []; e.variables.forEach(addVar); e.downloads.forEach(addDl);
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, id ? 'Edit egg' : 'New egg'), h('label', { class: 'meta' }, 'Nest'), nestSel, ...Object.values(f),
      h('p', { class: 'meta' }, 'Built-in variables for the command: {{PORT}}, {{SERVER_IP}}, {{MEMORY}}, {{SERVER_ID}}. All variables are also passed to the process as environment variables. Values used inside the command may only contain letters, digits and _ . : / @ = , + -'),
      h('h3', {}, 'Variables'), vrows, h('button', { class: 'g sm', onclick: () => addVar() }, 'Add variable'), h('h3', {}, 'Downloads (run once when a server is created)'), drows, h('button', { class: 'g sm', onclick: () => addDl() }, 'Add download'),
      h('div', { class: 'bar' }, h('button', { class: 's', onclick: act(async () => {
        const body = { nest_id: +nestSel.value, name: f.name.value, description: f.description.value, cmd: f.cmd.value, image: f.image.value, stop_cmd: f.stop_cmd.value, memory: f.memory.value,
          variables: vars.map((r) => ({ key: r.key.value, name: r.name.value, description: r.description.value, default: r.default.value, editable: r.ed.input.checked })), downloads: dls.map((r) => ({ url: r.url.value, path: r.path.value })) };
        if (id) await api('PUT', '/eggs/' + id, body); else await api('POST', '/eggs', body); toast('Saved'); await back(); }) }, 'Save egg'), h('button', { class: 'g', onclick: act(back) }, 'Cancel'))));
  }
}

// ---------- admin: users ----------
async function usersView() {
  if (!hasG('users.manage')) return (location.hash = '#/'); const box = h('div'); mount(shell('users', h('h2', {}, 'Users'), box, h('div', { id: 'groups' }), h('div', { id: 'usage' })));
  const draw = async () => { const rows = await api('GET', '/users'); const f = { u: field('Username'), e: field('Email (optional)', { type: 'email' }), p: field('Password (min 8; leave empty when sending an invite)', { type: 'password' }) }, role = h('select', {}, h('option', { value: 'user' }, 'user'), h('option', { value: 'admin' }, 'admin')), inv = check('Email an invitation link instead of setting a password' + (MAIL ? '' : ' (set up email in Settings first)'), false); inv.input.disabled = !MAIL;
    box.replaceChildren(h('div', { class: 'card' }, rows.map((u) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, u.username), ' ', h('span', { class: 'pill' }, u.role), u.totp_on ? h('span', { class: 'pill' }, '2FA') : null, h('div', { class: 'meta' }, u.email || 'no email')),
      h('button', { class: 'g sm', onclick: act(async () => { const e = prompt('Email for ' + u.username + ' (empty to clear)', u.email || ''); if (e !== null) { await api('PATCH', '/users/' + u.id, { email: e }); await draw(); } }) }, 'Email'),
      h('button', { class: 'g sm', onclick: act(async () => { const p = prompt('New password for ' + u.username + ' (min 8 chars)'); if (p) { await api('PATCH', '/users/' + u.id, { password: p }); toast('Password changed'); } }) }, 'Set password'),
      u.totp_on ? h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', '/users/' + u.id, { disable_2fa: true }); await draw(); }) }, 'Reset 2FA') : null,
      u.id !== ME.id ? [h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', '/users/' + u.id, { role: u.role === 'admin' ? 'user' : 'admin' }); await draw(); }) }, u.role === 'admin' ? 'Make user' : 'Make admin'),
        h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete ' + u.username + '?')) { await api('DELETE', '/users/' + u.id); await draw(); } }) }, 'Delete')] : null))),
      h('div', { class: 'card' }, h('h3', {}, 'New user'), f.u, f.e, f.p, role, inv.el, h('button', { onclick: act(async () => { const r = await api('POST', '/users', { username: f.u.value, email: f.e.value, password: f.p.value, role: role.value, invite: inv.input.checked }); toast(r.invite_sent ? 'User created, invitation sent' : 'User created'); await draw(); }) }, 'Create')));
  }; await act(draw)();
  await groupsCard(document.getElementById('groups'));
  await usageCard(document.getElementById('usage'));
}

// ---------- admin: settings (email + database hosts) ----------
async function settingsView() {
  if (!hasG('settings.manage')) return (location.hash = '#/'); const box = h('div'); mount(shell('settings', h('h2', {}, 'Settings'), box, h('div', { id: 'signup' }), h('div', { id: 'discord' })));
  const draw = async () => { const s = await api('GET', '/settings'), hosts = await api('GET', '/dbhosts');
    const f = { app_url: field('https://panel.example.com', { value: s.app_url }), smtp_host: field('SMTP host, e.g. smtp.example.com', { value: s.smtp_host }), smtp_port: field('Port', { value: s.smtp_port }), smtp_user: field('SMTP username (optional)', { value: s.smtp_user }), smtp_pass: field(s.smtp_has_pass ? 'SMTP password (saved; type to change)' : 'SMTP password', { type: 'password' }), smtp_from: field('From, e.g. Stratus <noreply@example.com>', { value: s.smtp_from }) };
    const sec = h('select', {}, h('option', { value: 'starttls' }, 'STARTTLS (usually port 587)'), h('option', { value: 'ssl' }, 'SSL/TLS (usually port 465)'), h('option', { value: 'none' }, 'None (only for a local mail server)')); sec.value = s.smtp_secure; const ver = check('Verify the mail server certificate', s.smtp_verify); const to = field('Send a test email to', { type: 'email', value: ME.email || '' });
    const hf = { name: field('Name'), host: field('Host, e.g. 127.0.0.1'), port: field('Port', { value: '3306' }), public_host: field('Public host shown to users (optional)'), admin_user: field('Admin username (needs CREATE USER + GRANT)'), admin_pass: field('Admin password', { type: 'password' }) };
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Email ', h('span', { class: 'pill' }, s.mail_ready ? 'ready' : 'not set up')), h('p', { class: 'meta' }, 'Used for password reset links, user invitations and sharing notices. The panel URL is put into those links, so it must be the address people really use.'),
      h('label', { class: 'meta' }, 'Panel URL'), f.app_url, f.smtp_host, f.smtp_port, sec, f.smtp_user, f.smtp_pass, f.smtp_from, ver.el,
      h('div', { class: 'bar' }, h('button', { onclick: act(async () => { await api('PUT', '/settings', { app_url: f.app_url.value, smtp_host: f.smtp_host.value, smtp_port: f.smtp_port.value, smtp_secure: sec.value, smtp_user: f.smtp_user.value, smtp_pass: f.smtp_pass.value, smtp_from: f.smtp_from.value, smtp_verify: ver.input.checked }); toast('Saved'); MAIL = (await api('GET', '/me')).mail; await draw(); }) }, 'Save'),
        to, h('button', { class: 'g', onclick: act(async () => { await api('POST', '/settings/test-email', { to: to.value }); toast('Test email sent'); }) }, 'Send test'))),
      h('div', { class: 'card' }, h('h3', {}, 'Database hosts'), h('p', { class: 'meta' }, 'MySQL/MariaDB servers where per-server databases are created. The panel machine needs the mysql or mariadb command-line client.'),
        hosts.length ? hosts.map((x) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, x.name), h('div', { class: 'meta' }, `${x.host}:${x.port} · user ${x.admin_user} · ${x.databases} databases`)), h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Remove this database host?')) { await api('DELETE', '/dbhosts/' + x.id); await draw(); } }) }, 'Remove'))) : h('div', { class: 'meta' }, 'No database host yet.'),
        h('h3', {}, 'Add database host'), ...Object.values(hf), h('button', { onclick: act(async () => { await api('POST', '/dbhosts', Object.fromEntries(Object.entries(hf).map(([k, v]) => [k, v.value]))); toast('Connected and saved'); await draw(); }) }, 'Test and add')));
  }; await act(draw)();
  await discordCard(document.getElementById('discord'));
  await signupCard(document.getElementById('signup'));
}

async function activityView() {
  const box = h('div', { class: 'card' }); mount(shell('activity', h('h2', {}, 'Activity'), hasG('activity.all') ? h('div', { class: 'bar' }, h('a', { class: 'btn g', href: '/api/audit.csv' }, 'Download audit log (CSV)')) : null, box)); let before = '';
  const load = async () => { const rows = await api('GET', '/activity?limit=50' + before); for (const r of rows) box.append(h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, r.username || 'system'), ' ', r.text, r.server ? h('span', { class: 'meta' }, '  · ' + r.server) : null), h('span', { class: 'meta' }, fmtTime(r.ts))));
    box.querySelector('.more')?.remove(); if (rows.length === 50) { before = '&before=' + rows[rows.length - 1].id; box.append(h('button', { class: 'g more', onclick: act(load) }, 'Load more')); } else if (!box.children.length) box.append('Nothing yet.'); };
  await act(load)();
}

// ---------- account: password, email, 2FA, API keys ----------
async function accountView() {
  const box = h('div'); mount(shell('account', h('h2', {}, T('account.title')), box, h('div', { id: 'acct-extra' })));
  const draw = async () => { const me = (await api('GET', '/me')).user; ME = me; const keys = await api('GET', '/keys');
    const f = { o: field('Current password', { type: 'password' }), n: field('New password (min 8)', { type: 'password' }) }, em = field('Email address', { type: 'email', value: me.email || '' }), emp = field('Your password (to confirm)', { type: 'password' }), tf = h('div');
    const kn = field('Key name, e.g. backup script'), ks = h('select', {}, h('option', { value: 'full' }, 'Full access (acts as you)'), h('option', { value: 'read' }, 'Read-only')), kip = field('Only allow from these IPs (optional, comma-separated)'), fresh = h('div');
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Email'), em, emp, h('button', { onclick: act(async () => { await api('POST', '/account/email', { email: em.value, password: emp.value }); toast('Email saved'); await draw(); }) }, 'Save email')),
      h('div', { class: 'card' }, h('h3', {}, 'Change password'), f.o, f.n, h('button', { onclick: act(async () => { await api('POST', '/account/password', { old: f.o.value, new: f.n.value }); f.o.value = f.n.value = ''; toast('Password updated'); }) }, 'Update')),
      h('div', { class: 'card' }, h('h3', {}, 'Two-factor authentication ', h('span', { class: 'pill' }, me.totp_on ? 'enabled' : 'off')), tf),
      h('div', { class: 'card' }, h('h3', {}, 'API keys'), h('p', { class: 'meta' }, 'Use a key as: Authorization: Bearer stk_... . A key can do what you can do (read-only keys can only read). Keys cannot change passwords, 2FA or other keys.'), fresh,
        keys.length ? keys.map((k) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, k.name), ' ', h('span', { class: 'pill' }, k.scope), h('div', { class: 'meta' }, `${k.prefix}… · ${k.allowed_ips ? 'only ' + k.allowed_ips : 'any IP'} · ${k.last_used ? 'last used ' + fmtTime(k.last_used) : 'never used'}`)),
          h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete this key? Anything using it stops working.')) { await api('DELETE', '/keys/' + k.id); await draw(); } }) }, 'Delete'))) : h('div', { class: 'meta' }, 'No keys yet.'),
        h('h3', {}, 'New key'), kn, ks, kip, h('button', { onclick: act(async () => { const r = await api('POST', '/keys', { name: kn.value, scope: ks.value, allowed_ips: kip.value }); await draw(); $app.querySelector('main').prepend(h('div', { class: 'card newkey' }, h('b', {}, 'Your new API key (shown once):'), h('code', { class: 'secret' }, r.key), h('button', { class: 'g sm', onclick: copy(r.key) }, 'Copy'))); }) }, 'Create key')));
    if (me.totp_on) { const pw = field('Your password', { type: 'password' }); tf.append(pw, h('button', { class: 'k', onclick: act(async () => { await api('POST', '/account/2fa/disable', { password: pw.value }); await draw(); }) }, 'Disable 2FA')); }
    else tf.append(h('button', { onclick: act(async () => { const r = await api('POST', '/account/2fa/setup', {}); const code = field('6-digit code from your authenticator', { inputmode: 'numeric' });
      tf.replaceChildren(h('p', {}, 'Add this secret to an authenticator app (Google Authenticator, Aegis, 1Password...):'), h('code', {}, r.secret), h('p', { class: 'meta' }, r.uri), code, h('button', { onclick: act(async () => { const er = await api('POST', '/account/2fa/enable', { code: code.value }); await draw(); showCodes(er.recovery_codes); }) }, 'Enable')); }) }, 'Set up 2FA'));
  }; await act(draw)();
  await accountExtras(document.getElementById('acct-extra'));
  const pkBox = h('div'); document.getElementById('acct-extra').append(pkBox); await passkeysCard(pkBox);
}

// ---------- server features UI ----------
function plot(cv, data, max, color) {
  const w = cv.clientWidth * devicePixelRatio, ht = cv.clientHeight * devicePixelRatio; if (!w) return; cv.width = w; cv.height = ht;
  const x = cv.getContext('2d'); x.clearRect(0, 0, w, ht); if (data.length < 2) return;
  x.strokeStyle = color; x.lineWidth = 2 * devicePixelRatio; x.beginPath();
  data.forEach((v, i) => { const px = (i / (data.length - 1)) * w, py = ht - (Math.min(v, max) / max) * (ht - 6) - 3; i ? x.lineTo(px, py) : x.moveTo(px, py); }); x.stroke();
}
async function statsTab(body, s) {
  const d = await api('GET', `/servers/${s.id}`).then((x) => x.disk).catch(() => null);
  if (d) body.append(h('div', { class: 'card' }, h('div', { class: 'meta' }, 'Disk used'), h('div', { class: 'big' }, `${d.used_mb} MB${d.limit_mb ? ' of ' + d.limit_mb + ' MB' : ' (no limit)'}`)));
  const hours = h('select', {}, [[1, 'Last hour'], [6, 'Last 6 hours'], [24, 'Last 24 hours'], [168, 'Last 7 days']].map(([v, l]) => h('option', { value: v }, l)));
  hours.value = '24'; const summary = h('div', { class: 'stats' }), cpuC = h('canvas', { class: 'chart' }), memC = h('canvas', { class: 'chart' });
  const stat = (label, val) => h('div', { class: 'card' }, h('div', { class: 'meta' }, label), h('div', { class: 'big' }, val));
  const load = act(async () => {
    const r = await api('GET', `/servers/${s.id}/history?hours=${hours.value}`), p = r.points;
    if (!p.length) { summary.replaceChildren(h('div', { class: 'meta' }, 'No samples in this period yet. Samples are taken every minute while the server is running.')); plot(cpuC, [], 100, ''); plot(memC, [], 1, ''); return; }
    const cpu = p.map((x) => x.cpu), mem = p.map((x) => x.mem), avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
    summary.replaceChildren(stat('Average CPU', avg(cpu) + '%'), stat('Peak CPU', Math.max(...cpu) + '%'), stat('Average memory', avg(mem) + ' MB'), stat('Peak memory', Math.max(...mem) + ' / ' + r.memory + ' MB'));
    plot(cpuC, cpu, Math.max(100, ...cpu), '#5b8cff'); plot(memC, mem, Math.max(r.memory, ...mem), '#2fd27d');
  });
  hours.addEventListener('change', load);
  body.append(h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Resource history'), hours), summary),
    h('div', { class: 'card' }, h('div', { class: 'meta' }, 'CPU %'), cpuC, h('div', { class: 'meta' }, 'Memory MB'), memC),
    h('p', { class: 'meta' }, 'Samples are taken every minute while the server runs. Player counts need a game-specific query, which Stratus does not include yet.'));
  await load();
}
async function automationCards(body, s) {
  const ar = check('Restart automatically after a crash (the owner is emailed)', s.auto_restart); const cards = [];
  cards.push(h('div', { class: 'card' }, h('h3', {}, 'Crash recovery'), ar.el,
    h('p', { class: 'meta' }, `Restarts so far: ${s.restarts || 0}. Stratus gives up after 5 automatic restarts in an hour. Stopping the server yourself never triggers a restart.`),
    h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/autorestart`, { enabled: ar.input.checked }); toast('Saved'); }) }, 'Save')));
  if (hasG('servers.all')) {
    const nodes = await api('GET', '/nodes'), name = field('Name for the copy', { value: s.name + ' (copy)' });
    const cloneNode = h('select', {}, nodes.map((n) => h('option', { value: n.id }, n.name))); const cur = nodes.find((n) => n.name === s.node); if (cur) cloneNode.value = cur.id;
    cards.push(h('div', { class: 'card' }, h('h3', {}, 'Clone'), h('p', { class: 'meta' }, 'Copies the files and settings into a new server. The server must be stopped.'), name, h('label', { class: 'meta' }, 'Node'), cloneNode,
      h('button', { onclick: act(async () => { const r = await api('POST', `/servers/${s.id}/clone`, { name: name.value, node_id: +cloneNode.value }); toast('Cloned'); location.hash = '#/s/' + r.id; }) }, 'Clone server')));
    const others = nodes.filter((n) => n.name !== s.node), moveNode = h('select', {}, others.map((n) => h('option', { value: n.id }, n.name + (n.online ? '' : ' (offline)'))));
    cards.push(h('div', { class: 'card' }, h('h3', {}, 'Move to another node'),
      h('p', { class: 'meta' }, 'Copies the files to another node and removes them from this one. The server must be stopped. Extra ports are released; the primary port is reassigned on the new node.'),
      others.length ? [moveNode, h('button', { class: 'g', onclick: act(async () => { if (!confirm('Move this server? Files are copied, then removed from the current node.')) return; await api('POST', `/servers/${s.id}/transfer`, { node_id: +moveNode.value }); toast('Moved'); location.hash = '#/s/' + s.id; route(); }) }, 'Move server')] : h('div', { class: 'meta' }, 'Add another node first.')));
  }
  body.prepend(...cards.reverse());
}


// ---------- alerts + webhooks ----------
async function alertsView() {
  const box = h('div'); mount(shell('alerts', h('h2', {}, T('nav.alerts')), box));
  const draw = async () => {
    const n = await api('GET', '/notifications'); UNREAD = n.unread; const hooks = await api('GET', '/webhooks');
    const kind = h('select', {}, h('option', { value: 'discord' }, 'Discord'), h('option', { value: 'slack' }, 'Slack')), url = field('Webhook address');
    box.replaceChildren(
      h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Notifications', n.unread ? h('span', { class: 'pill' }, n.unread + ' new') : null),
        h('button', { class: 'g sm', onclick: act(async () => { await api('POST', '/notifications/read', {}); await draw(); }) }, 'Mark all read')),
        n.items.length ? n.items.map((x) => h('div', { class: 'row' + (x.read ? '' : ' unread') }, h('div', { class: 'grow' }, x.text), h('span', { class: 'meta' }, fmtTime(x.ts)))) :
          h('div', { class: 'meta' }, 'Nothing yet. Crashes, finished moves and clones, and recovery-code use appear here.')),
      h('div', { class: 'card' }, h('h3', {}, 'Send notifications to Discord or Slack'),
        h('p', { class: 'meta' }, 'Everything above is also posted to these webhooks. Only Discord and Slack addresses are accepted.'),
        hooks.length ? hooks.map((w) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, w.kind), ' ', h('span', { class: 'meta' }, w.masked)),
          h('button', { class: 'g sm', onclick: act(async () => { await api('POST', `/webhooks/${w.id}/test`); toast('Test sent'); }) }, 'Test'),
          h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/webhooks/${w.id}`); await draw(); }) }, 'Delete'))) : h('div', { class: 'meta' }, 'No webhooks yet.'),
        h('div', { class: 'bar' }, kind, url, h('button', { onclick: act(async () => { await api('POST', '/webhooks', { kind: kind.value, url: url.value }); toast('Webhook added'); await draw(); }) }, 'Add webhook'))));
  };
  await act(draw)();
}

// ---------- account extras: appearance, recovery codes, sign-in log ----------
function showCodes(codes) {
  $app.querySelector('main').prepend(h('div', { class: 'card newkey' }, h('b', {}, 'Your recovery codes (shown once; store them safely):'),
    h('div', { class: 'codes' }, codes.map((c) => h('code', {}, c))), h('button', { class: 'g sm', onclick: copy(codes.join('\n')) }, 'Copy all')));
}
async function accountExtras(box) {
  const logins = await api('GET', '/account/logins');
  const lang = h('select', {}, [['en', 'English'], ['es', 'Español'], ['de', 'Deutsch']].map(([v, l]) => h('option', { value: v }, l))); lang.value = LANG;
  lang.addEventListener('change', () => { LANG = lang.value; localStorage.setItem('stratus.lang', LANG); route(); });
  const th = h('select', {}, [['system', 'Match my system'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) => h('option', { value: v }, l))); th.value = localStorage.getItem('stratus.theme') || 'system';
  th.addEventListener('change', () => { localStorage.setItem('stratus.theme', th.value); applyPrefs(); route(); });
  const swatches = ['blue', 'violet', 'emerald', 'rose'].map((a) => h('button', { class: 'swatch s-' + a, title: a, onclick: () => { localStorage.setItem('stratus.accent', a); applyPrefs(); route(); } }));
  const pw = field('Your password (to generate new codes)', { type: 'password' });
  box.replaceChildren(
    h('div', { class: 'card' }, h('h3', {}, 'Appearance'), h('label', { class: 'meta' }, 'Theme'), th, h('label', { class: 'meta' }, 'Accent colour'), h('div', { class: 'bar' }, swatches),
      h('label', { class: 'meta' }, 'Language'), lang, h('p', { class: 'meta' }, 'Language covers the navigation and the main headings; other text is still English. Choices are saved in this browser.')),
    h('div', { class: 'card' }, h('h3', {}, 'Recovery codes'), h('p', { class: 'meta' }, 'Each code signs you in once, if you lose your authenticator. Codes appear when you turn on 2FA. Generating new ones invalidates the old ones.'),
      pw, h('button', { onclick: act(async () => { const r = await api('POST', '/account/recovery/regenerate', { password: pw.value }); pw.value = ''; showCodes(r.codes); }) }, 'Generate new recovery codes')),
    h('div', { class: 'card' }, h('h3', {}, 'Recent sign-ins'), logins.length ? logins.map((x) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('span', { class: 'pill' }, x.ok ? 'signed in' : 'failed'), ' ', h('span', { class: 'meta' }, x.ip)),
      h('span', { class: 'meta' }, String(x.agent || '').slice(0, 48)), h('span', { class: 'meta' }, fmtTime(x.ts)))) : h('div', { class: 'meta' }, 'No sign-ins yet.')));
  box.append(await discordLinkCard());
}

// ---------- admin: permission groups ----------
async function groupsCard(box) {
  if (!box || ME.role !== 'admin') return;
  const catalog = await api('GET', '/global-perms'); const label = (k) => (catalog.find((p) => p.key === k) || {}).label || k;
  let groups = [];
  const reload = async () => { groups = await api('GET', '/groups'); render(); };
  const render = () => {
    const name = field('Group name, e.g. Moderators'), boxes = catalog.map((p) => check(p.label, false));
    const mx = field('Plan: max servers per member (0 = unlimited)', { type: 'number', min: '0', value: '0' }), mm = field('Plan: max total memory MB per member (0 = unlimited)', { type: 'number', min: '0', value: '0' }), md = field('Plan: max total disk MB per member (0 = unlimited)', { type: 'number', min: '0', value: '0' });
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Permission groups'),
      h('p', { class: 'meta' }, 'A group grants panel-wide permissions to its members, on top of per-server sharing. Only admins manage groups. "Full control of every server" lets members manage all servers, so grant it carefully.'),
      groups.length ? groups.map((g) => { const u = field('Username to add'); const qs = [field('Max servers', { type: 'number', min: '0', value: g.max_servers }), field('Max memory MB', { type: 'number', min: '0', value: g.max_memory }), field('Max disk MB', { type: 'number', min: '0', value: g.max_disk })]; return h('div', { class: 'card sub' }, h('div', { class: 'bar' }, h('b', { class: 'grow' }, g.name),
        h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete group ' + g.name + '?')) { await api('DELETE', '/groups/' + g.id); await reload(); } }) }, 'Delete group')),
        h('div', { class: 'meta' }, 'Permissions: ' + (g.perms.map(label).join(', ') || 'none')),
        h('div', { class: 'meta' }, 'Members: ' + (g.members.join(', ') || 'none')),
        h('div', { class: 'meta' }, `Plan per member: ${g.max_servers || 'unlimited'} servers · ${g.max_memory || 'unlimited'} MB memory · ${g.max_disk || 'unlimited'} MB disk`),
        h('div', { class: 'bar' }, qs, h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', `/groups/${g.id}`, { max_servers: qs[0].value, max_memory: qs[1].value, max_disk: qs[2].value }); toast('Plan saved'); await reload(); }) }, 'Save plan')),
        h('div', { class: 'bar' }, u, h('button', { class: 'g sm', onclick: act(async () => { await api('POST', `/groups/${g.id}/members`, { username: u.value }); await reload(); }) }, 'Add member'))); }) : h('div', { class: 'meta' }, 'No groups yet.')),
      h('div', { class: 'card' }, h('h3', {}, 'New group'), name, mx, mm, md, h('div', { class: 'perms' }, h('div', { class: 'grid' }, boxes.map((b) => b.el))),
        h('button', { onclick: act(async () => { const perms = catalog.filter((p, i) => boxes[i].input.checked).map((p) => p.key); await api('POST', '/groups', { name: name.value, perms, max_servers: mx.value, max_memory: mm.value, max_disk: md.value }); toast('Group created'); await reload(); }) }, 'Create group')));
  };
  await act(reload)();
}

// ---------- files: search and trash ----------
function searchCard(s, list) {
  const q = field('Search file names, e.g. server.properties'), out = h('div');
  const go = act(async () => { const r = await api('POST', `/servers/${s.id}/files`, { op: 'search', query: q.value });
    out.replaceChildren(...(r.results.length ? r.results.map((x) => h('div', { class: 'row link', onclick: act(() => list(x.dir ? x.rel : x.rel.split('/').slice(0, -1).join('/'))) }, (x.dir ? '📁 ' : '📄 ') + x.rel)) : [h('div', { class: 'meta' }, 'No matches')])); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'card' }, h('h3', {}, 'Find a file'), h('div', { class: 'bar' }, q, h('button', { onclick: go }, 'Search')), out);
}
async function trashCard(s, reload) {
  const box = h('div');
  const draw = async () => {
    const r = await api('POST', `/servers/${s.id}/files`, { op: 'trash_list' });
    box.replaceChildren(h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Trash'), r.items.length ? h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete everything in the trash for good?')) { await api('POST', `/servers/${s.id}/files`, { op: 'trash_empty' }); await draw(); } }) }, 'Empty trash') : null),
      r.items.length ? r.items.map((it) => h('div', { class: 'row' }, h('div', { class: 'grow' }, (it.dir ? '📁 ' : '📄 ') + it.rel, h('div', { class: 'meta' }, `deleted ${fmtTime(it.deleted)} · kept for 7 days`)),
        h('button', { class: 'g sm', onclick: act(async () => { await api('POST', `/servers/${s.id}/files`, { op: 'trash_restore', id: it.id }); toast('Restored'); await draw(); reload(); }) }, 'Restore'),
        h('button', { class: 'k sm', onclick: act(async () => { await api('POST', `/servers/${s.id}/files`, { op: 'trash_empty', id: it.id }); await draw(); }) }, 'Delete for good'))) : h('div', { class: 'meta' }, 'The trash is empty. Deleted files stay here for 7 days.'));
  };
  await act(draw)(); return h('div', { class: 'card' }, box);
}

function sftpCard(s) {
  const out = h('div');
  const make = act(async () => {
    if (!confirm('Create or reset the SFTP login? The old password stops working.')) return;
    const r = await api('POST', `/servers/${s.id}/sftp`, {});
    out.replaceChildren(h('div', { class: 'card newkey' }, h('b', {}, 'SFTP login (shown once):'),
      h('div', { class: 'codes' }, h('code', {}, 'Host: ' + r.host + ':' + r.port), h('code', {}, 'Username: ' + r.username), h('code', {}, 'Password: ' + r.password)),
      h('p', { class: 'meta' }, "Use SFTP (not FTP) in FileZilla or WinSCP. The login only reaches this server's files.")));
  });
  return h('div', { class: 'card' }, h('h3', {}, 'SFTP access'), h('p', { class: 'meta' }, 'Connect with FileZilla or WinSCP to manage files. Creating a new login replaces the old password.'), h('button', { onclick: make }, 'Create or reset SFTP login'), out);
}


// ---------- server: discovery settings (tags, join info, player count, idle stop) ----------
async function metaCard(body, s) {
  if (!hasG('servers.all')) return;
  const tags = field('Tags, comma-separated (for example mc, friends, test)', { value: (s.tags || []).join(', ') }), join = field('Join info players copy (address, Discord invite, Steam link)', { value: s.join_info || '' });
  const qt = h('select', {}, [['', 'No player count'], ['minecraft', 'Minecraft (Server List Ping)'], ['source', 'Source engine: CS2, Rust and similar (A2S)']].map(([v, l]) => h('option', { value: v }, l))); qt.value = s.query_type || '';
  const idle = field('Stop automatically after this many minutes with nobody online (0 = off; needs a player count)', { type: 'number', min: '0', value: s.idle_minutes || 0 });
  const ps = check('Show this server on the public status page', s.public_status), sj = check('Show its join info on the public page too', s.show_join);
  body.prepend(h('div', { class: 'card' }, h('h3', {}, 'Discovery and idle stop'), tags, join, h('label', { class: 'meta' }, 'Player count'), qt, idle, ps.el, sj.el,
    h('button', { onclick: act(async () => { await api('PATCH', `/servers/${s.id}`, { tags: tags.value.split(',').map((x) => x.trim()).filter(Boolean), join_info: join.value, query_type: qt.value, idle_minutes: Number(idle.value) || 0, public_status: ps.input.checked, show_join: sj.input.checked }); toast('Saved'); }) }, 'Save')));
  if (hasG('servers.all')) body.prepend(h('div', { class: 'card' }, h('p', { class: 'meta' }, 'Public status page: ', h('a', { href: '/status', target: '_blank' }, '/status'), ' · JSON: ', h('a', { href: '/api/public/status', target: '_blank' }, '/api/public/status'))));
}

// ---------- server: Software (Paper, Fabric, Modrinth) ----------
async function softwareTab(body, s) {
  const note = h('p', { class: 'meta' }, 'Installs are checked against the publisher\'s checksum before they are kept. Stop the server before installing, then start it again.');
  const paper = await api('GET', '/catalog/paper').catch(() => ({ versions: [] })), fab = await api('GET', '/catalog/fabric').catch(() => ({ game: [] }));
  const pv = h('select', {}, paper.versions.map((v) => h('option', { value: v }, v))), fv = h('select', {}, fab.game.map((v) => h('option', { value: v }, v)));
  const kind = h('select', {}, h('option', { value: 'plugin' }, 'Plugin (Paper, into plugins/)'), h('option', { value: 'mod' }, 'Mod (Fabric, into mods/)')), q = field('Search Modrinth, e.g. essentials, worldedit'), hits = h('div'), versions = h('div');
  const search = act(async () => { const r = await api('GET', `/catalog/modrinth/search?q=${encodeURIComponent(q.value)}&kind=${kind.value}&game=${encodeURIComponent(fv.value || paper.versions[0] || '')}`);
    hits.replaceChildren(...(r.hits.length ? r.hits.map((x) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, x.title), h('div', { class: 'meta' }, x.description)), h('button', { class: 'g sm', onclick: act(async () => { const v = await api('GET', `/catalog/modrinth/versions?id=${encodeURIComponent(x.id)}&loader=${kind.value === 'plugin' ? 'paper' : 'fabric'}&game=${encodeURIComponent(fv.value || paper.versions[0] || '')}`);
      versions.replaceChildren(h('h3', {}, 'Versions of ' + x.title), ...(v.versions.length ? v.versions.map((ver) => h('div', { class: 'row' }, h('div', { class: 'grow' }, ver.version, h('div', { class: 'meta' }, ver.game_versions.join(', '))),
        h('button', { class: 's sm', onclick: act(async () => { await api('POST', `/servers/${s.id}/catalog-install`, { kind: 'modrinth', version_id: ver.id, folder: kind.value === 'plugin' ? 'plugins' : 'mods' }); toast('Installed ' + ver.version); }) }, 'Install'))) : [h('div', { class: 'meta' }, 'No versions for this loader and version.')])); }) }, 'Versions'))) : [h('div', { class: 'meta' }, 'Nothing found.')]));
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Paper (Minecraft server)'), note,
    paper.versions.length ? h('div', { class: 'bar' }, pv, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/catalog-install`, { kind: 'paper', version: pv.value }); toast('Paper ' + pv.value + ' installed as server.jar'); }) }, 'Install Paper')) : h('div', { class: 'meta' }, 'The catalog is unreachable right now.')),
    h('div', { class: 'card' }, h('h3', {}, 'Fabric (Minecraft mods)'), fab.game.length ? h('div', { class: 'bar' }, fv, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/catalog-install`, { kind: 'fabric', game: fv.value }); toast('Fabric ' + fv.value + ' installed as server.jar'); }) }, 'Install Fabric')) : h('div', { class: 'meta' }, 'The catalog is unreachable right now.')),
    h('div', { class: 'card' }, h('h3', {}, 'Modrinth: plugins and mods'), h('div', { class: 'bar' }, kind, q, h('button', { onclick: search }, 'Search')), hits, versions), await modsCard(s));
}

// ---------- Discord bot ----------
async function discordCard(box) {
  if (!box || !hasG('settings.manage')) return;
  const d = await api('GET', '/discord');
  const app = field('Application ID (Developer Portal → General Information)', { value: d.app_id || '' }), key = field('Public key (64 hex characters, same page)', { value: d.public_key || '' });
  const guild = field('Server (guild) ID, for instant command updates (optional)', { value: d.guild || '' }), chan = field('Status channel ID (optional, for the live status message)', { value: d.status_channel || '' });
  const token = field(d.token_set ? 'Bot token (saved; type a new one to replace it)' : 'Bot token (Developer Portal → Bot → Reset Token)', { type: 'password' });
  const endpoint = h('code', {}, location.origin + '/api/discord/interactions');
  box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Discord bot ', h('span', { class: 'pill' }, d.token_set ? 'token saved' : 'not set up')),
    h('p', { class: 'meta' }, 'Set the Interactions Endpoint URL in the Developer Portal to: '), endpoint,
    h('p', { class: 'meta' }, 'Admins get /kill, /backup, /command and /nodes. Users link their panel account with /link and get live status, start, stop and restart for their own servers.'),
    app, key, guild, chan, token,
    h('div', { class: 'bar' },
      h('button', { onclick: act(async () => { await api('PUT', '/discord', { app_id: app.value, public_key: key.value, guild: guild.value, status_channel: chan.value, token: token.value }); toast('Saved'); await discordCard(box); }) }, 'Save'),
      h('button', { class: 'g', onclick: act(async () => { const r = await api('POST', '/discord/register', {}); toast(`${r.commands} commands registered`); }) }, 'Register commands'),
      h('button', { class: 'g', onclick: act(async () => { await api('POST', '/discord/status-now', {}); toast('Status message updated'); }) }, 'Update status now'))));
}
async function discordLinkCard() {
  const d = await api('GET', '/account/discord'); const out = h('div');
  const make = act(async () => { const r = await api('POST', '/account/discord-link', {}); out.replaceChildren(h('p', {}, 'In Discord, send ', h('code', {}, '/link ' + r.code), ` (valid ${r.minutes} minutes).`)); });
  const unlink = act(async () => { await api('DELETE', '/account/discord'); await route(); });
  return h('div', { class: 'card' }, h('h3', {}, 'Discord ', h('span', { class: 'pill' }, d.linked ? 'linked' : 'not linked')),
    d.linked ? h('button', { class: 'k', onclick: unlink }, 'Unlink Discord') : h('button', { onclick: make }, 'Link Discord account'), out);
}

// ---------- port planner + console search ----------
function planView(p) {
  if (!p) return h('div', { class: 'meta' }, 'Port planner unavailable.');
  const warn = p.conflicts.length ? h('div', { class: 'err' }, `Conflicts: ${p.conflicts.map((c) => `${c.port} (${c.ips.join(', ')})`).join('; ')}. Remove one of each pair.`) : null;
  const inUse = p.in_use_on_node && p.in_use_on_node.length ? h('div', { class: 'meta' }, 'Taken on the machine right now: ' + p.in_use_on_node.join(', ')) : null;
  return h('div', { class: 'card sub' }, h('div', { class: 'meta' }, `${p.free} free of ${p.total} allocated ports`), h('div', { class: 'meta' }, 'Free ranges: ' + (p.free_ranges.join(', ') || 'none')), warn, inUse, h('div', { class: 'meta' }, p.note));
}
function logCard(s) {
  const q = field('Search the console history, e.g. error or joined'), out = h('div');
  const go = act(async () => { const r = await api('GET', `/servers/${s.id}/log/search?q=${encodeURIComponent(q.value)}&limit=200`);
    out.replaceChildren(...(r.lines.length ? [h('div', { class: 'meta' }, `${r.lines.length} matching line(s), newest last`), h('pre', { class: 'hits' }, r.lines.join('\n'))] : [h('div', { class: 'meta' }, 'No matches.')])); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Console history'), h('a', { class: 'btn g sm', href: `/api/servers/${s.id}/log/download` }, 'Download log')),
    h('div', { class: 'bar' }, q, h('button', { onclick: go }, 'Search')), out);
}

// ---------- Batch B: players (whitelist/bans), usage report, mod updates ----------
async function playersTab(body, s) {
  const box = h('div'); body.append(box); const M = can(s, 'files.write');
  const draw = async () => {
    const d = await api('GET', `/servers/${s.id}/players`);
    const wl = field('Minecraft name to whitelist'), bn = field('Minecraft name to ban'), reason = field('Reason (optional)');
    const row = (x, action) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, x.name), h('div', { class: 'meta' }, x.uuid + (x.reason ? ' · ' + x.reason : '') + (x.created ? ' · ' + x.created : ''))),
      M ? h('button', { class: 'k sm', onclick: act(async () => { await action(x); toast('Done'); await draw(); }) }, 'Remove') : null);
    box.replaceChildren(
      h('div', { class: 'card' }, h('h3', {}, 'Whitelist'), h('p', { class: 'meta' }, 'When the whitelist is on, only these players may join. If the server is running, the change is sent to it as a console command.'),
        d.whitelist.length ? d.whitelist.map((x) => row(x, (y) => api('POST', `/servers/${s.id}/players/whitelist`, { action: 'remove', name: y.name }))) : h('div', { class: 'meta' }, 'Nobody is whitelisted yet.'),
        M ? h('div', { class: 'bar' }, wl, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/players/whitelist`, { action: 'add', name: wl.value }); toast('Added'); await draw(); }) }, 'Add to whitelist')) : null),
      h('div', { class: 'card' }, h('h3', {}, 'Banned players'), h('p', { class: 'meta' }, 'Bans are written to the server\'s banned-players list, or sent as a ban command while it runs.'),
        d.banned.length ? d.banned.map((x) => row(x, (y) => api('POST', `/servers/${s.id}/players/ban`, { action: 'remove', name: y.name }))) : h('div', { class: 'meta' }, 'No one is banned.'),
        M ? h('div', { class: 'bar' }, bn, reason, h('button', { class: 'k', onclick: act(async () => { await api('POST', `/servers/${s.id}/players/ban`, { action: 'add', name: bn.value, reason: reason.value }); toast('Banned'); await draw(); }) }, 'Ban player')) : null));
  };
  await act(draw)();
}
async function modsCard(s) {
  const box = h('div', { class: 'card' }, h('h3', {}, 'Plugin and mod updates'));
  const r = await api('GET', `/servers/${s.id}/mods/updates`).catch(() => null);
  if (!r) { box.append(h('div', { class: 'meta' }, 'Could not check for updates right now.')); return box; }
  if (!r.mods.length) { box.append(h('div', { class: 'meta' }, 'Nothing installed from Modrinth here yet. Installs made from this tab are tracked.')); return box; }
  box.append(...r.mods.map((m) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, m.path), h('div', { class: 'meta' }, m.error ? 'Could not check: ' + m.error : `installed ${m.current}${m.latest ? ' · latest ' + m.latest : ''}`)),
    m.update ? h('button', { class: 's sm', onclick: act(async () => { await api('POST', `/servers/${s.id}/mods/update`, { path: m.path, version_id: m.latest_id }); toast('Updated. The old file is in the trash.'); }) }, 'Update') : h('span', { class: 'pill' }, m.error ? 'unknown' : 'up to date'))));
  return box;
}
async function usageCard(box) {
  if (!box) return; const d = await api('GET', '/reports/usage?days=30');
  const table = (rows, key) => h('table', { class: 'usage' }, h('thead', {}, h('tr', {}, h('th', {}, key), h('th', {}, 'servers'), h('th', {}, 'CPU hours'), h('th', {}, 'memory GB-hours'), h('th', {}, 'avg disk GB'))),
    h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.user || r.group), h('td', {}, r.servers), h('td', {}, r.cpu_hours), h('td', {}, r.memory_gb_hours), h('td', {}, r.disk_gb_avg)))));
  box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Usage, last 30 days'), h('a', { class: 'btn g sm', href: '/api/reports/usage?days=30&format=csv' }, 'Download CSV')),
    h('p', { class: 'meta' }, d.note), h('h3', {}, 'By user'), table(d.users, 'user'), h('h3', {}, 'By group'), table(d.groups, 'group')));
}

// ---------- templates and expiry ----------
function expiryCard(body, s) {
  if (!hasG('servers.all')) return;
  const when = s.expires_at ? new Date(s.expires_at).toLocaleString() : 'none';
  const at = field('Expires on (date)', { type: 'date', value: s.expires_at ? new Date(s.expires_at).toISOString().slice(0, 10) : '' });
  const days = field('Renew for how many days', { type: 'number', min: '1', value: '30' });
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Expiry ', s.expired ? h('span', { class: 'pill' }, 'expired') : null),
    h('p', { class: 'meta' }, `Current expiry: ${when}. When it passes, the server is stopped until it is renewed. Owners get reminders 7, 3 and 1 day before.`),
    at, h('div', { class: 'bar' }, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/expiry`, { expires_at: at.value ? new Date(at.value).toISOString() : null }); toast('Expiry saved'); }) }, 'Set expiry'),
      h('button', { class: 'g', onclick: act(async () => { await api('POST', `/servers/${s.id}/expiry`, { expires_at: null }); toast('Expiry removed'); }) }, 'Remove expiry')),
    h('div', { class: 'bar' }, days, h('button', { class: 's', onclick: act(async () => { await api('POST', `/servers/${s.id}/renew`, { days: days.value }); toast('Renewed'); }) }, 'Renew'))));
}
function templateSaveCard(body, s) {
  if (!hasG('servers.create')) return;
  const name = field('Template name'), desc = field('Description (optional)');
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Save as template'), h('p', { class: 'meta' }, 'Keeps this server\'s settings and files so new servers can start from the same setup. Stop the server first.'),
    name, desc, h('button', { onclick: act(async () => { await api('POST', '/templates', { server_id: s.id, name: name.value, description: desc.value }); toast('Template saved'); }) }, 'Save template')));
}
async function templatesCard() {
  const box = h('div', { class: 'card' });
  const draw = async () => {
    const [list, nodes] = await Promise.all([api('GET', '/templates'), api('GET', '/nodes')]);
    box.replaceChildren(h('h3', {}, 'Templates'), ...(list.length ? list.map((t) => {
      const nm = field('New server name'), ow = field('Owner', { value: ME.username }), nd = h('select', {}, nodes.map((n) => h('option', { value: n.id }, n.name + (n.maintenance ? ' (maintenance)' : ''))));
      return h('div', { class: 'card sub' }, h('div', { class: 'bar' }, h('b', { class: 'grow' }, t.name), h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete template ' + t.name + '?')) { await api('DELETE', '/templates/' + t.id); await draw(); } }) }, 'Delete')),
        h('div', { class: 'meta' }, t.description || 'No description'),
        h('div', { class: 'bar' }, nm, ow, nd, h('button', { onclick: act(async () => { const r = await api('POST', `/templates/${t.id}/create`, { name: nm.value, owner: ow.value, node_id: +nd.value }); toast('Server created from template'); location.hash = '#/s/' + r.id; }) }, 'Create server')));
    }) : [h('div', { class: 'meta' }, 'No templates yet. Stop a server, open its Settings tab and save it as a template.')]));
  };
  await act(draw)(); return box;
}

// ---------- VPS (Debian and Ubuntu containers) and the terminal ----------
async function vpsCard() {
  const [images, nodes] = await Promise.all([api('GET', '/vps/images'), api('GET', '/nodes')]);
  const name = field('VPS name, e.g. dev-box'), owner = field('Owner', { value: ME.username }), mem = field('Memory MB', { type: 'number', min: '64', value: '1024' });
  const os = h('select', {}, images.map((i) => h('option', { value: i.id }, i.label))), nd = h('select', {}, nodes.map((n) => h('option', { value: n.id }, n.name + (n.maintenance ? ' (maintenance)' : ''))));
  return h('div', { class: 'card' }, h('h3', {}, 'New VPS ', h('span', { class: 'pill' }, 'Debian / Ubuntu')),
    h('p', { class: 'meta' }, 'A VPS is a full Linux system in a container, with its own package manager and init. Open it from its Terminal tab.'),
    name, owner, mem, h('div', { class: 'bar' }, os, nd), h('button', { onclick: act(async () => {
      const r = await api('POST', '/servers', { name: name.value, owner: owner.value, node_id: +nd.value, memory: mem.value, kind: 'vps', vps_os: os.value });
      toast('VPS created'); location.hash = '#/s/' + r.id; }) }, 'Create VPS'));
}
async function terminalTab(body, s) {
  const screen = h('div', { class: 'term', tabindex: '0', role: 'textbox', 'aria-label': 'Terminal' }), state = h('span', { class: 'meta' }, 'connecting…');
  const close = h('button', { class: 'k sm' }, 'Close terminal');
  body.append(h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h3', { class: 'grow' }, 'Terminal '), state, close), screen, h('p', { class: 'meta' }, 'Click the terminal and type. Keys and paste go to the VPS. Keystrokes are not logged; opening and closing are.')));
  const dec = new TextDecoder('utf-8'); let sid = null, from = 0, timer = null, pending = '', flushTimer = null, alive = true;
  const enc = (text) => { const b = new TextEncoder().encode(text); let bin = ''; for (const x of b) bin += String.fromCharCode(x); return btoa(bin); };
  const show = (text) => { const cleaned = text.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r(?!\n)/g, '').replace(/\x08/g, ''); screen.append(document.createTextNode(cleaned)); while (screen.childNodes.length > 2000) screen.firstChild.remove(); screen.scrollTop = screen.scrollHeight; };
  const stop = () => { alive = false; clearInterval(timer); clearTimeout(flushTimer); window.removeEventListener('hashchange', stop); };
  const send = (data) => { pending += data; clearTimeout(flushTimer); flushTimer = setTimeout(flush, 30); };
  const flush = async () => { if (!sid || !pending) return; const d = pending; pending = ''; await api('POST', `/servers/${s.id}/terminal`, { action: 'input', sid, data: enc(d) }).catch(() => {}); };
  const keyText = (e) => {
    if (e.ctrlKey && !e.altKey && /^[a-z]$/i.test(e.key)) return String.fromCharCode(e.key.toLowerCase().charCodeAt(0) - 96);
    const map = { Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b', ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D', Home: '\x1b[H', End: '\x1b[F', Delete: '\x1b[3~', PageUp: '\x1b[5~', PageDown: '\x1b[6~' };
    if (map[e.key]) return map[e.key]; if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) return e.key; return null;
  };
  screen.addEventListener('keydown', (e) => { const t = keyText(e); if (t === null) return; e.preventDefault(); send(t); });
  screen.addEventListener('paste', (e) => { e.preventDefault(); send(e.clipboardData.getData('text')); });
  const poll = async () => {
    if (!sid || !alive) return;
    const r = await api('POST', `/servers/${s.id}/terminal`, { action: 'read', sid, from }).catch(() => null); if (!r || !alive) return;
    if (r.data) { const bin = atob(r.data), bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)); show(dec.decode(bytes, { stream: true })); }
    from = r.next; if (r.closed) { state.textContent = 'closed'; stop(); }
  };
  const open = async () => {
    const cols = Math.max(40, Math.floor(screen.clientWidth / 8.2)), rows = Math.max(10, Math.floor(screen.clientHeight / 18));
    try { const r = await api('POST', `/servers/${s.id}/terminal`, { action: 'open', cols, rows }); sid = r.sid; state.textContent = 'connected'; screen.focus(); timer = setInterval(poll, 250); }
    catch (e) { state.textContent = e.message; }
  };
  close.onclick = act(async () => { if (sid) await api('POST', `/servers/${s.id}/terminal`, { action: 'close', sid }).catch(() => {}); stop(); state.textContent = 'closed'; });
  window.addEventListener('hashchange', stop, { once: true });
  await open();
  screen.focus();
}

// ---------- router ----------
async function route() {
  const bar = document.getElementById('pbar'); bar.className = 'run';
  try { await routeInner(); } finally { bar.className = 'done'; }
}
async function routeInner() {
  stop(); const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 'reset' && p[1]) return resetView(p[1]); if (p[0] === 'forgot') return forgotView(); if (p[0] === 'register') return registerView();
  if (!ME) { try { const r = await api('GET', '/me'); ME = r.user; CSRF = r.csrf; MAIL = r.mail; } catch { return loginView(); } }
  try { UNREAD = (await api('GET', '/notifications')).unread; } catch {}
  try {
    if (p[0] === 's' && p[1]) await serverView(p[1], p[2]); else if (p[0] === 'alerts') await alertsView(); else if (p[0] === 'nodes') await nodesView(); else if (p[0] === 'eggs') await eggsView(); else if (p[0] === 'users') await usersView(); else if (p[0] === 'settings') await settingsView();
    else if (p[0] === 'activity') await activityView(); else if (p[0] === 'account') await accountView(); else await serversView();
  } catch (e) { mount(shell('', h('div', { class: 'card err' }, e.message, ' ', h('a', { href: '#/' }, 'Back')))); }
}
addEventListener('hashchange', route); route();


// ---------- playful touches (all switch off for reduced-motion) ----------
const calmPlease = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function confetti(el) {
  if (!el || calmPlease()) return;
  const r = el.getBoundingClientRect(), cols = ['#5b8cff', '#2fd27d', '#f5b546', '#ff5d5d', '#b58cff', '#4fd1c5'];
  for (let i = 0; i < 30; i++) {
    const p = h('i', { class: 'cf' }); p.style.left = (r.left + r.width / 2) + 'px'; p.style.top = r.top + 'px'; p.style.background = cols[i % cols.length];
    p.style.setProperty('--dx', (Math.random() * 240 - 120) + 'px'); p.style.setProperty('--dy', (-70 - Math.random() * 160) + 'px'); p.style.setProperty('--r', (Math.random() * 900 - 450) + 'deg');
    document.body.append(p); setTimeout(() => p.remove(), 1300);
  }
}
document.addEventListener('pointerdown', (e) => {
  const t = e.target.closest && e.target.closest('button, .btn, nav a'); if (!t || calmPlease()) return;
  const r = t.getBoundingClientRect(), size = Math.max(r.width, r.height), d = h('span', { class: 'rip' });
  d.style.width = d.style.height = size + 'px'; d.style.left = (e.clientX - r.left - size / 2) + 'px'; d.style.top = (e.clientY - r.top - size / 2) + 'px';
  t.append(d); setTimeout(() => d.remove(), 650);
});
document.addEventListener('pointermove', (e) => {
  const c = e.target.closest && e.target.closest('.card'); if (!c) return; const r = c.getBoundingClientRect();
  c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px');
}, { passive: true });
let brandTaps = 0;
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('.brand'); if (!b) return;
  if (!calmPlease()) { b.classList.remove('bounce'); void b.offsetWidth; b.classList.add('bounce'); }
  if (++brandTaps === 5) { brandTaps = 0; toast('☁ Stratus says hi!'); }
});
