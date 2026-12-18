'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BrowserQRCodeReader } from '@zxing/browser';
import { ArrowLeft, Camera, QrCode } from 'lucide-react';
import { WalletShell } from '@/components/wallet/WalletShell';
import { apiFetch } from '@/lib/api/client';
import { parseOttuneQrPayload } from '@/lib/qr';
import type { UserProfile } from '@/lib/types';

export default function ScanQrPage() {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/wallet').then((res) => {
      if (!res.ok && res.code === 'UNAUTHORIZED') {
        router.push('/wallet/signin');
        return;
      }
      if (res.ok) setProfile(res.data.profile);
    });
  }, [router]);

  useEffect(() => {
    if (!cameraActive || !videoRef.current) return;
    let cancelled = false;
    const reader = new BrowserQRCodeReader();
    let controls: { stop: () => void } | undefined;

    reader
      .decodeFromVideoDevice(undefined, videoRef.current, (result) => {
        if (cancelled || !result) return;
        const parsed = parseOttuneQrPayload(result.getText());
        if (parsed) {
          controls?.stop();
          const amt = parsed.amount ? `&amount=${parsed.amount}` : '';
          router.push(`/wallet/send?address=${encodeURIComponent(parsed.address)}${amt}`);
        } else {
          setError('Scanned QR code is not a valid Ottune wallet address.');
        }
      })
      .then((c) => {
        controls = c;
      })
      .catch(() => {
        if (!cancelled) {
          setError('Camera access unavailable. Paste an Ottune QR payload or Wallet ID below.');
          setCameraActive(false);
        }
      });

    return () => {
      cancelled = true;
      controls?.stop();
    };
  }, [cameraActive, router]);

  function handleManualParse(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = parseOttuneQrPayload(manualInput);
    if (!parsed) {
      setError('Invalid Ottune QR payload or Wallet ID (expected OTT-XXXX-XXXX-XXXX).');
      return;
    }
    const amt = parsed.amount ? `&amount=${parsed.amount}` : '';
    router.push(`/wallet/send?address=${encodeURIComponent(parsed.address)}${amt}`);
  }

  return (
    <WalletShell profile={profile}>
      <div className="mx-auto max-w-md space-y-5">
        <Link
          href="/wallet/send"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-950 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to send
        </Link>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111113] p-6 space-y-5">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Scan Ottune QR</h1>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Scanning populates the recipient for your review. No transfer executes automatically.
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-950 aspect-square flex items-center justify-center">
            {cameraActive ? (
              <video ref={videoRef} className="h-full w-full object-cover" />
            ) : (
              <div className="text-center p-6 space-y-3">
                <QrCode className="mx-auto h-10 w-10 text-zinc-600" />
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setCameraActive(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-white text-zinc-950 px-4 py-2 text-xs font-medium"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Enable Camera Scanner
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleManualParse} className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-4">
            <label htmlFor="qrPayload" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Or paste Ottune QR URI / Wallet ID
            </label>
            <input
              id="qrPayload"
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="ottune://wallet/receive?address=OTT-..."
              className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#09090b] px-3 py-2 font-mono text-xs outline-none"
            />
            {error && (
              <div className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs">
                {error}
              </div>
            )}
            <button
              type="submit"
              className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 py-2 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              Continue to Transfer Review
            </button>
          </form>
        </div>
      </div>
    </WalletShell>
  );
}
