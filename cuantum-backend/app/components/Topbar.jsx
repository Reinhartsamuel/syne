'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api';
import { useAuth } from '../context/AuthContext';

export default function Topbar() {
  const { token, loading: authLoading, logout, user } = useAuth();
  const email = user?.email || '';
  
  const [credits, setCredits] = useState(null); // null => loading; number => loaded
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!token) {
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
  }, [token]);

  const handleLogout = () => {
    logout();
  };

  // Prevent hydration mismatch by rendering nothing or a skeleton until auth is checked
  // However, for SEO/SSR, we might want to render the public view by default.
  // The flicker happens because we render "Login" (public) then switch to "Dashboard" (private).
  // We can render a placeholder for the right-side menu until auth is checked.

  return (
    <nav className="nav-customs fixed top-0 left-0 w-full z-50 bg-[#0b0b0b]/95 backdrop-blur-md text-gray-200 border-b border-gray-800">
      <div className="flex justify-between items-center px-4 py-3 mx-auto w-full">
        {/* Logo */}
        <a href="/" className="flex gap-2 items-center">
          <img src="/images/logo.png" alt="Logo" className="w-auto h-9" />
        </a>

        {/* Desktop Menu */}
        <div className="hidden gap-6 items-center text-sm md:flex">
          <a href="/" className="transition hover:text-green-400">Home</a>
          
          {authLoading ? (
            // Loading skeleton for menu items
            <div className="animate-pulse flex gap-6">
                <div className="h-4 w-16 bg-gray-800 rounded"></div>
                <div className="h-4 w-16 bg-gray-800 rounded"></div>
                <div className="h-4 w-16 bg-gray-800 rounded"></div>
            </div>
          ) : !token ? (
            <>
              <a href="/dashboard/pricing" className="transition hover:text-green-400">Pricing</a>
              <a href="/how-to-use" className="transition hover:text-green-400">How to Use</a>
              <a href="/docs" className="transition hover:text-green-400">Docs</a>
            </>
          ) : (
            <>
              <a href="/dashboard/profile" className="transition hover:text-green-400">Dashboard</a>
              <a href="/dashboard/referrals" className="transition hover:text-green-400">Referrals</a>
              <a href="/dashboard/pricing" className="transition hover:text-green-400">Pricing</a>
              <a href="/how-to-use" className="transition hover:text-green-400">How to Use</a>
              <a href="/docs" className="transition hover:text-green-400">Docs</a>
              <a href="/exchanges" className="transition hover:text-green-400">Exchange</a>
              <a href="/strategies" className="transition hover:text-green-400">Strategies</a>
              <a href="/bots" className="transition hover:text-green-400">My Bots</a>
              <a href="/orders" className="transition hover:text-green-400">Transactions</a>
              <a href="/wallet" className="transition hover:text-green-400">Balances</a>
            </>
          )}
        </div>

        {/* Right Section (Desktop) */}
        <div className="hidden gap-3 items-center md:flex">
          {authLoading ? (
             <div className="h-8 w-20 bg-gray-800 rounded animate-pulse"></div>
          ) : !token ? (
            <a href="/login" className="btn-primary small">Login</a>
          ) : (
            <>
              {/* <div className="text-sm text-gray-300">{email || 'Logged in'}</div> */}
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
          className="flex items-center md:hidden focus:outline-none me-6"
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
        className={`md:hidden bg-[#0f0f0f] border-t border-gray-800 transition-all duration-300 overflow-hidden w-full ${
          menuOpen ? 'max-h-[500px] opacity-100' : 'max-h-0 opacity-0'
        }`}
      >
        <div className="flex flex-col px-6 py-4 space-y-3 text-sm">
          <a href="/" onClick={() => setMenuOpen(false)}>Home</a>
          
          {!token ? (
            <>
              <a href="/dashboard/pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
              <a href="/how-to-use" onClick={() => setMenuOpen(false)}>How to Use</a>
              <a href="/docs" onClick={() => setMenuOpen(false)}>Docs</a>
            </>
          ) : (
            <>
              <a href="/dashboard/profile" onClick={() => setMenuOpen(false)}>Dashboard</a>
              <a href="/dashboard/referrals" onClick={() => setMenuOpen(false)}>Referrals</a>
              <a href="/dashboard/pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
              <a href="/how-to-use" onClick={() => setMenuOpen(false)}>How to Use</a>
              <a href="/docs" onClick={() => setMenuOpen(false)}>Docs</a>
              <a href="/exchanges" onClick={() => setMenuOpen(false)}>Exchange</a>
              <a href="/strategies" onClick={() => setMenuOpen(false)}>Strategies</a>
              <a href="/bots" onClick={() => setMenuOpen(false)}>My Bots</a>
              <a href="/orders" onClick={() => setMenuOpen(false)}>Transactions</a>
              <a href="/wallet" onClick={() => setMenuOpen(false)}>Balances</a>
            </>
          )}

          <div className="my-2 border-t border-gray-700"></div>

          {!token ? (
            <a
              href="/login"
              className="text-center btn-primary small"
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
                className="mt-2 btn-primary small w-fit"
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
