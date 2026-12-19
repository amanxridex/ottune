'use client';

import React, { useCallback, useEffect, useState } from 'react';

export interface OttunePayButtonProps {
  checkoutUrl: string;
  label?: string;
  disabled?: boolean;
  className?: string;
  onBeforeRedirect?: () => void;
}

export function OttunePayButton({
  checkoutUrl,
  label = 'Pay with Ottune',
  disabled = false,
  className = '',
  onBeforeRedirect,
}: OttunePayButtonProps) {
  function handleClick() {
    if (disabled || !checkoutUrl) return;
    onBeforeRedirect?.();
    window.location.assign(checkoutUrl);
  }

  return (
    <button
      type="button"
      disabled={disabled || !checkoutUrl}
      onClick={handleClick}
      className={
        className ||
        'inline-flex items-center justify-center rounded bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40'
      }
    >
      {label}
    </button>
  );
}

export function CheckoutRedirect({ checkoutUrl }: { checkoutUrl: string }) {
  useEffect(() => {
    if (checkoutUrl) window.location.replace(checkoutUrl);
  }, [checkoutUrl]);

  return (
    <p role="status" className="text-xs text-zinc-400">
      Redirecting to Ottune hosted checkout...
    </p>
  );
}

export function PaymentStatus({ status }: { status: string }) {
  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-block rounded border border-zinc-700 px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-zinc-200"
    >
      {status}
    </span>
  );
}

export function useOttuneCheckout(createCheckout: () => Promise<{ checkoutUrl: string }>) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { checkoutUrl } = await createCheckout();
      window.location.assign(checkoutUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start checkout');
    } finally {
      setLoading(false);
    }
  }, [createCheckout]);

  return { start, loading, error };
}
