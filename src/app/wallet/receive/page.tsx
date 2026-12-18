'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Copy, Download, Share2 } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';
import type { UserProfile } from '@/lib/types';

export default function ReceiveCreditsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [walletId, setWalletId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [payload, setPayload] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [sharedMsg, setSharedMsg] = useState(false);

  const loadQr = useCallback(
    async (amt: string) => {
      const query = amt && Number(amt) > 0 ? `?amount=${encodeURIComponent(amt)}` : '';
      const res = await apiFetch<{ walletId: string; payload: string; qrDataUrl: string }>(
        `/api/wallet/qr${query}`,
      );
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED') router.push('/wallet/signin');
        return;
      }
      setWalletId(res.data.walletId);
      setPayload(res.data.payload);
      setQrDataUrl(res.data.qrDataUrl);
    },
    [router],
  );

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/wallet').then((res) => {
      if (res.ok) setProfile(res.data.profile);
    });
    loadQr('');
  }, [loadQr]);

  async function copyAddress() {
    if (!walletId) return;
    await navigator.clipboard.writeText(walletId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  async function shareRequest() {
    if (!payload) return;
    if (navigator.share) {
      await navigator.share({
        title: 'Ottune Credit Request',
        text: `Send Ottune credits to ${walletId}`,
        url: payload,
      });
    } else {
      await navigator.clipboard.writeText(payload);
      setSharedMsg(true);
      setTimeout(() => setSharedMsg(false), 1800);
    }
  }

  function downloadQr() {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `${walletId || 'ottune-wallet'}-qr.png`;
    a.click();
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

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6 space-y-5">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Receive Credits</h1>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Share your Wallet ID or scannable Ottune QR code.
            </p>
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] p-6">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code for ${walletId}`}
                className="h-52 w-52 rounded-lg bg-white p-2"
              />
            ) : (
              <div className="h-52 w-52 animate-pulse rounded-lg bg-zinc-200 dark:bg-zinc-800" />
            )}
            <div className="mt-4 font-mono text-sm font-medium tracking-wide">{walletId || '—'}</div>
            {payload && (
              <div className="mt-1 max-w-full truncate font-mono text-[11px] text-zinc-500">
                {payload}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="reqAmount" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Requested amount <span className="text-zinc-500">(optional, OTT)</span>
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="reqAmount"
                type="number"
                min={1}
                step={1}
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="100"
                className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-sm outline-none"
              />
              <button
                type="button"
                onClick={() => loadQr(amountInput)}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
              >
                Update QR
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={copyAddress}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 px-3 py-2.5 text-xs font-medium"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy ID'}
            </button>
            <button
              type="button"
              onClick={shareRequest}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              <Share2 className="h-3.5 w-3.5" />
              {sharedMsg ? 'Copied' : 'Share'}
            </button>
            <button
              type="button"
              onClick={downloadQr}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2.5 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              <Download className="h-3.5 w-3.5" />
              Save QR
            </button>
          </div>
        </div>
      </div>
    </WalletShell>
  );
}
