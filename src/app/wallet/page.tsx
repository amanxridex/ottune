'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch, formatCredits } from '@/lib/api/client';
import type {
  ReconciliationReport,
  TransactionRecord,
  UserProfile,
  WalletRecord,
} from '@/lib/types';

interface WalletDashboardData {
  profile: UserProfile;
  wallet: WalletRecord;
  reconciliation: ReconciliationReport;
  recentTransactions: TransactionRecord[];
}

export default function WalletDashboardPage() {
  const router = useRouter();
  const [data, setData] = useState<WalletDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadWallet = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiFetch<WalletDashboardData>('/api/wallet');
    setLoading(false);
    if (!res.ok) {
      if (res.code === 'UNAUTHORIZED') {
        router.push('/wallet/signin');
        return;
      }
      setError(res.message);
      return;
    }
    if (!res.data.profile.emailVerified) {
      router.push('/wallet/verify-email');
      return;
    }
    setData(res.data);
  }, [router]);

  useEffect(() => {
    loadWallet();
  }, [loadWallet]);

  async function copyWalletId() {
    if (!data) return;
    await navigator.clipboard.writeText(data.wallet.walletId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <WalletShell profile={data?.profile}>
      {loading && !data ? (
        <div className="flex items-center justify-center py-24 text-xs text-zinc-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Loading Ottune Wallet...
        </div>
      ) : error ? (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6 text-sm">
          <p className="text-zinc-700 dark:text-zinc-300">{error}</p>
          <button
            type="button"
            onClick={loadWallet}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      ) : data ? (
        <div className="space-y-6">
          {/* Balance Card */}
          <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  <span>Available Credits</span>
                  <span className="rounded border border-zinc-200 dark:border-zinc-800 px-1.5 py-0.5 text-[10px]">
                    {data.wallet.status}
                  </span>
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-4xl font-semibold tracking-tight tabular-nums">
                    {formatCredits(data.wallet.availableCredits)}
                  </span>
                  <span className="text-sm font-medium text-zinc-500 dark:text-zinc-400">OTT</span>
                </div>
                {data.wallet.pendingCredits > 0 && (
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Pending: {formatCredits(data.wallet.pendingCredits)} OTT
                  </p>
                )}
              </div>

              <div className="flex flex-col items-start sm:items-end gap-2">
                <span className="text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Wallet ID
                </span>
                <button
                  type="button"
                  onClick={copyWalletId}
                  className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-1.5 font-mono text-xs font-medium hover:border-zinc-400 dark:hover:border-zinc-600 transition-colors"
                >
                  <span>{data.wallet.walletId}</span>
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5 text-zinc-500" />}
                </button>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-6 grid grid-cols-3 gap-2.5 sm:flex sm:flex-wrap">
              <Link
                href="/wallet/buy"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-xs font-medium hover:opacity-90 transition-opacity"
              >
                <Plus className="h-4 w-4" />
                Buy
              </Link>
              <Link
                href="/wallet/send"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181b] px-4 py-2.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <ArrowUpRight className="h-4 w-4" />
                Send
              </Link>
              <Link
                href="/wallet/receive"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#18181b] px-4 py-2.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <ArrowDownLeft className="h-4 w-4" />
                Receive
              </Link>
            </div>
          </section>

          {/* Ledger Integrity Bar */}
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-zinc-600 dark:text-zinc-400">
              <ShieldCheck className="h-4 w-4 text-zinc-900 dark:text-zinc-200" />
              <span>
                Double-entry ledger{' '}
                <strong className="font-medium text-zinc-950 dark:text-white">
                  {data.reconciliation.balanced ? 'verified' : 'mismatch'}
                </strong>
              </span>
            </div>
            <span className="font-mono text-[11px] text-zinc-500">
              Sandbox Mode · Test Credits Only
            </span>
          </section>

          {/* Recent Transactions */}
          <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113]">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 px-5 py-3.5">
              <h2 className="text-sm font-medium">Recent Transactions</h2>
              <Link
                href="/wallet/transactions"
                className="text-xs font-medium text-zinc-500 hover:text-zinc-950 dark:hover:text-white"
              >
                View all
              </Link>
            </div>

            {data.recentTransactions.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
                No transactions yet. Buy sandbox credits or receive credits via your Wallet ID.
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {data.recentTransactions.map((tx) => {
                  const isOut = tx.direction === 'OUT';
                  const counterparty =
                    tx.type === 'PURCHASE'
                      ? 'Ottune Sandbox Purchase'
                      : isOut
                        ? `To ${tx.recipientLabel || tx.recipientPublicId}`
                        : `From ${tx.senderLabel || tx.senderPublicId}`;

                  return (
                    <li key={tx.id}>
                      <Link
                        href={`/wallet/transactions/${tx.id}`}
                        className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/50 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium">{counterparty}</span>
                            <span className="rounded border border-zinc-200 dark:border-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-500">
                              {tx.status}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
                            <span className="font-mono">{tx.reference}</span>
                            <span>·</span>
                            <span>{new Date(tx.createdAt).toLocaleString()}</span>
                          </div>
                        </div>

                        <div className="text-right font-mono text-sm font-medium tabular-nums">
                          {isOut ? '−' : '+'}
                          {formatCredits(tx.amount)} OTT
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </WalletShell>
  );
}
