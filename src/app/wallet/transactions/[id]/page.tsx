'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Download, Loader2 } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch, formatCredits, formatMinorCurrency } from '@/lib/api/client';
import type { TransactionRecord, UserProfile } from '@/lib/types';

export default function TransactionDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [tx, setTx] = useState<TransactionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/wallet').then((res) => {
      if (res.ok) setProfile(res.data.profile);
    });

    apiFetch<{ transaction: TransactionRecord }>(`/api/transactions/${params.id}`).then((res) => {
      setLoading(false);
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED') {
          router.push('/wallet/signin');
          return;
        }
        setError(res.message);
        return;
      }
      setTx(res.data.transaction);
    });
  }, [params.id, router]);

  function downloadReceipt() {
    if (!tx) return;
    const lines = [
      'OTTUNE WALLET — TRANSACTION RECEIPT',
      '===================================',
      `Reference:   ${tx.reference}`,
      `Type:        ${tx.type}`,
      `Status:      ${tx.status}`,
      `Direction:   ${tx.direction}`,
      `Amount:      ${formatCredits(tx.amount)} OTT`,
      `Fee:         ${tx.feeAmount > 0 ? formatMinorCurrency(tx.feeAmount) : '0'}`,
      `Sender:      ${tx.senderPublicId || 'Ottune Issuance'}`,
      `Recipient:   ${tx.recipientPublicId || '—'}`,
      `Note:        ${tx.note || '—'}`,
      `Timestamp:   ${tx.createdAt}`,
      '',
      'Ledger-backed sandbox accounting unit (non-crypto).',
    ].join('\n');

    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tx.reference}-receipt.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return (
    <WalletShell profile={profile}>
      <div className="mx-auto max-w-md space-y-5">
        <Link
          href="/wallet/transactions"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-950 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to history
        </Link>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading receipt...
            </div>
          ) : error ? (
            <div className="text-xs text-zinc-500">{error}</div>
          ) : tx ? (
            <div className="space-y-5">
              <div className="flex items-start justify-between">
                <div>
                  <span className="rounded border border-zinc-200 dark:border-zinc-800 px-2 py-0.5 text-[10px] font-medium uppercase">
                    {tx.type} · {tx.status}
                  </span>
                  <h1 className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                    {tx.direction === 'OUT' ? '−' : '+'}
                    {formatCredits(tx.amount)} OTT
                  </h1>
                </div>
              </div>

              <dl className="space-y-2.5 border-y border-zinc-200 dark:border-zinc-800 py-4 text-xs">
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Reference</dt>
                  <dd className="font-mono">{tx.reference}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Sender</dt>
                  <dd className="font-mono">{tx.senderPublicId || 'SYS:ISSUANCE'}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Recipient</dt>
                  <dd className="font-mono">{tx.recipientPublicId || '—'}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Fee</dt>
                  <dd className="font-mono">
                    {tx.feeAmount > 0 ? formatMinorCurrency(tx.feeAmount) : '0'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Date &amp; Time</dt>
                  <dd>{new Date(tx.createdAt).toLocaleString()}</dd>
                </div>
                {tx.note && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-zinc-500">Note</dt>
                    <dd className="text-right">{tx.note}</dd>
                  </div>
                )}
              </dl>

              <button
                type="button"
                onClick={downloadReceipt}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-xs font-medium hover:opacity-90"
              >
                <Download className="h-3.5 w-3.5" />
                Download Receipt
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </WalletShell>
  );
}
