import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  generateReference,
  generateWalletId,
  hashPassword,
  hashRequestPayload,
  verifyPassword,
} from '@/lib/crypto';
import type {
  AuditLogRecord,
  PaymentOrderRecord,
  PublicWalletIdentity,
  ReconciliationReport,
  SecuritySettingsRecord,
  TransactionRecord,
  UserProfile,
  WalletRecord,
} from '@/lib/types';

function nowIso(): string {
  return new Date().toISOString();
}

function getDbPath(): string {
  if (process.env.OTTUNE_DB_PATH) return process.env.OTTUNE_DB_PATH;
  const dir = path.join(process.cwd(), '.data');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'ottune-wallet.sqlite');
}

export class OttuneLedgerStore {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolvedPath = dbPath ?? getDbPath();
    if (resolvedPath !== ':memory:') {
      const dir = path.dirname(resolvedPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(resolvedPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.initSchema();
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL DEFAULT '',
        username TEXT UNIQUE,
        email_verified INTEGER NOT NULL DEFAULT 0,
        verification_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wallets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
        wallet_id TEXT NOT NULL UNIQUE,
        available_credits INTEGER NOT NULL DEFAULT 0 CHECK (available_credits >= 0),
        pending_credits INTEGER NOT NULL DEFAULT 0 CHECK (pending_credits >= 0),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_upper ON wallets(UPPER(wallet_id));

      CREATE TABLE IF NOT EXISTS ledger_accounts (
        id TEXT PRIMARY KEY,
        account_code TEXT NOT NULL UNIQUE,
        wallet_id TEXT UNIQUE REFERENCES wallets(id) ON DELETE RESTRICT,
        account_type TEXT NOT NULL CHECK (account_type IN ('USER_ASSET', 'USER_CASH', 'SYSTEM_ISSUANCE', 'SYSTEM_FEE', 'SYSTEM_ESCROW', 'SYSTEM_REFUND')),
        currency TEXT NOT NULL DEFAULT 'OTT_CREDIT',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ledger_journals (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        journal_type TEXT NOT NULL CHECK (journal_type IN ('PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL', 'EXCHANGE_FUNDS_DEPOSIT', 'EXCHANGE_ESCROW_LOCK', 'EXCHANGE_ESCROW_RELEASE', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_FEE', 'CONNECT_ESCROW_LOCK', 'CONNECT_ESCROW_RELEASE', 'CONNECT_SETTLEMENT', 'CONNECT_REVERSAL', 'PAY_AUTH_LOCK', 'PAY_AUTH_RELEASE', 'PAY_CAPTURE', 'PAY_REFUND')),
        description TEXT NOT NULL DEFAULT '',
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY,
        journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        account_id TEXT NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
        direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
        amount INTEGER NOT NULL CHECK (amount > 0),
        created_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_ledger_entries_no_update
      BEFORE UPDATE ON ledger_entries
      BEGIN
        SELECT RAISE(ABORT, 'Ledger entries are immutable');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_ledger_entries_no_delete
      BEFORE DELETE ON ledger_entries
      BEGIN
        SELECT RAISE(ABORT, 'Ledger entries are immutable');
      END;

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL CHECK (type IN ('PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL', 'EXCHANGE_BUY', 'EXCHANGE_SELL', 'CONNECT_ALLOCATION', 'CONNECT_REVERSAL', 'PAY_PAYMENT', 'PAY_REFUND')),
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED')),
        sender_wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
        recipient_wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
        amount INTEGER NOT NULL CHECK (amount > 0),
        fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
        note TEXT NOT NULL DEFAULT '',
        journal_id TEXT REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payment_orders (
        id TEXT PRIMARY KEY,
        order_reference TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL DEFAULT 'razorpay',
        provider_order_id TEXT UNIQUE,
        provider_payment_id TEXT,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        credits_amount INTEGER NOT NULL CHECK (credits_amount > 0),
        subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
        fee_minor INTEGER NOT NULL CHECK (fee_minor >= 0),
        total_minor INTEGER NOT NULL CHECK (total_minor > 0),
        currency TEXT NOT NULL DEFAULT 'INR',
        status TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'PENDING', 'PAID', 'FAILED', 'REFUNDED')),
        idempotency_key TEXT NOT NULL,
        transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS payment_events (
        id TEXT PRIMARY KEY,
        payment_order_id TEXT REFERENCES payment_orders(id) ON DELETE SET NULL,
        provider_event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        signature_valid INTEGER NOT NULL,
        payload TEXT NOT NULL,
        processed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        response_status INTEGER NOT NULL,
        response_body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE(scope, user_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL DEFAULT '',
        ip_address TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_security_settings (
        user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        totp_secret_encrypted TEXT,
        step_up_threshold INTEGER NOT NULL DEFAULT 1000,
        last_step_up_at TEXT,
        suspicious_activity_flag INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);

    const sysAccounts = [
      ['SYS:ISSUANCE', 'SYSTEM_ISSUANCE'],
      ['SYS:FEE', 'SYSTEM_FEE'],
      ['SYS:ESCROW', 'SYSTEM_ESCROW'],
      ['SYS:REFUND', 'SYSTEM_REFUND'],
      ['SYS:CONNECT_ESCROW', 'SYSTEM_ESCROW'],
      ['SYS:CONNECT_SETTLED', 'SYSTEM_REFUND'],
      ['SYS:PAY_ESCROW', 'SYSTEM_ESCROW'],
      ['SYS:PAY_FEE', 'SYSTEM_FEE'],
    ] as const;

    const insertSys = this.db.prepare(
      `INSERT OR IGNORE INTO ledger_accounts (id, account_code, account_type, created_at) VALUES (?, ?, ?, ?)`,
    );
    const ts = nowIso();
    for (const [code, type] of sysAccounts) {
      insertSys.run(crypto.randomUUID(), code, type, ts);
    }
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  runInImmediateTx<T>(fn: () => T): T {
    return this.withImmediateTx(fn);
  }

  private withImmediateTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  logAudit(params: {
    userId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string;
    ipAddress?: string;
    userAgent?: string;
    metadata?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, user_id, action, resource_type, resource_id, ip_address, user_agent, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.userId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? '',
        params.ipAddress ?? '',
        params.userAgent ?? '',
        JSON.stringify(params.metadata ?? {}),
        nowIso(),
      );
  }

  registerUser(params: {
    email: string;
    password: string;
    fullName?: string;
    username?: string;
  }): { profile: UserProfile; wallet: WalletRecord; verificationCode: string } {
    const email = params.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Invalid email address');
    }
    if (!params.password || params.password.length < 8) {
      throw new Error('Password must be at least 8 characters');
    }
    const cleanUsername = params.username?.trim().toLowerCase() || null;
    if (cleanUsername && !/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
      throw new Error('Username must be 3-24 lowercase letters, numbers, or underscores');
    }

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT id FROM profiles WHERE LOWER(email) = ?')
        .get(email) as { id: string } | undefined;
      if (existing) {
        throw new Error('An account with this email already exists');
      }

      if (cleanUsername) {
        const existingUser = this.db
          .prepare('SELECT id FROM profiles WHERE LOWER(username) = ?')
          .get(cleanUsername) as { id: string } | undefined;
        if (existingUser) {
          throw new Error('Username is already taken');
        }
      }

      const userId = crypto.randomUUID();
      const ts = nowIso();
      const verificationCode = String(crypto.randomInt(100000, 999999));

      this.db
        .prepare(
          `INSERT INTO profiles (id, email, password_hash, full_name, username, email_verified, verification_code, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          userId,
          email,
          hashPassword(params.password),
          params.fullName?.trim() || '',
          cleanUsername,
          verificationCode,
          ts,
          ts,
        );

      let publicWalletId = generateWalletId();
      while (
        this.db
          .prepare('SELECT 1 FROM wallets WHERE UPPER(wallet_id) = UPPER(?)')
          .get(publicWalletId)
      ) {
        publicWalletId = generateWalletId();
      }

      const walletUuid = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO wallets (id, user_id, wallet_id, available_credits, pending_credits, status, created_at, updated_at)
           VALUES (?, ?, ?, 0, 0, 'ACTIVE', ?, ?)`,
        )
        .run(walletUuid, userId, publicWalletId, ts, ts);

      this.db
        .prepare(
          `INSERT INTO ledger_accounts (id, account_code, wallet_id, account_type, created_at)
           VALUES (?, ?, ?, 'USER_ASSET', ?)`,
        )
        .run(crypto.randomUUID(), `WALLET:${publicWalletId}`, walletUuid, ts);

      this.db
        .prepare(
          `INSERT INTO user_security_settings (user_id, totp_enabled, step_up_threshold, suspicious_activity_flag, updated_at)
           VALUES (?, 0, 1000, 0, ?)`,
        )
        .run(userId, ts);

      this.logAudit({
        userId,
        action: 'AUTH_REGISTER',
        resourceType: 'wallet',
        resourceId: publicWalletId,
      });

      const profile = this.getProfileById(userId)!;
      const wallet = this.getWalletByUserId(userId)!;
      return { profile, wallet, verificationCode };
    });
  }

  authenticateUser(emailRaw: string, password: string): UserProfile {
    const email = emailRaw.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT id, password_hash FROM profiles WHERE LOWER(email) = ?')
      .get(email) as { id: string; password_hash: string } | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      this.logAudit({
        userId: row?.id ?? null,
        action: 'AUTH_LOGIN_FAILED',
        resourceType: 'profile',
        metadata: { email },
      });
      throw new Error('Invalid email or password');
    }

    this.logAudit({
      userId: row.id,
      action: 'AUTH_LOGIN_SUCCESS',
      resourceType: 'profile',
      resourceId: row.id,
    });
    return this.getProfileById(row.id)!;
  }

  verifyEmail(userId: string, code: string): UserProfile {
    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT verification_code, email_verified FROM profiles WHERE id = ?')
        .get(userId) as { verification_code: string | null; email_verified: number } | undefined;
      if (!row) throw new Error('Account not found');
      if (row.email_verified === 1) return this.getProfileById(userId)!;
      if (!row.verification_code || row.verification_code !== code.trim()) {
        throw new Error('Invalid verification code');
      }
      this.db
        .prepare(
          'UPDATE profiles SET email_verified = 1, verification_code = NULL, updated_at = ? WHERE id = ?',
        )
        .run(nowIso(), userId);

      this.logAudit({
        userId,
        action: 'EMAIL_VERIFIED',
        resourceType: 'profile',
        resourceId: userId,
      });
      return this.getProfileById(userId)!;
    });
  }

  getVerificationCodeForSandbox(userId: string): string | null {
    const row = this.db
      .prepare('SELECT verification_code FROM profiles WHERE id = ?')
      .get(userId) as { verification_code: string | null } | undefined;
    return row?.verification_code ?? null;
  }

  getProfileById(userId: string): UserProfile | null {
    const row = this.db
      .prepare(
        `SELECT id, email, full_name, username, email_verified, created_at, updated_at
         FROM profiles WHERE id = ?`,
      )
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.full_name || ''),
      username: row.username ? String(row.username) : null,
      emailVerified: Number(row.email_verified) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  updateProfile(userId: string, params: { fullName?: string; username?: string | null }): UserProfile {
    return this.withImmediateTx(() => {
      const cleanUsername =
        params.username === undefined
          ? undefined
          : params.username === null || params.username.trim() === ''
            ? null
            : params.username.trim().toLowerCase();

      if (cleanUsername && !/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
        throw new Error('Username must be 3-24 lowercase letters, numbers, or underscores');
      }

      if (cleanUsername) {
        const conflict = this.db
          .prepare('SELECT id FROM profiles WHERE LOWER(username) = ? AND id <> ?')
          .get(cleanUsername, userId) as { id: string } | undefined;
        if (conflict) throw new Error('Username is already reserved');
      }

      const current = this.getProfileById(userId);
      if (!current) throw new Error('Profile not found');

      this.db
        .prepare('UPDATE profiles SET full_name = ?, username = ?, updated_at = ? WHERE id = ?')
        .run(
          params.fullName !== undefined ? params.fullName.trim() : current.fullName,
          cleanUsername !== undefined ? cleanUsername : current.username,
          nowIso(),
          userId,
        );

      this.logAudit({
        userId,
        action: 'PROFILE_UPDATED',
        resourceType: 'profile',
        resourceId: userId,
      });

      return this.getProfileById(userId)!;
    });
  }

  getWalletByUserId(userId: string): WalletRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id, wallet_id, available_credits, pending_credits, status, created_at, updated_at
         FROM wallets WHERE user_id = ?`,
      )
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      walletId: String(row.wallet_id),
      availableCredits: Number(row.available_credits),
      pendingCredits: Number(row.pending_credits),
      status: String(row.status) as WalletRecord['status'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  lookupPublicWallet(walletIdInput: string): PublicWalletIdentity | null {
    const normalized = walletIdInput.trim().toUpperCase();
    const row = this.db
      .prepare(
        `SELECT w.wallet_id, w.status, p.username, p.full_name
         FROM wallets w
         JOIN profiles p ON p.id = w.user_id
         WHERE UPPER(w.wallet_id) = ?`,
      )
      .get(normalized) as Record<string, unknown> | undefined;
    if (!row) return null;

    const username = row.username ? String(row.username) : null;
    const fullName = String(row.full_name || '').trim();
    const displayName = username ? `@${username}` : fullName || 'Ottune User';

    return {
      walletId: String(row.wallet_id),
      username,
      displayName,
      status: String(row.status) as PublicWalletIdentity['status'],
    };
  }

  getSecuritySettings(userId: string): SecuritySettingsRecord & { totpSecret?: string | null } {
    const row = this.db
      .prepare(
        `SELECT user_id, totp_enabled, totp_secret_encrypted, step_up_threshold, last_step_up_at, suspicious_activity_flag, updated_at
         FROM user_security_settings WHERE user_id = ?`,
      )
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('Security settings not found');
    }
    return {
      userId: String(row.user_id),
      totpEnabled: Number(row.totp_enabled) === 1,
      totpSecret: row.totp_secret_encrypted ? String(row.totp_secret_encrypted) : null,
      stepUpThreshold: Number(row.step_up_threshold),
      lastStepUpAt: row.last_step_up_at ? String(row.last_step_up_at) : null,
      suspiciousActivityFlag: Number(row.suspicious_activity_flag) === 1,
      updatedAt: String(row.updated_at),
    };
  }

  updateSecuritySettings(
    userId: string,
    patch: {
      totpEnabled?: boolean;
      totpSecret?: string | null;
      stepUpThreshold?: number;
      lastStepUpAt?: string;
    },
  ): SecuritySettingsRecord {
    const cur = this.getSecuritySettings(userId);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE user_security_settings
         SET totp_enabled = ?, totp_secret_encrypted = ?, step_up_threshold = ?, last_step_up_at = ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .run(
        patch.totpEnabled !== undefined ? (patch.totpEnabled ? 1 : 0) : cur.totpEnabled ? 1 : 0,
        patch.totpSecret !== undefined ? patch.totpSecret : cur.totpSecret ?? null,
        patch.stepUpThreshold !== undefined ? patch.stepUpThreshold : cur.stepUpThreshold,
        patch.lastStepUpAt !== undefined ? patch.lastStepUpAt : cur.lastStepUpAt,
        ts,
        userId,
      );

    this.logAudit({
      userId,
      action: 'SECURITY_SETTINGS_UPDATED',
      resourceType: 'user_security_settings',
      resourceId: userId,
    });

    const updated = this.getSecuritySettings(userId);
    return {
      userId: updated.userId,
      totpEnabled: updated.totpEnabled,
      stepUpThreshold: updated.stepUpThreshold,
      lastStepUpAt: updated.lastStepUpAt,
      suspiciousActivityFlag: updated.suspiciousActivityFlag,
      updatedAt: updated.updatedAt,
    };
  }

  createPaymentOrder(params: {
    userId: string;
    creditsAmount: number;
    subtotalMinor: number;
    feeMinor: number;
    totalMinor: number;
    currency: string;
    providerOrderId: string;
    idempotencyKey: string;
  }): PaymentOrderRecord {
    return this.withImmediateTx(() => {
      const wallet = this.getWalletByUserId(params.userId);
      if (!wallet) throw new Error('Wallet not found');

      const existing = this.db
        .prepare('SELECT * FROM payment_orders WHERE user_id = ? AND idempotency_key = ?')
        .get(params.userId, params.idempotencyKey) as Record<string, unknown> | undefined;

      if (existing) {
        return this.mapPaymentOrder(existing);
      }

      const id = crypto.randomUUID();
      const orderRef = generateReference('ORD');
      const ts = nowIso();

      this.db
        .prepare(
          `INSERT INTO payment_orders (
            id, order_reference, provider, provider_order_id, user_id, wallet_id,
            credits_amount, subtotal_minor, fee_minor, total_minor, currency,
            status, idempotency_key, created_at, updated_at
          ) VALUES (?, ?, 'razorpay', ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?)`,
        )
        .run(
          id,
          orderRef,
          params.providerOrderId,
          params.userId,
          wallet.id,
          params.creditsAmount,
          params.subtotalMinor,
          params.feeMinor,
          params.totalMinor,
          params.currency,
          params.idempotencyKey,
          ts,
          ts,
        );

      this.logAudit({
        userId: params.userId,
        action: 'PAYMENT_ORDER_CREATED',
        resourceType: 'payment_order',
        resourceId: orderRef,
        metadata: { creditsAmount: params.creditsAmount, totalMinor: params.totalMinor },
      });

      const created = this.db
        .prepare('SELECT * FROM payment_orders WHERE id = ?')
        .get(id) as Record<string, unknown>;
      return this.mapPaymentOrder(created);
    });
  }

  getPaymentOrderByProviderOrderId(providerOrderId: string): PaymentOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM payment_orders WHERE provider_order_id = ?')
      .get(providerOrderId) as Record<string, unknown> | undefined;
    return row ? this.mapPaymentOrder(row) : null;
  }

  getPaymentOrderByReference(orderReference: string, userId: string): PaymentOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM payment_orders WHERE order_reference = ? AND user_id = ?')
      .get(orderReference, userId) as Record<string, unknown> | undefined;
    return row ? this.mapPaymentOrder(row) : null;
  }

  recordPaymentEventAndCredit(params: {
    providerOrderId: string;
    providerPaymentId: string;
    providerEventId: string;
    eventType: string;
    signatureValid: boolean;
    payload: unknown;
  }): { deduplicated: boolean; order: PaymentOrderRecord | null; transaction: TransactionRecord | null } {
    return this.withImmediateTx(() => {
      const existingEvent = this.db
        .prepare('SELECT id, payment_order_id FROM payment_events WHERE provider_event_id = ?')
        .get(params.providerEventId) as { id: string; payment_order_id: string | null } | undefined;

      if (existingEvent) {
        const orderRow = existingEvent.payment_order_id
          ? (this.db
              .prepare('SELECT * FROM payment_orders WHERE id = ?')
              .get(existingEvent.payment_order_id) as Record<string, unknown> | undefined)
          : undefined;
        const order = orderRow ? this.mapPaymentOrder(orderRow) : null;
        const tx =
          order?.transactionId ? this.getTransactionByIdForSystem(order.transactionId) : null;
        return { deduplicated: true, order, transaction: tx };
      }

      const orderRow = this.db
        .prepare('SELECT * FROM payment_orders WHERE provider_order_id = ?')
        .get(params.providerOrderId) as Record<string, unknown> | undefined;

      if (!orderRow) {
        this.db
          .prepare(
            `INSERT INTO payment_events (id, payment_order_id, provider_event_id, event_type, signature_valid, payload, created_at)
             VALUES (?, NULL, ?, ?, ?, ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            params.providerEventId,
            params.eventType,
            params.signatureValid ? 1 : 0,
            JSON.stringify(params.payload),
            nowIso(),
          );
        return { deduplicated: false, order: null, transaction: null };
      }

      const order = this.mapPaymentOrder(orderRow);
      const ts = nowIso();

      this.db
        .prepare(
          `INSERT INTO payment_events (id, payment_order_id, provider_event_id, event_type, signature_valid, payload, processed_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          order.id,
          params.providerEventId,
          params.eventType,
          params.signatureValid ? 1 : 0,
          JSON.stringify(params.payload),
          params.signatureValid ? ts : null,
          ts,
        );

      if (!params.signatureValid) {
        this.logAudit({
          userId: order.userId,
          action: 'PAYMENT_SIGNATURE_INVALID',
          resourceType: 'payment_order',
          resourceId: order.orderReference,
        });
        return { deduplicated: false, order, transaction: null };
      }

      if (params.eventType === 'payment.failed') {
        this.db
          .prepare(
            `UPDATE payment_orders SET status = 'FAILED', updated_at = ? WHERE id = ? AND status <> 'PAID'`,
          )
          .run(ts, order.id);
        const updated = this.db
          .prepare('SELECT * FROM payment_orders WHERE id = ?')
          .get(order.id) as Record<string, unknown>;
        return { deduplicated: false, order: this.mapPaymentOrder(updated), transaction: null };
      }

      // Idempotent credit issuance
      if (order.status === 'PAID' && order.transactionId) {
        const tx = this.getTransactionByIdForSystem(order.transactionId);
        return { deduplicated: true, order, transaction: tx };
      }

      const walletRow = this.db
        .prepare('SELECT * FROM wallets WHERE id = ?')
        .get(order.walletId) as Record<string, unknown>;
      const walletAcc = this.db
        .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ?')
        .get(order.walletId) as { id: string };
      const issuanceAcc = this.db
        .prepare(`SELECT id FROM ledger_accounts WHERE account_code = 'SYS:ISSUANCE'`)
        .get() as { id: string };

      const txRef = generateReference('TXN');
      const journalId = crypto.randomUUID();
      const txId = crypto.randomUUID();

      this.db
        .prepare(
          `INSERT INTO ledger_journals (id, reference, journal_type, description, metadata, created_at)
           VALUES (?, ?, 'PURCHASE', ?, '{}', ?)`,
        )
        .run(journalId, txRef, `Sandbox credit purchase ${order.orderReference}`, ts);

      const insertEntry = this.db.prepare(
        `INSERT INTO ledger_entries (id, journal_id, account_id, direction, amount, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insertEntry.run(crypto.randomUUID(), journalId, issuanceAcc.id, 'DEBIT', order.creditsAmount, ts);
      insertEntry.run(crypto.randomUUID(), journalId, walletAcc.id, 'CREDIT', order.creditsAmount, ts);

      this.db
        .prepare(
          `UPDATE wallets SET available_credits = available_credits + ?, updated_at = ? WHERE id = ?`,
        )
        .run(order.creditsAmount, ts, String(walletRow.id));

      this.db
        .prepare(
          `INSERT INTO transactions (id, reference, type, status, sender_wallet_id, recipient_wallet_id, amount, fee_amount, note, journal_id, metadata, created_at, updated_at)
           VALUES (?, ?, 'PURCHASE', 'COMPLETED', NULL, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        )
        .run(
          txId,
          txRef,
          order.walletId,
          order.creditsAmount,
          order.feeMinor,
          `Credit purchase (${order.orderReference})`,
          journalId,
          ts,
          ts,
        );

      this.db
        .prepare(
          `UPDATE payment_orders SET status = 'PAID', provider_payment_id = ?, transaction_id = ?, updated_at = ? WHERE id = ?`,
        )
        .run(params.providerPaymentId, txId, ts, order.id);

      this.logAudit({
        userId: order.userId,
        action: 'WALLET_CREDITED_PURCHASE',
        resourceType: 'transaction',
        resourceId: txRef,
        metadata: { creditsAmount: order.creditsAmount, orderReference: order.orderReference },
      });

      const updatedOrder = this.db
        .prepare('SELECT * FROM payment_orders WHERE id = ?')
        .get(order.id) as Record<string, unknown>;
      return {
        deduplicated: false,
        order: this.mapPaymentOrder(updatedOrder),
        transaction: this.getTransactionByIdForSystem(txId),
      };
    });
  }

  executeTransfer(params: {
    senderUserId: string;
    recipientWalletId: string;
    amount: number;
    note?: string;
    idempotencyKey: string;
  }): { status: number; transaction: TransactionRecord; deduplicated: boolean } {
    if (!Number.isInteger(params.amount) || params.amount <= 0) {
      throw new Error('Transfer amount must be a positive integer');
    }
    const cleanRecipientId = params.recipientWalletId.trim().toUpperCase();
    const cleanNote = (params.note || '').trim().slice(0, 240);
    const reqHash = hashRequestPayload({
      recipientWalletId: cleanRecipientId,
      amount: params.amount,
      note: cleanNote,
    });

    return this.withImmediateTx(() => {
      const idem = this.db
        .prepare(
          `SELECT request_hash, response_status, response_body
           FROM idempotency_keys
           WHERE scope = 'TRANSFER' AND user_id = ? AND idempotency_key = ?`,
        )
        .get(params.senderUserId, params.idempotencyKey) as
        | { request_hash: string; response_status: number; response_body: string }
        | undefined;

      if (idem) {
        if (idem.request_hash !== reqHash) {
          throw new Error('Idempotency key reused with different transfer payload');
        }
        const parsed = JSON.parse(idem.response_body) as { transaction: TransactionRecord };
        return {
          status: idem.response_status,
          transaction: parsed.transaction,
          deduplicated: true,
        };
      }

      const sender = this.getWalletByUserId(params.senderUserId);
      if (!sender) throw new Error('Sender wallet not found');
      if (sender.status !== 'ACTIVE') throw new Error('Sender wallet is not active');

      const recipientRow = this.db
        .prepare('SELECT * FROM wallets WHERE UPPER(wallet_id) = ?')
        .get(cleanRecipientId) as Record<string, unknown> | undefined;
      if (!recipientRow) throw new Error('Recipient wallet not found');

      const recipientId = String(recipientRow.id);
      if (recipientId === sender.id) throw new Error('Self-transfers are not permitted');
      if (String(recipientRow.status) !== 'ACTIVE') throw new Error('Recipient wallet is not active');

      if (sender.availableCredits < params.amount) {
        throw new Error('Insufficient available credits');
      }

      // Suspicious transaction monitoring: flag high-velocity or large transfers
      if (params.amount >= 50000) {
        this.db
          .prepare(
            'UPDATE user_security_settings SET suspicious_activity_flag = 1, updated_at = ? WHERE user_id = ?',
          )
          .run(nowIso(), params.senderUserId);
        this.logAudit({
          userId: params.senderUserId,
          action: 'SUSPICIOUS_TRANSFER_FLAGGED',
          resourceType: 'wallet',
          resourceId: sender.walletId,
          metadata: { amount: params.amount, recipientWalletId: cleanRecipientId },
        });
      }

      const senderAcc = this.db
        .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ?')
        .get(sender.id) as { id: string };
      const recipientAcc = this.db
        .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ?')
        .get(recipientId) as { id: string };

      const ts = nowIso();
      const txRef = generateReference('TXN');
      const journalId = crypto.randomUUID();
      const txId = crypto.randomUUID();

      this.db
        .prepare(
          `INSERT INTO ledger_journals (id, reference, journal_type, description, metadata, created_at)
           VALUES (?, ?, 'TRANSFER', ?, '{}', ?)`,
        )
        .run(journalId, txRef, cleanNote || `Transfer to ${cleanRecipientId}`, ts);

      const insertEntry = this.db.prepare(
        `INSERT INTO ledger_entries (id, journal_id, account_id, direction, amount, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insertEntry.run(crypto.randomUUID(), journalId, senderAcc.id, 'DEBIT', params.amount, ts);
      insertEntry.run(crypto.randomUUID(), journalId, recipientAcc.id, 'CREDIT', params.amount, ts);

      this.db
        .prepare(
          `UPDATE wallets SET available_credits = available_credits - ?, updated_at = ? WHERE id = ?`,
        )
        .run(params.amount, ts, sender.id);

      this.db
        .prepare(
          `UPDATE wallets SET available_credits = available_credits + ?, updated_at = ? WHERE id = ?`,
        )
        .run(params.amount, ts, recipientId);

      this.db
        .prepare(
          `INSERT INTO transactions (id, reference, type, status, sender_wallet_id, recipient_wallet_id, amount, fee_amount, note, journal_id, metadata, created_at, updated_at)
           VALUES (?, ?, 'TRANSFER', 'COMPLETED', ?, ?, ?, 0, ?, ?, '{}', ?, ?)`,
        )
        .run(txId, txRef, sender.id, recipientId, params.amount, cleanNote, journalId, ts, ts);

      const transaction = this.getTransactionForWallet(txId, sender.id)!;

      const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      this.db
        .prepare(
          `INSERT INTO idempotency_keys (id, scope, user_id, idempotency_key, request_hash, response_status, response_body, created_at, expires_at)
           VALUES (?, 'TRANSFER', ?, ?, ?, 200, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          params.senderUserId,
          params.idempotencyKey,
          reqHash,
          JSON.stringify({ transaction }),
          ts,
          expires,
        );

      this.logAudit({
        userId: params.senderUserId,
        action: 'TRANSFER_COMPLETED',
        resourceType: 'transaction',
        resourceId: txRef,
        metadata: { amount: params.amount, recipientWalletId: cleanRecipientId },
      });

      return { status: 200, transaction, deduplicated: false };
    });
  }

  listTransactions(params: {
    userId: string;
    filter?: string;
    page?: number;
    pageSize?: number;
  }): { items: TransactionRecord[]; total: number; page: number; pageSize: number } {
    const wallet = this.getWalletByUserId(params.userId);
    if (!wallet) throw new Error('Wallet not found');

    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(50, Math.max(1, params.pageSize || 10));
    const offset = (page - 1) * pageSize;

    const conditions: string[] = [
      '(t.sender_wallet_id = ? OR t.recipient_wallet_id = ?)',
    ];
    const bindParams: (string | number)[] = [wallet.id, wallet.id];

    const f = (params.filter || 'ALL').toUpperCase();
    if (f === 'PURCHASED') {
      conditions.push(`t.type = 'PURCHASE'`);
    } else if (f === 'SENT') {
      conditions.push(`t.type = 'TRANSFER' AND t.sender_wallet_id = ?`);
      bindParams.push(wallet.id);
    } else if (f === 'RECEIVED') {
      conditions.push(`t.type = 'TRANSFER' AND t.recipient_wallet_id = ?`);
      bindParams.push(wallet.id);
    } else if (f === 'PENDING' || f === 'FAILED' || f === 'REFUNDED') {
      conditions.push(`t.status = ?`);
      bindParams.push(f);
    }

    const where = conditions.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM transactions t WHERE ${where}`)
      .get(...bindParams) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT t.*,
                sw.wallet_id AS sender_public_id,
                sp.username AS sender_username,
                sp.full_name AS sender_full_name,
                rw.wallet_id AS recipient_public_id,
                rp.username AS recipient_username,
                rp.full_name AS recipient_full_name
         FROM transactions t
         LEFT JOIN wallets sw ON sw.id = t.sender_wallet_id
         LEFT JOIN profiles sp ON sp.id = sw.user_id
         LEFT JOIN wallets rw ON rw.id = t.recipient_wallet_id
         LEFT JOIN profiles rp ON rp.id = rw.user_id
         WHERE ${where}
         ORDER BY t.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...bindParams, pageSize, offset) as Record<string, unknown>[];

    return {
      items: rows.map((r) => this.mapTransaction(r, wallet.id)),
      total: Number(countRow.cnt),
      page,
      pageSize,
    };
  }

  getTransactionByIdForUser(txIdOrRef: string, userId: string): TransactionRecord | null {
    const wallet = this.getWalletByUserId(userId);
    if (!wallet) return null;
    const row = this.db
      .prepare(
        `SELECT t.*,
                sw.wallet_id AS sender_public_id,
                sp.username AS sender_username,
                sp.full_name AS sender_full_name,
                rw.wallet_id AS recipient_public_id,
                rp.username AS recipient_username,
                rp.full_name AS recipient_full_name
         FROM transactions t
         LEFT JOIN wallets sw ON sw.id = t.sender_wallet_id
         LEFT JOIN profiles sp ON sp.id = sw.user_id
         LEFT JOIN wallets rw ON rw.id = t.recipient_wallet_id
         LEFT JOIN profiles rp ON rp.id = rw.user_id
         WHERE (t.id = ? OR t.reference = ?)
           AND (t.sender_wallet_id = ? OR t.recipient_wallet_id = ?)`,
      )
      .get(txIdOrRef, txIdOrRef, wallet.id, wallet.id) as Record<string, unknown> | undefined;
    return row ? this.mapTransaction(row, wallet.id) : null;
  }

  private getTransactionForWallet(txId: string, viewerWalletId: string): TransactionRecord | null {
    const row = this.db
      .prepare(
        `SELECT t.*,
                sw.wallet_id AS sender_public_id,
                sp.username AS sender_username,
                sp.full_name AS sender_full_name,
                rw.wallet_id AS recipient_public_id,
                rp.username AS recipient_username,
                rp.full_name AS recipient_full_name
         FROM transactions t
         LEFT JOIN wallets sw ON sw.id = t.sender_wallet_id
         LEFT JOIN profiles sp ON sp.id = sw.user_id
         LEFT JOIN wallets rw ON rw.id = t.recipient_wallet_id
         LEFT JOIN profiles rp ON rp.id = rw.user_id
         WHERE t.id = ?`,
      )
      .get(txId) as Record<string, unknown> | undefined;
    return row ? this.mapTransaction(row, viewerWalletId) : null;
  }

  private getTransactionByIdForSystem(txId: string): TransactionRecord | null {
    const row = this.db
      .prepare(
        `SELECT t.*,
                sw.wallet_id AS sender_public_id,
                sp.username AS sender_username,
                sp.full_name AS sender_full_name,
                rw.wallet_id AS recipient_public_id,
                rp.username AS recipient_username,
                rp.full_name AS recipient_full_name
         FROM transactions t
         LEFT JOIN wallets sw ON sw.id = t.sender_wallet_id
         LEFT JOIN profiles sp ON sp.id = sw.user_id
         LEFT JOIN wallets rw ON rw.id = t.recipient_wallet_id
         LEFT JOIN profiles rp ON rp.id = rw.user_id
         WHERE t.id = ?`,
      )
      .get(txId) as Record<string, unknown> | undefined;
    return row ? this.mapTransaction(row, String(row.recipient_wallet_id || '')) : null;
  }

  reconcileWallet(userId: string): ReconciliationReport {
    const wallet = this.getWalletByUserId(userId);
    if (!wallet) throw new Error('Wallet not found');

    const acc = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ?')
      .get(wallet.id) as { id: string };

    const sumRow = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) AS credits,
           COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS debits
         FROM ledger_entries WHERE account_id = ?`,
      )
      .get(acc.id) as { credits: number; debits: number };

    const ledgerComputedBalance = Number(sumRow.credits) - Number(sumRow.debits);

    const issuanceRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 0) AS net_issued
         FROM ledger_entries le
         JOIN ledger_accounts la ON la.id = le.account_id
         WHERE la.account_code = 'SYS:ISSUANCE'`,
      )
      .get() as { net_issued: number };

    const circulatingRow = this.db
      .prepare(`SELECT COALESCE(SUM(available_credits + pending_credits), 0) AS total_circulating FROM wallets`)
      .get() as { total_circulating: number };

    const sysSettledAndFeesRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0) AS sys_bal
         FROM ledger_entries le
         JOIN ledger_accounts la ON la.id = le.account_id
         WHERE la.account_code IN ('SYS:PAY_FEE', 'SYS:CONNECT_SETTLED')`,
      )
      .get() as { sys_bal: number };

    const totalSystemIssuance = Number(issuanceRow.net_issued);
    const totalUserCirculating = Number(circulatingRow.total_circulating) + Number(sysSettledAndFeesRow.sys_bal);

    return {
      walletId: wallet.walletId,
      cachedAvailable: wallet.availableCredits,
      ledgerComputedBalance,
      balanced: wallet.availableCredits === ledgerComputedBalance,
      totalSystemIssuance,
      totalUserCirculating,
      circulationMatchesIssuance: totalSystemIssuance === totalUserCirculating,
    };
  }

  listAuditLogs(userId: string, limit = 20): AuditLogRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, user_id, action, resource_type, resource_id, metadata, created_at
         FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(userId, limit) as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      userId: r.user_id ? String(r.user_id) : null,
      action: String(r.action),
      resourceType: String(r.resource_type),
      resourceId: String(r.resource_id),
      metadata: JSON.parse(String(r.metadata || '{}')),
      createdAt: String(r.created_at),
    }));
  }

  private mapPaymentOrder(row: Record<string, unknown>): PaymentOrderRecord {
    return {
      id: String(row.id),
      orderReference: String(row.order_reference),
      provider: String(row.provider),
      providerOrderId: String(row.provider_order_id),
      providerPaymentId: row.provider_payment_id ? String(row.provider_payment_id) : null,
      userId: String(row.user_id),
      walletId: String(row.wallet_id),
      creditsAmount: Number(row.credits_amount),
      subtotalMinor: Number(row.subtotal_minor),
      feeMinor: Number(row.fee_minor),
      totalMinor: Number(row.total_minor),
      currency: String(row.currency),
      status: String(row.status) as PaymentOrderRecord['status'],
      transactionId: row.transaction_id ? String(row.transaction_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapTransaction(row: Record<string, unknown>, viewerWalletId: string): TransactionRecord {
    const senderWalletId = row.sender_wallet_id ? String(row.sender_wallet_id) : null;
    const recipientWalletId = row.recipient_wallet_id ? String(row.recipient_wallet_id) : null;

    let direction: TransactionRecord['direction'] = 'SYSTEM';
    if (senderWalletId && senderWalletId === viewerWalletId) direction = 'OUT';
    else if (recipientWalletId && recipientWalletId === viewerWalletId) direction = 'IN';

    const senderLabel = row.sender_username
      ? `@${row.sender_username}`
      : row.sender_full_name
        ? String(row.sender_full_name)
        : row.sender_public_id
          ? String(row.sender_public_id)
          : 'Ottune Issuance';

    const recipientLabel = row.recipient_username
      ? `@${row.recipient_username}`
      : row.recipient_full_name
        ? String(row.recipient_full_name)
        : row.recipient_public_id
          ? String(row.recipient_public_id)
          : null;

    return {
      id: String(row.id),
      reference: String(row.reference),
      type: String(row.type) as TransactionRecord['type'],
      status: String(row.status) as TransactionRecord['status'],
      senderWalletId,
      senderPublicId: row.sender_public_id ? String(row.sender_public_id) : null,
      senderLabel,
      recipientWalletId,
      recipientPublicId: row.recipient_public_id ? String(row.recipient_public_id) : null,
      recipientLabel,
      amount: Number(row.amount),
      feeAmount: Number(row.fee_amount),
      note: String(row.note || ''),
      journalId: row.journal_id ? String(row.journal_id) : null,
      direction,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}

const globalForLedger = globalThis as unknown as { __ottuneLedger?: OttuneLedgerStore };

export function getLedgerStore(): OttuneLedgerStore {
  if (!globalForLedger.__ottuneLedger) {
    globalForLedger.__ottuneLedger = new OttuneLedgerStore();
  }
  return globalForLedger.__ottuneLedger;
}
