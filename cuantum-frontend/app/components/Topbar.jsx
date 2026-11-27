'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api';
import { useAuth } from '../context/AuthContext';

// The signed-in menu has 11 links; on one line the whole nav row (logo + links
// + credits/logout) needs ~1381px. Below that we fall back to the hamburger
// menu, otherwise the row overflows the full-width nav and drags the whole page
// sideways. Keep the `min-[1440px]:` prefix on the menu / right section /
// hamburger / dropdown in sync with the `.nav-customs` padding media query in
// global.css.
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
    <nav className="nav-customs sticky top-0 z-50 w-full bg-[#0b0b0b]/95 backdrop-blur-md text-gray-200 border-b border-gray-800">
      <div className="mx-auto flex w-full min-w-0 items-center justify-between gap-4 px-4 py-3">
        {/* Logo */}
        <a href="/" className="flex shrink-0 items-center gap-2">
          <img src="/images/logo.png" alt="Logo" className="h-9 w-auto shrink-0" />
        </a>

        {/* Desktop Menu */}
        <div className="hidden items-center gap-5 whitespace-nowrap text-sm min-[1440px]:flex">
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
        <div className="hidden shrink-0 items-center gap-3 whitespace-nowrap min-[1440px]:flex">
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
          className="flex shrink-0 items-center focus:outline-none me-6 min-[1440px]:hidden"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-expanded={menuOpen}
          aria-label="Toggle navigation menu"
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
        className={`w-full border-t border-gray-800 bg-[#0f0f0f] transition-all duration-300 min-[1440px]:hidden ${
          menuOpen
            ? 'max-h-[calc(100dvh-5rem)] opacity-100 overflow-y-auto'
            : 'max-h-0 opacity-0 overflow-hidden'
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
