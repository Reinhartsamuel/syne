'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '@/app/lib/api';

export default function Topbar() {
  const [token, setToken] = useState(null);
  const [email, setEmail] = useState('');
  const [credits, setCredits] = useState(null); // null => loading; number => loaded
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const t = localStorage.getItem('token') || '';
    setToken(t || null);

    const storedEmail = localStorage.getItem('userEmail') || '';
    if (storedEmail) setEmail(storedEmail);

    let alive = true;
    (async () => {
      if (!t) {
        setCredits(null);
        return;
      }
      try {
        const w = await apiGet('/api/wallet/me');
        if (!alive) return;
        setCredits(typeof w?.credits === 'number' ? w.credits : 0);
      } catch {
        if (!alive) return;
        setCredits(0);
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('userEmail');
    window.location.href = '/login';
  };

  return (
    <nav className="nav-customs fixed top-0 left-0 w-full z-50 bg-[#0b0b0b]/95 backdrop-blur-md text-gray-200 border-b border-gray-800">
      <div className="max-w-7xl mx-auto flex items-center justify-between px-4 py-3">
        {/* Logo */}
        <a href="/" className="flex items-center gap-2">
          <img src="/images/logo.png" alt="Logo" className="h-9 w-auto" />
          <span className="font-semibold text-xl">Cuantum</span>
        </a>

        {/* Desktop Menu */}
        <div className="hidden md:flex gap-6 items-center text-sm">
          <a href="/" className="hover:text-green-400 transition">Dashboard</a>
          <a href="/exchanges" className="hover:text-green-400 transition">Exchange</a>
          <a href="/strategies" className="hover:text-green-400 transition">Strategies</a>
          <a href="/bots" className="hover:text-green-400 transition">My Bots</a>
          <a href="/orders" className="hover:text-green-400 transition">Transactions</a>
          <a href="/wallet" className="hover:text-green-400 transition">Balances</a>
        </div>

        {/* Right Section (Desktop) */}
        <div className="hidden md:flex items-center gap-3">
          {!token ? (
            <a href="/login" className="btn-primary small">Login</a>
          ) : (
            <>
              <div className="text-sm text-gray-300">{email || 'Logged in'}</div>
              <div className="text-sm px-2 py-1 rounded-md border border-[#2b3a33] bg-[#0f1f1a]">
                {credits === null ? '…' : `${credits.toFixed(2)} cr`}
              </div>
              <button className="btn-primary small" onClick={handleLogout}>
                Logout
              </button>
            </>
          )}
        </div>

        {/* Hamburger Icon (Mobile) */}
        <button
          className="md:hidden flex items-center focus:outline-none"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <div className="space-y-1.5">
            <span
              className={`block h-0.5 w-6 bg-gray-200 transition-transform duration-300 ${
                menuOpen ? 'rotate-45 translate-y-1.5' : ''
              }`}
            ></span>
            <span
              className={`block h-0.5 w-6 bg-gray-200 transition-opacity duration-300 ${
                menuOpen ? 'opacity-0' : ''
              }`}
            ></span>
            <span
              className={`block h-0.5 w-6 bg-gray-200 transition-transform duration-300 ${
                menuOpen ? '-rotate-45 -translate-y-1.5' : ''
              }`}
            ></span>
          </div>
        </button>
      </div>

      {/* Mobile Dropdown Menu */}
      <div
        className={`md:hidden bg-[#0f0f0f] border-t border-gray-800 transition-all duration-300 overflow-hidden ${
          menuOpen ? 'max-h-[500px] opacity-100' : 'max-h-0 opacity-0'
        }`}
      >
        <div className="flex flex-col px-6 py-4 space-y-3 text-sm">
          <a href="/" onClick={() => setMenuOpen(false)}>Dashboard</a>
          <a href="/exchanges" onClick={() => setMenuOpen(false)}>Exchange</a>
          <a href="/strategies" onClick={() => setMenuOpen(false)}>Strategies</a>
          <a href="/bots" onClick={() => setMenuOpen(false)}>My Bots</a>
          <a href="/orders" onClick={() => setMenuOpen(false)}>Transactions</a>
          <a href="/wallet" onClick={() => setMenuOpen(false)}>Balances</a>

          <div className="border-t border-gray-700 my-2"></div>

          {!token ? (
            <a
              href="/login"
              className="btn-primary small text-center"
              onClick={() => setMenuOpen(false)}
            >
              Login
            </a>
          ) : (
            <>
              <div className="text-sm text-gray-300">{email || 'Logged in'}</div>
              <div className="text-sm px-2 py-1 rounded-md border border-[#2b3a33] bg-[#0f1f1a] w-fit">
                {credits === null ? '…' : `${credits.toFixed(2)} cr`}
              </div>
              <button
                className="btn-primary small mt-2 w-fit"
                onClick={handleLogout}
              >
                Logout
              </button>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}
