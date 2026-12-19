'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, ShieldAlert, Wallet, X } from 'lucide-react';
import { apiFetch, formatCredits, formatMinorCurrency } from '@/lib/api/client';
import type {
  ExchangeAsset,
  ExchangeFeeRecord,
  ExchangeMarket,
  ExchangeOrder,
  ExchangeOrderBook,
  ExchangeOrderSide,
  ExchangeOrderType,
  ExchangePricePoint,
  ExchangeReconciliationReport,
  ExchangeSettlement,
  ExchangeTrade,
  ExchangeUserBalances,
} from '@/lib/exchange/types';

function computeFeeClient(grossMinor: number, feeBps: number): number {
  return Math.floor((grossMinor * feeBps + 5000) / 10000);
}

function formatPrice(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '—';
  return `₹${(minor / 100).toFixed(2)}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function ExchangePage() {
  const [markets, setMarkets] = useState<ExchangeMarket[]>([]);
  const [assets, setAssets] = useState<ExchangeAsset[]>([]);
  const [pricingNotice, setPricingNotice] = useState('');
  const [orderBook, setOrderBook] = useState<ExchangeOrderBook | null>(null);
  const [recentTrades, setRecentTrades] = useState<ExchangeTrade[]>([]);
  const [priceHistory, setPriceHistory] = useState<ExchangePricePoint[]>([]);
  const [authenticated, setAuthenticated] = useState(false);
  const [balances, setBalances] = useState<ExchangeUserBalances | null>(null);
  const [orders, setOrders] = useState<ExchangeOrder[]>([]);
  const [settlements, setSettlements] = useState<ExchangeSettlement[]>([]);
  const [reconciliation, setReconciliation] = useState<ExchangeReconciliationReport | null>(null);
  const [fees, setFees] = useState<ExchangeFeeRecord[]>([]);
  const [totalFeesPaidMinor, setTotalFeesPaidMinor] = useState(0);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<'open' | 'history' | 'settlements' | 'fees' | 'assets'>('open');

  // Order form state
  const [side, setSide] = useState<ExchangeOrderSide>('BUY');
  const [orderType, setOrderType] = useState<ExchangeOrderType>('LIMIT');
  const [quantityInput, setQuantityInput] = useState('100');
  const [priceInput, setPriceInput] = useState('1.00');
  const [slippageBpsInput, setSlippageBpsInput] = useState('500');
  const [submitting, setSubmitting] = useState(false);
  const [depositing, setDepositing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const activeMarket = markets[0] ?? null;
  const marketId = activeMarket?.id ?? 'OTT_SANDBOX-INR';

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const [mRes, obRes, trRes, phRes] = await Promise.all([
        apiFetch<{
          markets: ExchangeMarket[];
          assets: ExchangeAsset[];
          pricingNotice: string;
        }>('/api/exchange/markets'),
        apiFetch<ExchangeOrderBook>(`/api/exchange/orderbook?marketId=OTT_SANDBOX-INR`),
        apiFetch<{ trades: ExchangeTrade[] }>(`/api/exchange/trades?marketId=OTT_SANDBOX-INR&limit=40`),
        apiFetch<{ points: ExchangePricePoint[] }>(`/api/exchange/price-history?marketId=OTT_SANDBOX-INR&limit=100`),
      ]);

      if (mRes.ok) {
        setMarkets(mRes.data.markets);
        setAssets(mRes.data.assets);
        setPricingNotice(mRes.data.pricingNotice);
      }
      if (obRes.ok) setOrderBook(obRes.data);
      if (trRes.ok) setRecentTrades(trRes.data.trades);
      if (phRes.ok) setPriceHistory(phRes.data.points);

      const ordRes = await apiFetch<{
        orders: ExchangeOrder[];
        balances: ExchangeUserBalances;
      }>('/api/exchange/orders');

      if (ordRes.ok) {
        setAuthenticated(true);
        setOrders(ordRes.data.orders);
        setBalances(ordRes.data.balances);

        const [stlRes, feeRes] = await Promise.all([
          apiFetch<{
            settlements: ExchangeSettlement[];
            reconciliation: ExchangeReconciliationReport;
          }>('/api/exchange/settlements'),
          apiFetch<{ fees: ExchangeFeeRecord[]; totalPaidByUserMinor: number }>('/api/exchange/fees'),
        ]);
        if (stlRes.ok) {
          setSettlements(stlRes.data.settlements);
          setReconciliation(stlRes.data.reconciliation);
        }
        if (feeRes.ok) {
          setFees(feeRes.data.fees);
          setTotalFeesPaidMinor(feeRes.data.totalPaidByUserMinor);
        }
      } else {
        setAuthenticated(false);
        setBalances(null);
        setOrders([]);
        setSettlements([]);
        setFees([]);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => {
      void loadData();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  const parsedQty = useMemo(() => {
    const n = Number(quantityInput);
    return Number.isInteger(n) && n > 0 ? n : 0;
  }, [quantityInput]);

  const parsedPriceMinor = useMemo(() => {
    const n = Number(priceInput);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n * 100);
  }, [priceInput]);

  const feeBps = activeMarket
    ? side === 'BUY'
      ? activeMarket.buyerFeeBps
      : activeMarket.sellerFeeBps
    : 50;

  const previewRefPriceMinor =
    orderType === 'LIMIT'
      ? parsedPriceMinor
      : side === 'BUY'
        ? activeMarket?.bestAskMinor ?? 0
        : activeMarket?.bestBidMinor ?? 0;

  const previewGrossMinor = parsedQty * previewRefPriceMinor;
  const previewFeeMinor = computeFeeClient(previewGrossMinor, feeBps);
  const previewTotalMinor =
    side === 'BUY' ? previewGrossMinor + previewFeeMinor : Math.max(0, previewGrossMinor - previewFeeMinor);

  const openOrders = useMemo(
    () => orders.filter((o) => o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED'),
    [orders],
  );

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (!authenticated) {
      setFeedback({ kind: 'err', text: 'Sign in with your Ottune Wallet account to trade.' });
      return;
    }
    if (parsedQty <= 0) {
      setFeedback({ kind: 'err', text: 'Enter a positive integer credit quantity.' });
      return;
    }
    if (orderType === 'LIMIT' && parsedPriceMinor <= 0) {
      setFeedback({ kind: 'err', text: 'Enter a valid limit price.' });
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await apiFetch<{
        order: ExchangeOrder;
        trades: ExchangeTrade[];
        balances: ExchangeUserBalances;
      }>('/api/exchange/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          marketId,
          side,
          orderType,
          quantity: parsedQty,
          limitPriceMinor: orderType === 'LIMIT' ? parsedPriceMinor : null,
          maxSlippageBps: Math.max(0, Math.min(5000, Math.floor(Number(slippageBpsInput) || 0))),
        }),
      });

      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.message });
      } else {
        const filled = res.data.trades.length;
        setFeedback({
          kind: 'ok',
          text:
            filled > 0
              ? `Order ${res.data.order.orderReference}: ${res.data.order.status} (${filled} fill${filled === 1 ? '' : 's'}).`
              : `Order ${res.data.order.orderReference} placed (${res.data.order.status}).`,
        });
        await loadData();
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(orderId: string) {
    setFeedback(null);
    setCancellingId(orderId);
    try {
      const res = await apiFetch<{ order: ExchangeOrder }>(`/api/exchange/orders/${orderId}/cancel`, {
        method: 'POST',
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.message });
      } else {
        setFeedback({ kind: 'ok', text: `Cancelled ${res.data.order.orderReference}. Reserved balance released.` });
        await loadData();
      }
    } finally {
      setCancellingId(null);
    }
  }

  async function handleSandboxDeposit(amountMinor: number) {
    setFeedback(null);
    setDepositing(true);
    try {
      const res = await apiFetch<{ balances: ExchangeUserBalances }>('/api/exchange/sandbox-funds', {
        method: 'POST',
        body: JSON.stringify({ amountMinor }),
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.message });
      } else {
        setFeedback({
          kind: 'ok',
          text: `Added ${formatMinorCurrency(amountMinor)} simulated purchasing funds.`,
        });
        await loadData();
      }
    } finally {
      setDepositing(false);
    }
  }

  const chartSvg = useMemo(() => {
    if (priceHistory.length === 0) return null;
    const width = 480;
    const height = 100;
    const pad = 8;
    const prices = priceHistory.map((p) => p.priceMinor);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const span = maxP - minP || 1;
    const stepX = priceHistory.length > 1 ? (width - pad * 2) / (priceHistory.length - 1) : 0;

    const coords = priceHistory.map((p, idx) => {
      const x = priceHistory.length > 1 ? pad + idx * stepX : width / 2;
      const y = height - pad - ((p.priceMinor - minP) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    return { width, height, points: coords.join(' '), minP, maxP };
  }, [priceHistory]);

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4">
          <div className="flex items-center gap-5">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
              <span className="text-sm">Ottune</span>
              <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                Exchange
              </span>
            </Link>
            <nav className="hidden sm:flex items-center gap-1 text-xs">
              <Link href="/wallet" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">
                Wallet
              </Link>
              <Link href="/exchange" className="rounded bg-zinc-100 px-2.5 py-1.5 font-medium text-zinc-950">
                Exchange
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="hidden md:inline-block rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
              Sandbox Mode · Test Credits
            </span>
            <button
              type="button"
              onClick={() => void loadData(true)}
              className="inline-flex h-8 w-8 items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              aria-label="Refresh exchange data"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            {authenticated ? (
              <Link
                href="/wallet"
                className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 px-2.5 font-medium hover:bg-zinc-900"
              >
                <Wallet className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{balances?.walletId || 'Wallet'}</span>
              </Link>
            ) : (
              <Link
                href="/wallet/signin"
                className="inline-flex h-8 items-center rounded bg-zinc-100 px-3 font-medium text-zinc-950 hover:bg-white"
              >
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 space-y-4">
        {/* Market Suspension Banner */}
        {activeMarket && activeMarket.status !== 'ACTIVE' && (
          <div className="flex items-center gap-2 rounded border border-zinc-600 bg-zinc-900 px-3 py-2 text-xs text-zinc-200">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Market <strong>{activeMarket.id}</strong> is currently <strong>{activeMarket.status}</strong>.{' '}
              {activeMarket.suspensionReason || 'Trading is temporarily halted.'}
            </span>
          </div>
        )}

        {/* Top Stats Strip */}
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <StatCard label="Market" value={activeMarket?.id ?? 'OTT_SANDBOX-INR'} sub={activeMarket?.status ?? '—'} />
          <StatCard label="Latest Price" value={formatPrice(activeMarket?.latestPriceMinor)} sub="per OTT" />
          <StatCard label="Best Bid" value={formatPrice(activeMarket?.bestBidMinor)} sub="buy side" />
          <StatCard label="Best Ask" value={formatPrice(activeMarket?.bestAskMinor)} sub="sell side" />
          <StatCard
            label="24h Volume"
            value={activeMarket ? `${formatCredits(activeMarket.volume24hCredits)} OTT` : '—'}
            sub={activeMarket ? formatMinorCurrency(activeMarket.volume24hMinor) : '—'}
          />
          <StatCard
            label="Available / Locked OTT"
            value={balances ? formatCredits(balances.availableCredits) : '—'}
            sub={balances ? `${formatCredits(balances.lockedCredits)} in escrow` : 'Sign in'}
          />
          <StatCard
            label="Sandbox Funds"
            value={balances ? formatMinorCurrency(balances.availableFundsMinor) : '—'}
            sub={balances ? `${formatMinorCurrency(balances.lockedFundsMinor)} reserved` : 'Sign in'}
          />
        </section>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`flex items-center justify-between rounded border px-3 py-2 text-xs ${
              feedback.kind === 'ok'
                ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                : 'border-zinc-500 bg-zinc-950 text-zinc-200'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss">
              <X className="h-3.5 w-3.5 text-zinc-400" />
            </button>
          </div>
        )}

        {/* Main Trading Grid */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Order Form */}
          <div className="lg:col-span-4 rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Place Order</h2>
              <span className="text-[11px] text-zinc-500">Fee: {(feeBps / 100).toFixed(2)}%</span>
            </div>

            <div className="grid grid-cols-2 rounded border border-zinc-800 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSide('BUY')}
                className={`rounded-sm py-1.5 font-medium transition-colors ${
                  side === 'BUY' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Buy OTT
              </button>
              <button
                type="button"
                onClick={() => setSide('SELL')}
                className={`rounded-sm py-1.5 font-medium transition-colors ${
                  side === 'SELL' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Sell OTT
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setOrderType('LIMIT')}
                className={`rounded border py-1.5 font-medium ${
                  orderType === 'LIMIT'
                    ? 'border-zinc-400 bg-zinc-900 text-zinc-100'
                    : 'border-zinc-800 text-zinc-500 hover:text-zinc-200'
                }`}
              >
                Limit
              </button>
              <button
                type="button"
                onClick={() => setOrderType('MARKET')}
                className={`rounded border py-1.5 font-medium ${
                  orderType === 'MARKET'
                    ? 'border-zinc-400 bg-zinc-900 text-zinc-100'
                    : 'border-zinc-800 text-zinc-500 hover:text-zinc-200'
                }`}
              >
                Market
              </button>
            </div>

            <form onSubmit={handleSubmitOrder} className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-zinc-400" htmlFor="ex-qty">
                  Quantity (OTT credits)
                </label>
                <input
                  id="ex-qty"
                  type="number"
                  min={1}
                  step={1}
                  value={quantityInput}
                  onChange={(e) => setQuantityInput(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100 focus:border-zinc-500 focus:outline-none"
                />
              </div>

              {orderType === 'LIMIT' ? (
                <div className="space-y-1">
                  <label className="text-zinc-400" htmlFor="ex-price">
                    {side === 'BUY' ? 'Max Price per Credit (INR)' : 'Min Price per Credit (INR)'}
                  </label>
                  <input
                    id="ex-price"
                    type="number"
                    min={0.01}
                    step={0.01}
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100 focus:border-zinc-500 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="space-y-1">
                  <label className="text-zinc-400" htmlFor="ex-slip">
                    Max Slippage Protection (bps, 100 = 1%)
                  </label>
                  <input
                    id="ex-slip"
                    type="number"
                    min={0}
                    max={5000}
                    step={10}
                    value={slippageBpsInput}
                    onChange={(e) => setSlippageBpsInput(e.target.value)}
                    className="w-full rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100 focus:border-zinc-500 focus:outline-none"
                  />
                </div>
              )}

              <div className="space-y-1.5 rounded border border-zinc-800/80 bg-zinc-950 p-3 text-[11px]">
                <div className="flex justify-between text-zinc-400">
                  <span>{side === 'BUY' ? 'Estimated subtotal' : 'Gross proceeds'}</span>
                  <span className="tabular-nums text-zinc-200">
                    {previewRefPriceMinor > 0 ? formatMinorCurrency(previewGrossMinor) : '—'}
                  </span>
                </div>
                <div className="flex justify-between text-zinc-400">
                  <span>Exchange fee ({(feeBps / 100).toFixed(2)}%)</span>
                  <span className="tabular-nums text-zinc-200">
                    {previewRefPriceMinor > 0 ? formatMinorCurrency(previewFeeMinor) : '—'}
                  </span>
                </div>
                <div className="flex justify-between border-t border-zinc-800 pt-1.5 font-medium text-zinc-100">
                  <span>{side === 'BUY' ? 'Total reserved' : 'Expected net proceeds'}</span>
                  <span className="tabular-nums">
                    {previewRefPriceMinor > 0 ? formatMinorCurrency(previewTotalMinor) : '—'}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !authenticated || activeMarket?.status !== 'ACTIVE'}
                className="w-full rounded bg-zinc-100 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting
                  ? 'Submitting...'
                  : !authenticated
                    ? 'Sign in to trade'
                    : `${side === 'BUY' ? 'Place Buy' : 'Place Sell'} ${orderType === 'LIMIT' ? 'Limit' : 'Market'} Order`}
              </button>
            </form>

            {authenticated && (
              <div className="border-t border-zinc-800 pt-3 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-zinc-500">Sandbox funds helper</span>
                <button
                  type="button"
                  disabled={depositing}
                  onClick={() => void handleSandboxDeposit(100_000)}
                  className="rounded border border-zinc-700 px-2.5 py-1 text-zinc-200 hover:bg-zinc-900 disabled:opacity-40"
                >
                  {depositing ? 'Adding...' : '+ ₹1,000 Sandbox'}
                </button>
              </div>
            )}
          </div>

          {/* Order Book */}
          <div className="lg:col-span-4 rounded border border-zinc-800 bg-[#0d0d10] p-4 flex flex-col">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Order Book</h2>
              <span className="text-[11px] text-zinc-500">
                Spread: {orderBook?.spreadMinor !== null && orderBook?.spreadMinor !== undefined ? formatPrice(orderBook.spreadMinor) : '—'}
              </span>
            </div>

            <div className="grid grid-cols-3 pb-1.5 text-[10px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800">
              <span>Price (INR)</span>
              <span className="text-right">Qty (OTT)</span>
              <span className="text-right">Total (INR)</span>
            </div>

            {/* Asks (lowest ask closest to spread) */}
            <div className="flex-1 space-y-0.5 py-1.5 font-mono text-[11px] tabular-nums">
              {orderBook && orderBook.asks.length > 0 ? (
                [...orderBook.asks].reverse().slice(0, 8).map((lvl) => (
                  <button
                    key={`ask-${lvl.priceMinor}`}
                    type="button"
                    onClick={() => {
                      setOrderType('LIMIT');
                      setPriceInput((lvl.priceMinor / 100).toFixed(2));
                    }}
                    className="grid w-full grid-cols-3 rounded px-1 py-0.5 text-left hover:bg-zinc-900"
                  >
                    <span className="text-zinc-200">{formatPrice(lvl.priceMinor)}</span>
                    <span className="text-right text-zinc-400">{formatCredits(lvl.quantity)}</span>
                    <span className="text-right text-zinc-500">{formatMinorCurrency(lvl.totalMinor)}</span>
                  </button>
                ))
              ) : (
                <div className="py-4 text-center text-[11px] font-sans text-zinc-600">No open sell orders</div>
              )}
            </div>

            {/* Spread Divider */}
            <div className="my-1 flex items-center justify-between border-y border-zinc-800 bg-zinc-950 px-2 py-1.5 text-[11px]">
              <span className="text-zinc-500">Last</span>
              <span className="font-mono font-medium text-zinc-100">{formatPrice(activeMarket?.latestPriceMinor)}</span>
            </div>

            {/* Bids */}
            <div className="flex-1 space-y-0.5 py-1.5 font-mono text-[11px] tabular-nums">
              {orderBook && orderBook.bids.length > 0 ? (
                orderBook.bids.slice(0, 8).map((lvl) => (
                  <button
                    key={`bid-${lvl.priceMinor}`}
                    type="button"
                    onClick={() => {
                      setOrderType('LIMIT');
                      setPriceInput((lvl.priceMinor / 100).toFixed(2));
                    }}
                    className="grid w-full grid-cols-3 rounded px-1 py-0.5 text-left hover:bg-zinc-900"
                  >
                    <span className="text-zinc-100">{formatPrice(lvl.priceMinor)}</span>
                    <span className="text-right text-zinc-400">{formatCredits(lvl.quantity)}</span>
                    <span className="text-right text-zinc-500">{formatMinorCurrency(lvl.totalMinor)}</span>
                  </button>
                ))
              ) : (
                <div className="py-4 text-center text-[11px] font-sans text-zinc-600">No open buy orders</div>
              )}
            </div>
          </div>

          {/* Price History & Recent Trades */}
          <div className="lg:col-span-4 rounded border border-zinc-800 bg-[#0d0d10] p-4 flex flex-col gap-4">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Executed Price History</h2>
                <span className="text-[11px] text-zinc-500">{priceHistory.length} points</span>
              </div>
              <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
                {chartSvg ? (
                  <div>
                    <svg viewBox={`0 0 ${chartSvg.width} ${chartSvg.height}`} className="h-24 w-full">
                      <polyline
                        fill="none"
                        stroke="#e4e4e7"
                        strokeWidth="1.75"
                        points={chartSvg.points}
                      />
                    </svg>
                    <div className="mt-1 flex justify-between text-[10px] text-zinc-500 tabular-nums">
                      <span>Low {formatPrice(chartSvg.minP)}</span>
                      <span>High {formatPrice(chartSvg.maxP)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-24 items-center justify-center text-[11px] text-zinc-600">
                    No executed trades yet
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">Recent Trades</h2>
              <div className="grid grid-cols-3 pb-1 text-[10px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800">
                <span>Price</span>
                <span className="text-right">Qty</span>
                <span className="text-right">Time</span>
              </div>
              <div className="max-h-52 overflow-y-auto divide-y divide-zinc-900 font-mono text-[11px] tabular-nums">
                {recentTrades.length > 0 ? (
                  recentTrades.map((t) => (
                    <div key={t.id} className="grid grid-cols-3 py-1.5">
                      <span className="text-zinc-100">{formatPrice(t.priceMinor)}</span>
                      <span className="text-right text-zinc-300">{formatCredits(t.quantity)}</span>
                      <span className="text-right text-zinc-500">{formatTime(t.executedAt)}</span>
                    </div>
                  ))
                ) : (
                  <div className="py-6 text-center font-sans text-[11px] text-zinc-600">
                    {loading ? 'Loading...' : 'No executed trades on this market yet'}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Bottom Management Panel */}
        <section className="rounded border border-zinc-800 bg-[#0d0d10]">
          <div className="flex flex-wrap items-center gap-1 border-b border-zinc-800 px-3 pt-2 text-xs">
            {(
              [
                ['open', `Open Orders (${openOrders.length})`],
                ['history', `Order History (${orders.length})`],
                ['settlements', `Settlements (${settlements.length})`],
                ['fees', `Fees (${formatMinorCurrency(totalFeesPaidMinor)})`],
                ['assets', `Asset Registry (${assets.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`border-b-2 px-3 py-2 font-medium transition-colors ${
                  activeTab === key
                    ? 'border-zinc-100 text-zinc-100'
                    : 'border-transparent text-zinc-500 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto p-4 text-xs">
            {(activeTab === 'open' || activeTab === 'history') && (
              <OrdersTable
                rows={activeTab === 'open' ? openOrders : orders}
                authenticated={authenticated}
                cancellingId={cancellingId}
                onCancel={handleCancel}
              />
            )}

            {activeTab === 'settlements' && (
              <div className="space-y-3">
                {reconciliation && (
                  <div className="flex flex-wrap gap-4 rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
                    <span>
                      Credits balanced:{' '}
                      <strong className="text-zinc-100">{reconciliation.creditsBalanced ? 'YES' : 'NO'}</strong>
                    </span>
                    <span>
                      Funds balanced:{' '}
                      <strong className="text-zinc-100">{reconciliation.fundsBalanced ? 'YES' : 'NO'}</strong>
                    </span>
                    <span>
                      Platform fees:{' '}
                      <strong className="text-zinc-100">
                        {formatMinorCurrency(reconciliation.totalExchangeFeesMinor)}
                      </strong>
                    </span>
                  </div>
                )}
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="py-2 pr-3">Settlement Ref</th>
                      <th className="py-2 pr-3">Trade Ref</th>
                      <th className="py-2 pr-3">Role</th>
                      <th className="py-2 pr-3 text-right">Qty</th>
                      <th className="py-2 pr-3 text-right">Price</th>
                      <th className="py-2 pr-3 text-right">Gross</th>
                      <th className="py-2 pr-3 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 tabular-nums">
                    {settlements.length > 0 ? (
                      settlements.map((s) => (
                        <tr key={s.id}>
                          <td className="py-2 pr-3 font-mono text-zinc-300">{s.settlementReference}</td>
                          <td className="py-2 pr-3 font-mono text-zinc-400">{s.tradeReference}</td>
                          <td className="py-2 pr-3 text-zinc-300">{s.role}</td>
                          <td className="py-2 pr-3 text-right">{formatCredits(s.quantity)} OTT</td>
                          <td className="py-2 pr-3 text-right">{formatPrice(s.priceMinor)}</td>
                          <td className="py-2 pr-3 text-right">{formatMinorCurrency(s.grossMinor)}</td>
                          <td className="py-2 pr-3 text-right text-zinc-200">{s.status}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-zinc-600">
                          {authenticated ? 'No settled trades yet.' : 'Sign in to view settlement receipts.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {activeTab === 'fees' && (
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3">Trade Ref</th>
                    <th className="py-2 pr-3">Market</th>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3 text-right">Rate</th>
                    <th className="py-2 pr-3 text-right">Fee</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900 tabular-nums">
                  {fees.length > 0 ? (
                    fees.map((f) => (
                      <tr key={f.id}>
                        <td className="py-2 pr-3 font-mono text-zinc-300">{f.tradeReference}</td>
                        <td className="py-2 pr-3 text-zinc-400">{f.marketId}</td>
                        <td className="py-2 pr-3 text-zinc-300">{f.feeRole}</td>
                        <td className="py-2 pr-3 text-right">{(f.feeBps / 100).toFixed(2)}%</td>
                        <td className="py-2 pr-3 text-right">{formatMinorCurrency(f.amountMinor, f.currency)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-zinc-600">
                        {authenticated ? 'No fees recorded yet.' : 'Sign in to view fee history.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {activeTab === 'assets' && (
              <div className="space-y-3">
                <p className="rounded border border-zinc-800 bg-zinc-950 p-3 text-[11px] text-zinc-400">
                  {pricingNotice ||
                    'OTT credits are standardized internal accounting units and do not represent a fixed ratio of raw OpenAI, Gemini, or Claude tokens.'}
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  {assets.map((a) => (
                    <div key={a.id} className="rounded border border-zinc-800 bg-zinc-950 p-3 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between">
                        <strong className="text-zinc-100">
                          {a.name} ({a.symbol})
                        </strong>
                        <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {a.status}
                        </span>
                      </div>
                      <p className="text-zinc-400">Issuer: {a.issuer}</p>
                      <p className="text-zinc-400">Unit: {a.unitDefinition}</p>
                      <p className="text-zinc-400">
                        Backing: {a.backingType} · Transferable: {a.transferable ? 'Yes' : 'No'} · Supply:{' '}
                        {formatCredits(a.availableSupply)}
                      </p>
                      <p className="text-zinc-500">{a.redemptionRestrictions}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded border border-zinc-800 bg-[#0d0d10] px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-1 truncate text-sm font-semibold tabular-nums text-zinc-100">{value}</div>
      <div className="truncate text-[10px] text-zinc-500">{sub}</div>
    </div>
  );
}

function OrdersTable({
  rows,
  authenticated,
  cancellingId,
  onCancel,
}: {
  rows: ExchangeOrder[];
  authenticated: boolean;
  cancellingId: string | null;
  onCancel: (id: string) => void;
}) {
  return (
    <table className="w-full text-left text-[11px]">
      <thead className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
        <tr>
          <th className="py-2 pr-3">Ref</th>
          <th className="py-2 pr-3">Side</th>
          <th className="py-2 pr-3">Type</th>
          <th className="py-2 pr-3 text-right">Limit</th>
          <th className="py-2 pr-3 text-right">Filled / Qty</th>
          <th className="py-2 pr-3">Status</th>
          <th className="py-2 text-right">Action</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-zinc-900 tabular-nums">
        {rows.length > 0 ? (
          rows.map((o) => {
            const canCancel = o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED';
            return (
              <tr key={o.id}>
                <td className="py-2 pr-3 font-mono text-zinc-300">{o.orderReference}</td>
                <td className="py-2 pr-3 font-medium text-zinc-200">{o.side}</td>
                <td className="py-2 pr-3 text-zinc-400">{o.orderType}</td>
                <td className="py-2 pr-3 text-right">{formatPrice(o.limitPriceMinor)}</td>
                <td className="py-2 pr-3 text-right">
                  {formatCredits(o.filledQuantity)} / {formatCredits(o.quantity)}
                </td>
                <td className="py-2 pr-3 text-zinc-300">{o.status}</td>
                <td className="py-2 text-right">
                  {canCancel ? (
                    <button
                      type="button"
                      disabled={cancellingId === o.id}
                      onClick={() => onCancel(o.id)}
                      className="rounded border border-zinc-700 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-900 disabled:opacity-40"
                    >
                      {cancellingId === o.id ? '...' : 'Cancel'}
                    </button>
                  ) : (
                    <span className="text-zinc-600">—</span>
                  )}
                </td>
              </tr>
            );
          })
        ) : (
          <tr>
            <td colSpan={7} className="py-6 text-center text-zinc-600">
              {authenticated ? 'No orders yet.' : 'Sign in to view and manage your orders.'}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
