import React, { useState, useEffect, useCallback } from 'react';
import { api, setToken, clearToken, getToken } from './api.js';

// ===== 登录页 =====
function Login({ onOk }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const submit = async () => {
    try {
      const d = await api('/api/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
      setToken(d.token); onOk();
    } catch (e) { setErr(e.message); }
  };
  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="lc-title">掠锋 <b>管理后台</b></div>
        <div className="lc-sub">// 仅限管理员</div>
        <input type="password" placeholder="管理员密码" value={pw} onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()} autoFocus />
        <button className="btn" onClick={submit}>登 录</button>
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  );
}

// ===== 仪表盘 (总览) =====
function Overview() {
  const [s, setS] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { api('/api/stats').then(setS).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="err">{err}</div>;
  if (!s) return <div className="muted">加载中…</div>;
  const cards = [
    ['总用户', s.totalUsers], ['已注册', s.registered],
    ['对局数', s.matchCount], ['在线会话', s.liveSessions],
  ];
  return (
    <div>
      <h2>总览</h2>
      <div className="stat-grid">{cards.map(([k, v]) => <div key={k} className="stat-card"><div className="sv">{v}</div><div className="sk">{k}</div></div>)}</div>
    </div>
  );
}

// ===== 用户列表 =====
function Users({ onOpen }) {
  const [rows, setRows] = useState([]); const [total, setTotal] = useState(0);
  const [q, setQ] = useState(''); const [page, setPage] = useState(0);
  const LIMIT = 20;
  const load = useCallback(async () => {
    const d = await api(`/api/users?limit=${LIMIT}&offset=${page * LIMIT}${q ? '&search=' + encodeURIComponent(q) : ''}`);
    setRows(d.rows); setTotal(d.total);
  }, [q, page]);
  useEffect(() => { load().catch(() => {}); }, [load]);
  return (
    <div>
      <h2>用户管理 <span className="muted">共 {total}</span></h2>
      <div className="toolbar">
        <input className="inp" placeholder="搜索 昵称/账号/uid" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        <button className="btn" onClick={load}>搜索</button>
      </div>
      <table className="tbl">
        <thead><tr><th>ID</th><th>账号</th><th>uid</th><th>昵称</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>
          {rows.map((u) => (
            <tr key={u.id}>
              <td>{u.id}</td><td>{u.account || '—'}</td><td>{u.uid || '—'}</td>
              <td>{u.nickname || '—'}</td>
              <td>{u.banned ? <span className="bad">封禁</span> : <span className="ok">正常</span>}</td>
              <td><button className="btn sm" onClick={() => onOpen(u.id)}>详情</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pager">
        <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
        <span className="muted">第 {page + 1} 页</span>
        <button className="btn" disabled={(page + 1) * LIMIT >= total} onClick={() => setPage(page + 1)}>下一页</button>
      </div>
    </div>
  );
}

// ===== 用户详情 (战绩/段位/好友/改密/封禁/删除) =====
function UserDetail({ id, onBack }) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  const [newPw, setNewPw] = useState('');
  useEffect(() => { api(`/api/users/${id}`).then(setD).catch((e) => setErr(e.message)); }, [id]);
  if (err) return <div className="err">{err}</div>;
  if (!d) return <div className="muted">加载中…</div>;
  const { user, summary, history, achievements, rating, tier, friends } = d;
  const setBanned = async (b) => { await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ banned: b }) }); setD({ ...d, user: { ...user, banned: b ? 1 : 0 } }); };
  const del = async () => { if (!confirm('确认删除该用户？')) return; await api(`/api/users/${id}`, { method: 'DELETE' }); onBack(); };
  const resetPw = async () => { if (!newPw) return; await api(`/api/users/${id}/password`, { method: 'POST', body: JSON.stringify({ password: newPw }) }); setNewPw(''); alert('密码已重置'); };
  return (
    <div>
      <button className="btn" onClick={onBack}>← 返回</button>
      <h2>用户 #{id} {user.nickname || ''}</h2>
      <div className="kv-grid">
        <div><b>账号</b> {user.account || '—'}</div><div><b>uid</b> {user.uid || '—'}</div>
        <div><b>状态</b> {user.banned ? '封禁' : '正常'}</div><div><b>创建</b> {new Date(user.createdAt).toLocaleString()}</div>
      </div>
      <h3>天梯</h3>
      <div className="kv-grid"><div><b>评分</b> {rating}</div><div><b>段位</b> {tier.elite || tier.tier}{tier.stars ? ` · ${tier.stars}星` : ''}</div></div>
      <h3>战绩</h3>
      <div className="kv-grid">
        <div><b>场次</b> {summary.matches}</div><div><b>胜场</b> {summary.wins}</div>
        <div><b>击杀</b> {summary.kills}</div><div><b>死亡</b> {summary.deaths}</div>
        <div><b>K·D</b> {summary.kd?.toFixed(2)}</div><div><b>胜率</b> {(summary.winRate * 100).toFixed(0)}%</div>
      </div>
      <h3>好友 ({friends.length})</h3>
      {friends.length ? <ul>{friends.map((f) => <li key={f.userId}>{f.nickname} ({f.uid || '—'})</li>)}</ul> : <div className="muted">无好友</div>}
      <h3>成就 ({achievements.length})</h3>
      {achievements.length ? <ul>{achievements.map((a) => <li key={a.id}>{a.icon} {a.title}</li>)}</ul> : <div className="muted">无成就</div>}
      <h3>操作</h3>
      <div className="row">
        <button className="btn" onClick={() => setBanned(!user.banned)}>{user.banned ? '解封' : '封禁'}</button>
        <input className="inp" placeholder="新密码(≥6位)" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
        <button className="btn" onClick={resetPw}>重置密码</button>
        <button className="btn danger" onClick={del}>删除用户</button>
      </div>
    </div>
  );
}

// ===== 登录日志 =====
function Logs() {
  const [rows, setRows] = useState([]);
  useEffect(() => { api('/api/logs').then((d) => setRows(d.rows)).catch(() => {}); }, []);
  return (
    <div>
      <h2>登录日志</h2>
      <table className="tbl"><thead><tr><th>时间</th><th>用户ID</th><th>账号</th><th>uid</th><th>昵称</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}><td>{new Date(r.created_at).toLocaleString()}</td><td>{r.user_id}</td><td>{r.account || '—'}</td><td>{r.uid || '—'}</td><td>{r.nickname || '—'}</td></tr>)}</tbody></table>
    </div>
  );
}

// ===== 操作审计 =====
function Audit() {
  const [rows, setRows] = useState([]);
  useEffect(() => { api('/api/audit').then((d) => setRows(d.rows)).catch(() => {}); }, []);
  return (
    <div>
      <h2>操作审计</h2>
      <table className="tbl"><thead><tr><th>时间</th><th>操作</th><th>详情</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}><td>{new Date(r.at).toLocaleString()}</td><td>{r.op}</td><td><code>{JSON.stringify(r.detail)}</code></td></tr>)}</tbody></table>
    </div>
  );
}

// ===== 主界面 =====
export default function App() {
  const [authed, setAuthed] = useState(!!getToken());
  const [view, setView] = useState('overview');
  const [openId, setOpenId] = useState(null);
  useEffect(() => {
    const onUnauth = () => setAuthed(false);
    window.addEventListener('admin-unauth', onUnauth);
    return () => window.removeEventListener('admin-unauth', onUnauth);
  }, []);
  if (!authed) return <Login onOk={() => setAuthed(true)} />;
  const nav = [
    ['overview', '总览'], ['users', '用户管理'], ['logs', '登录日志'], ['audit', '操作审计'],
  ];
  const logout = () => { api('/api/logout', { method: 'POST' }).catch(() => {}); clearToken(); setAuthed(false); };
  let body;
  if (view === 'overview') body = <Overview />;
  else if (view === 'users') body = openId ? <UserDetail id={openId} onBack={() => setOpenId(null)} /> : <Users onOpen={setOpenId} />;
  else if (view === 'logs') body = <Logs />;
  else if (view === 'audit') body = <Audit />;
  return (
    <div className="app">
      <header className="topbar"><div className="tb-brand">掠锋 <b>管理后台</b></div>
        <nav className="tabs">{nav.map(([k, l]) => <button key={k} className={view === k ? 'tab on' : 'tab'} onClick={() => { setView(k); setOpenId(null); }}>{l}</button>)}</nav>
        <button className="btn ghost" onClick={logout}>退出</button>
      </header>
      <main className="main">{body}</main>
    </div>
  );
}
