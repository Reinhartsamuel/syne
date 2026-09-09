// app/lib/api.js
import { notifySessionExpired } from './session';

export const API_BASE =
  (typeof window === 'undefined'
    ? process.env.NEXT_PUBLIC_API_BASE || ''
    : window.__API_BASE__ || process.env.NEXT_PUBLIC_API_BASE || '');

const DEFAULT_TIMEOUT_MS = 600000;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

// Endpoints that may legitimately return 401 for reasons other than an
// expired/invalid session (e.g. wrong credentials at login).
const AUTH_CREDENTIALS_PATH_RE = /\/api\/auth\/(login|register)/;

function isAuthCredentialsPath(path) {
  return AUTH_CREDENTIALS_PATH_RE.test(path);
}

async function extractErrorMessage(res) {
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json().catch(() => null);
    if (data?.error) return data.error;
    if (data?.message) return data.message;
  }
  const text = await res.text().catch(() => '');
  return text || `HTTP ${res.status}`;
}

async function requestJson(path, opts = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, retry = 0 } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...opts,
      signal: controller.signal,
    });
    if (res.status === 401 && !isAuthCredentialsPath(path)) {
      notifySessionExpired();
    }
    if (!res.ok) {
      const message = await extractErrorMessage(res);
      throw new ApiError(message, res.status);
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return res.json();
    }
    return res.text();
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    if (retry > 0 && !isTimeout) {
      if (err instanceof ApiError && err.status && err.status < 500 && err.status !== 429) {
        throw err;
      }
      return requestJson(path, opts, { timeoutMs, retry: retry - 1 });
    }
    if (isTimeout) {
      throw new Error('Request timed out. Please try again.');
    }
    if (err instanceof ApiError) throw err;
    throw new Error('Network error. Please check your connection and try again.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export function authHeaders() {
  // Adjust this if you store the token differently
  const token = (typeof window !== 'undefined') ? localStorage.getItem('token') : null;
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export async function apiGet(path, opts = {}) {
  return requestJson(
    path,
    {
      ...opts,
      headers: { ...(opts.headers || {}), ...authHeaders() },
      cache: opts.cache || 'no-store',
    },
    { timeoutMs: opts.timeoutMs, retry: opts.retry ?? 1 }
  );
}

export async function apiPost(path, body, opts = {}) {
  return requestJson(
    path,
    {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { ...(opts.headers || {}), ...authHeaders(), 'Content-Type': 'application/json' },
    },
    { timeoutMs: opts.timeoutMs, retry: opts.retry ?? 0 }
  );
}

export async function apiPut(path, body, opts = {}) {
  return requestJson(
    path,
    {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { ...(opts.headers || {}), ...authHeaders(), 'Content-Type': 'application/json' },
    },
    { timeoutMs: opts.timeoutMs, retry: opts.retry ?? 0 }
  );
}

export async function apiPatch(path, body, opts = {}) {
  return requestJson(
    path,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: { ...(opts.headers || {}), ...authHeaders(), 'Content-Type': 'application/json' },
    },
    { timeoutMs: opts.timeoutMs, retry: opts.retry ?? 0 }
  );
}

export async function apiDelete(path, opts = {}) {
  return requestJson(
    path,
    {
      method: 'DELETE',
      headers: { ...(opts.headers || {}), ...authHeaders() },
    },
    { timeoutMs: opts.timeoutMs, retry: opts.retry ?? 0 }
  );
}
