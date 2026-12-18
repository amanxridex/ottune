'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Loader2, Shield } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';
import type { AuditLogRecord, SecuritySettingsRecord, UserProfile } from '@/lib/types';

export default function SecuritySettingsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [security, setSecurity] = useState<SecuritySettingsRecord | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [totpSetup, setTotpSetup] = useState<{ secretBase32: string; otpauthUri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [threshold, setThreshold] = useState('1000');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const [wRes, sRes] = await Promise.all([
      apiFetch<{ profile: UserProfile }>('/api/wallet'),
      apiFetch<{ security: SecuritySettingsRecord; auditLogs: AuditLogRecord[] }>('/api/security'),
    ]);
    if (!sRes.ok) {
      if (sRes.code === 'UNAUTHORIZED') router.push('/wallet/signin');
      return;
    }
    if (wRes.ok) setProfile(wRes.data.profile);
    setSecurity(sRes.data.security);
    setThreshold(String(sRes.data.security.stepUpThreshold));
    setAuditLogs(sRes.data.auditLogs);
  }, [router]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSetupTotp() {
    setLoading(true);
    setMessage(null);
    const res = await apiFetch<{ secretBase32: string; otpauthUri: string }>('/api/security', {
      method: 'POST',
      body: JSON.stringify({ action: 'setup_totp' }),
    });
    setLoading(false);
    if (res.ok) setTotpSetup(res.data);
  }

  async function handleToggleTotp(enable: boolean) {
    setLoading(true);
    setMessage(null);
    const res = await apiFetch('/api/security', {
      method: 'POST',
      body: JSON.stringify({
        action: enable ? 'enable_totp' : 'disable_totp',
        code: totpCode,
      }),
    });
    setLoading(false);
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    setTotpCode('');
    setTotpSetup(null);
    setMessage(enable ? '2FA enabled.' : '2FA disabled.');
    loadData();
  }

  async function handleUpdateThreshold(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    const res = await apiFetch('/api/security', {
      method: 'POST',
      body: JSON.stringify({ action: 'update_threshold', stepUpThreshold: Number(threshold) }),
    });
    setLoading(false);
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    setMessage('Step-up threshold updated.');
    loadData();
  }

  return (
    <WalletShell profile={profile}>
      <div className="mx-auto max-w-lg space-y-5">
        <Link
          href="/wallet"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-950 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to wallet
        </Link>

        {/* TOTP 2FA */}
        <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4" />
              <h1 className="text-base font-semibold tracking-tight">Two-Factor Authentication (TOTP)</h1>
            </div>
            <span className="rounded border border-zinc-200 dark:border-zinc-800 px-2 py-0.5 text-[10px] font-medium uppercase">
              {security?.totpEnabled ? 'Enabled' : 'Off'}
            </span>
          </div>

          {!security?.totpEnabled && !totpSetup && (
            <button
              type="button"
              onClick={handleSetupTotp}
              disabled={loading}
              className="rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2 text-xs font-medium"
            >
              Configure Authenticator App
            </button>
          )}

          {totpSetup && !security?.totpEnabled && (
            <div className="space-y-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-4 text-xs">
              <p className="text-zinc-500">Add this secret key to your authenticator app:</p>
              <div className="font-mono text-sm font-semibold break-all">{totpSetup.secretBase32}</div>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="Enter 6-digit code"
                  className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] px-3 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => handleToggleTotp(true)}
                  disabled={loading}
                  className="rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2 text-xs font-medium"
                >
                  Enable
                </button>
              </div>
            </div>
          )}

          {security?.totpEnabled && (
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="6-digit code to disable"
                className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => handleToggleTotp(false)}
                disabled={loading}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium"
              >
                Disable 2FA
              </button>
            </div>
          )}

          {message && <p className="text-xs text-zinc-500">{message}</p>}
        </section>

        {/* Step-up threshold */}
        <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
          <h2 className="text-sm font-semibold">Step-Up Transfer Threshold</h2>
          <p className="mt-1 text-xs text-zinc-500">
            Require password or 2FA confirmation for transfers at or above this amount (OTT).
          </p>
          <form onSubmit={handleUpdateThreshold} className="mt-3 flex gap-2">
            <input
              type="number"
              min={100}
              max={1000000}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-xs"
            />
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Update
            </button>
          </form>
        </section>

        {/* Audit Logs */}
        <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113]">
          <div className="border-b border-zinc-200 dark:border-zinc-800 px-5 py-3">
            <h2 className="text-sm font-medium">Recent Security Audit Log</h2>
          </div>
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800 text-xs">
            {auditLogs.map((log) => (
              <li key={log.id} className="flex items-center justify-between px-5 py-3">
                <div>
                  <span className="font-mono font-medium">{log.action}</span>
                  {log.resourceId && (
                    <span className="ml-2 font-mono text-zinc-500">{log.resourceId}</span>
                  )}
                </div>
                <span className="text-zinc-500">{new Date(log.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </WalletShell>
  );
}
