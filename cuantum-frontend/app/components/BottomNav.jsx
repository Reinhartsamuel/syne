'use client';

import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { LayoutDashboard, Zap, Bot, History, Wallet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function BottomNav() {
  const pathname = usePathname();
  const { token } = useAuth();

  if (!token) return null;

  const navItems = [
    { name: 'Dashboard', href: '/dashboard/profile', icon: LayoutDashboard },
    { name: 'Strategies', href: '/strategies', icon: Zap },
    { name: 'Bots', href: '/bots', icon: Bot },
    { name: 'Orders', href: '/orders', icon: History },
    { name: 'Wallet', href: '/wallet', icon: Wallet },
  ];

  return (
    <div className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-[#0f0f0f] border-t border-gray-800 pb-safe">
      <div className="flex justify-around items-center h-16">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href;
          
          return (
            <Link 
              key={item.name} 
              href={item.href}
              className={`flex flex-col items-center justify-center w-full h-full space-y-1 ${
                isActive ? 'text-[#B6F26F]' : 'text-gray-500'
              }`}
            >
              <Icon size={20} />
              <span className="text-[10px] font-medium">{item.name}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
