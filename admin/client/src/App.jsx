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

// ===== 数据看板 (总览强化) =====
function Overview() {
  const [s, setS] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { api('/api/stats').then(setS).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="err">{err}</div>;
  if (!s) return <div className="muted">加载中…</div>;
  const cards = [
    ['总用户', s.totalUsers], ['已注册', s.registered], ['访客', s.guest],
    ['今日新增', s.todayNew], ['对局总数', s.matchCount], ['今日对局', s.todayMatch],
    ['在线会话', s.liveSessions], ['24h活跃', s.active24h],
  ];
  const tierKeys = ['D', 'D+', 'C', 'C+', 'B', 'B+', 'A', 'A+', 'S'];
  const maxTier = Math.max(1, ...tierKeys.map((k) => s.tierDist[k] || 0));
  return (
    <div>
      <h2>数据看板</h2>
      <div className="stat-grid">{cards.map(([k, v]) => <div key={k} className="stat-card"><div className="sv">{v}</div><div className="sk">{k}</div></div>)}</div>
      <div className="two-col">
        <div className="panel">
          <h3>段位分布</h3>
          <div className="bars">{tierKeys.map((k) => {
            const v = s.tierDist[k] || 0;
            return <div key={k} className="bar-row"><span className="bar-label">{k}</span><div className="bar-track"><div className="bar-fill" style={{ width: `${(v / maxTier) * 100}%` }} /></div><span className="bar-val">{v}</span></div>;
          })}</div>
        </div>
        <div className="panel">
          <h3>天梯 Top 10</h3>
          {s.top10.length ? <table className="tbl"><thead><tr><th>#</th><th>昵称</th><th>评分</th><th>段位</th></tr></thead><tbody>{s.top10.map((r) => <tr key={r.rank}><td>{r.rank}</td><td>{r.nickname}</td><td>{r.rating}</td><td>{r.tier}</td></tr>)}</tbody></table> : <div className="muted">暂无天梯数据</div>}
        </div>
      </div>
    </div>
  );
}

// ===== 天梯榜 =====
function Leaderboard() {
  const [list, setList] = useState([]); const [err, setErr] = useState('');
  useEffect(() => { api('/api/leaderboard').then((d) => setList(d.list)).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="err">{err}</div>;
  return (
    <div>
      <h2>天梯榜 <span className="muted">共 {list.length} 人</span></h2>
      <table className="tbl"><thead><tr><th>#</th><th>昵称</th><th>uid</th><th>评分</th><th>段位</th><th>星</th></tr></thead><tbody>
        {list.map((r) => <tr key={r.rank}><td>{r.rank}</td><td>{r.nickname}</td><td>{r.uid || '—'}</td><td>{r.rating}</td><td>{r.elite || r.tier}</td><td>{r.stars || 0}</td></tr>)}
      </tbody></table>
    </div>
  );
}

// ===== 用户列表 =====
function Users({ onOpen, onNew }) {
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
        <button className="btn primary" onClick={onNew}>＋ 创建用户</button>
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

// ===== 创建用户 (后端注册账户) =====
function CreateUser({ onBack }) {
  const [account, setAccount] = useState(''); const [password, setPassword] = useState(''); const [nickname, setNickname] = useState('');
  const [err, setErr] = useState(''); const [ok, setOk] = useState('');
  const submit = async () => {
    setErr(''); setOk('');
    try {
      const d = await api('/api/users', { method: 'POST', body: JSON.stringify({ account, password, nickname }) });
      setOk(`创建成功！账号 ${d.account} / uid ${d.uid}`);
      setAccount(''); setPassword(''); setNickname('');
    } catch (e) { setErr(e.message); }
  };
  return (
    <div>
      <button className="btn" onClick={onBack}>← 返回</button>
      <h2>创建用户</h2>
      <div className="form">
        <label>账号（登录 ID = uid）<input className="inp" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="如 917813" /></label>
        <label>密码（≥6 位）<input className="inp" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 6 位" /></label>
        <label>昵称（可选）<input className="inp" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="玩家昵称" /></label>
        <div className="row"><button className="btn primary" onClick={submit}>创建</button></div>
        {ok && <div className="ok m">{ok}</div>}
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  );
}

// ===== 用户详情 (分区化: 档案/战绩/天梯/好友/成就/对局) =====
function UserDetail({ id, onBack }) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  const [newPw, setNewPw] = useState('');
  // v1.2.20 管理员改天梯分 / 加成就
  const [ratingIn, setRatingIn] = useState('');
  const [achId, setAchId] = useState('first_match');
  const [achTitle, setAchTitle] = useState('');
  const [achIcon, setAchIcon] = useState('🎖️');
  const [achDesc, setAchDesc] = useState('管理员授予');
  const [achCustom, setAchCustom] = useState(false);
  const [achMsg, setAchMsg] = useState('');
  // v1.3.3 发放道具/货币 (v1.3.4 道具下拉选择)
  const [grantGold, setGrantGold] = useState('');
  const [grantDiamond, setGrantDiamond] = useState('');
  const [grantItems, setGrantItems] = useState([]);
  const [grantItemId, setGrantItemId] = useState('');
  const [grantMsg, setGrantMsg] = useState('');
  const reload = useCallback(() => { api(`/api/users/${id}`).then(setD).catch((e) => setErr(e.message)); }, [id]);
  useEffect(() => { api('/api/items').then((d) => setGrantItems(d.items || [])).catch(() => {}); }, []);
  useEffect(() => { reload(); }, [reload]);
  if (err) return <div className="err">{err}</div>;
  if (!d) return <div className="muted">加载中…</div>;
  const { user, summary, history, achievements, rating, tier, friends } = d;
  const PREDEF = [
    ['first_match', '初上战场'], ['first_win', '首胜'], ['wins_10', '十胜'],
    ['wins_50', '五十胜'], ['matches_100', '百战老兵'], ['streak_5', '五连胜'],
  ];
  const setRatingNow = async () => {
    const v = Number(ratingIn);
    if (!Number.isInteger(v)) { alert('请输入整数分'); return; }
    await api(`/api/users/${id}/rating`, { method: 'PATCH', body: JSON.stringify({ rating: v }) });
    setRatingIn(''); reload(); alert(`已设为 ${v}`);
  };
  const grantAch = async () => {
    const body = achCustom ? { achId, title: achTitle, icon: achIcon, desc: achDesc } : { achId };
    try {
      await api(`/api/users/${id}/achievement`, { method: 'POST', body: JSON.stringify(body) });
      setAchMsg('已授予'); setTimeout(() => setAchMsg(''), 1500); reload();
    } catch (e) { setAchMsg(e.message); }
  };
  const grantAsset = async () => {
    const gold = Math.max(0, Math.floor(Number(grantGold) || 0));
    const diamond = Math.max(0, Math.floor(Number(grantDiamond) || 0));
    const body = { gold, diamond };
    if (grantItemId) { body.itemType = 'hero'; body.itemId = grantItemId; }
    if (!gold && !diamond && !grantItemId) { setGrantMsg('请填金币/钻石或选择道具'); return; }
    try {
      const r = await api(`/api/users/${id}/grant`, { method: 'POST', body: JSON.stringify(body) });
      setGrantMsg(`已发放：${r.assets.gold}金/${r.assets.diamond}钻${r.ownedAdded ? ' +道具' : ''}`);
      setTimeout(() => setGrantMsg(''), 2500); reload();
    } catch (e) { setGrantMsg(e.message); }
  };
  const setBanned = async (b) => { await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ banned: b }) }); setD({ ...d, user: { ...user, banned: b ? 1 : 0 } }); };
  const del = async () => { if (!confirm('确认删除该用户？')) return; await api(`/api/users/${id}`, { method: 'DELETE' }); onBack(); };
  const resetPw = async () => { if (!newPw) return; await api(`/api/users/${id}/password`, { method: 'POST', body: JSON.stringify({ password: newPw }) }); setNewPw(''); alert('密码已重置'); };
  const kd = (m) => (m.deaths > 0 ? (m.kills / m.deaths).toFixed(2) : String(m.kills));
  return (
    <div>
      <button className="btn" onClick={onBack}>← 返回</button>
      <h2>用户 #{id} {user.nickname || ''}</h2>
      <div className="sec">
        <h3>档案</h3>
        <div className="kv-grid">
          <div><b>账号</b> {user.account || '—'}</div><div><b>uid</b> {user.uid || '—'}</div>
          <div><b>状态</b> {user.banned ? '封禁' : '正常'}</div><div><b>创建</b> {new Date(user.createdAt).toLocaleString()}</div>
        </div>
      </div>
      <div className="sec">
        <h3>天梯</h3>
        <div className="kv-grid"><div><b>评分</b> {rating}</div><div><b>段位</b> {tier.elite || tier.tier}{tier.tier === 'S' ? ` · ${tier.stars}星` : ''}</div></div>
        <div className="row" style={{ marginTop: 8 }}>
          <input className="inp" style={{ width: 120 }} placeholder="设定天梯分" value={ratingIn} onChange={(e) => setRatingIn(e.target.value)} />
          <button className="btn" onClick={setRatingNow}>直接设定</button>
        </div>
      </div>
      <div className="sec">
        <h3>战绩汇总</h3>
        <div className="kv-grid">
          <div><b>场次</b> {summary.matches}</div><div><b>胜场</b> {summary.wins}</div>
          <div><b>击杀</b> {summary.kills}</div><div><b>死亡</b> {summary.deaths}</div>
          <div><b>K·D</b> {summary.kd?.toFixed(2)}</div><div><b>胜率</b> {(summary.winRate * 100).toFixed(0)}%</div>
        </div>
      </div>
      <div className="sec">
        <h3>对局记录 ({history.length})</h3>
        {history.length ? <table className="tbl"><thead><tr><th>时间</th><th>模式</th><th>结果</th><th>击杀</th><th>死亡</th><th>K·D</th></tr></thead><tbody>
          {history.map((m, i) => <tr key={i}><td>{new Date(m.createdAt).toLocaleString()}</td><td>{m.mode}</td><td className={m.result === 'win' ? 'ok' : m.result === 'lose' ? 'bad' : 'muted'}>{m.result === 'win' ? '胜' : m.result === 'lose' ? '负' : '平'}</td><td>{m.kills}</td><td>{m.deaths}</td><td>{kd(m)}</td></tr>)}
        </tbody></table> : <div className="muted">无对局记录</div>}
      </div>
      <div className="sec">
        <h3>好友 ({friends.length})</h3>
        {friends.length ? <ul>{friends.map((f) => <li key={f.userId}>{f.nickname} ({f.uid || '—'})</li>)}</ul> : <div className="muted">无好友</div>}
      </div>
      <div className="sec">
        <h3>成就 ({achievements.length})</h3>
        {achievements.length ? <ul>{achievements.map((a) => <li key={a.id}>{a.icon} {a.title}{a.custom ? '（自定义）' : ''}</li>)}</ul> : <div className="muted">无成就</div>}
        <div className="row" style={{ marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="muted"><input type="checkbox" checked={achCustom} onChange={(e) => setAchCustom(e.target.checked)} /> 自定义成就</label>
          {achCustom ? (
            <>
              <input className="inp" style={{ width: 110 }} placeholder="标题" value={achTitle} onChange={(e) => setAchTitle(e.target.value)} />
              <input className="inp" style={{ width: 70 }} placeholder="图标" value={achIcon} onChange={(e) => setAchIcon(e.target.value)} />
              <input className="inp" style={{ width: 150 }} placeholder="描述" value={achDesc} onChange={(e) => setAchDesc(e.target.value)} />
              <input className="inp" style={{ width: 90 }} placeholder="ID" value={achId} onChange={(e) => setAchId(e.target.value)} />
            </>
          ) : (
            <select className="inp" style={{ width: 150 }} value={achId} onChange={(e) => setAchId(e.target.value)}>
              {PREDEF.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          )}
          <button className="btn primary" onClick={grantAch}>授予成就</button>
          {achMsg && <span className="muted">{achMsg}</span>}
        </div>
      </div>
      <div className="sec">
        <h3>发放道具 / 货币</h3>
        <div className="row" style={{ marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input className="inp" style={{ width: 90 }} placeholder="金币" value={grantGold} onChange={(e) => setGrantGold(e.target.value)} />
          <input className="inp" style={{ width: 90 }} placeholder="钻石" value={grantDiamond} onChange={(e) => setGrantDiamond(e.target.value)} />
          <select className="inp" style={{ width: 170 }} value={grantItemId} onChange={(e) => setGrantItemId(e.target.value)}>
            <option value="">（不发放道具）</option>
            {grantItems.map((it) => (
              <option key={it.itemId} value={it.itemId}>{it.name}{it.free ? '（免费）' : `（${it.cost}金）`}</option>
            ))}
          </select>
          <button className="btn primary" onClick={grantAsset}>发放</button>
          {grantMsg && <span className="muted">{grantMsg}</span>}
        </div>
      </div>
      <div className="sec">
        <h3>操作</h3>
        <div className="row">
          <button className="btn" onClick={() => setBanned(!user.banned)}>{user.banned ? '解封' : '封禁'}</button>
          <input className="inp" placeholder="新密码(≥6位)" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
          <button className="btn" onClick={resetPw}>重置密码</button>
          <button className="btn danger" onClick={del}>删除用户</button>
        </div>
      </div>
    </div>
  );
}

// ===== 特权 uid 管理 =====
function Priv() {
  const [rows, setRows] = useState([]); const [uid, setUid] = useState(''); const [note, setNote] = useState('');
  const load = useCallback(() => { api('/api/privileged').then((d) => setRows(d)).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const add = async () => { if (!uid) return; await api('/api/privileged', { method: 'POST', body: JSON.stringify({ uid, note }) }); setUid(''); setNote(''); load(); };
  const del = async (u) => { await api(`/api/privileged/${encodeURIComponent(u)}`, { method: 'DELETE' }); load(); };
  return (
    <div>
      <h2>特权 uid 管理</h2>
      <div className="toolbar">
        <input className="inp" placeholder="uid" value={uid} onChange={(e) => setUid(e.target.value)} />
        <input className="inp" placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn primary" onClick={add}>添加</button>
      </div>
      <table className="tbl"><thead><tr><th>uid</th><th>备注</th><th>已使用</th><th>操作</th></tr></thead><tbody>
        {rows.map((p) => <tr key={p.uid}><td>{p.uid}</td><td>{p.note || '—'}</td><td>{p.used ? <span className="ok">是</span> : <span className="muted">否</span>}</td><td><button className="btn sm danger" onClick={() => del(p.uid)}>删除</button></td></tr>)}
      </tbody></table>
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
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const onUnauth = () => setAuthed(false);
    window.addEventListener('admin-unauth', onUnauth);
    return () => window.removeEventListener('admin-unauth', onUnauth);
  }, []);
  if (!authed) return <Login onOk={() => setAuthed(true)} />;
  const nav = [
    ['overview', '数据看板'], ['users', '用户管理'], ['leaderboard', '天梯榜'],
    ['priv', '特权uid'], ['logs', '登录日志'], ['audit', '操作审计'],
  ];
  const logout = () => { api('/api/logout', { method: 'POST' }).catch(() => {}); clearToken(); setAuthed(false); };
  let body;
  if (creating) body = <CreateUser onBack={() => setCreating(false)} />;
  else if (view === 'overview') body = <Overview />;
  else if (view === 'users') body = openId ? <UserDetail id={openId} onBack={() => setOpenId(null)} /> : <Users onOpen={setOpenId} onNew={() => { setCreating(true); }} />;
  else if (view === 'leaderboard') body = <Leaderboard />;
  else if (view === 'priv') body = <Priv />;
  else if (view === 'logs') body = <Logs />;
  else if (view === 'audit') body = <Audit />;
  return (
    <div className="app">
      <header className="topbar"><div className="tb-brand">掠锋 <b>管理后台</b></div>
        <nav className="tabs">{nav.map(([k, l]) => <button key={k} className={view === k ? 'tab on' : 'tab'} onClick={() => { setView(k); setOpenId(null); setCreating(false); }}>{l}</button>)}</nav>
        <button className="btn ghost" onClick={logout}>退出</button>
      </header>
      <main className="main">{body}</main>
    </div>
  );
}
