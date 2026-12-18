# Ottune Wallet V1 — Architecture

## Overview

Ottune Wallet is a centralized, double-entry ledger wallet for provider-independent AI compute credits (`OTT`).

- **Landing / Hero Screen (`/`)**: Preserved static hero screen (`src/app/page.tsx`, `src/styles/hero.css`) with the `Ottune Wallet` CTA linking directly to `/wallet`.
- **Wallet Application (`/wallet/*`)**: Next.js App Router + React + TypeScript + Tailwind CSS monochromatic financial UI (dark mode default, optional light mode).
- **Double-Entry Ledger**: Append-only `ledger_journals` and `ledger_entries` with immutability triggers, atomic transactions (`BEGIN IMMEDIATE` in local SQLite sandbox; `FOR UPDATE` row-level locking in PostgreSQL), and integer base-unit balances (`available_credits`, `pending_credits`).
- **Payment Provider Abstraction**: `src/lib/payments/provider.ts` wraps Razorpay test-mode order creation and HMAC-SHA256 signature verification.
- **Future Extensibility**: `Ottune Exchange`, `Ottune Pay`, `Ottune Connect`, and `Ottune SDK` can build directly on `ledger_accounts` (`USER_ASSET`, `SYSTEM_ESCROW`, `SYSTEM_FEE`) and `transactions` without modifying core wallet tables.
