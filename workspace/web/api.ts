export type User = { id: number; username: string; display_name: string; role: string };
const TOKEN_KEY = 'qinglan-session';
export function getToken(): string { return localStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(token: string) { localStorage.setItem(TOKEN_KEY, token); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }
export function newRequestId(): string {
  try { return crypto.randomUUID(); } catch (e) { return 'req-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 100000); }
}
export async function api(path: string, options: any = {}): Promise<any> {
  const headers: Record<string, string> = { 'X-Request-Id': newRequestId() };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers['X-Qinglan-Session'] = token;
  const res = await fetch('/api' + path, {
    method: options.method || 'GET', headers, body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data: any = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    const detail = data && data.detail ? data.detail : {};
    const err: any = new Error(detail.message || ('请求失败 ' + res.status));
    err.status = res.status; err.detail = detail;
    throw err;
  }
  return data;
}
export function errText(e: any): string {
  if (e && e.detail && e.detail.shortages) {
    return e.message + '：' + e.detail.shortages.map((s: any) => s.name + ' 需要 ' + s.required + '，可用 ' + s.available).join('；');
  }
  return (e && e.message) || String(e);
}
