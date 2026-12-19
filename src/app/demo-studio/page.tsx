'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, formatCredits } from '@/lib/api/client';

const DEMO_PACKAGES = [
  { id: 'starter', name: 'Demo Starter Pack', credits: 100, desc: 'Sandbox demonstration package — no real AI inference generated.' },
  { id: 'pro', name: 'Demo Pro Studio Pack', credits: 250, desc: 'Sandbox demonstration package — fulfills only after confirmed payment.' },
  { id: 'team', name: 'Demo Team Pack', credits: 500, desc: 'Sandbox demonstration package — tests hosted checkout & receipts.' },
];

export default function DemoStudioPage() {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleBuy(pkg: (typeof DEMO_PACKAGES)[number]) {
    setBusyId(pkg.id);
    setError(null);
    const res = await apiFetch<{ checkoutUrl: string }>('/api/v1/pay/payment-intents', {
      method: 'POST',
      body: JSON.stringify({
        amountCredits: pkg.credits,
        description: `Ottune Demo Studio: ${pkg.name}`,
        merchantReference: `demo-${pkg.id}-${Date.now()}`,
        idempotencyKey: `demo-${pkg.id}-${Date.now()}`,
      }),
    });
    if (!res.ok) {
      setError(
        res.code === 'MERCHANT_NOT_FOUND'
          ? 'Register a sandbox merchant in /pay first to run the Demo Studio checkout.'
          : res.message,
      );
      setBusyId(null);
      return;
    }
    router.push(res.data.checkoutUrl);
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="border-b border-zinc-800 bg-[#09090b]">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 text-xs">
          <div className="flex items-center gap-2 font-semibold">
            <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
            <span className="text-sm">Ottune Demo Studio</span>
            <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
              Sandbox Merchant
            </span>
          </div>
          <div className="flex gap-3 text-zinc-400">
            <Link href="/pay" className="hover:text-zinc-100">Merchant Console</Link>
            <Link href="/developers" className="hover:text-zinc-100">Developer Portal</Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-10 space-y-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Example AI Credit Packages</h1>
          <p className="text-xs text-zinc-400">
            Reference merchant storefront powered by Ottune Pay hosted checkout. All products and credits are sandbox demonstrations only.
          </p>
        </div>

        {error && (
          <div className="rounded border border-zinc-600 bg-zinc-900 px-3 py-2 text-xs text-zinc-200">{error}</div>
        )}

        <div className="grid gap-4 md:grid-cols-3">
          {DEMO_PACKAGES.map((pkg) => (
            <div key={pkg.id} className="flex flex-col justify-between rounded border border-zinc-800 bg-[#0d0d10] p-5 space-y-4">
              <div className="space-y-2">
                <h2 className="text-sm font-semibold">{pkg.name}</h2>
                <p className="text-2xl font-semibold tabular-nums">{formatCredits(pkg.credits)} OTT</p>
                <p className="text-[11px] text-zinc-400">{pkg.desc}</p>
              </div>
              <button
                type="button"
                disabled={busyId === pkg.id}
                onClick={() => void handleBuy(pkg)}
                className="w-full rounded bg-zinc-100 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
              >
                {busyId === pkg.id ? 'Creating Checkout...' : 'Pay with Ottune'}
              </button>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
