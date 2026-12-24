'use strict';
// Stratus Panel UI - vanilla JS, no build step. User data is only ever inserted via textContent.
const $app = document.getElementById('app');
let ME = null, CSRF = '', es = null, timer = null, sseDead = false;

// ---------- tiny DOM helper ----------
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const toast = (msg, bad) => { const t = h('div', { class: 'toast ' + (bad ? 'err' : 'ok') }, msg); document.body.append(t); setTimeout(() => t.remove(), 3500); };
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

// ---------- shell ----------
function shell(active, ...content) {
  const link = (href, label, key) => h('a', { href, class: active === key ? 'on' : '' }, label);
  return h('div', {}, h('nav', {}, h('b', {}, '☁ Stratus'), link('#/', 'Servers', 'servers'),
    ME.role === 'admin' ? [link('#/nodes', 'Nodes', 'nodes'), link('#/users', 'Users', 'users')] : null, link('#/activity', 'Activity', 'activity'),
    h('span', { class: 'sp' }), link('#/account', ME.username, 'account'),
    h('a', { href: '#', onclick: act(async (e) => { e.preventDefault(); await api('POST', '/logout', {}); ME = null; route(); }) }, 'Logout')), h('main', {}, ...content));
}
function mount(node) { $app.replaceChildren(node); }

// ---------- login ----------
function loginView(needCode, creds) {
  const u = field('Username', { autocomplete: 'username', value: creds?.username || '' }), p = field('Password', { type: 'password', autocomplete: 'current-password' });
  const c = needCode ? field('6-digit 2FA code', { inputmode: 'numeric', autocomplete: 'one-time-code' }) : null; const msg = h('p', { class: 'err' });
  const go = async (ev) => { ev.preventDefault(); msg.textContent = '';
    try { const r = await api('POST', '/login', { username: u.value, password: p.value, code: c ? c.value : undefined }); ME = r.user; CSRF = r.csrf; location.hash = '#/'; route(); }
    catch (e) { if (e.data && e.data.need_code) return mount(loginView(true, { username: u.value })); msg.textContent = e.message; } };
  mount(h('form', { class: 'card login', onsubmit: go }, h('h2', {}, 'Sign in'), u, p, c, msg, h('button', {}, 'Login')));
  (c || (u.value ? p : u)).focus();
}

// ---------- servers ----------
async function serversView() {
  const list = h('div', { class: 'card' }, 'Loading...'); mount(shell('servers', h('h2', {}, 'Servers'), list));
  const draw = async () => {
    const rows = await api('GET', '/servers');
    list.replaceChildren(...(rows.length ? rows.map((s) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('span', { class: 'dot ' + s.status }), h('b', {}, s.name),
      h('div', { class: 'meta' }, `${s.node} · owner ${s.owner} · ${s.mem}/${s.memory} MB${s.status === 'running' ? ' · CPU ' + s.cpu + '%' : ''}`)), h('a', { class: 'btn', href: '#/s/' + s.id }, 'Manage'))) : ['No servers yet.']));
  };
  await act(draw)(); timer = setInterval(act(draw), 5000);
  if (ME.role === 'admin') {
    const nodes = await api('GET', '/nodes'); const f = { name: field('Server name'), owner: field('Owner username', { value: ME.username }), memory: field('Memory limit MB', { value: '1024' }),
      cmd: field('Start command, e.g. java -Xmx2G -jar server.jar nogui'), image: field('Docker image (optional)'), stop_cmd: field('Console stop command (optional, e.g. stop)') };
    const sel = h('select', {}, nodes.map((n) => h('option', { value: n.id }, n.name + (n.online ? '' : ' (offline)'))));
    $app.querySelector('main').append(nodes.length ? h('div', { class: 'card' }, h('h3', {}, 'New server'), f.name, f.owner, sel, f.memory, f.cmd, f.image, f.stop_cmd,
      h('button', { onclick: act(async () => { const r = await api('POST', '/servers', { name: f.name.value, owner: f.owner.value, node_id: +sel.value, memory: f.memory.value, cmd: f.cmd.value, image: f.image.value, stop_cmd: f.stop_cmd.value }); location.hash = '#/s/' + r.id; }) }, 'Create'))
      : h('div', { class: 'card' }, 'Add a ', h('a', { href: '#/nodes' }, 'node'), ' before creating servers.'));
  }
}

async function serverView(id, tab) {
  const s = await api('GET', '/servers/' + id); tab = tab || 'console';
  const tabs = [['console', 'Console'], ['files', 'Files'], ['backups', 'Backups']].concat(s.can_manage ? [['schedules', 'Schedules'], ['sharing', 'Sharing']] : []).concat(ME.role === 'admin' ? [['settings', 'Settings']] : []);
  const body = h('div'); mount(shell('servers', h('a', { href: '#/' }, '← Servers'), h('h2', {}, s.name),
    h('div', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { location.hash = `#/s/${id}/${k}`; } }, l))), body));
  const views = { console: consoleTab, files: filesTab, backups: backupsTab, schedules: schedulesTab, sharing: sharingTab, settings: settingsTab };
  await views[tab](body, s);
}

function consoleTab(body, s) {
  const con = h('div', { id: 'con' }), cpuC = h('canvas'), memC = h('canvas'), status = h('span'), memT = h('span', { class: 'meta' });
  const hist = { cpu: [], mem: [] };
  const power = (a) => h('button', { class: { start: 's', restart: 'g', stop: 'k', kill: 'k' }[a], onclick: act(async () => { await api('POST', `/servers/${s.id}/power`, { action: a }); }) }, a[0].toUpperCase() + a.slice(1));
  const cmd = field('Type a command and press Enter', { autocomplete: 'off' });
  cmd.addEventListener('keydown', act(async (e) => { if (e.key !== 'Enter' || !cmd.value.trim()) return; const v = cmd.value; cmd.value = ''; await api('POST', `/servers/${s.id}/command`, { command: v }); }));
  const ansi = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
  const add = (lines) => { const stick = con.scrollTop + con.clientHeight >= con.scrollHeight - 30; con.append(document.createTextNode(lines.map((l) => l.replace(ansi, '')).join('\n') + '\n'));
    while (con.childNodes.length > 400) con.firstChild.remove(); if (stick) con.scrollTop = con.scrollHeight; };
  const draw = (cv, data, max, color) => { const w = cv.clientWidth * devicePixelRatio, ht = cv.clientHeight * devicePixelRatio; cv.width = w; cv.height = ht; const x = cv.getContext('2d'); x.strokeStyle = color; x.lineWidth = 2 * devicePixelRatio; x.beginPath();
    data.forEach((v, i) => { const px = (i / 59) * w, py = ht - (Math.min(v, max) / max) * (ht - 4) - 2; i ? x.lineTo(px, py) : x.moveTo(px, py); }); x.stroke(); };
  body.append(h('div', { class: 'card' }, h('div', { class: 'bar' }, status, ' ', memT, h('span', { class: 'sp grow' }), ['start', 'restart', 'stop', 'kill'].map(power))), h('div', { class: 'card' }, con, cmd),
    h('div', { class: 'grid' }, h('div', { class: 'card' }, h('div', { class: 'meta' }, 'CPU %'), cpuC), h('div', { class: 'card' }, h('div', { class: 'meta' }, 'Memory MB'), memC)));
  es = new EventSource(`/api/servers/${s.id}/console`);
  es.addEventListener('backlog', (e) => { con.textContent = ''; add(JSON.parse(e.data)); });
  es.addEventListener('line', (e) => add([JSON.parse(e.data)]));
  es.addEventListener('stats', (e) => { const d = JSON.parse(e.data); status.replaceChildren(h('span', { class: 'dot ' + d.status }), d.status); memT.textContent = `${d.mem}/${s.memory} MB · CPU ${d.cpu}%`;
    hist.cpu.push(d.cpu); hist.mem.push(d.mem); for (const k in hist) while (hist[k].length > 60) hist[k].shift(); draw(cpuC, hist.cpu, Math.max(100, ...hist.cpu), '#3b82f6'); draw(memC, hist.mem, Math.max(s.memory, ...hist.mem), '#22c55e'); });
  es.onerror = () => status.replaceChildren(h('span', { class: 'dot unknown' }), 'reconnecting...');
}

async function filesTab(body, s) {
  let dir = ''; const box = h('div'); body.append(box);
  const call = (b) => api('POST', `/servers/${s.id}/files`, b);
  const join = (a, b) => (a ? a + '/' : '') + b;
  async function list(d) {
    dir = d; const r = await call({ op: 'list', path: d });
    const crumbs = [h('span', { class: 'crumb', onclick: act(() => list('')) }, 'root')]; let acc = '';
    for (const part of r.path ? r.path.split('/') : []) { acc = join(acc, part); const a = acc; crumbs.push(' / ', h('span', { class: 'crumb', onclick: act(() => list(a)) }, part)); }
    const up = h('input', { type: 'file', multiple: true, class: 'hidden' }); up.hidden = true;
    up.addEventListener('change', act(async () => { for (const f of up.files) { toast('Uploading ' + f.name + '...'); const rr = await fetch(`/api/servers/${s.id}/upload?path=${encodeURIComponent(r.path)}&name=${encodeURIComponent(f.name)}`, { method: 'PUT', headers: { 'X-CSRF-Token': CSRF }, body: f });
      if (!rr.ok) throw new Error((await rr.json().catch(() => ({}))).error || 'upload failed'); } toast('Uploaded'); await list(dir); }));
    box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'bar' }, h('div', { class: 'grow' }, crumbs),
      h('button', { class: 'g sm', onclick: () => up.click() }, 'Upload'), up,
      h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('New file name'); if (n) { await openFile(join(r.path, n), true); } }) }, 'New file'),
      h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('New folder name'); if (n) { await call({ op: 'mkdir', path: join(r.path, n) }); await list(dir); } }) }, 'New folder')),
      r.parent !== null ? h('div', { class: 'row link', onclick: act(() => list(r.parent)) }, '↑ ..') : null,
      r.items.length ? r.items.map((i) => h('div', { class: 'row' }, h('div', { class: 'grow link', onclick: act(() => i.dir ? list(i.rel) : openFile(i.rel)) }, (i.dir ? '📁 ' : '📄 ') + i.name),
        h('span', { class: 'meta' }, i.dir ? '' : fmtSize(i.size)), h('span', { class: 'meta' }, i.mtime ? fmtTime(i.mtime) : ''),
        i.dir ? null : h('a', { class: 'btn g sm', href: `/api/servers/${s.id}/download?path=${encodeURIComponent(i.rel)}` }, '⬇'),
        h('button', { class: 'g sm', onclick: act(async () => { const n = prompt('Rename / move to:', i.rel); if (n && n !== i.rel) { await call({ op: 'rename', from: i.rel, to: n }); await list(dir); } }) }, 'Rename'),
        h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete ' + i.name + '?')) { await call({ op: 'delete', path: i.rel }); await list(dir); } }) }, 'Delete'))) : h('div', { class: 'meta' }, 'Empty folder')));
  }
  async function openFile(p, isNew) {
    let content = ''; if (!isNew) content = (await call({ op: 'read', path: p })).content;
    const ta = h('textarea', { spellcheck: 'false' }); ta.value = content;
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, '/' + p), ta, h('div', { class: 'bar' }, h('button', { class: 's', onclick: act(async () => { await call({ op: 'write', path: p, content: ta.value }); toast('Saved'); }) }, 'Save'),
      h('button', { class: 'g', onclick: act(() => list(dir)) }, 'Back'))));
  }
  await list('');
}

async function backupsTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const r = await api('GET', `/servers/${s.id}/backups`); const label = field('Label (optional)');
    box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'bar' }, label, h('button', { onclick: act(async (ev) => { ev.target.disabled = true; toast('Creating backup...'); try { await api('POST', `/servers/${s.id}/backups`, { label: label.value }); } finally { await draw(); } }) }, 'Create backup')),
      h('div', { class: 'meta' }, `${r.backups.length} of ${r.limit} backups used`),
      r.backups.map((b) => h('div', { class: 'row' }, h('div', { class: 'grow' }, b.file, h('div', { class: 'meta' }, fmtSize(b.size) + ' · ' + fmtTime(b.mtime))),
        h('a', { class: 'btn g sm', href: `/api/servers/${s.id}/backups/download?file=${encodeURIComponent(b.file)}` }, 'Download'),
        s.can_manage ? [h('button', { class: 'sm', onclick: act(async () => { if (confirm('Restore this backup? Current server files will be REPLACED.')) { await api('POST', `/servers/${s.id}/backups/restore`, { file: b.file }); toast('Restored'); } }) }, 'Restore'),
          h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete this backup?')) { await api('DELETE', `/servers/${s.id}/backups?file=${encodeURIComponent(b.file)}`); await draw(); } }) }, 'Delete')] : null))));
  }; await draw();
}

async function schedulesTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const rows = await api('GET', `/servers/${s.id}/schedules`);
    const name = field('Name'), every = field('Every N minutes', { type: 'number', min: '1', value: '60' }), type = h('select', {}, ['power', 'command', 'backup'].map((t) => h('option', { value: t }, t))), payload = field('start / stop / restart / kill, or the console command');
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Schedules'), rows.length ? rows.map((r) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, r.name), h('div', { class: 'meta' }, `every ${r.every_min} min · ${r.type}${r.payload ? ': ' + r.payload : ''} · next ${fmtTime(r.next_run)}`)),
      h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', `/servers/${s.id}/schedules/${r.id}`, { enabled: !r.enabled }); await draw(); }) }, r.enabled ? 'Disable' : 'Enable'),
      h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/servers/${s.id}/schedules/${r.id}`); await draw(); }) }, 'Delete'))) : h('div', { class: 'meta' }, 'No schedules.')),
      h('div', { class: 'card' }, h('h3', {}, 'New schedule'), name, every, type, payload, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/schedules`, { name: name.value, every_min: every.value, type: type.value, payload: payload.value }); await draw(); }) }, 'Add')));
  }; await draw();
}

async function sharingTab(body, s) {
  const box = h('div'); body.append(box);
  const draw = async () => { const rows = await api('GET', `/servers/${s.id}/subusers`), u = field('Username to share with');
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Shared with'), h('p', { class: 'meta' }, 'Shared users can use the console, files, backups; they cannot change settings, schedules or sharing.'),
      rows.length ? rows.map((r) => h('div', { class: 'row' }, h('div', { class: 'grow' }, r.username), h('button', { class: 'k sm', onclick: act(async () => { await api('DELETE', `/servers/${s.id}/subusers/${r.id}`); await draw(); }) }, 'Remove'))) : h('div', { class: 'meta' }, 'Nobody yet.'),
      h('div', { class: 'bar' }, u, h('button', { onclick: act(async () => { await api('POST', `/servers/${s.id}/subusers`, { username: u.value }); await draw(); }) }, 'Share'))));
  }; await draw();
}

async function settingsTab(body, s) {
  const f = { name: field('Name', { value: s.name }), owner: field('Owner', { value: s.owner }), memory: field('Memory MB', { value: s.memory }), cmd: field('Start command', { value: s.cmd || '' }), image: field('Docker image', { value: s.image || '' }), stop_cmd: field('Stop command', { value: s.stop_cmd || '' }) };
  const purge = h('input', { type: 'checkbox' });
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Settings'), ...Object.values(f), h('p', { class: 'meta' }, 'Command, image and memory apply the next time the server starts.'),
    h('button', { onclick: act(async () => { await api('PATCH', '/servers/' + s.id, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value]))); toast('Saved'); }) }, 'Save')),
    h('div', { class: 'card' }, h('h3', {}, 'Danger zone'), h('label', {}, purge, ' also delete all server files and backups'), h('div', {}, h('button', { class: 'k', onclick: act(async () => { if (confirm('Delete this server?')) { await api('DELETE', `/servers/${s.id}${purge.checked ? '?purge=1' : ''}`); location.hash = '#/'; } }) }, 'Delete server'))));
}

// ---------- admin ----------
async function nodesView() {
  if (ME.role !== 'admin') return (location.hash = '#/');
  const box = h('div'); mount(shell('nodes', h('h2', {}, 'Nodes'), box));
  const draw = async () => { const rows = await api('GET', '/nodes'); const f = { name: field('Name'), url: field('Wings URL, e.g. http://10.0.0.5:9090'), token: field('Token', { type: 'password' }) };
    box.replaceChildren(h('div', { class: 'card' }, rows.length ? rows.map((n) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('span', { class: 'dot ' + (n.online ? 'running' : 'offline') }), h('b', {}, n.name), ' ', h('span', { class: 'pill' }, n.servers + ' servers'),
      h('div', { class: 'meta' }, n.url + (n.health ? ` · Wings ${n.health.version} · load ${n.health.load.toFixed(2)} · RAM free ${n.health.memFree}/${n.health.memTotal} MB${n.health.docker ? ' · docker' : ''}` : ' · unreachable'))),
      h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Remove node?')) { await api('DELETE', '/nodes/' + n.id); await draw(); } }) }, 'Remove'))) : h('div', { class: 'meta' }, 'No nodes yet.')),
      h('div', { class: 'card' }, h('h3', {}, 'Add node'), f.name, f.url, f.token, h('button', { onclick: act(async () => { await api('POST', '/nodes', { name: f.name.value, url: f.url.value, token: f.token.value }); await draw(); }) }, 'Add node')));
  }; await act(draw)(); timer = setInterval(act(draw), 10000);
}

async function usersView() {
  if (ME.role !== 'admin') return (location.hash = '#/');
  const box = h('div'); mount(shell('users', h('h2', {}, 'Users'), box));
  const draw = async () => { const rows = await api('GET', '/users'); const f = { u: field('Username'), p: field('Password (min 8)', { type: 'password' }) }, role = h('select', {}, h('option', { value: 'user' }, 'user'), h('option', { value: 'admin' }, 'admin'));
    box.replaceChildren(h('div', { class: 'card' }, rows.map((u) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, u.username), ' ', h('span', { class: 'pill' }, u.role), u.totp_on ? h('span', { class: 'pill' }, '2FA') : null),
      h('button', { class: 'g sm', onclick: act(async () => { const p = prompt('New password for ' + u.username + ' (min 8 chars)'); if (p) { await api('PATCH', '/users/' + u.id, { password: p }); toast('Password changed'); } }) }, 'Set password'),
      u.totp_on ? h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', '/users/' + u.id, { disable_2fa: true }); await draw(); }) }, 'Reset 2FA') : null,
      u.id !== ME.id ? [h('button', { class: 'g sm', onclick: act(async () => { await api('PATCH', '/users/' + u.id, { role: u.role === 'admin' ? 'user' : 'admin' }); await draw(); }) }, u.role === 'admin' ? 'Make user' : 'Make admin'),
        h('button', { class: 'k sm', onclick: act(async () => { if (confirm('Delete ' + u.username + '?')) { await api('DELETE', '/users/' + u.id); await draw(); } }) }, 'Delete')] : null))),
      h('div', { class: 'card' }, h('h3', {}, 'New user'), f.u, f.p, role, h('button', { onclick: act(async () => { await api('POST', '/users', { username: f.u.value, password: f.p.value, role: role.value }); await draw(); }) }, 'Create')));
  }; await act(draw)();
}

async function activityView() {
  const box = h('div', { class: 'card' }); mount(shell('activity', h('h2', {}, 'Activity'), box)); let before = '';
  const load = async () => { const rows = await api('GET', '/activity?limit=50' + before); for (const r of rows) box.append(h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, r.username || 'system'), ' ', r.text, r.server ? h('span', { class: 'meta' }, '  · ' + r.server) : null), h('span', { class: 'meta' }, fmtTime(r.ts))));
    box.querySelector('.more')?.remove(); if (rows.length === 50) { before = '&before=' + rows[rows.length - 1].id; box.append(h('button', { class: 'g more', onclick: act(load) }, 'Load more')); } else if (!box.children.length) box.append('Nothing yet.'); };
  await act(load)();
}

async function accountView() {
  const box = h('div'); mount(shell('account', h('h2', {}, 'Account'), box));
  const draw = async () => { const me = (await api('GET', '/me')).user; ME = me; const f = { o: field('Current password', { type: 'password' }), n: field('New password (min 8)', { type: 'password' }) }; const tf = h('div');
    box.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Change password'), f.o, f.n, h('button', { onclick: act(async () => { await api('POST', '/account/password', { old: f.o.value, new: f.n.value }); f.o.value = f.n.value = ''; toast('Password updated'); }) }, 'Update')),
      h('div', { class: 'card' }, h('h3', {}, 'Two-factor authentication ', h('span', { class: 'pill' }, me.totp_on ? 'enabled' : 'off')), tf));
    if (me.totp_on) { const pw = field('Your password', { type: 'password' }); tf.append(pw, h('button', { class: 'k', onclick: act(async () => { await api('POST', '/account/2fa/disable', { password: pw.value }); await draw(); }) }, 'Disable 2FA')); }
    else tf.append(h('button', { onclick: act(async () => { const r = await api('POST', '/account/2fa/setup', {}); const code = field('6-digit code from your authenticator', { inputmode: 'numeric' });
      tf.replaceChildren(h('p', {}, 'Add this secret to an authenticator app (Google Authenticator, Aegis, 1Password...):'), h('code', {}, r.secret), h('p', { class: 'meta' }, r.uri), code,
        h('button', { onclick: act(async () => { await api('POST', '/account/2fa/enable', { code: code.value }); await draw(); }) }, 'Enable')); }) }, 'Set up 2FA'));
  }; await act(draw)();
}

// ---------- router ----------
async function route() {
  stop(); if (!ME) { try { const r = await api('GET', '/me'); ME = r.user; CSRF = r.csrf; } catch { return loginView(); } }
  const p = location.hash.replace(/^#\/?/, '').split('/');
  try {
    if (p[0] === 's' && p[1]) await serverView(p[1], p[2]); else if (p[0] === 'nodes') await nodesView(); else if (p[0] === 'users') await usersView();
    else if (p[0] === 'activity') await activityView(); else if (p[0] === 'account') await accountView(); else await serversView();
  } catch (e) { mount(shell('', h('div', { class: 'card err' }, e.message, ' ', h('a', { href: '#/' }, 'Back')))); }
}
addEventListener('hashchange', route); route();
