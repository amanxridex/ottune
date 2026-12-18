'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch, formatCredits } from '@/lib/api/client';
import type { TransactionRecord, UserProfile } from '@/lib/types';

const FILTERS = ['ALL', 'PURCHASED', 'SENT', 'RECEIVED', 'PENDING', 'FAILED', 'REFUNDED'] as const;

export default function TransactionsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [filter, setFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<TransactionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const pageSize = 10;

  const loadTransactions = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<{ items: TransactionRecord[]; total: number }>(
      `/api/wallet/transactions?filter=${filter}&page=${page}&pageSize=${pageSize}`,
    );
    setLoading(false);
    if (!res.ok) {
      if (res.code === 'UNAUTHORIZED') router.push('/wallet/signin');
      return;
    }
    setItems(res.data.items);
    setTotal(res.data.total);
  }, [filter, page, router]);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/wallet').then((res) => {
      if (res.ok) setProfile(res.data.profile);
    });
  }, []);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <WalletShell profile={profile}>
      <div className="space-y-5">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Transaction History</h1>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Immutable double-entry ledger records ({total} total).
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => {
                setFilter(f);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                filter === f
                  ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                  : 'border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900'
              }`}
            >
              {f.charAt(0) + f.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113]">
          {loading ? (
            <div className="flex items-center justify-center py-14 text-xs text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading transactions...
            </div>
          ) : items.length === 0 ? (
            <div className="py-14 text-center text-xs text-zinc-500">
              No transactions match this filter.
            </div>
          ) : (
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {items.map((tx) => {
                const isOut = tx.direction === 'OUT';
                const party =
                  tx.type === 'PURCHASE'
                    ? 'Ottune Sandbox Purchase'
                    : isOut
                      ? `To ${tx.recipientLabel || tx.recipientPublicId}`
                      : `From ${tx.senderLabel || tx.senderPublicId}`;

                return (
                  <li key={tx.id}>
                    <Link
                      href={`/wallet/transactions/${tx.id}`}
                      className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{party}</span>
                          <span className="rounded border border-zinc-200 dark:border-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-500">
                            {tx.type} · {tx.status}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          <span className="font-mono">{tx.reference}</span> ·{' '}
                          {new Date(tx.createdAt).toLocaleString()}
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
        </div>

        <div className="flex items-center justify-between text-xs text-zinc-500">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </WalletShell>
  );
}
