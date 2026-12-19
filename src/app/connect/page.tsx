'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, ShieldCheck, Wallet, X } from 'lucide-react';
import { apiFetch, formatCredits, formatMinorCurrency } from '@/lib/api/client';
import type {
  ConnectAllocation,
  ConnectConversionQuote,
  ConnectCreditDenomination,
  ConnectModelRecord,
  ConnectProviderRecord,
  ConnectReconciliationReport,
  ConnectReserveRecord,
  ConnectSettlement,
  ConnectUsageType,
} from '@/lib/connect/types';

function formatUsdMicro(microUsd: number | null | undefined): string {
  if (microUsd === null || microUsd === undefined) return '—';
  return `$${(microUsd / 1_000_000).toFixed(microUsd < 10_000 ? 6 : 4)}`;
}

function formatUsdMicro2(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toFixed(2)}`;
}

export default function ConnectPage() {
  const [providers, setProviders] = useState<ConnectProviderRecord[]>([]);
  const [denomination, setDenomination] = useState<ConnectCreditDenomination | null>(null);
  const [disclaimer, setDisclaimer] = useState('');
  const [models, setModels] = useState<ConnectModelRecord[]>([]);
  const [allocations, setAllocations] = useState<ConnectAllocation[]>([]);
  const [settlements, setSettlements] = useState<ConnectSettlement[]>([]);
  const [authenticated, setAuthenticated] = useState(false);

  const [selectedProviderId, setSelectedProviderId] = useState('openrouter');
  const [selectedModelId, setSelectedModelId] = useState('or-sandbox-economy');
  const [creditsInput, setCreditsInput] = useState('100');
  const [usageType, setUsageType] = useState<ConnectUsageType>('STANDARD');
  const [activeQuote, setActiveQuote] = useState<ConnectConversionQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [allocating, setAllocating] = useState(false);

  const [activeTab, setActiveTab] = useState<'calculator' | 'providers' | 'pricing' | 'history' | 'admin'>('calculator');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Admin state (secret never hardcoded or persisted)
  const [adminSecret, setAdminSecret] = useState('');
  const [reserves, setReserves] = useState<ConnectReserveRecord[] | null>(null);
  const [lastRecon, setLastRecon] = useState<ConnectReconciliationReport | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const [pRes, mRes] = await Promise.all([
        apiFetch<{
          providers: ConnectProviderRecord[];
          denomination: ConnectCreditDenomination;
          disclaimer: string;
        }>('/api/connect/providers'),
        apiFetch<{ models: ConnectModelRecord[] }>('/api/connect/models'),
      ]);
      if (pRes.ok) {
        setProviders(pRes.data.providers);
        setDenomination(pRes.data.denomination);
        setDisclaimer(pRes.data.disclaimer);
      }
      if (mRes.ok) {
        setModels(mRes.data.models);
        if (mRes.data.models.length > 0 && !mRes.data.models.some((m) => m.id === selectedModelId)) {
          setSelectedModelId(mRes.data.models[0].id);
        }
      }

      const aRes = await apiFetch<{ allocations: ConnectAllocation[] }>('/api/connect/allocations');
      if (aRes.ok) {
        setAuthenticated(true);
        setAllocations(aRes.data.allocations);
        const sRes = await apiFetch<{ settlements: ConnectSettlement[] }>('/api/connect/settlements');
        if (sRes.ok) setSettlements(sRes.data.settlements);
      } else {
        setAuthenticated(false);
        setAllocations([]);
        setSettlements([]);
      }
    } finally {
      setRefreshing(false);
    }
  }, [selectedModelId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleGenerateQuote(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setActiveQuote(null);
    if (!authenticated) {
      setFeedback({ kind: 'err', text: 'Sign in with your Ottune Wallet account to request quotes.' });
      return;
    }
    const creditsAmount = Number(creditsInput);
    if (!Number.isInteger(creditsAmount) || creditsAmount <= 0) {
      setFeedback({ kind: 'err', text: 'Enter a positive integer credit amount.' });
      return;
    }
    setQuoting(true);
    try {
      const res = await apiFetch<{ quote: ConnectConversionQuote }>('/api/connect/quotes', {
        method: 'POST',
        body: JSON.stringify({
          providerId: selectedProviderId,
          modelId: selectedModelId,
          creditsAmount,
          usageType,
          redemptionMethod: 'SANDBOX_ALLOCATION',
        }),
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.message });
      } else {
        setActiveQuote(res.data.quote);
        setFeedback({ kind: 'ok', text: `Verified quote ${res.data.quote.quoteReference} generated.` });
      }
    } finally {
      setQuoting(false);
    }
  }

  async function handleConfirmAllocation() {
    if (!activeQuote) return;
    setFeedback(null);
    setAllocating(true);
    try {
      const idemKey = `connect-ui-${activeQuote.id}`;
      const res = await apiFetch<{
        allocation: ConnectAllocation;
        settlement: ConnectSettlement | null;
      }>('/api/connect/allocations', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify({ quoteId: activeQuote.id }),
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.message });
      } else {
        setFeedback({
          kind: 'ok',
          text: `Allocation ${res.data.allocation.allocationReference}: ${res.data.allocation.state}.`,
        });
        setActiveQuote(null);
        await loadData();
      }
    } finally {
      setAllocating(false);
    }
  }

  async function handleAdminAction(action: 'reserves' | 'sync' | 'reconcile') {
    if (!adminSecret.trim()) {
      setFeedback({ kind: 'err', text: 'Enter the server OTTUNE_ADMIN_SECRET header value.' });
      return;
    }
    setFeedback(null);
    setAdminBusy(true);
    try {
      const headers = { 'x-ottune-admin-secret': adminSecret.trim() };
      if (action === 'reserves') {
        const res = await apiFetch<{ reserves: ConnectReserveRecord[] }>('/api/connect/admin/reserves', { headers });
        if (!res.ok) setFeedback({ kind: 'err', text: res.message });
        else setReserves(res.data.reserves);
      } else if (action === 'sync') {
        const res = await apiFetch<{ message: string }>('/api/connect/admin/pricing/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify({ providerId: 'openrouter' }),
        });
        if (!res.ok) setFeedback({ kind: 'err', text: res.message });
        else {
          setFeedback({ kind: 'ok', text: res.data.message });
          await loadData();
        }
      } else {
        const res = await apiFetch<{ report: ConnectReconciliationReport }>('/api/connect/admin/reconcile', {
          method: 'POST',
          headers,
          body: JSON.stringify({ environment: 'SANDBOX' }),
        });
        if (!res.ok) setFeedback({ kind: 'err', text: res.message });
        else {
          setLastRecon(res.data.report);
          setFeedback({ kind: 'ok', text: `Reconciliation complete: ${res.data.report.status}.` });
        }
      }
    } finally {
      setAdminBusy(false);
    }
  }

  const selectedProvider = providers.find((p) => p.id === selectedProviderId) ?? null;

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4">
          <div className="flex items-center gap-5">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
              <span className="text-sm">Ottune</span>
              <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                Connect
              </span>
            </Link>
            <nav className="hidden sm:flex items-center gap-1 text-xs">
              <Link href="/wallet" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">
                Wallet
              </Link>
              <Link href="/exchange" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">
                Exchange
              </Link>
              <Link href="/connect" className="rounded bg-zinc-100 px-2.5 py-1.5 font-medium text-zinc-950">
                Connect
              </Link>
            </nav>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="hidden md:inline-block rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
              Universal Compute Pricing · Sandbox
            </span>
            <button
              type="button"
              onClick={() => void loadData(true)}
              className="inline-flex h-8 w-8 items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              aria-label="Refresh Connect data"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            {authenticated ? (
              <Link href="/wallet" className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 px-2.5 font-medium hover:bg-zinc-900">
                <Wallet className="h-3.5 w-3.5" />
                Wallet
              </Link>
            ) : (
              <Link href="/wallet/signin" className="inline-flex h-8 items-center rounded bg-zinc-100 px-3 font-medium text-zinc-950 hover:bg-white">
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 space-y-4">
        <div className="rounded border border-zinc-800 bg-zinc-950 px-4 py-3 text-xs text-zinc-400 space-y-1">
          <div className="flex items-center gap-2 text-zinc-200 font-medium">
            <ShieldCheck className="h-4 w-4" />
            <span>Universal Compute Credit Denomination ({denomination?.version || 'v1.0-sandbox'})</span>
          </div>
          <p>{denomination?.unitDenomination || '1 OTT = ₹1.00 sandbox contractual redemption value (distinct from Exchange market price).'}</p>
          <p className="text-[11px] text-zinc-500">{disclaimer}</p>
        </div>

        {feedback && (
          <div className="flex items-center justify-between rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100">
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss">
              <X className="h-3.5 w-3.5 text-zinc-400" />
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-zinc-800 text-xs">
          {(
            [
              ['calculator', 'Conversion & Allocate'],
              ['providers', `Providers (${providers.length})`],
              ['pricing', `Model Pricing (${models.length})`],
              ['history', `Allocations & Settlements (${allocations.length})`],
              ['admin', 'Admin & Reserves'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`border-b-2 px-3 py-2 font-medium transition-colors ${
                activeTab === id ? 'border-zinc-100 text-zinc-100' : 'border-transparent text-zinc-500 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Tab: Conversion Calculator & Allocation */}
        {activeTab === 'calculator' && (
          <div className="grid gap-4 lg:grid-cols-12">
            <form onSubmit={handleGenerateQuote} className="lg:col-span-5 rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-3 text-xs">
              <h2 className="font-semibold uppercase tracking-wider text-zinc-300">Request Verified Conversion Quote</h2>
              <div className="space-y-1">
                <label className="text-zinc-400" htmlFor="c-provider">Destination Provider</label>
                <select
                  id="c-provider"
                  value={selectedProviderId}
                  onChange={(e) => setSelectedProviderId(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} [{p.integrationStatus}]
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-zinc-400" htmlFor="c-model">Destination Model</label>
                <select
                  id="c-model"
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.providerId})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-zinc-400" htmlFor="c-qty">OTT Credits</label>
                  <input
                    id="c-qty"
                    type="number"
                    min={1}
                    step={1}
                    value={creditsInput}
                    onChange={(e) => setCreditsInput(e.target.value)}
                    className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-zinc-400" htmlFor="c-usage">Usage Profile</label>
                  <select
                    id="c-usage"
                    value={usageType}
                    onChange={(e) => setUsageType(e.target.value as ConnectUsageType)}
                    className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100"
                  >
                    <option value="STANDARD">Standard (3:1 in/out)</option>
                    <option value="CACHED_HEAVY">Cached Heavy</option>
                    <option value="REASONING">Reasoning</option>
                    <option value="BATCH">Batch</option>
                  </select>
                </div>
              </div>

              {selectedProvider && (
                <p className="rounded border border-zinc-800/80 bg-zinc-950 p-2.5 text-[11px] text-zinc-500">
                  {selectedProvider.transferRestrictions}
                </p>
              )}

              <button
                type="submit"
                disabled={quoting || !authenticated}
                className="w-full rounded bg-zinc-100 py-2.5 font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
              >
                {quoting ? 'Calculating...' : !authenticated ? 'Sign in to quote' : 'Generate Quote'}
              </button>
            </form>

            <div className="lg:col-span-7 rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-3 text-xs">
              <h2 className="font-semibold uppercase tracking-wider text-zinc-300">Quote Breakdown & Allocation</h2>
              {activeQuote ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 text-[11px]">
                    <Metric label="Quote Ref" value={activeQuote.quoteReference} />
                    <Metric label="Credits to Deduct" value={`${formatCredits(activeQuote.creditsAmount)} OTT`} />
                    <Metric label="Contractual Value" value={formatMinorCurrency(activeQuote.redemptionValueMinorInr)} />
                    <Metric label="Gross Budget (USD)" value={formatUsdMicro2(activeQuote.providerBudgetMicroUsd)} />
                    <Metric label="Est. Provider Cost" value={formatUsdMicro2(activeQuote.estimatedProviderCostMicroUsd)} />
                    <Metric
                      label="Fees + Buffers + Margin"
                      value={formatUsdMicro2(
                        activeQuote.processingFeeMicroUsd +
                          activeQuote.fxCostMicroUsd +
                          activeQuote.riskBufferMicroUsd +
                          activeQuote.platformMarginMicroUsd,
                      )}
                    />
                    <Metric label="Est. Input Tokens" value={formatCredits(activeQuote.estimatedInputTokens)} />
                    <Metric label="Est. Output Tokens" value={formatCredits(activeQuote.estimatedOutputTokens)} />
                    <Metric label="Expires At" value={new Date(activeQuote.expiresAt).toLocaleTimeString()} />
                  </div>
                  <p className="text-[11px] text-zinc-500">
                    Token estimates are non-guaranteed projections derived from immutable snapshot{' '}
                    <span className="font-mono text-zinc-300">{activeQuote.priceSnapshotId}</span>. Sandbox allocations do NOT fund external AI provider accounts.
                  </p>
                  <button
                    type="button"
                    disabled={allocating}
                    onClick={() => void handleConfirmAllocation()}
                    className="rounded bg-zinc-100 px-4 py-2 font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
                  >
                    {allocating ? 'Reserving & Settling...' : 'Confirm Sandbox Allocation'}
                  </button>
                </div>
              ) : (
                <div className="flex h-44 items-center justify-center rounded border border-zinc-800/80 bg-zinc-950 text-[11px] text-zinc-600">
                  Generate a quote to inspect exact provider cost, fees, FX buffer, platform margin, and estimated tokens.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab: Providers */}
        {activeTab === 'providers' && (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3 text-xs">
            {providers.map((p) => (
              <div key={p.id} className="rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <strong className="text-sm text-zinc-100">{p.displayName}</strong>
                  <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                    {p.integrationStatus}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  Environment: {p.environment} · Sync: {p.pricingSyncStatus} · Deposit:{' '}
                  {p.creditDepositSupported ? 'Yes' : 'No'}
                </p>
                <p className="text-[11px] text-zinc-500">{p.transferRestrictions}</p>
                <div className="pt-1 border-t border-zinc-800 space-y-1 text-[10px] text-zinc-400">
                  {p.capabilities.map((c) => (
                    <div key={c.capabilityKey} className="flex justify-between">
                      <span>{c.capabilityKey}</span>
                      <span className={c.supported ? 'text-zinc-200' : 'text-zinc-600'}>{c.mode}</span>
                    </div>
                  ))}
                </div>
                <div className="flex gap-3 pt-1 text-[11px] text-zinc-400">
                  <a href={p.docsUrl} target="_blank" rel="noreferrer" className="underline hover:text-zinc-100">
                    Docs
                  </a>
                  {p.pricingDocsUrl && (
                    <a href={p.pricingDocsUrl} target="_blank" rel="noreferrer" className="underline hover:text-zinc-100">
                      Pricing
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Tab: Model Pricing Explorer */}
        {activeTab === 'pricing' && (
          <div className="rounded border border-zinc-800 bg-[#0d0d10] overflow-x-auto p-4">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="py-2 pr-3">Model</th>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3 text-right">Input / 1M</th>
                  <th className="py-2 pr-3 text-right">Output / 1M</th>
                  <th className="py-2 pr-3 text-right">Cached / 1M</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 text-right">Expires</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900 tabular-nums">
                {models.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 pr-3 text-zinc-200">{m.displayName}</td>
                    <td className="py-2 pr-3 text-zinc-400">{m.providerId}</td>
                    <td className="py-2 pr-3 text-right">{formatUsdMicro(m.latestPrice?.inputPricePer1mMicroUsd)}</td>
                    <td className="py-2 pr-3 text-right">{formatUsdMicro(m.latestPrice?.outputPricePer1mMicroUsd)}</td>
                    <td className="py-2 pr-3 text-right">{formatUsdMicro(m.latestPrice?.cachedInputPricePer1mMicroUsd)}</td>
                    <td className="py-2 pr-3 text-zinc-400">{m.latestPrice?.sourceType || '—'}</td>
                    <td className="py-2 text-right text-zinc-500">
                      {m.latestPrice ? new Date(m.latestPrice.expiresAt).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab: Allocations & Settlements */}
        {activeTab === 'history' && (
          <div className="space-y-4">
            <div className="rounded border border-zinc-800 bg-[#0d0d10] overflow-x-auto p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">Allocations</h3>
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3">Reference</th>
                    <th className="py-2 pr-3">Provider</th>
                    <th className="py-2 pr-3 text-right">Credits</th>
                    <th className="py-2 pr-3 text-right">Budget</th>
                    <th className="py-2 pr-3">State</th>
                    <th className="py-2 text-right">External Ref</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900 tabular-nums">
                  {allocations.length > 0 ? (
                    allocations.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 font-mono text-zinc-300">{a.allocationReference}</td>
                        <td className="py-2 pr-3 text-zinc-400">{a.providerId}</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(a.creditsAmount)} OTT</td>
                        <td className="py-2 pr-3 text-right">{formatUsdMicro2(a.providerBudgetMicroUsd)}</td>
                        <td className="py-2 pr-3 text-zinc-200">{a.state}</td>
                        <td className="py-2 text-right font-mono text-zinc-500">{a.externalSettlementRef || '—'}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-zinc-600">
                        {authenticated ? 'No allocations yet.' : 'Sign in to view allocations.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {settlements.length > 0 && (
              <div className="rounded border border-zinc-800 bg-[#0d0d10] overflow-x-auto p-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">Settlement Receipts</h3>
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="py-2 pr-3">Settlement Ref</th>
                      <th className="py-2 pr-3">Mode</th>
                      <th className="py-2 pr-3 text-right">Credits</th>
                      <th className="py-2 pr-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 tabular-nums">
                    {settlements.map((s) => (
                      <tr key={s.id}>
                        <td className="py-2 pr-3 font-mono text-zinc-300">{s.settlementReference}</td>
                        <td className="py-2 pr-3 text-zinc-400">{s.settlementMode}</td>
                        <td className="py-2 pr-3 text-right">{formatCredits(s.creditsAmount)} OTT</td>
                        <td className="py-2 text-zinc-200">{s.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Tab: Admin & Reserves */}
        {activeTab === 'admin' && (
          <div className="rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-4 text-xs">
            <h2 className="font-semibold uppercase tracking-wider text-zinc-300">Administrative Pricing & Reserve Dashboard</h2>
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                placeholder="OTTUNE_ADMIN_SECRET"
                value={adminSecret}
                onChange={(e) => setAdminSecret(e.target.value)}
                className="rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-zinc-100"
              />
              <button
                type="button"
                disabled={adminBusy}
                onClick={() => void handleAdminAction('reserves')}
                className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-900 disabled:opacity-40"
              >
                Load Reserves
              </button>
              <button
                type="button"
                disabled={adminBusy}
                onClick={() => void handleAdminAction('sync')}
                className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-900 disabled:opacity-40"
              >
                Sync OpenRouter Pricing
              </button>
              <button
                type="button"
                disabled={adminBusy}
                onClick={() => void handleAdminAction('reconcile')}
                className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950 hover:bg-white disabled:opacity-40"
              >
                Run Reconciliation
              </button>
            </div>

            {reserves && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="py-2 pr-3">Env</th>
                      <th className="py-2 pr-3">Provider</th>
                      <th className="py-2 pr-3 text-right">Verified Reserve</th>
                      <th className="py-2 pr-3 text-right">Reserved</th>
                      <th className="py-2 pr-3 text-right">Settled</th>
                      <th className="py-2 pr-3 text-right">Fee Revenue</th>
                      <th className="py-2 text-right">Suspended</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 tabular-nums">
                    {reserves.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2 pr-3 text-zinc-300">{r.environment}</td>
                        <td className="py-2 pr-3 text-zinc-400">{r.providerId || 'GLOBAL'}</td>
                        <td className="py-2 pr-3 text-right">{formatUsdMicro2(r.verifiedReserveMicroUsd)}</td>
                        <td className="py-2 pr-3 text-right">{formatUsdMicro2(r.reservedObligationMicroUsd)}</td>
                        <td className="py-2 pr-3 text-right">{formatUsdMicro2(r.settledObligationMicroUsd)}</td>
                        <td className="py-2 pr-3 text-right">{formatUsdMicro2(r.platformFeeRevenueMicroUsd)}</td>
                        <td className="py-2 text-right">{r.redemptionsSuspended ? 'YES' : 'NO'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {lastRecon && (
              <div className="rounded border border-zinc-800 bg-zinc-950 p-3 text-[11px] text-zinc-300">
                Status: <strong>{lastRecon.status}</strong> · Outstanding: {formatCredits(lastRecon.outstandingCredits)} OTT · Escrow: {formatCredits(lastRecon.escrowCreditsLedger)} OTT · Unreconciled: {lastRecon.unreconciledCount}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-zinc-800 bg-zinc-950 p-2.5">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-1 truncate font-medium tabular-nums text-zinc-100">{value}</div>
    </div>
  );
}
