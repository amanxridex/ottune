'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Code2, Terminal } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';

const TS_QUICKSTART = `import { Ottune } from '@ottune/sdk';

const ottune = new Ottune({
  apiKey: process.env.OTTUNE_SECRET_KEY!,
  baseUrl: process.env.OTTUNE_API_URL || 'http://localhost:3000',
});

const { paymentIntent, checkoutUrl } = await ottune.pay.create(
  { amountCredits: 250, description: 'Pro AI Bundle' },
  { idempotencyKey: 'order-123' },
);`;

const PY_QUICKSTART = `from ottune import Ottune

ottune = Ottune(
    api_key="ot_sbx_...",
    base_url="http://localhost:3000",
)

res = ottune.pay.create(
    amount_credits=250,
    description="Pro AI Bundle",
    idempotency_key="order-123",
)`;

const REACT_QUICKSTART = `import { OttunePayButton } from '@ottune/react';

export function BuyPack({ checkoutUrl }: { checkoutUrl: string }) {
  return <OttunePayButton checkoutUrl={checkoutUrl} label="Pay with Ottune" />;
}`;

const WEBHOOK_EXAMPLE = `const event = ottune.webhooks.constructEvent({
  rawBody,
  signature: req.headers['x-ottune-signature'],
  timestamp: Number(req.headers['x-ottune-timestamp']),
  secret: process.env.OTTUNE_WEBHOOK_SECRET!,
});

if (event.type === 'payment.captured') {
  // Verify event.data.status === 'CAPTURED' and fulfill idempotently
}`;

export default function DevelopersPage() {
  const [pgAmount, setPgAmount] = useState('100');
  const [pgDesc, setPgDesc] = useState('Sandbox Playground Test');
  const [pgOutput, setPgOutput] = useState<string>('');
  const [pgBusy, setPgBusy] = useState(false);

  async function runPlayground(action: 'create' | 'balance' | 'providers') {
    setPgBusy(true);
    setPgOutput('');
    try {
      let res;
      if (action === 'create') {
        res = await apiFetch('/api/v1/pay/payment-intents', {
          method: 'POST',
          body: JSON.stringify({
            amountCredits: Number(pgAmount) || 100,
            description: pgDesc,
            idempotencyKey: `pg-${Date.now()}`,
          }),
        });
      } else if (action === 'balance') {
        res = await apiFetch('/api/v1/pay/balance');
      } else {
        res = await apiFetch('/api/connect/providers');
      }
      setPgOutput(JSON.stringify(res, null, 2));
    } finally {
      setPgBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <div className="flex items-center gap-5">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <img src="/ottune-logo.png" alt="Ottune" className="h-6 w-6 rounded" />
              <span className="text-sm">Ottune</span>
              <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-zinc-400">
                Developers
              </span>
            </Link>
            <nav className="hidden sm:flex items-center gap-1 text-xs">
              <Link href="/wallet" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Wallet</Link>
              <Link href="/exchange" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Exchange</Link>
              <Link href="/connect" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Connect</Link>
              <Link href="/pay" className="rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100">Pay</Link>
              <Link href="/developers" className="rounded bg-zinc-100 px-2.5 py-1.5 font-medium text-zinc-950">SDK</Link>
            </nav>
          </div>
          <Link href="/demo-studio" className="rounded border border-zinc-700 px-3 py-1.5 text-xs hover:bg-zinc-900">
            Open Demo Studio
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 space-y-8">
        <section className="space-y-2">
          <div className="inline-flex items-center gap-2 rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
            <Code2 className="h-3.5 w-3.5" />
            Ottune SDK V1 · Sandbox Developer Infrastructure
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Build with Ottune</h1>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Integrate Ottune Pay checkout, merchant balances, refunds, signed webhooks, and read-only Connect pricing across TypeScript, Python, and React. Package names (<code className="text-zinc-200">@ottune/sdk</code>, <code className="text-zinc-200">@ottune/react</code>, <code className="text-zinc-200">ottune</code>) are provisional and not yet published to npm or PyPI.
          </p>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <CodeCard title="TypeScript SDK (Server)" subtitle="packages/sdk-typescript" code={TS_QUICKSTART} />
          <CodeCard title="Python SDK (Server)" subtitle="packages/sdk-python" code={PY_QUICKSTART} />
          <CodeCard title="React SDK (Browser-Safe)" subtitle="packages/sdk-react" code={REACT_QUICKSTART} />
          <CodeCard title="Signed Webhook Verification" subtitle="HMAC-SHA256 + 300s Replay Protection" code={WEBHOOK_EXAMPLE} />
        </section>

        {/* Safe Authenticated Sandbox API Playground */}
        <section className="rounded border border-zinc-800 bg-[#0d0d10] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-zinc-300" />
              <h2 className="text-sm font-semibold">Sandbox API Playground</h2>
            </div>
            <span className="text-[11px] text-zinc-500">Uses your signed-in merchant session. Never exposes secret keys.</span>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            <input
              type="number"
              min={1}
              value={pgAmount}
              onChange={(e) => setPgAmount(e.target.value)}
              className="w-28 rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5"
              aria-label="Amount OTT"
            />
            <input
              type="text"
              value={pgDesc}
              onChange={(e) => setPgDesc(e.target.value)}
              className="min-w-[200px] flex-1 rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5"
              aria-label="Description"
            />
            <button
              type="button"
              disabled={pgBusy}
              onClick={() => void runPlayground('create')}
              className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              Create Payment Intent
            </button>
            <button
              type="button"
              disabled={pgBusy}
              onClick={() => void runPlayground('balance')}
              className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-900 disabled:opacity-40"
            >
              Get Balance
            </button>
            <button
              type="button"
              disabled={pgBusy}
              onClick={() => void runPlayground('providers')}
              className="rounded border border-zinc-700 px-3 py-1.5 hover:bg-zinc-900 disabled:opacity-40"
            >
              List Connect Providers
            </button>
          </div>

          {pgOutput && (
            <pre className="max-h-72 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
              {pgOutput}
            </pre>
          )}
        </section>

        {/* Reference Docs & Error Codes */}
        <section className="grid gap-4 md:grid-cols-2 text-xs">
          <div className="rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-2">
            <h3 className="font-semibold uppercase tracking-wider text-zinc-300">Common Error Codes</h3>
            <ul className="space-y-1 text-[11px] text-zinc-400">
              <li><code className="text-zinc-200">UNAUTHORIZED (401)</code> — Invalid, expired, or revoked API key.</li>
              <li><code className="text-zinc-200">FORBIDDEN (403)</code> — Missing scope or cross-merchant access.</li>
              <li><code className="text-zinc-200">IDEMPOTENCY_CONFLICT (409)</code> — Reused key with different payload.</li>
              <li><code className="text-zinc-200">INVALID_STATE (409)</code> — Duplicate capture or invalid transition.</li>
              <li><code className="text-zinc-200">REFUND_EXCEEDS_REMAINING (422)</code> — Refund exceeds remaining amount.</li>
              <li><code className="text-zinc-200">UNSAFE_WEBHOOK_URL (400)</code> — Blocked by SSRF validation.</li>
            </ul>
          </div>
          <div className="rounded border border-zinc-800 bg-[#0d0d10] p-4 space-y-2">
            <h3 className="font-semibold uppercase tracking-wider text-zinc-300">Integration Status & Specs</h3>
            <ul className="space-y-1 text-[11px] text-zinc-400">
              <li>OpenAPI 3.1 Spec: <code className="text-zinc-200">docs/openapi.yaml</code></li>
              <li>TypeScript SDK: <code className="text-zinc-200">packages/sdk-typescript</code> (sandbox ready)</li>
              <li>Python SDK: <code className="text-zinc-200">packages/sdk-python</code> (sandbox ready)</li>
              <li>React SDK: <code className="text-zinc-200">packages/sdk-react</code> (browser-safe)</li>
              <li>Webhook Worker: <code className="text-zinc-200">src/lib/pay/webhook-worker.ts</code></li>
              <li>Changelog: <strong className="text-zinc-200">v1.0.0</strong> — Initial sandbox release.</li>
            </ul>
          </div>
        </section>
      </main>
    </div>
  );
}

function CodeCard({ title, subtitle, code }: { title: string; subtitle: string; code: string }) {
  return (
    <div className="rounded border border-zinc-800 bg-[#0d0d10] overflow-hidden">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px]">
        <strong className="text-zinc-200">{title}</strong>
        <span className="text-zinc-500">{subtitle}</span>
      </div>
      <pre className="overflow-x-auto bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
        {code}
      </pre>
    </div>
  );
}
