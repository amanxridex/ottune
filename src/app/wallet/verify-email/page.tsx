'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Loader2, MailCheck } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';

export default function VerifyEmailPage() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [sandboxCode, setSandboxCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    apiFetch<{ emailVerified: boolean; sandboxVerificationCode?: string }>('/api/auth/verify-email').then(
      (res) => {
        setChecking(false);
        if (!res.ok) {
          router.push('/wallet/signin');
          return;
        }
        if (res.data.emailVerified) {
          router.push('/wallet');
          return;
        }
        if (res.data.sandboxVerificationCode) {
          setSandboxCode(res.data.sandboxVerificationCode);
        }
      },
    );
  }, [router]);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiFetch('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setVerified(true);
    setTimeout(() => router.push('/wallet'), 600);
  }

  return (
    <WalletShell>
      <div className="mx-auto mt-10 max-w-sm">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
          <div className="mb-4 flex items-center gap-2.5">
            <MailCheck className="h-5 w-5 text-zinc-700 dark:text-zinc-300" />
            <h1 className="text-lg font-semibold tracking-tight">Verify your email</h1>
          </div>

          {checking ? (
            <div className="flex items-center gap-2 py-6 text-xs text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking verification status...
            </div>
          ) : verified ? (
            <div className="flex items-center gap-2 py-4 text-sm font-medium">
              <CheckCircle2 className="h-4 w-4" />
              Email verified. Opening wallet...
            </div>
          ) : (
            <>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Enter the 6-digit verification code to activate your Ottune Wallet.
              </p>

              {sandboxCode && (
                <div className="mt-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-3 text-xs">
                  <div className="text-zinc-500 dark:text-zinc-400">Sandbox verification code</div>
                  <div className="mt-1 font-mono text-base font-semibold tracking-widest">
                    {sandboxCode}
                  </div>
                </div>
              )}

              <form onSubmit={handleVerify} className="mt-4 space-y-4">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="6-digit code"
                  className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2.5 text-center font-mono text-base tracking-[0.3em] outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
                />

                {error && (
                  <div className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-sm font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  Verify email
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </WalletShell>
  );
}
