'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { apiFetch, formatCredits } from '@/lib/api/client';

interface CheckoutData {
  payment: {
    id: string;
    paymentReference: string;
    merchantDisplayName: string;
    merchantLogoUrl?: string;
    amountCredits: number;
    feeCredits: number;
    merchantNetCredits: number;
    description: string;
    status: string;
    expiresAt: string;
    successUrl: string;
    cancelUrl: string;
    environment: string;
  };
  customerBalanceCredits: number | null;
  authenticated: boolean;
}

export default function HostedCheckoutPage() {
  const params = useParams<{ paymentId: string }>();
  const paymentId = params?.paymentId;

  const [data, setData] = useState<CheckoutData | null>(null);
  const [loading, setLoading] = useState(true);
  const [authorizing, setAuthorizing] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!paymentId) return;
    const res = await apiFetch<CheckoutData>(`/api/pay/checkout/${encodeURIComponent(paymentId)}`);
    if (res.ok) setData(res.data);
    else setMessage({ kind: 'err', text: res.message });
    setLoading(false);
  }, [paymentId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAuthorize() {
    if (!paymentId) return;
    setAuthorizing(true);
    setMessage(null);
    const res = await apiFetch(`/api/pay/checkout/${encodeURIComponent(paymentId)}`, { method: 'POST' });
    if (!res.ok) setMessage({ kind: 'err', text: res.message });
    else {
      setMessage({ kind: 'ok', text: 'Payment authorized! Credits reserved safely until merchant capture.' });
      await load();
    }
    setAuthorizing(false);
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#09090b] px-4 py-10 text-zinc-100">
      <div className="w-full max-w-md rounded border border-zinc-800 bg-[#0d0d10] p-6 space-y-5">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
          <div className="flex items-center gap-2">
            <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
            <span className="text-sm font-semibold">Ottune Pay</span>
          </div>
          <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-zinc-400">
            {data?.payment.environment || 'SANDBOX'}
          </span>
        </div>

        {loading ? (
          <p className="py-10 text-center text-xs text-zinc-500">Loading checkout...</p>
        ) : !data ? (
          <p className="py-8 text-center text-xs text-zinc-400">{message?.text || 'Payment not found.'}</p>
        ) : (
          <>
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-zinc-500">Pay to</p>
              <h1 className="text-base font-semibold">{data.payment.merchantDisplayName || 'Ottune Merchant'}</h1>
              <p className="text-xs text-zinc-400">{data.payment.description || 'AI service payment'}</p>
            </div>

            <div className="space-y-2 rounded border border-zinc-800 bg-zinc-950 p-4 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-400">Amount</span>
                <span className="font-semibold tabular-nums">{formatCredits(data.payment.amountCredits)} OTT</span>
              </div>
              <div className="flex justify-between text-[11px] text-zinc-500">
                <span>Platform fee (paid by merchant)</span>
                <span className="tabular-nums">{formatCredits(data.payment.feeCredits)} OTT</span>
              </div>
              <div className="flex justify-between border-t border-zinc-800 pt-2 text-[11px]">
                <span className="text-zinc-400">Status</span>
                <span className="font-mono text-zinc-200">{data.payment.status}</span>
              </div>
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-400">Reference</span>
                <span className="font-mono text-zinc-400">{data.payment.paymentReference}</span>
              </div>
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-400">Your wallet balance</span>
                <span className="tabular-nums text-zinc-200">
                  {data.authenticated && data.customerBalanceCredits !== null
                    ? `${formatCredits(data.customerBalanceCredits)} OTT`
                    : 'Sign in required'}
                </span>
              </div>
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-400">Expires</span>
                <span className="text-zinc-500">{new Date(data.payment.expiresAt).toLocaleString()}</span>
              </div>
            </div>

            {message && (
              <div className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-200">
                {message.text}
              </div>
            )}

            {data.payment.status === 'REQUIRES_AUTHORIZATION' && (
              data.authenticated ? (
                <button
                  type="button"
                  disabled={authorizing}
                  onClick={() => void handleAuthorize()}
                  className="w-full rounded bg-zinc-100 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
                >
                  {authorizing ? 'Authorizing...' : `Pay ${formatCredits(data.payment.amountCredits)} OTT with Ottune`}
                </button>
              ) : (
                <Link
                  href="/wallet/signin"
                  className="block w-full rounded bg-zinc-100 py-2.5 text-center text-xs font-semibold text-zinc-950 hover:bg-white"
                >
                  Sign in with Ottune Wallet to Pay
                </Link>
              )
            )}

            {(data.payment.status === 'AUTHORIZED' || data.payment.status === 'CAPTURED') && (
              <div className="flex items-center justify-center gap-2 rounded border border-zinc-700 bg-zinc-900 py-2.5 text-xs text-zinc-100">
                <CheckCircle2 className="h-4 w-4" />
                <span>{data.payment.status === 'CAPTURED' ? 'Payment completed' : 'Payment authorized'}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-1 text-[11px] text-zinc-500">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5" />
                Explicit approval required
              </span>
              {data.payment.successUrl && data.payment.status === 'CAPTURED' ? (
                <a href={data.payment.successUrl} className="underline text-zinc-300">
                  Return to merchant
                </a>
              ) : data.payment.cancelUrl ? (
                <a href={data.payment.cancelUrl} className="underline hover:text-zinc-300">
                  Cancel
                </a>
              ) : (
                <Link href="/wallet" className="underline hover:text-zinc-300">
                  Back to Wallet
                </Link>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
