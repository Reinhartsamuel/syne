'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiGet } from '../lib/api';
import { clearSession, SESSION_EXPIRED_EVENT } from '../lib/session';

const AuthContext = createContext({
  user: null,
  token: null,
  loading: true,
  login: (token) => {},
  logout: () => {},
});

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  // Initialize auth state from localStorage
  useEffect(() => {
    const initAuth = () => {
        const storedToken = localStorage.getItem('token');
        const storedEmail = localStorage.getItem('userEmail');
        
        if (storedToken) {
          setToken(storedToken);
          if (storedEmail) {
            setUser((prev) => ({ ...prev, email: storedEmail }));
          }
        } else {
          setToken(null);
          setUser(null);
        }
        setLoading(false);
    };

    initAuth();

    // Listen for storage events (multi-tab sync)
    const handleStorageChange = (e) => {
      if (e.key === 'token') {
        initAuth();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Any authenticated request that comes back 401 means the session is no
  // longer valid: wipe stored session state and send the user to /login.
  useEffect(() => {
    const handleSessionExpired = () => {
      if (!localStorage.getItem('token')) return; // already signed out
      clearSession();
      setToken(null);
      setUser(null);
      router.replace('/login');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, [router]);

  const login = (newToken, email) => {
    localStorage.setItem('token', newToken);
    if (email) {
      localStorage.setItem('userEmail', email);
      setUser((prev) => ({ ...prev, email }));
    }
    setToken(newToken);
    // Fetch user details if needed
    // fetchUser(newToken);
  };

  const logout = () => {
    clearSession();
    setToken(null);
    setUser(null);
    router.push('/login');
  };

  return (
    <AuthContext.Provider value={{ user, token, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
