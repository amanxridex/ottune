'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, ArrowUpRight, CheckCircle2, Loader2, QrCode, ShieldCheck } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch, formatCredits } from '@/lib/api/client';
import type { PublicWalletIdentity, TransactionRecord, UserProfile, WalletRecord } from '@/lib/types';

type Step = 'enter' | 'confirm' | 'success';

function SendCreditsInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [wallet, setWallet] = useState<WalletRecord | null>(null);
  const [security, setSecurity] = useState<{ totpEnabled: boolean; stepUpThreshold: number } | null>(null);

  const [step, setStep] = useState<Step>('enter');
  const [recipientId, setRecipientId] = useState(searchParams.get('address') || '');
  const [amountInput, setAmountInput] = useState(searchParams.get('amount') || '');
  const [note, setNote] = useState('');
  const [recipientInfo, setRecipientInfo] = useState<PublicWalletIdentity | null>(null);
  const [authPassword, setAuthPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [completedTx, setCompletedTx] = useState<TransactionRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{
      profile: UserProfile;
      wallet: WalletRecord;
      security: { totpEnabled: boolean; stepUpThreshold: number };
    }>('/api/wallet').then((res) => {
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED') router.push('/wallet/signin');
        return;
      }
      setProfile(res.data.profile);
      setWallet(res.data.wallet);
      setSecurity(res.data.security);
    });
  }, [router]);

  async function handleValidateAndReview(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const amount = Number(amountInput);
    if (!Number.isInteger(amount) || amount <= 0) {
      setError('Enter a valid positive integer credit amount.');
      return;
    }
    if (wallet && amount > wallet.availableCredits) {
      setError('Insufficient available credits.');
      return;
    }

    setLoading(true);
    const res = await apiFetch<{ recipient: PublicWalletIdentity }>(
      `/api/wallet/lookup?address=${encodeURIComponent(recipientId.trim().toUpperCase())}`,
    );
    setLoading(false);

    if (!res.ok) {
      setError(res.message);
      return;
    }

    if (wallet && res.data.recipient.walletId === wallet.walletId) {
      setError('Self-transfers are not permitted.');
      return;
    }

    setRecipientInfo(res.data.recipient);
    setStep('confirm');
  }

  async function handleExecuteTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!recipientInfo) return;
    setLoading(true);
    setError(null);

    const res = await apiFetch<{ transaction: TransactionRecord; wallet: WalletRecord }>(
      '/api/wallet/transfer',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          recipientWalletId: recipientInfo.walletId,
          amount: Number(amountInput),
          note,
          idempotencyKey,
          ...(authPassword ? { authorizationPassword: authPassword } : {}),
          ...(totpCode ? { totpCode } : {}),
        }),
      },
    );

    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }

    setCompletedTx(res.data.transaction);
    setWallet(res.data.wallet);
    setStep('success');
  }

  const amountNum = Number(amountInput) || 0;
  const needsStepUp = Boolean(
    security && (security.totpEnabled || amountNum >= security.stepUpThreshold),
  );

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
          {step === 'enter' && (
            <>
              <div className="mb-5 flex items-start justify-between gap-3">
                <div>
                  <h1 className="text-lg font-semibold tracking-tight">Send Credits</h1>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Available: {wallet ? `${formatCredits(wallet.availableCredits)} OTT` : '—'}
                  </p>
                </div>
                <Link
                  href="/wallet/scan"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  Scan QR
                </Link>
              </div>

              <form onSubmit={handleValidateAndReview} className="space-y-4">
                <div>
                  <label htmlFor="recipient" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Recipient Wallet ID
                  </label>
                  <input
                    id="recipient"
                    type="text"
                    required
                    value={recipientId}
                    onChange={(e) => setRecipientId(e.target.value.toUpperCase())}
                    placeholder="OTT-7K2M-9X4P-6R8T"
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-sm uppercase outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
                  />
                </div>

                <div>
                  <label htmlFor="amount" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Amount (OTT)
                  </label>
                  <input
                    id="amount"
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="100"
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
                  />
                </div>

                <div>
                  <label htmlFor="note" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Note <span className="text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="note"
                    type="text"
                    maxLength={240}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Compute allocation"
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
                  />
                </div>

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
                  Review transfer
                </button>
              </form>
            </>
          )}

          {step === 'confirm' && recipientInfo && (
            <form onSubmit={handleExecuteTransfer} className="space-y-4">
              <div>
                <span className="rounded border border-zinc-200 dark:border-zinc-800 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Transfer Confirmation
                </span>
                <h1 className="mt-2 text-lg font-semibold tracking-tight">Authorize Transfer</h1>
              </div>

              <dl className="space-y-2.5 border-y border-zinc-200 dark:border-zinc-800 py-4 text-xs">
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Recipient</dt>
                  <dd className="font-medium">{recipientInfo.displayName}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Wallet ID</dt>
                  <dd className="font-mono">{recipientInfo.walletId}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Amount</dt>
                  <dd className="font-mono font-semibold">{formatCredits(amountNum)} OTT</dd>
                </div>
                {note && (
                  <div className="flex justify-between">
                    <dt className="text-zinc-500">Note</dt>
                    <dd className="max-w-[200px] truncate">{note}</dd>
                  </div>
                )}
              </dl>

              {needsStepUp && (
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-3.5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    <ShieldCheck className="h-4 w-4" />
                    Step-up authorization required
                  </div>
                  {security?.totpEnabled ? (
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      required
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="6-digit 2FA code"
                      className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] px-3 py-2 font-mono text-sm outline-none"
                    />
                  ) : (
                    <input
                      type="password"
                      required
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder="Confirm account password"
                      className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] px-3 py-2 text-sm outline-none"
                    />
                  )}
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs">
                  {error}
                </div>
              )}

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep('enter');
                  }}
                  className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 px-4 py-2.5 text-xs font-medium"
                >
                  Edit
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-xs font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
                  Confirm &amp; Send
                </button>
              </div>
            </form>
          )}

          {step === 'success' && completedTx && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5" />
                <h1 className="text-lg font-semibold tracking-tight">Transfer Complete</h1>
              </div>

              <dl className="space-y-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-3.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Reference</dt>
                  <dd className="font-mono">{completedTx.reference}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Recipient</dt>
                  <dd className="font-mono">{completedTx.recipientPublicId}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Amount Sent</dt>
                  <dd className="font-mono font-semibold">−{formatCredits(completedTx.amount)} OTT</dd>
                </div>
              </dl>

              <div className="flex gap-2.5">
                <Link
                  href="/wallet"
                  className="flex-1 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-center text-xs font-medium"
                >
                  Dashboard
                </Link>
                <Link
                  href={`/wallet/transactions/${completedTx.id}`}
                  className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 px-4 py-2.5 text-center text-xs font-medium"
                >
                  View receipt
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </WalletShell>
  );
}

export default function SendCreditsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-zinc-500">Loading...</div>}>
      <SendCreditsInner />
    </Suspense>
  );
}
