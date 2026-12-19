'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Clock,
  Code2,
  CreditCard,
  Layers,
  LayoutGrid,
  LogOut,
  Moon,
  Plus,
  QrCode,
  Shield,
  Sun,
  User,
} from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import type { UserProfile } from '@/lib/types';

interface WalletShellProps {
  profile?: UserProfile | null;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { href: '/wallet', label: 'Overview', icon: LayoutGrid },
  { href: '/wallet/buy', label: 'Buy', icon: Plus },
  { href: '/wallet/send', label: 'Send', icon: ArrowUpRight },
  { href: '/wallet/receive', label: 'Receive', icon: ArrowDownLeft },
  { href: '/wallet/scan', label: 'Scan QR', icon: QrCode },
  { href: '/wallet/transactions', label: 'History', icon: Clock },
  { href: '/exchange', label: 'Exchange', icon: ArrowLeftRight },
  { href: '/connect', label: 'Connect', icon: Layers },
  { href: '/pay', label: 'Pay', icon: CreditCard },
  { href: '/developers', label: 'SDK', icon: Code2 },
];

export function WalletShell({ profile, children }: WalletShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [dark, setDark] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem('ottune_theme');
    const isDark = saved !== 'light';
    setDark(isDark);
    document.documentElement.classList.toggle('dark', isDark);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    window.localStorage.setItem('ottune_theme', next ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', next);
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    router.push('/wallet/signin');
  }

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-950 dark:bg-[#09090b] dark:text-zinc-100 transition-colors">
      <header className="sticky top-0 z-30 border-b border-zinc-200 dark:border-zinc-800 bg-white/90 dark:bg-[#09090b]/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <div className="flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
              <img src="/ottune-logo.png" alt="Ottune" className="h-7 w-7 rounded-md" />
              <span className="text-base">Ottune</span>
              <span className="rounded border border-zinc-300 dark:border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                Wallet
              </span>
            </Link>

            {profile && (
              <nav className="hidden md:flex items-center gap-1" aria-label="Wallet navigation">
                {NAV_ITEMS.map((item) => {
                  const active =
                    item.href === '/wallet'
                      ? pathname === '/wallet'
                      : pathname.startsWith(item.href);
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                          : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {profile && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="inline-flex h-8 items-center gap-2 rounded-md border border-zinc-200 dark:border-zinc-800 px-2.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
                >
                  <User className="h-3.5 w-3.5 text-zinc-500" />
                  <span className="max-w-[120px] truncate">
                    {profile.username ? `@${profile.username}` : profile.fullName || profile.email}
                  </span>
                </button>

                {menuOpen && (
                  <div
                    className="absolute right-0 mt-1.5 w-48 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-1 shadow-sm"
                    onMouseLeave={() => setMenuOpen(false)}
                  >
                    <Link
                      href="/wallet/settings/profile"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                    >
                      <User className="h-3.5 w-3.5" />
                      Profile settings
                    </Link>
                    <Link
                      href="/wallet/settings/security"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                    >
                      <Shield className="h-3.5 w-3.5" />
                      Security settings
                    </Link>
                    <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6 pb-24 md:pb-10">{children}</main>

      {profile && (
        <nav
          className="fixed bottom-0 inset-x-0 z-30 flex md:hidden border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#09090b]/95 backdrop-blur"
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map((item) => {
            const active =
              item.href === '/wallet' ? pathname === '/wallet' : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex flex-1 flex-col items-center justify-center py-2 text-[10px] font-medium ${
                  active ? 'text-zinc-950 dark:text-white' : 'text-zinc-500 dark:text-zinc-500'
                }`}
              >
                <Icon className="mb-0.5 h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
