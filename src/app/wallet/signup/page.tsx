'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2 } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';

export default function SignUpPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const res = await apiFetch<{ sandboxVerificationCode?: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName,
        username: username.trim() || undefined,
        email,
        password,
      }),
    });

    setLoading(false);

    if (!res.ok) {
      setError(res.message);
      return;
    }

    router.push('/wallet/verify-email');
  }

  return (
    <WalletShell>
      <div className="mx-auto mt-8 max-w-sm">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
          <div className="mb-6">
            <h1 className="text-lg font-semibold tracking-tight">Create Ottune account</h1>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              A unique, non-sequential wallet ID will be generated automatically.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="fullName" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Full name
              </label>
              <input
                id="fullName"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Rivera"
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
              />
            </div>

            <div>
              <label htmlFor="username" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Public handle <span className="text-zinc-500">(optional)</span>
              </label>
              <input
                id="username"
                type="text"
                pattern="[a-zA-Z0-9_]{3,24}"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder="alex_compute"
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
              />
            </div>

            <div>
              <label htmlFor="email" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.com"
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Password <span className="text-zinc-500">(min 8 chars)</span>
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
              />
            </div>

            {error && (
              <div className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              {loading ? 'Provisioning wallet...' : 'Create account'}
            </button>
          </form>

          <p className="mt-5 text-center text-xs text-zinc-500 dark:text-zinc-400">
            Already have a wallet?{' '}
            <Link href="/wallet/signin" className="font-medium text-zinc-950 dark:text-white underline underline-offset-4">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </WalletShell>
  );
}
