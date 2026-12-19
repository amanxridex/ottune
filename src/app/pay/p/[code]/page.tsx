'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';

export default function PaymentLinkResolverPage() {
  const params = useParams<{ code: string }>();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = params?.code;
    if (!code) return;
    fetch(`/api/pay/links/${encodeURIComponent(code)}`, { method: 'POST' })
      .then((r) => r.json())
      .then((json) => {
        if (!json.ok) setError(json.error?.message || 'Payment link unavailable');
        else router.replace(json.data.checkoutUrl);
      })
      .catch(() => setError('Unable to open payment link'));
  }, [params, router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#09090b] px-4 text-zinc-100">
      <div className="max-w-sm rounded border border-zinc-800 bg-[#0d0d10] p-6 text-center text-xs space-y-2">
        {error ? (
          <>
            <p className="font-medium text-zinc-200">Payment Link Error</p>
            <p className="text-zinc-500">{error}</p>
          </>
        ) : (
          <p className="text-zinc-400">Preparing Ottune Pay checkout...</p>
        )}
      </div>
    </div>
  );
}
