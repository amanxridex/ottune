'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, CreditCard, Loader2, ShieldAlert } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch, formatCredits, formatMinorCurrency } from '@/lib/api/client';
import type { PaymentOrderRecord, TransactionRecord, UserProfile } from '@/lib/types';

type Step = 'enter' | 'confirm' | 'receipt';

export default function BuyCreditsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [step, setStep] = useState<Step>('enter');
  const [creditsInput, setCreditsInput] = useState('500');
  const [order, setOrder] = useState<PaymentOrderRecord | null>(null);
  const [tx, setTx] = useState<TransactionRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/wallet').then((res) => {
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED') router.push('/wallet/signin');
        return;
      }
      setProfile(res.data.profile);
    });
  }, [router]);

  async function handleCreateOrder(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const creditsAmount = Number(creditsInput);
    const res = await apiFetch<{ order: PaymentOrderRecord }>('/api/payments/create-order', {
      method: 'POST',
      body: JSON.stringify({
        creditsAmount,
        idempotencyKey: crypto.randomUUID(),
      }),
    });

    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }

    setOrder(res.data.order);
    setStep('confirm');
  }

  async function handleSandboxPay(outcome: 'paid' | 'failed') {
    if (!order) return;
    setLoading(true);
    setError(null);

    const res = await apiFetch<{
      order: PaymentOrderRecord;
      transaction: TransactionRecord | null;
    }>('/api/payments/sandbox-confirm', {
      method: 'POST',
      body: JSON.stringify({
        orderReference: order.orderReference,
        outcome,
      }),
    });

    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }

    setOrder(res.data.order);
    setTx(res.data.transaction);
    if (outcome === 'failed') {
      setError('Payment was declined by the sandbox provider. No credits were issued.');
      return;
    }
    setStep('receipt');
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
          {step === 'enter' && (
            <>
              <div className="mb-5">
                <h1 className="text-lg font-semibold tracking-tight">Buy Ottune Credits</h1>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Sandbox test mode. Server-controlled pricing and Razorpay-compatible checkout.
                </p>
              </div>

              <form onSubmit={handleCreateOrder} className="space-y-4">
                <div>
                  <label htmlFor="credits" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Credits amount (10 – 100,000 OTT)
                  </label>
                  <input
                    id="credits"
                    type="number"
                    min={10}
                    max={100000}
                    step={1}
                    required
                    value={creditsInput}
                    onChange={(e) => setCreditsInput(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2.5 font-mono text-base outline-none focus:border-zinc-900 dark:focus:border-zinc-400"
                  />
                </div>

                <div className="flex gap-2">
                  {[100, 500, 1000, 5000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCreditsInput(String(preset))}
                      className="flex-1 rounded-md border border-zinc-200 dark:border-zinc-800 py-1.5 font-mono text-xs hover:bg-zinc-100 dark:hover:bg-zinc-900"
                    >
                      {formatCredits(preset)}
                    </button>
                  ))}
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
                  Review purchase
                </button>
              </form>
            </>
          )}

          {step === 'confirm' && order && (
            <>
              <div className="mb-5">
                <span className="rounded border border-zinc-200 dark:border-zinc-800 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Purchase Confirmation
                </span>
                <h1 className="mt-2 text-lg font-semibold tracking-tight">Review Order</h1>
                <p className="mt-1 font-mono text-xs text-zinc-500">{order.orderReference}</p>
              </div>

              <dl className="space-y-2.5 border-y border-zinc-200 dark:border-zinc-800 py-4 text-xs">
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Credits</dt>
                  <dd className="font-mono font-medium">{formatCredits(order.creditsAmount)} OTT</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Subtotal</dt>
                  <dd className="font-mono">{formatMinorCurrency(order.subtotalMinor, order.currency)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Platform fee (2%)</dt>
                  <dd className="font-mono">{formatMinorCurrency(order.feeMinor, order.currency)}</dd>
                </div>
                <div className="flex justify-between border-t border-zinc-200 dark:border-zinc-800 pt-2.5 text-sm font-semibold">
                  <dt>Total</dt>
                  <dd className="font-mono">{formatMinorCurrency(order.totalMinor, order.currency)}</dd>
                </div>
              </dl>

              {error && (
                <div className="mt-4 flex items-center gap-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleSandboxPay('paid')}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-sm font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
                  Complete Sandbox Payment
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleSandboxPay('failed')}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900"
                >
                  Simulate Failed Payment
                </button>
              </div>
            </>
          )}

          {step === 'receipt' && order && tx && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5" />
                <h1 className="text-lg font-semibold tracking-tight">Credits Issued</h1>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Your wallet has been credited via signed webhook verification and double-entry ledger.
              </p>

              <dl className="space-y-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-3.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Transaction Ref</dt>
                  <dd className="font-mono">{tx.reference}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Order Ref</dt>
                  <dd className="font-mono">{order.orderReference}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Credited</dt>
                  <dd className="font-mono font-semibold">+{formatCredits(tx.amount)} OTT</dd>
                </div>
              </dl>

              <div className="flex gap-2.5">
                <Link
                  href="/wallet"
                  className="flex-1 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-4 py-2.5 text-center text-xs font-medium"
                >
                  Back to dashboard
                </Link>
                <Link
                  href={`/wallet/transactions/${tx.id}`}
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
