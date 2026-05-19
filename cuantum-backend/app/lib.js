// app/lib.js
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'https://api.cuantum.io';

export async function api(path, opts = {}) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers, cache: 'no-store' });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
