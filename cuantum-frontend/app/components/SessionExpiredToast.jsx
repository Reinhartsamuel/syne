'use client';

import { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { SESSION_EXPIRED_EVENT } from '../lib/session';

export default function SessionExpiredToast() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onSessionExpired = () => {
      setVisible(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => setVisible(false), 6000);
    return () => clearTimeout(t);
  }, [visible]);

  if (!visible) return null;

  return (
    <div className="fixed inset-x-0 top-20 z-[100] flex justify-center px-4 pointer-events-none">
      <div className="session-toast-enter pointer-events-auto flex items-center gap-3 rounded-2xl border border-[#B6F26F]/40 bg-[#0b1210]/95 py-3 pl-4 pr-5 shadow-2xl backdrop-blur-md">
        <LogOut className="h-5 w-5 shrink-0 text-[#B6F26F]" />
        <div>
          <p className="text-sm font-semibold text-white">Session expired</p>
          <p className="text-xs text-gray-400">You&apos;ve been logged out. Please sign in again.</p>
        </div>
      </div>
    </div>
  );
}
