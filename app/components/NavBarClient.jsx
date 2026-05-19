'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || '';

export default function NavBarClient() {
  const router = useRouter();
  const pathname = usePathname();

  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState(null);        // { id, email, role, credits, currency }
  const [error, setError] = useState('');

  // read token from localStorage and fetch /api/auth/me
  async function fetchMe() {
    try {
      setError('');
      const token = localStorage.getItem('token');
      if (!token) { setMe(null); setLoading(false); return; }

      const res = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setMe(json);
    } catch (e) {
      // invalid/expired token → log out client-side
      localStorage.removeItem('token');
      setMe(null);
      setError('Session expired, please log in again.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchMe();
    // keep multiple tabs in sync
    const onStorage = (e) => {
      if (e.key === 'token') fetchMe();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const loggedIn = useMemo(() => !!me?.id, [me]);

  const onLogout = () => {
    localStorage.removeItem('token');
    setMe(null);
    // optional: send user to login page
    router.push('/login');
  };

  // small pill that shows email and credits
  const UserPill = () => (
    <div className="flex items-center gap-3">
      <div className="hidden sm:flex flex-col items-end leading-tight">
        <span className="text-sm font-medium">{me?.email}</span>
        <span className="text-xs text-gray-400">
          {Number(me?.credits ?? 0).toFixed(2)} {me?.currency || 'USD'}
        </span>
      </div>
      <button
        onClick={onLogout}
        className="btn-primary small !bg-[#2b3430] hover:!bg-[#22302a] border border-[#2f3c36]"
        title="Logout"
      >
        Logout
      </button>
    </div>
  );

  if (loading) {
    return (
      <div className="btn-primary small pointer-events-none opacity-70">
        Loading…
      </div>
    );
  }

  if (!loggedIn) {
    return (
      <a href="/login" className="btn-primary small">
        Login
      </a>
    );
  }

  return <UserPill />;
}
