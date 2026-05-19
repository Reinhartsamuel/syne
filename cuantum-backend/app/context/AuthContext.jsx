'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiGet } from '../lib/api'; // Adjust path if necessary, checked imports in other files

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
    localStorage.removeItem('token');
    localStorage.removeItem('userEmail');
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
