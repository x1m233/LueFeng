// 管理后台 API 封装: 统一鉴权 (Bearer token) + 错误处理
let token = localStorage.getItem('admin_token') || '';

export function setToken(t) { token = t; localStorage.setItem('admin_token', t); }
export function getToken() { return token; }
export function clearToken() { token = ''; localStorage.removeItem('admin_token'); }

export async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) { clearToken(); window.dispatchEvent(new Event('admin-unauth')); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}
