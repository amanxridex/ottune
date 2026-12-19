'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, Wallet, X } from 'lucide-react';
import { apiFetch, formatCredits } from '@/lib/api/client';
import type {
  PayApiKeyRecord,
  PayDashboardSummary,
  PayPaymentIntent,
  PayPaymentLink,
  PaySettlementRecord,
  PayWebhookDeliveryRecord,
  PayWebhookEndpointRecord,
} from '@/lib/pay/types';

interface MerchantPayload {
  registered: boolean;
  dashboard: PayDashboardSummary | null;
  apiKeys?: PayApiKeyRecord[];
  paymentLinks?: PayPaymentLink[];
  transactions?: PayPaymentIntent[];
  settlements?: PaySettlementRecord[];
  webhookEndpoints?: PayWebhookEndpointRecord[];
  webhookDeliveries?: PayWebhookDeliveryRecord[];
}

export default function PayDashboardPage() {
  const [auth, setAuth] = useState(true);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<MerchantPayload | null>(null);
  const [tab, setTab] = useState<'tx' | 'links' | 'keys' | 'webhooks' | 'settlements'>('tx');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null);

  // Onboarding form
  const [bizName, setBizName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');

  // Link creation form
  const [linkProduct, setLinkProduct] = useState('');
  const [linkAmount, setLinkAmount] = useState('250');

  // Webhook form
  const [whUrl, setWhUrl] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<MerchantPayload>('/api/pay/merchant');
    if (!res.ok) {
      if (res.code === 'UNAUTHORIZED') setAuth(false);
      else setFeedback(res.message);
    } else {
      setAuth(true);
      setData(res.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleOnboard(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await apiFetch<{ secretKey: string; webhookSigningSecret: string }>('/api/pay/merchant', {
      method: 'POST',
      body: JSON.stringify({ businessName: bizName, displayName, contactEmail, websiteUrl }),
    });
    if (!res.ok) setFeedback(res.message);
    else {
      setOneTimeSecret(`API Secret (shown once): ${res.data.secretKey}`);
      await load();
    }
  }

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await apiFetch<{ paymentLink: PayPaymentLink }>('/api/v1/pay/payment-links', {
      method: 'POST',
      body: JSON.stringify({ productName: linkProduct, amountCredits: Number(linkAmount) }),
    });
    if (!res.ok) setFeedback(res.message);
    else {
      setLinkProduct('');
      setFeedback(`Created link: ${res.data.paymentLink.url}`);
      await load();
    }
  }

  async function handleCapture(id: string) {
    const res = await apiFetch(`/api/v1/pay/payment-intents/${id}/capture`, { method: 'POST' });
    setFeedback(res.ok ? 'Payment captured.' : res.message);
    await load();
  }

  async function handleCreateKey() {
    const res = await apiFetch<{ secretKey: string }>('/api/pay/merchant/keys', {
      method: 'POST',
      body: JSON.stringify({ label: `Sandbox Key ${new Date().toLocaleDateString()}` }),
    });
    if (res.ok) {
      setOneTimeSecret(`New API Secret (shown once): ${res.data.secretKey}`);
      await load();
    } else setFeedback(res.message);
  }

  async function handleRevokeKey(id: string) {
    const res = await apiFetch(`/api/pay/merchant/keys?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    setFeedback(res.ok ? 'API key revoked.' : res.message);
    await load();
  }

  async function handleAddWebhook(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch<{ signingSecret: string }>('/api/v1/pay/webhooks/endpoints', {
      method: 'POST',
      body: JSON.stringify({ url: whUrl }),
    });
    if (res.ok) {
      setWhUrl('');
      setOneTimeSecret(`Webhook Secret (shown once): ${res.data.signingSecret}`);
      await load();
    } else setFeedback(res.message);
  }

  const dash = data?.dashboard;

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4">
          <div className="flex items-center gap-5">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
              <span className="text-sm">Ottune</span>
              <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                Pay
              </span>
            </Link>
            <nav className="hidden sm:flex items-center gap-1 text-xs">
              <Link href="/wallet" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Wallet</Link>
              <Link href="/exchange" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Exchange</Link>
              <Link href="/connect" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Connect</Link>
              <Link href="/pay" className="rounded bg-zinc-100 px-2.5 py-1.5 font-medium text-zinc-950">Pay</Link>
            </nav>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="hidden md:inline-block rounded border border-zinc-800 px-2 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
              Sandbox Merchant Mode
            </span>
            <button type="button" onClick={() => void load()} className="inline-flex h-8 w-8 items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:bg-zinc-900" aria-label="Refresh">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <Link href="/wallet" className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 px-2.5 font-medium hover:bg-zinc-900">
              <Wallet className="h-3.5 w-3.5" /> Wallet
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 space-y-4">
        {feedback && (
          <div className="flex items-center justify-between rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs">
            <span>{feedback}</span>
            <button type="button" onClick={() => setFeedback(null)}><X className="h-3.5 w-3.5 text-zinc-400" /></button>
          </div>
        )}
        {oneTimeSecret && (
          <div className="rounded border border-zinc-500 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 flex items-center justify-between">
            <span>{oneTimeSecret}</span>
            <button type="button" onClick={() => setOneTimeSecret(null)}><X className="h-3.5 w-3.5 text-zinc-400" /></button>
          </div>
        )}

        {!auth ? (
          <div className="rounded border border-zinc-800 bg-[#0d0d10] p-8 text-center space-y-3">
            <h1 className="text-base font-semibold">Ottune Pay Merchant Console</h1>
            <p className="text-xs text-zinc-400">Sign in with your Ottune Wallet account to onboard a sandbox merchant.</p>
            <Link href="/wallet/signin" className="inline-block rounded bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950">Sign in</Link>
          </div>
        ) : loading ? (
          <p className="py-12 text-center text-xs text-zinc-500">Loading merchant dashboard...</p>
        ) : !data?.registered || !dash ? (
          <form onSubmit={handleOnboard} className="mx-auto max-w-lg rounded border border-zinc-800 bg-[#0d0d10] p-6 space-y-3 text-xs">
            <h1 className="text-base font-semibold">Register Sandbox Merchant</h1>
            <p className="text-zinc-400">Accept eligible OTT compute credits using your shared Ottune Wallet ledger.</p>
            <input required placeholder="Business name" value={bizName} onChange={(e) => setBizName(e.target.value)} className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2" />
            <input required placeholder="Merchant display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2" />
            <input required type="email" placeholder="Contact email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2" />
            <input placeholder="Website URL (optional)" value={websiteUrl} onChange={(e) => setWebsiteUrl(e.target.value)} className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2" />
            <button type="submit" className="w-full rounded bg-zinc-100 py-2.5 font-semibold text-zinc-950 hover:bg-white">Create Sandbox Merchant</button>
          </form>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <Card label="Merchant Balance" value={`${formatCredits(dash.walletBalanceCredits)} OTT`} sub={dash.merchant.walletPublicId} />
              <Card label="Total Volume" value={`${formatCredits(dash.totalVolumeCredits)} OTT`} sub={`${dash.successfulCount} settled`} />
              <Card label="Pending" value={String(dash.pendingCount)} sub="awaiting auth/capture" />
              <Card label="Refunds" value={`${formatCredits(dash.totalRefundedCredits)} OTT`} sub="returned to customers" />
              <Card label="Platform Fees" value={`${formatCredits(dash.totalFeesCredits)} OTT`} sub="2.00% sandbox default" />
              <Card label="Merchant Status" value={dash.merchant.status} sub={dash.merchant.merchantCode} />
            </div>

            <div className="flex flex-wrap gap-1 border-b border-zinc-800 text-xs">
              {([['tx', 'Transactions'], ['links', 'Payment Links'], ['keys', 'API Keys'], ['webhooks', 'Webhooks'], ['settlements', 'Settlements']] as const).map(([k, l]) => (
                <button key={k} type="button" onClick={() => setTab(k)} className={`border-b-2 px-3 py-2 font-medium ${tab === k ? 'border-zinc-100 text-zinc-100' : 'border-transparent text-zinc-500 hover:text-zinc-200'}`}>{l}</button>
              ))}
            </div>

            <div className="rounded border border-zinc-800 bg-[#0d0d10] p-4 text-xs overflow-x-auto">
              {tab === 'tx' && (
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr><th className="py-2 pr-3">Ref</th><th className="py-2 pr-3 text-right">Amount</th><th className="py-2 pr-3 text-right">Fee</th><th className="py-2 pr-3">Status</th><th className="py-2 text-right">Action</th></tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 tabular-nums">
                    {(data.transactions ?? []).map((t) => (
                      <tr key={t.id}>
                        <td className="py-2 pr-3 font-mono">{t.paymentReference}</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(t.amountCredits)} OTT</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(t.feeCredits)} OTT</td>
                        <td className="py-2 pr-3">{t.status}</td>
                        <td className="py-2 text-right">
                          {t.status === 'AUTHORIZED' ? (
                            <button type="button" onClick={() => void handleCapture(t.id)} className="rounded bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-950">Capture</button>
                          ) : (
                            <Link href={`/pay/checkout/${t.id}`} className="underline text-zinc-400">Checkout</Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {tab === 'links' && (
                <div className="space-y-4">
                  <form onSubmit={handleCreateLink} className="flex flex-wrap gap-2">
                    <input required placeholder="Product name" value={linkProduct} onChange={(e) => setLinkProduct(e.target.value)} className="rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5" />
                    <input required type="number" min={1} value={linkAmount} onChange={(e) => setLinkAmount(e.target.value)} className="w-28 rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5" />
                    <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950">Create Link</button>
                  </form>
                  <div className="space-y-1.5">
                    {(data.paymentLinks ?? []).map((l) => (
                      <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px]">
                        <span><strong>{l.productName}</strong> · {formatCredits(l.amountCredits)} OTT</span>
                        <a href={`/pay/p/${l.code}`} className="font-mono underline text-zinc-300">/pay/p/{l.code}</a>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'keys' && (
                <div className="space-y-3">
                  <button type="button" onClick={() => void handleCreateKey()} className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950">Generate New Sandbox Key</button>
                  {(data.apiKeys ?? []).map((k) => (
                    <div key={k.id} className="flex items-center justify-between rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px]">
                      <span><strong>{k.label}</strong> · <span className="font-mono text-zinc-400">{k.keyPrefix}...</span> · {k.active ? 'ACTIVE' : 'REVOKED'}</span>
                      {k.active && <button type="button" onClick={() => void handleRevokeKey(k.id)} className="rounded border border-zinc-700 px-2 py-0.5 text-[10px]">Revoke</button>}
                    </div>
                  ))}
                </div>
              )}

              {tab === 'webhooks' && (
                <div className="space-y-4">
                  <form onSubmit={handleAddWebhook} className="flex flex-wrap gap-2">
                    <input required type="url" placeholder="https://example.com/webhooks/ottune" value={whUrl} onChange={(e) => setWhUrl(e.target.value)} className="flex-1 min-w-[240px] rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5" />
                    <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950">Add Endpoint</button>
                  </form>
                  {(data.webhookEndpoints ?? []).map((ep) => (
                    <div key={ep.id} className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px] font-mono text-zinc-300">{ep.url}</div>
                  ))}
                  {(data.webhookDeliveries ?? []).length > 0 && (
                    <div className="text-[11px] text-zinc-400 space-y-1">
                      <p className="uppercase text-[10px] text-zinc-500">Recent Deliveries</p>
                      {(data.webhookDeliveries ?? []).map((d) => (
                        <div key={d.id} className="flex justify-between border-t border-zinc-900 py-1">
                          <span className="font-mono">{d.eventType}</span>
                          <span>{d.status}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'settlements' && (
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr><th className="py-2 pr-3">Settlement Ref</th><th className="py-2 pr-3 text-right">Gross</th><th className="py-2 pr-3 text-right">Fee</th><th className="py-2 pr-3 text-right">Net</th><th className="py-2 text-right">Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 tabular-nums">
                    {(data.settlements ?? []).map((s) => (
                      <tr key={s.id}>
                        <td className="py-2 pr-3 font-mono">{s.settlementReference}</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(s.grossCredits)} OTT</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(s.feeCredits)} OTT</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(s.netCredits)} OTT</td>
                        <td className="py-2 text-right">{s.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function Card({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded border border-zinc-800 bg-[#0d0d10] px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-1 truncate text-sm font-semibold tabular-nums text-zinc-100">{value}</div>
      <div className="truncate text-[10px] text-zinc-500">{sub}</div>
    </div>
  );
}
