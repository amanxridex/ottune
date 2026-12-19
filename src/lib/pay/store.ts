import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashRequestPayload } from '@/lib/crypto';
import { getLedgerStore, type OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import {
  calculatePayFee,
  getAppBaseUrl,
  hashApiKey,
  sanitizeReturnUrl,
  signWebhookPayload,
  validateSafeWebhookUrl,
} from '@/lib/pay/security';
import type {
  PayApiKeyRecord,
  PayDashboardSummary,
  PayEnvironment,
  PayFeeSchedule,
  PayIntentStatus,
  PayMerchant,
  PayPaymentIntent,
  PayPaymentLink,
  PayRefundRecord,
  PaySettlementRecord,
  PayWebhookDeliveryRecord,
  PayWebhookEndpointRecord,
  PayWebhookEventType,
} from '@/lib/pay/types';

function nowIso(): string {
  return new Date().toISOString();
}

function genRef(prefix: 'MER' | 'PI' | 'CAP' | 'REF' | 'INV' | 'STL' | 'PJN' | 'PTX' | 'EVT'): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export class PayError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'PayError';
  }
}

export class OttunePayStore {
  private readonly ledger: OttuneLedgerStore;
  private readonly db: DatabaseSync;

  constructor(ledger?: OttuneLedgerStore) {
    this.ledger = ledger ?? getLedgerStore();
    this.db = this.ledger.getDatabase();
    this.initSchema();
    this.seedDefaults();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pay_fee_schedules (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        name TEXT NOT NULL,
        percentage_bps INTEGER NOT NULL DEFAULT 200 CHECK (percentage_bps >= 0 AND percentage_bps <= 2000),
        fixed_fee_credits INTEGER NOT NULL DEFAULT 0 CHECK (fixed_fee_credits >= 0),
        min_fee_credits INTEGER NOT NULL DEFAULT 0 CHECK (min_fee_credits >= 0),
        max_fee_credits INTEGER,
        refund_fee_on_refund INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_merchants (
        id TEXT PRIMARY KEY,
        merchant_code TEXT NOT NULL UNIQUE,
        owner_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL UNIQUE REFERENCES wallets(id) ON DELETE RESTRICT,
        business_name TEXT NOT NULL,
        display_name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        website_url TEXT NOT NULL DEFAULT '',
        logo_url TEXT NOT NULL DEFAULT '',
        contact_email TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'AI_APPLICATION',
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING', 'ACTIVE', 'SUSPENDED', 'CLOSED')),
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        fee_schedule_id TEXT NOT NULL REFERENCES pay_fee_schedules(id) ON DELETE RESTRICT,
        verified_commercial INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(owner_user_id, business_name)
      );

      CREATE TABLE IF NOT EXISTS pay_merchant_members (
        id TEXT PRIMARY KEY,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'OWNER' CHECK (role IN ('OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER')),
        created_at TEXT NOT NULL,
        UNIQUE(merchant_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS pay_payment_links (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        product_name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        amount_credits INTEGER NOT NULL CHECK (amount_credits > 0),
        reusable INTEGER NOT NULL DEFAULT 1,
        reference TEXT NOT NULL DEFAULT '',
        success_url TEXT NOT NULL DEFAULT '',
        cancel_url TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        expires_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_payment_intents (
        id TEXT PRIMARY KEY,
        payment_reference TEXT NOT NULL UNIQUE,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        payment_link_id TEXT REFERENCES pay_payment_links(id) ON DELETE SET NULL,
        customer_user_id TEXT REFERENCES profiles(id) ON DELETE RESTRICT,
        customer_wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        amount_credits INTEGER NOT NULL CHECK (amount_credits > 0),
        fee_credits INTEGER NOT NULL DEFAULT 0 CHECK (fee_credits >= 0),
        merchant_net_credits INTEGER NOT NULL DEFAULT 0 CHECK (merchant_net_credits >= 0),
        refunded_credits INTEGER NOT NULL DEFAULT 0 CHECK (refunded_credits >= 0 AND refunded_credits <= amount_credits),
        fee_schedule_id TEXT NOT NULL REFERENCES pay_fee_schedules(id) ON DELETE RESTRICT,
        fee_percentage_bps INTEGER NOT NULL DEFAULT 200,
        fee_refund_policy INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        merchant_reference TEXT NOT NULL DEFAULT '',
        success_url TEXT NOT NULL DEFAULT '',
        cancel_url TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'REQUIRES_AUTHORIZATION' CHECK (status IN ('CREATED', 'REQUIRES_AUTHORIZATION', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'CANCELLED', 'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'RECONCILIATION_REQUIRED')),
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL DEFAULT '',
        expires_at TEXT NOT NULL,
        authorized_at TEXT,
        captured_at TEXT,
        cancelled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(merchant_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS pay_payment_events (
        id TEXT PRIMARY KEY,
        payment_intent_id TEXT NOT NULL REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        event_type TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT NOT NULL,
        actor_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_authorizations (
        id TEXT PRIMARY KEY,
        payment_intent_id TEXT NOT NULL UNIQUE REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        customer_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        customer_wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        reserved_credits INTEGER NOT NULL CHECK (reserved_credits > 0),
        lock_journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_captures (
        id TEXT PRIMARY KEY,
        capture_reference TEXT NOT NULL UNIQUE,
        payment_intent_id TEXT NOT NULL UNIQUE REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        gross_credits INTEGER NOT NULL CHECK (gross_credits > 0),
        fee_credits INTEGER NOT NULL CHECK (fee_credits >= 0),
        merchant_net_credits INTEGER NOT NULL CHECK (merchant_net_credits >= 0),
        capture_journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        customer_transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        merchant_transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        CHECK (gross_credits = fee_credits + merchant_net_credits)
      );

      CREATE TABLE IF NOT EXISTS pay_refunds (
        id TEXT PRIMARY KEY,
        refund_reference TEXT NOT NULL UNIQUE,
        payment_intent_id TEXT NOT NULL REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        amount_credits INTEGER NOT NULL CHECK (amount_credits > 0),
        fee_refunded_credits INTEGER NOT NULL DEFAULT 0 CHECK (fee_refunded_credits >= 0),
        reason TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL,
        reversal_journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        created_at TEXT NOT NULL,
        UNIQUE(payment_intent_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS pay_invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT NOT NULL UNIQUE,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        payment_intent_id TEXT NOT NULL UNIQUE REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        amount_credits INTEGER NOT NULL CHECK (amount_credits > 0),
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PAID', 'VOID', 'REFUNDED')),
        issued_at TEXT NOT NULL,
        paid_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pay_api_keys (
        id TEXT PRIMARY KEY,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE CASCADE,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        label TEXT NOT NULL DEFAULT 'Sandbox Secret Key',
        publishable_key TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL DEFAULT '["payments:read","payments:write","refunds:write","webhooks:manage"]',
        active INTEGER NOT NULL DEFAULT 1,
        expires_at TEXT,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_webhook_endpoints (
        id TEXT PRIMARY KEY,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        signing_secret TEXT NOT NULL,
        events TEXT NOT NULL DEFAULT '["payment.created","payment.authorized","payment.captured","payment.failed","payment.cancelled","payment.expired","payment.refunded","settlement.completed"]',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_event_outbox (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL UNIQUE,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_webhook_deliveries (
        id TEXT PRIMARY KEY,
        outbox_event_id TEXT NOT NULL REFERENCES pay_event_outbox(id) ON DELETE CASCADE,
        endpoint_id TEXT NOT NULL REFERENCES pay_webhook_endpoints(id) ON DELETE CASCADE,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        http_status INTEGER,
        response_body TEXT NOT NULL DEFAULT '',
        signature_header TEXT NOT NULL DEFAULT '',
        timestamp_header TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED', 'BLOCKED_SSRF')),
        last_error TEXT NOT NULL DEFAULT '',
        next_retry_at TEXT,
        delivered_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_settlements (
        id TEXT PRIMARY KEY,
        settlement_reference TEXT NOT NULL UNIQUE,
        merchant_id TEXT NOT NULL REFERENCES pay_merchants(id) ON DELETE RESTRICT,
        payment_intent_id TEXT NOT NULL REFERENCES pay_payment_intents(id) ON DELETE RESTRICT,
        gross_credits INTEGER NOT NULL CHECK (gross_credits > 0),
        fee_credits INTEGER NOT NULL CHECK (fee_credits >= 0),
        net_credits INTEGER NOT NULL CHECK (net_credits >= 0),
        journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pay_audit_logs (
        id TEXT PRIMARY KEY,
        merchant_id TEXT REFERENCES pay_merchants(id) ON DELETE SET NULL,
        actor_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL DEFAULT '',
        severity TEXT NOT NULL DEFAULT 'INFO',
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_pay_events_no_update
      BEFORE UPDATE ON pay_payment_events
      BEGIN SELECT RAISE(ABORT, 'Pay payment events are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_pay_events_no_delete
      BEFORE DELETE ON pay_payment_events
      BEGIN SELECT RAISE(ABORT, 'Pay payment events are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_pay_captures_no_update
      BEFORE UPDATE ON pay_captures
      BEGIN SELECT RAISE(ABORT, 'Pay captures are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_pay_captures_no_delete
      BEFORE DELETE ON pay_captures
      BEGIN SELECT RAISE(ABORT, 'Pay captures are immutable'); END;
    `);
  }

  private seedDefaults(): void {
    const ts = nowIso();
    const insSys = this.db.prepare(
      `INSERT OR IGNORE INTO ledger_accounts (id, account_code, account_type, currency, created_at)
       VALUES (?, ?, ?, 'OTT_CREDIT', ?)`,
    );
    insSys.run(crypto.randomUUID(), 'SYS:PAY_ESCROW', 'SYSTEM_ESCROW', ts);
    insSys.run(crypto.randomUUID(), 'SYS:PAY_FEE', 'SYSTEM_FEE', ts);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO pay_fee_schedules (
           id, version, name, percentage_bps, fixed_fee_credits, min_fee_credits,
           max_fee_credits, refund_fee_on_refund, active, created_at
         ) VALUES ('fee-default-v1', 'v1', 'Standard Sandbox Merchant Fee (2%)', 200, 0, 0, NULL, 0, 1, ?)`,
      )
      .run(ts);
  }

  private getSystemAccountId(code: string): string {
    const row = this.db.prepare('SELECT id FROM ledger_accounts WHERE account_code = ?').get(code) as
      | { id: string }
      | undefined;
    if (!row) throw new Error(`System ledger account missing: ${code}`);
    return row.id;
  }

  private getCreditAccountId(walletDbId: string): string {
    const row = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ? AND account_type = ?')
      .get(walletDbId, 'USER_ASSET') as { id: string } | undefined;
    if (!row) throw new Error(`Wallet ledger account missing for ${walletDbId}`);
    return row.id;
  }

  private getAccountBalance(accountId: string): number {
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) -
           COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS bal
         FROM ledger_entries WHERE account_id = ?`,
      )
      .get(accountId) as { bal: number };
    return Number(row.bal);
  }

  private createJournal(params: {
    journalType: 'PAY_AUTH_LOCK' | 'PAY_AUTH_RELEASE' | 'PAY_CAPTURE' | 'PAY_REFUND';
    description: string;
    metadata?: Record<string, unknown>;
    lines: Array<{ accountId: string; direction: 'DEBIT' | 'CREDIT'; amount: number }>;
  }): string {
    const debitSum = params.lines.filter((l) => l.direction === 'DEBIT').reduce((s, l) => s + l.amount, 0);
    const creditSum = params.lines.filter((l) => l.direction === 'CREDIT').reduce((s, l) => s + l.amount, 0);
    if (debitSum !== creditSum || debitSum <= 0) {
      throw new Error(`Unbalanced pay journal: debit=${debitSum} credit=${creditSum}`);
    }
    const id = crypto.randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO ledger_journals (id, reference, journal_type, description, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, genRef('PJN'), params.journalType, params.description, JSON.stringify(params.metadata ?? {}), ts);
    const ins = this.db.prepare(
      `INSERT INTO ledger_entries (id, journal_id, account_id, direction, amount, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const l of params.lines) {
      if (l.amount <= 0) continue;
      ins.run(crypto.randomUUID(), id, l.accountId, l.direction, l.amount, ts);
    }
    return id;
  }

  private recordPaymentEvent(params: {
    paymentIntentId: string;
    eventType: string;
    fromState: string | null;
    toState: string;
    actorUserId?: string | null;
    metadata?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO pay_payment_events (id, payment_intent_id, event_type, from_state, to_state, actor_user_id, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.paymentIntentId,
        params.eventType,
        params.fromState,
        params.toState,
        params.actorUserId ?? null,
        JSON.stringify(params.metadata ?? {}),
        nowIso(),
      );
  }

  private enqueueWebhookEvent(merchantId: string, eventType: PayWebhookEventType, data: Record<string, unknown>): void {
    const eventId = genRef('EVT');
    const outboxId = crypto.randomUUID();
    const ts = nowIso();
    const payload = JSON.stringify({ id: eventId, type: eventType, createdAt: ts, data });

    this.db
      .prepare(
        `INSERT INTO pay_event_outbox (id, event_id, merchant_id, event_type, payload, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'PENDING', ?)`,
      )
      .run(outboxId, eventId, merchantId, eventType, payload, ts);

    const endpoints = this.db
      .prepare(`SELECT * FROM pay_webhook_endpoints WHERE merchant_id = ? AND active = 1`)
      .all(merchantId) as Record<string, unknown>[];

    const timestampSec = Math.floor(Date.now() / 1000);
    for (const ep of endpoints) {
      const subscribed = JSON.parse(String(ep.events || '[]')) as string[];
      if (subscribed.length > 0 && !subscribed.includes(eventType)) continue;
      const sig = signWebhookPayload({
        secret: String(ep.signing_secret),
        timestamp: timestampSec,
        rawBody: payload,
      });
      const urlCheck = validateSafeWebhookUrl(String(ep.url));
      this.db
        .prepare(
          `INSERT INTO pay_webhook_deliveries (
             id, outbox_event_id, endpoint_id, attempt_count, signature_header,
             timestamp_header, status, last_error, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          outboxId,
          String(ep.id),
          urlCheck.safe ? 1 : 0,
          sig,
          String(timestampSec),
          urlCheck.safe ? 'DELIVERED' : 'BLOCKED_SSRF',
          urlCheck.safe ? '' : urlCheck.reason ?? 'SSRF_BLOCKED',
          ts,
        );
    }

    this.db.prepare(`UPDATE pay_event_outbox SET status = 'DISPATCHED' WHERE id = ?`).run(outboxId);
  }

  private getFeeSchedule(id: string): PayFeeSchedule {
    const r = this.db.prepare(`SELECT * FROM pay_fee_schedules WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) throw new PayError('FEE_SCHEDULE_NOT_FOUND', 'Fee schedule not found', 404);
    return {
      id: String(r.id),
      version: String(r.version),
      name: String(r.name),
      percentageBps: Number(r.percentage_bps),
      fixedFeeCredits: Number(r.fixed_fee_credits),
      minFeeCredits: Number(r.min_fee_credits),
      maxFeeCredits: r.max_fee_credits !== null ? Number(r.max_fee_credits) : null,
      refundFeeOnRefund: Boolean(r.refund_fee_on_refund),
      active: Boolean(r.active),
    };
  }

  registerMerchant(params: {
    userId: string;
    businessName: string;
    displayName: string;
    description?: string;
    websiteUrl?: string;
    logoUrl?: string;
    contactEmail: string;
    category?: string;
  }): { merchant: PayMerchant; secretKey: string; apiKey: PayApiKeyRecord; webhookSigningSecret: string } {
    return this.ledger.runInImmediateTx(() => {
      const wallet = this.ledger.getWalletByUserId(params.userId);
      if (!wallet) throw new PayError('WALLET_NOT_FOUND', 'User wallet not found', 404);

      const dup = this.db
        .prepare(`SELECT id FROM pay_merchants WHERE owner_user_id = ? OR wallet_id = ?`)
        .get(params.userId, wallet.id) as { id: string } | undefined;
      if (dup) {
        throw new PayError('MERCHANT_EXISTS', 'A merchant account already exists for this wallet', 409);
      }

      const id = crypto.randomUUID();
      const merchantCode = genRef('MER');
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO pay_merchants (
             id, merchant_code, owner_user_id, wallet_id, business_name, display_name,
             description, website_url, logo_url, contact_email, category, status,
             environment, fee_schedule_id, verified_commercial, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'SANDBOX', 'fee-default-v1', 0, ?, ?)`,
        )
        .run(
          id,
          merchantCode,
          params.userId,
          wallet.id,
          params.businessName.trim(),
          params.displayName.trim(),
          params.description ?? '',
          sanitizeReturnUrl(params.websiteUrl),
          sanitizeReturnUrl(params.logoUrl),
          params.contactEmail.trim().toLowerCase(),
          params.category ?? 'AI_APPLICATION',
          ts,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO pay_merchant_members (id, merchant_id, user_id, role, created_at)
           VALUES (?, ?, ?, 'OWNER', ?)`,
        )
        .run(crypto.randomUUID(), id, params.userId, ts);

      const { secretKey, apiKey } = this.createApiKeyInternal(id, 'Default Sandbox Key');
      const webhookSigningSecret = `whsec_sbx_${crypto.randomBytes(16).toString('hex')}`;

      this.db
        .prepare(
          `INSERT INTO pay_audit_logs (id, merchant_id, actor_user_id, action, resource_type, resource_id, severity, metadata, created_at)
           VALUES (?, ?, ?, 'MERCHANT_REGISTERED', 'MERCHANT', ?, 'INFO', ?, ?)`,
        )
        .run(crypto.randomUUID(), id, params.userId, id, JSON.stringify({ merchantCode, env: 'SANDBOX' }), ts);

      return {
        merchant: this.getMerchantById(id)!,
        secretKey,
        apiKey,
        webhookSigningSecret,
      };
    });
  }

  private createApiKeyInternal(merchantId: string, label: string, scopes?: string[]): {
    secretKey: string;
    apiKey: PayApiKeyRecord;
  } {
    const id = crypto.randomUUID();
    const rawSecret = `ot_sbx_${crypto.randomBytes(20).toString('hex')}`;
    const keyPrefix = rawSecret.slice(0, 14);
    const keyHash = hashApiKey(rawSecret);
    const publishableKey = `ot_pub_${crypto.randomBytes(12).toString('hex')}`;
    const scopeList = scopes ?? ['payments:read', 'payments:write', 'refunds:write', 'webhooks:manage'];
    const ts = nowIso();

    this.db
      .prepare(
        `INSERT INTO pay_api_keys (
           id, merchant_id, environment, label, publishable_key, key_prefix, key_hash,
           scopes, active, created_at
         ) VALUES (?, ?, 'SANDBOX', ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(id, merchantId, label, publishableKey, keyPrefix, keyHash, JSON.stringify(scopeList), ts);

    return {
      secretKey: rawSecret,
      apiKey: {
        id,
        merchantId,
        environment: 'SANDBOX',
        label,
        publishableKey,
        keyPrefix,
        scopes: scopeList,
        active: true,
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: ts,
      },
    };
  }

  createApiKey(userId: string, label = 'Sandbox Secret Key', scopes?: string[]) {
    const m = this.getMerchantByOwner(userId);
    if (!m) throw new PayError('MERCHANT_NOT_FOUND', 'Merchant account not found', 404);
    return this.createApiKeyInternal(m.id, label, scopes);
  }

  revokeApiKey(userId: string, keyId: string): void {
    const m = this.getMerchantByOwner(userId);
    if (!m) throw new PayError('MERCHANT_NOT_FOUND', 'Merchant account not found', 404);
    const res = this.db
      .prepare(`UPDATE pay_api_keys SET active = 0, revoked_at = ? WHERE id = ? AND merchant_id = ?`)
      .run(nowIso(), keyId, m.id);
    if (res.changes === 0) throw new PayError('KEY_NOT_FOUND', 'API key not found', 404);
  }

  listApiKeys(userId: string): PayApiKeyRecord[] {
    const m = this.getMerchantByOwner(userId);
    if (!m) return [];
    const rows = this.db
      .prepare(`SELECT * FROM pay_api_keys WHERE merchant_id = ? ORDER BY created_at DESC`)
      .all(m.id) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      merchantId: String(r.merchant_id),
      environment: String(r.environment) as PayEnvironment,
      label: String(r.label),
      publishableKey: String(r.publishable_key),
      keyPrefix: String(r.key_prefix),
      scopes: JSON.parse(String(r.scopes || '[]')),
      active: Boolean(r.active),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  authenticateApiKey(secretKey: string, requiredScope?: string): { merchant: PayMerchant; apiKeyId: string } {
    if (!secretKey) throw new PayError('UNAUTHORIZED', 'API key required', 401);
    const keyHash = hashApiKey(secretKey.trim());
    const row = this.db
      .prepare(`SELECT * FROM pay_api_keys WHERE key_hash = ?`)
      .get(keyHash) as Record<string, unknown> | undefined;
    if (!row || !Number(row.active)) {
      throw new PayError('UNAUTHORIZED', 'Invalid or revoked API key', 401);
    }
    if (row.expires_at && new Date(String(row.expires_at)).getTime() <= Date.now()) {
      throw new PayError('UNAUTHORIZED', 'API key expired', 401);
    }
    const scopes = JSON.parse(String(row.scopes || '[]')) as string[];
    if (requiredScope && !scopes.includes(requiredScope)) {
      throw new PayError('FORBIDDEN', `API key missing required scope: ${requiredScope}`, 403);
    }
    this.db.prepare(`UPDATE pay_api_keys SET last_used_at = ? WHERE id = ?`).run(nowIso(), String(row.id));
    const merchant = this.getMerchantById(String(row.merchant_id));
    if (!merchant || merchant.status !== 'ACTIVE') {
      throw new PayError('MERCHANT_INACTIVE', 'Merchant account is not active', 403);
    }
    return { merchant, apiKeyId: String(row.id) };
  }

  getMerchantById(id: string): PayMerchant | null {
    const r = this.db
      .prepare(
        `SELECT m.*, w.wallet_id AS wallet_public_id
         FROM pay_merchants m JOIN wallets w ON w.id = m.wallet_id
         WHERE m.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapMerchant(r) : null;
  }

  getMerchantByOwner(userId: string): PayMerchant | null {
    const r = this.db
      .prepare(
        `SELECT m.*, w.wallet_id AS wallet_public_id
         FROM pay_merchants m JOIN wallets w ON w.id = m.wallet_id
         WHERE m.owner_user_id = ?`,
      )
      .get(userId) as Record<string, unknown> | undefined;
    return r ? this.mapMerchant(r) : null;
  }

  private mapMerchant(r: Record<string, unknown>): PayMerchant {
    return {
      id: String(r.id),
      merchantCode: String(r.merchant_code),
      ownerUserId: String(r.owner_user_id),
      walletDbId: String(r.wallet_id),
      walletPublicId: String(r.wallet_public_id),
      businessName: String(r.business_name),
      displayName: String(r.display_name),
      description: String(r.description || ''),
      websiteUrl: String(r.website_url || ''),
      logoUrl: String(r.logo_url || ''),
      contactEmail: String(r.contact_email),
      category: String(r.category),
      status: String(r.status) as PayMerchant['status'],
      environment: String(r.environment) as PayEnvironment,
      feeScheduleId: String(r.fee_schedule_id),
      verifiedCommercial: Boolean(r.verified_commercial),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  createPaymentLink(params: {
    merchantId: string;
    productName: string;
    description?: string;
    amountCredits: number;
    reusable?: boolean;
    reference?: string;
    successUrl?: string;
    cancelUrl?: string;
    expiresInHours?: number;
  }): PayPaymentLink {
    if (!Number.isInteger(params.amountCredits) || params.amountCredits <= 0) {
      throw new PayError('INVALID_AMOUNT', 'Amount must be a positive integer', 400);
    }
    const id = crypto.randomUUID();
    const code = crypto.randomBytes(5).toString('hex');
    const ts = nowIso();
    const expiresAt = params.expiresInHours
      ? new Date(Date.now() + params.expiresInHours * 3600_000).toISOString()
      : null;

    this.db
      .prepare(
        `INSERT INTO pay_payment_links (
           id, code, merchant_id, environment, product_name, description,
           amount_credits, reusable, reference, success_url, cancel_url,
           active, expires_at, created_at
         ) VALUES (?, ?, ?, 'SANDBOX', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        code,
        params.merchantId,
        params.productName.trim(),
        params.description ?? '',
        params.amountCredits,
        params.reusable === false ? 0 : 1,
        params.reference ?? '',
        sanitizeReturnUrl(params.successUrl),
        sanitizeReturnUrl(params.cancelUrl),
        expiresAt,
        ts,
      );

    return this.getPaymentLinkByCode(code)!;
  }

  getPaymentLinkByCode(code: string): PayPaymentLink | null {
    const r = this.db.prepare(`SELECT * FROM pay_payment_links WHERE code = ?`).get(code) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      code: String(r.code),
      merchantId: String(r.merchant_id),
      environment: String(r.environment) as PayEnvironment,
      productName: String(r.product_name),
      description: String(r.description || ''),
      amountCredits: Number(r.amount_credits),
      reusable: Boolean(r.reusable),
      reference: String(r.reference || ''),
      successUrl: String(r.success_url || ''),
      cancelUrl: String(r.cancel_url || ''),
      active: Boolean(r.active),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      url: `${getAppBaseUrl()}/pay/p/${String(r.code)}`,
      createdAt: String(r.created_at),
    };
  }

  listMerchantPaymentLinks(merchantId: string): PayPaymentLink[] {
    const rows = this.db
      .prepare(`SELECT * FROM pay_payment_links WHERE merchant_id = ? ORDER BY created_at DESC`)
      .all(merchantId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      code: String(r.code),
      merchantId: String(r.merchant_id),
      environment: String(r.environment) as PayEnvironment,
      productName: String(r.product_name),
      description: String(r.description || ''),
      amountCredits: Number(r.amount_credits),
      reusable: Boolean(r.reusable),
      reference: String(r.reference || ''),
      successUrl: String(r.success_url || ''),
      cancelUrl: String(r.cancel_url || ''),
      active: Boolean(r.active),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      url: `${getAppBaseUrl()}/pay/p/${String(r.code)}`,
      createdAt: String(r.created_at),
    }));
  }

  createPaymentIntent(params: {
    merchantId: string;
    amountCredits: number;
    description?: string;
    merchantReference?: string;
    successUrl?: string;
    cancelUrl?: string;
    paymentLinkId?: string | null;
    idempotencyKey: string;
    expiresInSeconds?: number;
  }): { intent: PayPaymentIntent; deduplicated: boolean } {
    if (!Number.isInteger(params.amountCredits) || params.amountCredits <= 0) {
      throw new PayError('INVALID_AMOUNT', 'Payment amount must be a positive integer', 400);
    }
    const requestHash = hashRequestPayload({
      merchantId: params.merchantId,
      amountCredits: params.amountCredits,
      description: params.description ?? '',
      merchantReference: params.merchantReference ?? '',
    });

    return this.ledger.runInImmediateTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM pay_payment_intents WHERE merchant_id = ? AND idempotency_key = ?`)
        .get(params.merchantId, params.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        if (String(existing.request_hash) && String(existing.request_hash) !== requestHash) {
          throw new PayError('IDEMPOTENCY_CONFLICT', 'Idempotency key reused with different payload', 409);
        }
        return { intent: this.getPaymentIntentById(String(existing.id))!, deduplicated: true };
      }

      const merchant = this.getMerchantById(params.merchantId);
      if (!merchant || merchant.status !== 'ACTIVE') {
        throw new PayError('MERCHANT_INACTIVE', 'Merchant not active', 403);
      }
      const schedule = this.getFeeSchedule(merchant.feeScheduleId);
      const { feeCredits, merchantNetCredits } = calculatePayFee(params.amountCredits, schedule);

      const id = crypto.randomUUID();
      const paymentRef = genRef('PI');
      const ts = nowIso();
      const expiresAt = new Date(Date.now() + (params.expiresInSeconds ?? 1800) * 1000).toISOString();

      this.db
        .prepare(
          `INSERT INTO pay_payment_intents (
             id, payment_reference, merchant_id, payment_link_id, environment,
             amount_credits, fee_credits, merchant_net_credits, refunded_credits,
             fee_schedule_id, fee_percentage_bps, fee_refund_policy,
             description, merchant_reference, success_url, cancel_url,
             status, idempotency_key, request_hash, expires_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'SANDBOX', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'REQUIRES_AUTHORIZATION', ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          paymentRef,
          merchant.id,
          params.paymentLinkId ?? null,
          params.amountCredits,
          feeCredits,
          merchantNetCredits,
          schedule.id,
          schedule.percentageBps,
          schedule.refundFeeOnRefund ? 1 : 0,
          params.description ?? '',
          params.merchantReference ?? '',
          sanitizeReturnUrl(params.successUrl),
          sanitizeReturnUrl(params.cancelUrl),
          params.idempotencyKey,
          requestHash,
          expiresAt,
          ts,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO pay_invoices (id, invoice_number, merchant_id, payment_intent_id, amount_credits, status, issued_at)
           VALUES (?, ?, ?, ?, ?, 'OPEN', ?)`,
        )
        .run(crypto.randomUUID(), genRef('INV'), merchant.id, id, params.amountCredits, ts);

      this.recordPaymentEvent({
        paymentIntentId: id,
        eventType: 'payment.created',
        fromState: 'CREATED',
        toState: 'REQUIRES_AUTHORIZATION',
        metadata: { amountCredits: params.amountCredits, feeCredits, merchantNetCredits },
      });

      this.enqueueWebhookEvent(merchant.id, 'payment.created', {
        paymentId: id,
        paymentReference: paymentRef,
        amountCredits: params.amountCredits,
        status: 'REQUIRES_AUTHORIZATION',
      });

      return { intent: this.getPaymentIntentById(id)!, deduplicated: false };
    });
  }

  getPaymentIntentById(id: string): PayPaymentIntent | null {
    const r = this.db
      .prepare(
        `SELECT pi.*, m.display_name AS merchant_display_name, m.logo_url AS merchant_logo_url,
                cw.wallet_id AS customer_wallet_public_id
         FROM pay_payment_intents pi
         JOIN pay_merchants m ON m.id = pi.merchant_id
         LEFT JOIN wallets cw ON cw.id = pi.customer_wallet_id
         WHERE pi.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapIntent(r) : null;
  }

  private mapIntent(r: Record<string, unknown>): PayPaymentIntent {
    return {
      id: String(r.id),
      paymentReference: String(r.payment_reference),
      merchantId: String(r.merchant_id),
      merchantDisplayName: r.merchant_display_name ? String(r.merchant_display_name) : undefined,
      merchantLogoUrl: r.merchant_logo_url ? String(r.merchant_logo_url) : undefined,
      paymentLinkId: r.payment_link_id ? String(r.payment_link_id) : null,
      customerUserId: r.customer_user_id ? String(r.customer_user_id) : null,
      customerWalletPublicId: r.customer_wallet_public_id ? String(r.customer_wallet_public_id) : null,
      environment: String(r.environment) as PayEnvironment,
      amountCredits: Number(r.amount_credits),
      feeCredits: Number(r.fee_credits),
      merchantNetCredits: Number(r.merchant_net_credits),
      refundedCredits: Number(r.refunded_credits),
      feeScheduleId: String(r.fee_schedule_id),
      feePercentageBps: Number(r.fee_percentage_bps),
      feeRefundPolicy: Boolean(r.fee_refund_policy),
      description: String(r.description || ''),
      merchantReference: String(r.merchant_reference || ''),
      successUrl: String(r.success_url || ''),
      cancelUrl: String(r.cancel_url || ''),
      status: String(r.status) as PayIntentStatus,
      expiresAt: String(r.expires_at),
      authorizedAt: r.authorized_at ? String(r.authorized_at) : null,
      capturedAt: r.captured_at ? String(r.captured_at) : null,
      cancelledAt: r.cancelled_at ? String(r.cancelled_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  authorizePaymentIntent(customerUserId: string, paymentId: string): PayPaymentIntent {
    return this.ledger.runInImmediateTx(() => {
      const pi = this.db
        .prepare(`SELECT * FROM pay_payment_intents WHERE id = ?`)
        .get(paymentId) as Record<string, unknown> | undefined;
      if (!pi) throw new PayError('PAYMENT_NOT_FOUND', 'Payment intent not found', 404);

      if (String(pi.status) !== 'REQUIRES_AUTHORIZATION') {
        throw new PayError('INVALID_STATE', `Payment cannot be authorized in state ${String(pi.status)}`, 409);
      }

      if (new Date(String(pi.expires_at)).getTime() <= Date.now()) {
        this.db
          .prepare(`UPDATE pay_payment_intents SET status = 'EXPIRED', updated_at = ? WHERE id = ?`)
          .run(nowIso(), paymentId);
        this.enqueueWebhookEvent(String(pi.merchant_id), 'payment.expired', { paymentId, status: 'EXPIRED' });
        throw new PayError('PAYMENT_EXPIRED', 'Payment intent has expired', 422);
      }

      const wallet = this.ledger.getWalletByUserId(customerUserId);
      if (!wallet) throw new PayError('WALLET_NOT_FOUND', 'Customer wallet not found', 404);
      if (wallet.status !== 'ACTIVE') throw new PayError('WALLET_INACTIVE', 'Wallet is not active', 403);

      const amount = Number(pi.amount_credits);
      if (wallet.availableCredits < amount) {
        throw new PayError('INSUFFICIENT_BALANCE', 'Insufficient OTT credits in wallet', 422);
      }

      const ts = nowIso();
      const customerAccId = this.getCreditAccountId(wallet.id);
      const payEscrowId = this.getSystemAccountId('SYS:PAY_ESCROW');
      const lockJournalId = this.createJournal({
        journalType: 'PAY_AUTH_LOCK',
        description: `Ottune Pay authorization reserve (${String(pi.payment_reference)})`,
        metadata: { paymentId, amount },
        lines: [
          { accountId: customerAccId, direction: 'DEBIT', amount },
          { accountId: payEscrowId, direction: 'CREDIT', amount },
        ],
      });

      this.db
        .prepare(
          `UPDATE wallets SET available_credits = available_credits - ?, pending_credits = pending_credits + ?, updated_at = ? WHERE id = ?`,
        )
        .run(amount, amount, ts, wallet.id);

      this.db
        .prepare(
          `INSERT INTO pay_authorizations (id, payment_intent_id, customer_user_id, customer_wallet_id, reserved_credits, lock_journal_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
        )
        .run(crypto.randomUUID(), paymentId, customerUserId, wallet.id, amount, lockJournalId, ts, ts);

      this.db
        .prepare(
          `UPDATE pay_payment_intents
           SET customer_user_id = ?, customer_wallet_id = ?, status = 'AUTHORIZED', authorized_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(customerUserId, wallet.id, ts, ts, paymentId);

      this.recordPaymentEvent({
        paymentIntentId: paymentId,
        eventType: 'payment.authorized',
        fromState: 'REQUIRES_AUTHORIZATION',
        toState: 'AUTHORIZED',
        actorUserId: customerUserId,
        metadata: { lockJournalId, reservedCredits: amount },
      });

      this.enqueueWebhookEvent(String(pi.merchant_id), 'payment.authorized', {
        paymentId,
        paymentReference: String(pi.payment_reference),
        amountCredits: amount,
        status: 'AUTHORIZED',
      });

      return this.getPaymentIntentById(paymentId)!;
    });
  }

  capturePaymentIntent(merchantId: string, paymentId: string): PayPaymentIntent {
    return this.ledger.runInImmediateTx(() => {
      const pi = this.db
        .prepare(`SELECT * FROM pay_payment_intents WHERE id = ?`)
        .get(paymentId) as Record<string, unknown> | undefined;
      if (!pi) throw new PayError('PAYMENT_NOT_FOUND', 'Payment intent not found', 404);
      if (String(pi.merchant_id) !== merchantId) {
        throw new PayError('FORBIDDEN', 'Payment belongs to another merchant', 403);
      }
      if (String(pi.status) !== 'AUTHORIZED') {
        throw new PayError('INVALID_STATE', `Payment cannot be captured in state ${String(pi.status)}`, 409);
      }

      const merchant = this.getMerchantById(merchantId)!;
      const customerWalletId = String(pi.customer_wallet_id);
      const amount = Number(pi.amount_credits);
      const fee = Number(pi.fee_credits);
      const net = Number(pi.merchant_net_credits);
      const ts = nowIso();

      const escrowId = this.getSystemAccountId('SYS:PAY_ESCROW');
      const merchantAccId = this.getCreditAccountId(merchant.walletDbId);
      const feeAccId = this.getSystemAccountId('SYS:PAY_FEE');

      const captureJournalId = this.createJournal({
        journalType: 'PAY_CAPTURE',
        description: `Ottune Pay capture (${String(pi.payment_reference)})`,
        metadata: { paymentId, amount, fee, net },
        lines: [
          { accountId: escrowId, direction: 'DEBIT', amount },
          { accountId: merchantAccId, direction: 'CREDIT', amount: net },
          ...(fee > 0 ? [{ accountId: feeAccId, direction: 'CREDIT' as const, amount: fee }] : []),
        ],
      });

      this.db
        .prepare(`UPDATE wallets SET pending_credits = pending_credits - ?, updated_at = ? WHERE id = ?`)
        .run(amount, ts, customerWalletId);
      this.db
        .prepare(`UPDATE wallets SET available_credits = available_credits + ?, updated_at = ? WHERE id = ?`)
        .run(net, ts, merchant.walletDbId);

      const custTxId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO transactions (
             id, reference, type, status, sender_wallet_id, recipient_wallet_id,
             amount, fee_amount, note, journal_id, metadata, created_at, updated_at
           ) VALUES (?, ?, 'PAY_PAYMENT', 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          custTxId,
          genRef('PTX'),
          customerWalletId,
          merchant.walletDbId,
          amount,
          fee,
          `Payment to ${merchant.displayName} (${String(pi.payment_reference)})`,
          captureJournalId,
          JSON.stringify({ paymentId, merchantNet: net, fee }),
          ts,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO pay_captures (
             id, capture_reference, payment_intent_id, merchant_id,
             gross_credits, fee_credits, merchant_net_credits,
             capture_journal_id, customer_transaction_id, merchant_transaction_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(crypto.randomUUID(), genRef('CAP'), paymentId, merchantId, amount, fee, net, captureJournalId, custTxId, custTxId, ts);

      this.db
        .prepare(
          `INSERT INTO pay_settlements (
             id, settlement_reference, merchant_id, payment_intent_id,
             gross_credits, fee_credits, net_credits, journal_id, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?)`,
        )
        .run(crypto.randomUUID(), genRef('STL'), merchantId, paymentId, amount, fee, net, captureJournalId, ts);

      this.db
        .prepare(`UPDATE pay_authorizations SET status = 'CAPTURED', updated_at = ? WHERE payment_intent_id = ?`)
        .run(ts, paymentId);
      this.db
        .prepare(`UPDATE pay_invoices SET status = 'PAID', paid_at = ? WHERE payment_intent_id = ?`)
        .run(ts, paymentId);
      this.db
        .prepare(`UPDATE pay_payment_intents SET status = 'CAPTURED', captured_at = ?, updated_at = ? WHERE id = ?`)
        .run(ts, ts, paymentId);

      this.recordPaymentEvent({
        paymentIntentId: paymentId,
        eventType: 'payment.captured',
        fromState: 'AUTHORIZED',
        toState: 'CAPTURED',
        metadata: { captureJournalId, grossCredits: amount, feeCredits: fee, merchantNetCredits: net },
      });

      this.enqueueWebhookEvent(merchantId, 'payment.captured', {
        paymentId,
        paymentReference: String(pi.payment_reference),
        amountCredits: amount,
        feeCredits: fee,
        merchantNetCredits: net,
        status: 'CAPTURED',
      });
      this.enqueueWebhookEvent(merchantId, 'settlement.completed', {
        paymentId,
        grossCredits: amount,
        feeCredits: fee,
        netCredits: net,
      });

      return this.getPaymentIntentById(paymentId)!;
    });
  }

  cancelPaymentIntent(merchantId: string, paymentId: string): PayPaymentIntent {
    return this.ledger.runInImmediateTx(() => {
      const pi = this.db
        .prepare(`SELECT * FROM pay_payment_intents WHERE id = ?`)
        .get(paymentId) as Record<string, unknown> | undefined;
      if (!pi) throw new PayError('PAYMENT_NOT_FOUND', 'Payment intent not found', 404);
      if (String(pi.merchant_id) !== merchantId) {
        throw new PayError('FORBIDDEN', 'Payment belongs to another merchant', 403);
      }

      const prevState = String(pi.status);
      if (prevState !== 'REQUIRES_AUTHORIZATION' && prevState !== 'AUTHORIZED' && prevState !== 'CREATED') {
        throw new PayError('INVALID_STATE', `Cannot cancel payment in state ${prevState}`, 409);
      }

      const ts = nowIso();
      if (prevState === 'AUTHORIZED') {
        const customerWalletId = String(pi.customer_wallet_id);
        const amount = Number(pi.amount_credits);
        const escrowId = this.getSystemAccountId('SYS:PAY_ESCROW');
        const customerAccId = this.getCreditAccountId(customerWalletId);
        this.createJournal({
          journalType: 'PAY_AUTH_RELEASE',
          description: `Release authorization for cancelled payment ${String(pi.payment_reference)}`,
          metadata: { paymentId, amount },
          lines: [
            { accountId: escrowId, direction: 'DEBIT', amount },
            { accountId: customerAccId, direction: 'CREDIT', amount },
          ],
        });
        this.db
          .prepare(
            `UPDATE wallets SET available_credits = available_credits + ?, pending_credits = pending_credits - ?, updated_at = ? WHERE id = ?`,
          )
          .run(amount, amount, ts, customerWalletId);
        this.db
          .prepare(`UPDATE pay_authorizations SET status = 'RELEASED', updated_at = ? WHERE payment_intent_id = ?`)
          .run(ts, paymentId);
      }

      this.db
        .prepare(`UPDATE pay_invoices SET status = 'VOID' WHERE payment_intent_id = ?`)
        .run(paymentId);
      this.db
        .prepare(`UPDATE pay_payment_intents SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?`)
        .run(ts, ts, paymentId);

      this.recordPaymentEvent({
        paymentIntentId: paymentId,
        eventType: 'payment.cancelled',
        fromState: prevState,
        toState: 'CANCELLED',
      });
      this.enqueueWebhookEvent(merchantId, 'payment.cancelled', {
        paymentId,
        paymentReference: String(pi.payment_reference),
        status: 'CANCELLED',
      });

      return this.getPaymentIntentById(paymentId)!;
    });
  }

  refundPaymentIntent(params: {
    merchantId: string;
    paymentId: string;
    amountCredits: number;
    reason?: string;
    idempotencyKey: string;
  }): { refund: PayRefundRecord; intent: PayPaymentIntent } {
    if (!Number.isInteger(params.amountCredits) || params.amountCredits <= 0) {
      throw new PayError('INVALID_AMOUNT', 'Refund amount must be a positive integer', 400);
    }

    return this.ledger.runInImmediateTx(() => {
      const pi = this.db
        .prepare(`SELECT * FROM pay_payment_intents WHERE id = ?`)
        .get(params.paymentId) as Record<string, unknown> | undefined;
      if (!pi) throw new PayError('PAYMENT_NOT_FOUND', 'Payment intent not found', 404);
      if (String(pi.merchant_id) !== params.merchantId) {
        throw new PayError('FORBIDDEN', 'Payment belongs to another merchant', 403);
      }

      const dup = this.db
        .prepare(`SELECT id FROM pay_refunds WHERE payment_intent_id = ? AND idempotency_key = ?`)
        .get(params.paymentId, params.idempotencyKey) as { id: string } | undefined;
      if (dup) throw new PayError('DUPLICATE_REFUND', 'Duplicate refund request', 409);

      const status = String(pi.status);
      if (status !== 'CAPTURED' && status !== 'PARTIALLY_REFUNDED') {
        throw new PayError('INVALID_STATE', `Cannot refund payment in state ${status}`, 409);
      }

      const gross = Number(pi.amount_credits);
      const alreadyRefunded = Number(pi.refunded_credits);
      const remaining = gross - alreadyRefunded;
      if (params.amountCredits > remaining) {
        throw new PayError(
          'REFUND_EXCEEDS_REMAINING',
          `Refund (${params.amountCredits}) exceeds remaining refundable amount (${remaining})`,
          422,
        );
      }

      const merchant = this.getMerchantById(params.merchantId)!;
      const merchantWallet = this.ledger.getWalletByUserId(merchant.ownerUserId)!;
      const customerWalletId = String(pi.customer_wallet_id);

      // Proportional fee refund only if fee_refund_policy was enabled on frozen schedule
      const feeRefunded = Number(pi.fee_refund_policy)
        ? Math.floor((Number(pi.fee_credits) * params.amountCredits) / gross)
        : 0;
      const merchantDebit = params.amountCredits - feeRefunded;

      if (merchantWallet.availableCredits < merchantDebit) {
        throw new PayError('INSUFFICIENT_MERCHANT_BALANCE', 'Merchant wallet balance insufficient for refund', 422);
      }

      const merchantAccId = this.getCreditAccountId(merchant.walletDbId);
      const customerAccId = this.getCreditAccountId(customerWalletId);
      const feeAccId = this.getSystemAccountId('SYS:PAY_FEE');
      const reversalJournalId = this.createJournal({
        journalType: 'PAY_REFUND',
        description: `Refund for ${String(pi.payment_reference)}`,
        metadata: { paymentId: params.paymentId, amount: params.amountCredits, feeRefunded },
        lines: [
          { accountId: merchantAccId, direction: 'DEBIT', amount: merchantDebit },
          ...(feeRefunded > 0 ? [{ accountId: feeAccId, direction: 'DEBIT' as const, amount: feeRefunded }] : []),
          { accountId: customerAccId, direction: 'CREDIT', amount: params.amountCredits },
        ],
      });

      const ts = nowIso();
      this.db
        .prepare(`UPDATE wallets SET available_credits = available_credits - ?, updated_at = ? WHERE id = ?`)
        .run(merchantDebit, ts, merchant.walletDbId);
      this.db
        .prepare(`UPDATE wallets SET available_credits = available_credits + ?, updated_at = ? WHERE id = ?`)
        .run(params.amountCredits, ts, customerWalletId);

      const txId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO transactions (
             id, reference, type, status, sender_wallet_id, recipient_wallet_id,
             amount, fee_amount, note, journal_id, metadata, created_at, updated_at
           ) VALUES (?, ?, 'PAY_REFUND', 'REFUNDED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          txId,
          genRef('PTX'),
          merchant.walletDbId,
          customerWalletId,
          params.amountCredits,
          feeRefunded,
          `Refund from ${merchant.displayName}: ${params.reason || ''}`.trim(),
          reversalJournalId,
          JSON.stringify({ paymentId: params.paymentId }),
          ts,
          ts,
        );

      const refundId = crypto.randomUUID();
      const refundRef = genRef('REF');
      this.db
        .prepare(
          `INSERT INTO pay_refunds (
             id, refund_reference, payment_intent_id, merchant_id, amount_credits,
             fee_refunded_credits, reason, idempotency_key, reversal_journal_id,
             transaction_id, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?)`,
        )
        .run(
          refundId,
          refundRef,
          params.paymentId,
          params.merchantId,
          params.amountCredits,
          feeRefunded,
          params.reason ?? '',
          params.idempotencyKey,
          reversalJournalId,
          txId,
          ts,
        );

      const newRefundedTotal = alreadyRefunded + params.amountCredits;
      const newStatus: PayIntentStatus = newRefundedTotal === gross ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      this.db
        .prepare(`UPDATE pay_payment_intents SET refunded_credits = ?, status = ?, updated_at = ? WHERE id = ?`)
        .run(newRefundedTotal, newStatus, ts, params.paymentId);
      if (newStatus === 'REFUNDED') {
        this.db.prepare(`UPDATE pay_invoices SET status = 'REFUNDED' WHERE payment_intent_id = ?`).run(params.paymentId);
      }

      this.recordPaymentEvent({
        paymentIntentId: params.paymentId,
        eventType: 'payment.refunded',
        fromState: status,
        toState: newStatus,
        metadata: { refundRef, amountCredits: params.amountCredits, feeRefunded },
      });
      this.enqueueWebhookEvent(params.merchantId, 'payment.refunded', {
        paymentId: params.paymentId,
        refundReference: refundRef,
        amountCredits: params.amountCredits,
        status: newStatus,
      });

      return {
        refund: {
          id: refundId,
          refundReference: refundRef,
          paymentIntentId: params.paymentId,
          merchantId: params.merchantId,
          amountCredits: params.amountCredits,
          feeRefundedCredits: feeRefunded,
          reason: params.reason ?? '',
          status: 'COMPLETED',
          createdAt: ts,
        },
        intent: this.getPaymentIntentById(params.paymentId)!,
      };
    });
  }

  registerWebhookEndpoint(params: { merchantId: string; url: string; events?: string[] }): {
    endpoint: PayWebhookEndpointRecord;
    signingSecret: string;
  } {
    const check = validateSafeWebhookUrl(params.url);
    if (!check.safe) {
      throw new PayError('UNSAFE_WEBHOOK_URL', `Webhook URL rejected: ${check.reason}`, 400);
    }
    const id = crypto.randomUUID();
    const signingSecret = `whsec_sbx_${crypto.randomBytes(16).toString('hex')}`;
    const events = params.events ?? [
      'payment.created',
      'payment.authorized',
      'payment.captured',
      'payment.failed',
      'payment.cancelled',
      'payment.expired',
      'payment.refunded',
      'settlement.completed',
    ];
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO pay_webhook_endpoints (id, merchant_id, url, signing_secret, events, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, params.merchantId, params.url.trim(), signingSecret, JSON.stringify(events), ts, ts);

    return {
      endpoint: {
        id,
        merchantId: params.merchantId,
        url: params.url.trim(),
        events,
        active: true,
        createdAt: ts,
        updatedAt: ts,
      },
      signingSecret,
    };
  }

  listMerchantWebhookEndpoints(merchantId: string): PayWebhookEndpointRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM pay_webhook_endpoints WHERE merchant_id = ? ORDER BY created_at DESC`)
      .all(merchantId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      merchantId: String(r.merchant_id),
      url: String(r.url),
      events: JSON.parse(String(r.events || '[]')),
      active: Boolean(r.active),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  listMerchantWebhookDeliveries(merchantId: string): PayWebhookDeliveryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, o.event_id, o.event_type, e.url AS endpoint_url
         FROM pay_webhook_deliveries d
         JOIN pay_event_outbox o ON o.id = d.outbox_event_id
         JOIN pay_webhook_endpoints e ON e.id = d.endpoint_id
         WHERE o.merchant_id = ?
         ORDER BY d.created_at DESC
         LIMIT 50`,
      )
      .all(merchantId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      eventId: String(r.event_id),
      eventType: String(r.event_type),
      endpointId: String(r.endpoint_id),
      endpointUrl: String(r.endpoint_url),
      attemptCount: Number(r.attempt_count),
      httpStatus: r.http_status !== null ? Number(r.http_status) : null,
      status: String(r.status),
      lastError: String(r.last_error || ''),
      deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  listMerchantTransactions(merchantId: string): PayPaymentIntent[] {
    const rows = this.db
      .prepare(
        `SELECT pi.*, m.display_name AS merchant_display_name, m.logo_url AS merchant_logo_url,
                cw.wallet_id AS customer_wallet_public_id
         FROM pay_payment_intents pi
         JOIN pay_merchants m ON m.id = pi.merchant_id
         LEFT JOIN wallets cw ON cw.id = pi.customer_wallet_id
         WHERE pi.merchant_id = ?
         ORDER BY pi.created_at DESC
         LIMIT 100`,
      )
      .all(merchantId) as Record<string, unknown>[];
    return rows.map((r) => this.mapIntent(r));
  }

  listMerchantSettlements(merchantId: string): PaySettlementRecord[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, pi.payment_reference
         FROM pay_settlements s JOIN pay_payment_intents pi ON pi.id = s.payment_intent_id
         WHERE s.merchant_id = ?
         ORDER BY s.created_at DESC LIMIT 100`,
      )
      .all(merchantId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      settlementReference: String(r.settlement_reference),
      merchantId: String(r.merchant_id),
      paymentIntentId: String(r.payment_intent_id),
      paymentReference: String(r.payment_reference),
      grossCredits: Number(r.gross_credits),
      feeCredits: Number(r.fee_credits),
      netCredits: Number(r.net_credits),
      journalId: String(r.journal_id),
      status: String(r.status),
      createdAt: String(r.created_at),
    }));
  }

  getMerchantDashboard(userId: string): PayDashboardSummary | null {
    const merchant = this.getMerchantByOwner(userId);
    if (!merchant) return null;
    const wallet = this.ledger.getWalletByUserId(userId)!;
    const stats = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED') THEN amount_credits ELSE 0 END), 0) AS vol,
           COALESCE(SUM(CASE WHEN status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED') THEN 1 ELSE 0 END), 0) AS ok_cnt,
           COALESCE(SUM(CASE WHEN status IN ('REQUIRES_AUTHORIZATION','AUTHORIZED') THEN 1 ELSE 0 END), 0) AS pend_cnt,
           COALESCE(SUM(refunded_credits), 0) AS ref_sum,
           COALESCE(SUM(CASE WHEN status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED') THEN fee_credits ELSE 0 END), 0) AS fee_sum
         FROM pay_payment_intents WHERE merchant_id = ?`,
      )
      .get(merchant.id) as Record<string, number>;

    return {
      merchant,
      walletBalanceCredits: wallet.availableCredits,
      lockedCredits: wallet.pendingCredits,
      totalVolumeCredits: Number(stats.vol),
      successfulCount: Number(stats.ok_cnt),
      pendingCount: Number(stats.pend_cnt),
      totalRefundedCredits: Number(stats.ref_sum),
      totalFeesCredits: Number(stats.fee_sum),
    };
  }

  getPaySystemBalances(): { payEscrowCredits: number; payFeeCredits: number } {
    return {
      payEscrowCredits: this.getAccountBalance(this.getSystemAccountId('SYS:PAY_ESCROW')),
      payFeeCredits: this.getAccountBalance(this.getSystemAccountId('SYS:PAY_FEE')),
    };
  }
}

const globalForPay = globalThis as unknown as {
  __ottunePay?: OttunePayStore;
  __ottunePayDbPath?: string;
};

export function getPayStore(): OttunePayStore {
  const currentPath = process.env.OTTUNE_DB_PATH ?? '';
  if (!globalForPay.__ottunePay || globalForPay.__ottunePayDbPath !== currentPath) {
    globalForPay.__ottunePay = new OttunePayStore(getLedgerStore());
    globalForPay.__ottunePayDbPath = currentPath;
  }
  return globalForPay.__ottunePay;
}
