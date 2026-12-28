// 掠锋 管理后台 — 单页逻辑 (原生 JS + fetch)
'use strict';
const $ = (s) => document.querySelector(s);
const fmtTime = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-');
const fmtAgo = (t) => {
  if (!t) return '-';
  const d = Date.now() - t;
  if (d < 60000) return Math.floor(d / 1000) + ' 秒前';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
};

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) { showLogin(); throw new Error('未登录'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}
const showErr = (el, msg) => { el.textContent = msg; el.classList.remove('hidden'); };

// ===== 登录 =====
function showLogin() { $('#view-login').classList.remove('hidden'); $('#view-main').classList.add('hidden'); }
function showMain() { $('#view-login').classList.add('hidden'); $('#view-main').classList.remove('hidden'); loadUsers(); loadPriv(); loadStatus(); }
$('#login-btn').addEventListener('click', async () => {
  $('#login-err').classList.add('hidden');
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('#login-pw').value }) });
    $('#login-pw').value = '';
    showMain();
  } catch (e) { showErr($('#login-err'), e.message); }
});
$('#login-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#login-btn').click(); });
$('#logout-btn').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); });

// ===== Tab 切换 =====
document.querySelectorAll('.tb-tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tb-tabs .tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
    $('#tab-' + btn.dataset.tab).classList.remove('hidden');
    if (btn.dataset.tab === 'ops') loadStatus();
  });
});

// ===== 用户管理 =====
let uPage = 0;
const U_LIMIT = 20;
async function loadUsers() {
  try {
    const q = $('#u-search').value.trim();
    const d = await api(`/api/users?limit=${U_LIMIT}&offset=${uPage * U_LIMIT}${q ? '&search=' + encodeURIComponent(q) : ''}`);
    $('#u-total').textContent = `共 ${d.total} 人`;
    const tb = $('#u-body');
    tb.innerHTML = d.rows.map((u) => `
      <tr class="${u.banned ? 'row-banned' : ''}">
        <td>${u.id}</td>
        <td><input class="inp-mini" id="nick-${u.id}" value="${esc(u.nickname)}" maxlength="24"></td>
        <td><input class="inp-mini" id="uid-${u.id}" data-orig="${esc(u.uid || '')}" value="${esc(u.uid || '')}" maxlength="16" placeholder="5-16位"></td>
        <td>${esc(u.account || '游客')}</td>
        <td>${fmtTime(u.createdAt)}</td>
        <td>${fmtAgo(u.lastLoginAt)}</td>
        <td>${u.banned ? '🔒 已封禁' : '-'}</td>
        <td class="ops">
          <button class="btn-mini" onclick="saveUser(${u.id})">保存</button>
          <button class="btn-mini" onclick="resetPw(${u.id})">重置密码</button>
          <button class="btn-mini ${u.banned ? 'ok' : 'danger'}" onclick="toggleBan(${u.id}, ${u.banned ? 0 : 1})">${u.banned ? '解封' : '封禁'}</button>
          <button class="btn-mini danger" onclick="delUser(${u.id})">删除</button>
        </td>
      </tr>`).join('');
  } catch (e) { console.error(e); }
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
async function saveUser(id) {
  try {
    const nick = $(`#nick-${id}`).value.trim();
    const uid = $(`#uid-${id}`).value.trim();
    const body = { nickname: nick };
    if (uid && uid !== $(`#uid-${id}`).dataset.orig) body.uid = uid;
    await api('/api/users/' + id, { method: 'PATCH', body: JSON.stringify(body) });
    loadUsers();
  } catch (e) { alert(e.message); }
}
async function delUser(id) {
  if (!confirm('⚠️ 确定删除该用户档案？\n将删除账号、会话、头像（不可恢复）。该玩家将无法登录。')) return;
  if (!confirm('再次确认：删除用户 ' + id + ' 的档案？')) return;
  try { await api('/api/users/' + id, { method: 'DELETE' }); loadUsers(); }
  catch (e) { alert(e.message); }
}
async function resetPw(id) {
  const pw = prompt('为玩家 ' + id + ' 设置新密码（4-32 位）：\n设置后该玩家全部旧会话将失效，需用新密码重新登录。\n（原密码无法查看——密码仅加密存储）');
  if (pw === null) return;
  if (pw.length < 4 || pw.length > 32) { alert('密码须为 4-32 位'); return; }
  if (!confirm('确认将玩家 ' + id + ' 的密码重置为「' + pw + '」？')) return;
  try { await api('/api/users/' + id, { method: 'PATCH', body: JSON.stringify({ password: pw }) }); alert('密码已重置'); loadUsers(); }
  catch (e) { alert(e.message); }
}
async function toggleBan(id, banned) {
  if (!confirm(banned ? '确定封禁该用户？（将无法登录/连接）' : '确定解封该用户？')) return;
  try { await api('/api/users/' + id, { method: 'PATCH', body: JSON.stringify({ banned: !!banned }) }); loadUsers(); }
  catch (e) { alert(e.message); }
}
$('#u-search-btn').addEventListener('click', () => { uPage = 0; loadUsers(); });
$('#u-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { uPage = 0; loadUsers(); } });
$('#u-prev').addEventListener('click', () => { if (uPage > 0) { uPage--; loadUsers(); } });
$('#u-next').addEventListener('click', () => { uPage++; loadUsers(); });

// ===== 特权 uid =====
async function loadPriv() {
  try {
    const d = await api('/api/privileged');
    $('#p-body').innerHTML = d.rows.map((r) => `
      <tr>
        <td><b>${esc(r.uid)}</b></td>
        <td>${esc(r.note || '-')}</td>
        <td>${fmtTime(r.createdAt)}</td>
        <td>${r.used ? '<span class="tag-used">已分配</span>' : '<span class="tag-free">待分配</span>'}</td>
        <td class="ops"><button class="btn-mini danger" onclick="delPriv('${r.uid}')">删除</button></td>
      </tr>`).join('');
  } catch (e) { console.error(e); }
}
async function delPriv(uid) {
  if (!confirm('删除特权 uid ' + uid + '？（已分配的不会回收）')) return;
  try { await api('/api/privileged/' + uid, { method: 'DELETE' }); loadPriv(); }
  catch (e) { alert(e.message); }
}
$('#p-add').addEventListener('click', async () => {
  $('#p-err').classList.add('hidden');
  try {
    await api('/api/privileged', { method: 'POST', body: JSON.stringify({ uid: $('#p-uid').value, note: $('#p-note').value }) });
    $('#p-uid').value = ''; $('#p-note').value = '';
    loadPriv();
  } catch (e) { showErr($('#p-err'), e.message); }
});

// ===== 运维 =====
async function loadStatus() {
  try {
    const d = await api('/api/status');
    $('#s-version').textContent = d.version;
    $('#s-port').textContent = d.port;
    $('#s-online').textContent = d.online + ' 连接';
    $('#s-users').textContent = d.dbUsers;
    $('#s-db').textContent = (d.dbSize / 1024).toFixed(0) + ' KB';
    const h = Math.floor(d.uptime / 3600), m = Math.floor((d.uptime % 3600) / 60);
    $('#s-uptime').textContent = h + 'h ' + m + 'm';
  } catch (e) { console.error(e); }
}
$('#refresh-status').addEventListener('click', loadStatus);
$('#restart-btn').addEventListener('click', async () => {
  if (!confirm('确定重启游戏服务器？（在线玩家会掉线，管理后台短暂不可用）')) return;
  try {
    const d = await api('/api/restart', { method: 'POST' });
    $('#ops-msg').textContent = d.message || '已触发';
  } catch (e) { $('#ops-msg').textContent = e.message; }
});

// 启动: 探测是否已登录
(async () => {
  try { await api('/api/status'); showMain(); }
  catch { showLogin(); }
})();
