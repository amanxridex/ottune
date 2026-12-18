# Ottune Wallet V1 — Local Development & Deployment Guide

## Local Development

```powershell
cd c:\Users\User\blinkit\ottune
cp .env.example .env.local
npm install
npm test
npm run dev
```

Open `http://localhost:3000` for the hero screen and `http://localhost:3000/wallet` for Ottune Wallet.
Local development uses Node.js `node:sqlite` (`.data/ottune-wallet.sqlite`) with full ACID transactions and sandbox Razorpay webhook simulation.

## Supabase + Vercel Production Deployment

1. Create a Supabase project and run migrations in order:
   - `supabase/migrations/001_ottune_wallet_schema.sql`
   - `supabase/migrations/002_double_entry_ledger_functions.sql`
2. Configure Razorpay test-mode API keys and webhook URL (`https://<your-domain>/api/payments/webhook`).
3. Set all environment variables from `.env.example` in Vercel (keep `SUPABASE_SERVICE_ROLE_KEY`, `OTTUNE_SESSION_SECRET`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` server-only).
4. Deploy to Vercel (`vercel --prod`).
