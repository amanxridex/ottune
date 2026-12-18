'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Loader2 } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';
import type { UserProfile } from '@/lib/types';

export default function ProfileSettingsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/profile').then((res) => {
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED') router.push('/wallet/signin');
        return;
      }
      setProfile(res.data.profile);
      setFullName(res.data.profile.fullName);
      setUsername(res.data.profile.username || '');
    });
  }, [router]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);

    const res = await apiFetch<{ profile: UserProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({ fullName, username }),
    });

    setSaving(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setProfile(res.data.profile);
    setSaved(true);
  }

  return (
    <WalletShell profile={profile}>
      <div className="mx-auto max-w-md space-y-5">
        <Link
          href="/wallet"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-950 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to wallet
        </Link>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
          <h1 className="text-lg font-semibold tracking-tight">Profile Settings</h1>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Your email is never exposed in public wallet lookups.
          </p>

          <form onSubmit={handleSave} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-zinc-500">Email</label>
              <input
                type="email"
                disabled
                value={profile?.email || ''}
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-500"
              />
            </div>

            <div>
              <label htmlFor="fullName" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Display Name
              </label>
              <input
                id="fullName"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 text-sm outline-none"
              />
            </div>

            <div>
              <label htmlFor="username" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Public Handle <span className="text-zinc-500">(optional, 3–24 chars)</span>
              </label>
              <input
                id="username"
                type="text"
                pattern="[a-zA-Z0-9_]{3,24}"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder="alex_compute"
                className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-sm outline-none"
              />
            </div>

            {error && (
              <div className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={saving}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-xs font-medium"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saved ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              {saved ? 'Saved' : 'Save profile'}
            </button>
          </form>
        </div>
      </div>
    </WalletShell>
  );
}
