import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#09090b] px-4 text-center text-zinc-100">
      <p className="text-xs uppercase tracking-widest text-zinc-500">404</p>
      <h1 className="mt-2 text-lg font-semibold">Page not found</h1>
      <p className="mt-1 text-xs text-zinc-400">
        The requested Ottune route does not exist.
      </p>
      <div className="mt-5 flex gap-2 text-xs">
        <Link href="/" className="rounded border border-zinc-800 px-3 py-1.5 hover:bg-zinc-900">
          Home
        </Link>
        <Link href="/wallet" className="rounded border border-zinc-800 px-3 py-1.5 hover:bg-zinc-900">
          Wallet
        </Link>
        <Link href="/exchange" className="rounded bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950 hover:bg-white">
          Exchange
        </Link>
      </div>
    </div>
  );
}
