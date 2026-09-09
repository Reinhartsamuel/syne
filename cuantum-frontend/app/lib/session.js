// app/lib/session.js
// Helpers for detecting & clearing an expired client-side session.

export const SESSION_EXPIRED_EVENT = 'auth:session-expired';

const LOCAL_AUTH_KEYS = ['token', 'userEmail'];
const EXPIRY_THROTTLE_MS = 3000;

export function hasSessionToken() {
  if (typeof window === 'undefined') return false;
  try {
    return !!localStorage.getItem('token');
  } catch {
    return false;
  }
}

// Best-effort wipe of anything that looks like auth state
// (localStorage, sessionStorage and cookies).
export function clearSession() {
  if (typeof window === 'undefined') return;
  try {
    LOCAL_AUTH_KEYS.forEach((key) => localStorage.removeItem(key));
  } catch {
    // ignore — storage may be unavailable
  }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && /token|user|auth|session/i.test(key)) sessionStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
  try {
    document.cookie.split(';').forEach((c) => {
      const name = c.split('=')[0]?.trim();
      if (name && /token|user|auth|session/i.test(name)) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
      }
    });
  } catch {
    // ignore
  }
}

let lastNotifiedAt = 0;

// Fired from the API layer whenever an authenticated request comes back 401.
// Throttled so a burst of parallel 401s only triggers one logout/toast.
export function notifySessionExpired() {
  if (typeof window === 'undefined') return;
  if (!hasSessionToken()) return; // nothing logged in -> nothing to expire
  const now = Date.now();
  if (now - lastNotifiedAt < EXPIRY_THROTTLE_MS) return;
  lastNotifiedAt = now;
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}
