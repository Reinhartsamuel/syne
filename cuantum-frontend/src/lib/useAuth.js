'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '../../app/lib/api'; // your api helper

export function useAuth() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const me = await apiGet('/api/auth/me'); // backend should return { id, email, role }
        if (!alive) return;
        setUser(me);
      } catch {
        setUser(null);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  return { user, loading };
}
