import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashRequestPayload } from '@/lib/crypto';
import { getLedgerStore, type OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import {
  aggregateOrderBookLevels,
  computeFeeMinor,
  computeSlippagePriceBound,
  detectSuspiciousActivity,
} from '@/lib/exchange/engine';
import type {
  ExchangeAsset,
  ExchangeAuditSeverity,
  ExchangeFeeRecord,
  ExchangeMarket,
  ExchangeMarketStatus,
  ExchangeOrder,
  ExchangeOrderBook,
  ExchangeOrderSide,
  ExchangeOrderType,
  ExchangePricePoint,
  ExchangeReconciliationReport,
  ExchangeSettlement,
  ExchangeTrade,
  ExchangeUserBalances,
  ExchangeUserTrade,
  PlaceOrderResult,
} from '@/lib/exchange/types';

function nowIso(): string {
  return new Date().toISOString();
}

function genRef(prefix: 'ORD' | 'TRD' | 'STL' | 'EXJ' | 'EXT' | 'DEP'): string {
  const rand = crypto.randomBytes(5).toString('hex').toUpperCase();
  const ts = Date.now().toString(36).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
}

export class ExchangeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'ExchangeError';
  }
}

export class OttuneExchangeStore {
  private readonly ledger: OttuneLedgerStore;
  private readonly db: DatabaseSync;

  constructor(ledger?: OttuneLedgerStore) {
    this.ledger = ledger ?? getLedgerStore();
    this.db = this.ledger.getDatabase();
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS exchange_assets (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        issuer TEXT NOT NULL,
        unit_definition TEXT NOT NULL,
        transferable INTEGER NOT NULL DEFAULT 0,
        backing_type TEXT NOT NULL,
        redemption_restrictions TEXT NOT NULL DEFAULT '',
        expires_at TEXT,
        available_supply INTEGER NOT NULL DEFAULT 0 CHECK (available_supply >= 0),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'DEPRECATED')),
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exchange_markets (
        id TEXT PRIMARY KEY,
        base_asset_id TEXT NOT NULL REFERENCES exchange_assets(id) ON DELETE RESTRICT,
        quote_currency TEXT NOT NULL DEFAULT 'INR',
        quote_unit TEXT NOT NULL DEFAULT 'INR_MINOR',
        price_tick_minor INTEGER NOT NULL DEFAULT 1 CHECK (price_tick_minor > 0),
        min_order_credits INTEGER NOT NULL DEFAULT 1 CHECK (min_order_credits > 0),
        max_order_credits INTEGER NOT NULL DEFAULT 100000,
        buyer_fee_bps INTEGER NOT NULL DEFAULT 50 CHECK (buyer_fee_bps >= 0 AND buyer_fee_bps <= 1000),
        seller_fee_bps INTEGER NOT NULL DEFAULT 50 CHECK (seller_fee_bps >= 0 AND seller_fee_bps <= 1000),
        default_max_slippage_bps INTEGER NOT NULL DEFAULT 500 CHECK (default_max_slippage_bps >= 0 AND default_max_slippage_bps <= 5000),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'CLOSED')),
        suspension_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exchange_orders (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        order_reference TEXT NOT NULL UNIQUE,
        market_id TEXT NOT NULL REFERENCES exchange_markets(id) ON DELETE RESTRICT,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
        order_type TEXT NOT NULL CHECK (order_type IN ('LIMIT', 'MARKET')),
        limit_price_minor INTEGER,
        max_slippage_bps INTEGER NOT NULL DEFAULT 0,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        filled_quantity INTEGER NOT NULL DEFAULT 0 CHECK (filled_quantity >= 0),
        remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0),
        reserved_amount INTEGER NOT NULL DEFAULT 0 CHECK (reserved_amount >= 0),
        reserved_unit TEXT NOT NULL CHECK (reserved_unit IN ('OTT_CREDIT', 'INR_MINOR')),
        fee_bps INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED')),
        rejection_reason TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, idempotency_key),
        CHECK (filled_quantity + remaining_quantity = quantity)
      );

      CREATE INDEX IF NOT EXISTS idx_ex_orders_book_buy
        ON exchange_orders (market_id, limit_price_minor DESC, seq ASC)
        WHERE side = 'BUY' AND status IN ('OPEN', 'PARTIALLY_FILLED');

      CREATE INDEX IF NOT EXISTS idx_ex_orders_book_sell
        ON exchange_orders (market_id, limit_price_minor ASC, seq ASC)
        WHERE side = 'SELL' AND status IN ('OPEN', 'PARTIALLY_FILLED');

      CREATE INDEX IF NOT EXISTS idx_ex_orders_user
        ON exchange_orders (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS exchange_reservations (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE REFERENCES exchange_orders(id) ON DELETE RESTRICT,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        reservation_type TEXT NOT NULL CHECK (reservation_type IN ('CREDITS', 'FUNDS')),
        unit TEXT NOT NULL CHECK (unit IN ('OTT_CREDIT', 'INR_MINOR')),
        locked_amount INTEGER NOT NULL CHECK (locked_amount >= 0),
        consumed_amount INTEGER NOT NULL DEFAULT 0 CHECK (consumed_amount >= 0),
        released_amount INTEGER NOT NULL DEFAULT 0 CHECK (released_amount >= 0),
        lock_journal_id TEXT REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PARTIAL', 'RELEASED', 'CONSUMED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (consumed_amount + released_amount <= locked_amount)
      );

      CREATE TABLE IF NOT EXISTS exchange_settlements (
        id TEXT PRIMARY KEY,
        settlement_reference TEXT NOT NULL UNIQUE,
        market_id TEXT NOT NULL REFERENCES exchange_markets(id) ON DELETE RESTRICT,
        credit_journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        funds_journal_id TEXT NOT NULL REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        buyer_transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        seller_transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'SETTLED' CHECK (status IN ('SETTLED', 'FAILED', 'REVERSED')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exchange_trades (
        id TEXT PRIMARY KEY,
        trade_reference TEXT NOT NULL UNIQUE,
        market_id TEXT NOT NULL REFERENCES exchange_markets(id) ON DELETE RESTRICT,
        buy_order_id TEXT NOT NULL REFERENCES exchange_orders(id) ON DELETE RESTRICT,
        sell_order_id TEXT NOT NULL REFERENCES exchange_orders(id) ON DELETE RESTRICT,
        buyer_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        seller_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        buyer_wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        seller_wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        settlement_id TEXT NOT NULL REFERENCES exchange_settlements(id) ON DELETE RESTRICT,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        price_minor INTEGER NOT NULL CHECK (price_minor > 0),
        gross_minor INTEGER NOT NULL CHECK (gross_minor = quantity * price_minor),
        buyer_fee_minor INTEGER NOT NULL CHECK (buyer_fee_minor >= 0),
        seller_fee_minor INTEGER NOT NULL CHECK (seller_fee_minor >= 0),
        total_fee_minor INTEGER NOT NULL CHECK (total_fee_minor = buyer_fee_minor + seller_fee_minor),
        seller_proceeds_minor INTEGER NOT NULL CHECK (seller_proceeds_minor = gross_minor - seller_fee_minor),
        maker_side TEXT NOT NULL CHECK (maker_side IN ('BUY', 'SELL')),
        executed_at TEXT NOT NULL,
        CHECK (buyer_user_id <> seller_user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ex_trades_market ON exchange_trades (market_id, executed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ex_trades_buyer ON exchange_trades (buyer_user_id, executed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ex_trades_seller ON exchange_trades (seller_user_id, executed_at DESC);

      CREATE TABLE IF NOT EXISTS exchange_fees (
        id TEXT PRIMARY KEY,
        market_id TEXT NOT NULL REFERENCES exchange_markets(id) ON DELETE RESTRICT,
        trade_id TEXT NOT NULL REFERENCES exchange_trades(id) ON DELETE RESTRICT,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        fee_role TEXT NOT NULL CHECK (fee_role IN ('BUYER', 'SELLER')),
        fee_bps INTEGER NOT NULL CHECK (fee_bps >= 0),
        amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
        currency TEXT NOT NULL DEFAULT 'INR',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exchange_price_history (
        id TEXT PRIMARY KEY,
        market_id TEXT NOT NULL REFERENCES exchange_markets(id) ON DELETE RESTRICT,
        trade_id TEXT NOT NULL UNIQUE REFERENCES exchange_trades(id) ON DELETE RESTRICT,
        price_minor INTEGER NOT NULL CHECK (price_minor > 0),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exchange_audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        market_id TEXT REFERENCES exchange_markets(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL DEFAULT '',
        severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_ex_trades_no_update
      BEFORE UPDATE ON exchange_trades
      BEGIN SELECT RAISE(ABORT, 'Exchange trades are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_ex_trades_no_delete
      BEFORE DELETE ON exchange_trades
      BEGIN SELECT RAISE(ABORT, 'Exchange trades are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_ex_settlements_no_update
      BEFORE UPDATE ON exchange_settlements
      BEGIN SELECT RAISE(ABORT, 'Exchange settlements are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_ex_settlements_no_delete
      BEFORE DELETE ON exchange_settlements
      BEGIN SELECT RAISE(ABORT, 'Exchange settlements are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_ex_price_history_no_update
      BEFORE UPDATE ON exchange_price_history
      BEGIN SELECT RAISE(ABORT, 'Exchange price history is immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_ex_price_history_no_delete
      BEFORE DELETE ON exchange_price_history
      BEGIN SELECT RAISE(ABORT, 'Exchange price history is immutable'); END;
    `);

    const ts = nowIso();
    const sysAccounts = [
      ['SYS:FUNDS_ISSUANCE', 'SYSTEM_ISSUANCE', 'INR_MINOR'],
      ['SYS:FUNDS_ESCROW', 'SYSTEM_ESCROW', 'INR_MINOR'],
      ['SYS:EXCHANGE_FEE', 'SYSTEM_FEE', 'INR_MINOR'],
    ] as const;

    const insertSys = this.db.prepare(
      `INSERT OR IGNORE INTO ledger_accounts (id, account_code, account_type, currency, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const [code, type, currency] of sysAccounts) {
      insertSys.run(crypto.randomUUID(), code, type, currency, ts);
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO exchange_assets (
           id, symbol, name, issuer, unit_definition, transferable, backing_type,
           redemption_restrictions, expires_at, available_supply, status, metadata, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'OTT_SANDBOX',
        'OTT',
        'Ottune Sandbox Compute Credit',
        'Ottune Internal Ledger (Sandbox)',
        '1 OTT = 1 standardized internal accounting credit (NOT a fixed ratio of any provider raw token)',
        1,
        'SANDBOX_INTERNAL',
        'Eligible for V1 sandbox P2P wallet transfers and Ottune Exchange trading only. Commercial redemption requires Ottune Connect.',
        null,
        0,
        'ACTIVE',
        JSON.stringify({ pricingModel: 'STANDARDIZED_INTERNAL_UNIT', commercialBacking: false }),
        ts,
        ts,
      );

    this.db
      .prepare(
        `INSERT OR IGNORE INTO exchange_markets (
           id, base_asset_id, quote_currency, quote_unit, price_tick_minor,
           min_order_credits, max_order_credits, buyer_fee_bps, seller_fee_bps,
           default_max_slippage_bps, status, suspension_reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('OTT_SANDBOX-INR', 'OTT_SANDBOX', 'INR', 'INR_MINOR', 1, 1, 100000, 50, 50, 500, 'ACTIVE', '', ts, ts);
  }

  private getSystemAccountId(code: string): string {
    const row = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE account_code = ?')
      .get(code) as { id: string } | undefined;
    if (!row) throw new Error(`System ledger account missing: ${code}`);
    return row.id;
  }

  private getCreditAccountId(walletDbId: string): string {
    const row = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ? AND account_type = ?')
      .get(walletDbId, 'USER_ASSET') as { id: string } | undefined;
    if (!row) throw new Error(`Wallet credit ledger account missing for ${walletDbId}`);
    return row.id;
  }

  private ensureUserFundsAccountId(walletDbId: string): string {
    const code = `USER_FUNDS:${walletDbId}`;
    const existing = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE account_code = ?')
      .get(code) as { id: string } | undefined;
    if (existing) return existing.id;

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO ledger_accounts (id, account_code, wallet_id, account_type, currency, created_at)
         VALUES (?, ?, NULL, 'USER_CASH', 'INR_MINOR', ?)`,
      )
      .run(id, code, nowIso());
    return id;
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

  private createJournalEntry(params: {
    journalType:
      | 'EXCHANGE_FUNDS_DEPOSIT'
      | 'EXCHANGE_ESCROW_LOCK'
      | 'EXCHANGE_ESCROW_RELEASE'
      | 'EXCHANGE_SETTLEMENT'
      | 'EXCHANGE_FEE';
    description: string;
    metadata?: Record<string, unknown>;
    lines: Array<{ accountId: string; direction: 'DEBIT' | 'CREDIT'; amount: number }>;
  }): string {
    const debitSum = params.lines
      .filter((l) => l.direction === 'DEBIT')
      .reduce((acc, l) => acc + l.amount, 0);
    const creditSum = params.lines
      .filter((l) => l.direction === 'CREDIT')
      .reduce((acc, l) => acc + l.amount, 0);
    if (debitSum !== creditSum || debitSum <= 0) {
      throw new Error(`Unbalanced ledger journal: debit=${debitSum} credit=${creditSum}`);
    }

    const journalId = crypto.randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO ledger_journals (id, reference, journal_type, description, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        journalId,
        genRef('EXJ'),
        params.journalType,
        params.description,
        JSON.stringify(params.metadata ?? {}),
        ts,
      );

    const insertLine = this.db.prepare(
      `INSERT INTO ledger_entries (id, journal_id, account_id, direction, amount, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const line of params.lines) {
      if (line.amount <= 0) continue;
      insertLine.run(crypto.randomUUID(), journalId, line.accountId, line.direction, line.amount, ts);
    }
    return journalId;
  }

  private logExchangeAudit(params: {
    userId?: string | null;
    marketId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string;
    severity?: ExchangeAuditSeverity;
    metadata?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO exchange_audit_logs (id, user_id, market_id, action, resource_type, resource_id, severity, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.userId ?? null,
        params.marketId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? '',
        params.severity ?? 'INFO',
        JSON.stringify(params.metadata ?? {}),
        nowIso(),
      );
  }

  private mapOrder(row: Record<string, unknown>): ExchangeOrder {
    return {
      id: String(row.id),
      orderReference: String(row.order_reference),
      marketId: String(row.market_id),
      userId: String(row.user_id),
      walletId: String(row.wallet_id),
      side: String(row.side) as ExchangeOrderSide,
      orderType: String(row.order_type) as ExchangeOrderType,
      limitPriceMinor: row.limit_price_minor !== null ? Number(row.limit_price_minor) : null,
      maxSlippageBps: Number(row.max_slippage_bps),
      quantity: Number(row.quantity),
      filledQuantity: Number(row.filled_quantity),
      remainingQuantity: Number(row.remaining_quantity),
      reservedAmount: Number(row.reserved_amount),
      reservedUnit: String(row.reserved_unit) as ExchangeOrder['reservedUnit'],
      feeBps: Number(row.fee_bps),
      status: String(row.status) as ExchangeOrder['status'],
      rejectionReason: String(row.rejection_reason || ''),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapTrade(row: Record<string, unknown>): ExchangeTrade {
    return {
      id: String(row.id),
      tradeReference: String(row.trade_reference),
      marketId: String(row.market_id),
      buyOrderId: String(row.buy_order_id),
      sellOrderId: String(row.sell_order_id),
      buyerWalletPublicId: String(row.buyer_public_id || ''),
      sellerWalletPublicId: String(row.seller_public_id || ''),
      settlementId: String(row.settlement_id),
      quantity: Number(row.quantity),
      priceMinor: Number(row.price_minor),
      grossMinor: Number(row.gross_minor),
      buyerFeeMinor: Number(row.buyer_fee_minor),
      sellerFeeMinor: Number(row.seller_fee_minor),
      totalFeeMinor: Number(row.total_fee_minor),
      sellerProceedsMinor: Number(row.seller_proceeds_minor),
      makerSide: String(row.maker_side) as ExchangeOrderSide,
      executedAt: String(row.executed_at),
    };
  }

  listAssets(): ExchangeAsset[] {
    const supplyRow = this.db
      .prepare(`SELECT COALESCE(SUM(available_credits + pending_credits), 0) AS supply FROM wallets`)
      .get() as { supply: number };

    const rows = this.db
      .prepare(`SELECT * FROM exchange_assets ORDER BY id ASC`)
      .all() as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      symbol: String(r.symbol),
      name: String(r.name),
      issuer: String(r.issuer),
      unitDefinition: String(r.unit_definition),
      transferable: Boolean(r.transferable),
      backingType: String(r.backing_type),
      redemptionRestrictions: String(r.redemption_restrictions || ''),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      availableSupply: String(r.id) === 'OTT_SANDBOX' ? Number(supplyRow.supply) : Number(r.available_supply),
      status: String(r.status) as ExchangeAsset['status'],
    }));
  }

  listMarkets(): ExchangeMarket[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, a.symbol AS base_asset_symbol
         FROM exchange_markets m
         JOIN exchange_assets a ON a.id = m.base_asset_id
         ORDER BY m.id ASC`,
      )
      .all() as Record<string, unknown>[];

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    return rows.map((r) => {
      const marketId = String(r.id);
      const lastTrade = this.db
        .prepare(
          `SELECT price_minor FROM exchange_trades WHERE market_id = ? ORDER BY executed_at DESC, rowid DESC LIMIT 1`,
        )
        .get(marketId) as { price_minor: number } | undefined;

      const bestBid = this.db
        .prepare(
          `SELECT MAX(limit_price_minor) AS p FROM exchange_orders
           WHERE market_id = ? AND side = 'BUY' AND order_type = 'LIMIT' AND status IN ('OPEN', 'PARTIALLY_FILLED')`,
        )
        .get(marketId) as { p: number | null };

      const bestAsk = this.db
        .prepare(
          `SELECT MIN(limit_price_minor) AS p FROM exchange_orders
           WHERE market_id = ? AND side = 'SELL' AND order_type = 'LIMIT' AND status IN ('OPEN', 'PARTIALLY_FILLED')`,
        )
        .get(marketId) as { p: number | null };

      const vol = this.db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) AS qty, COALESCE(SUM(gross_minor), 0) AS minor, COUNT(*) AS cnt
           FROM exchange_trades WHERE market_id = ? AND executed_at >= ?`,
        )
        .get(marketId, since24h) as { qty: number; minor: number; cnt: number };

      return {
        id: marketId,
        baseAssetId: String(r.base_asset_id),
        baseAssetSymbol: String(r.base_asset_symbol),
        quoteCurrency: String(r.quote_currency),
        quoteUnit: String(r.quote_unit),
        priceTickMinor: Number(r.price_tick_minor),
        minOrderCredits: Number(r.min_order_credits),
        maxOrderCredits: Number(r.max_order_credits),
        buyerFeeBps: Number(r.buyer_fee_bps),
        sellerFeeBps: Number(r.seller_fee_bps),
        defaultMaxSlippageBps: Number(r.default_max_slippage_bps),
        status: String(r.status) as ExchangeMarketStatus,
        suspensionReason: String(r.suspension_reason || ''),
        latestPriceMinor: lastTrade ? Number(lastTrade.price_minor) : null,
        bestBidMinor: bestBid?.p !== null && bestBid?.p !== undefined ? Number(bestBid.p) : null,
        bestAskMinor: bestAsk?.p !== null && bestAsk?.p !== undefined ? Number(bestAsk.p) : null,
        volume24hCredits: Number(vol.qty),
        volume24hMinor: Number(vol.minor),
        tradeCount24h: Number(vol.cnt),
      };
    });
  }

  getOrderBook(marketId = 'OTT_SANDBOX-INR', depth = 20): ExchangeOrderBook {
    const buyRows = this.db
      .prepare(
        `SELECT limit_price_minor AS priceMinor, remaining_quantity AS remainingQuantity
         FROM exchange_orders
         WHERE market_id = ? AND side = 'BUY' AND order_type = 'LIMIT' AND status IN ('OPEN', 'PARTIALLY_FILLED')`,
      )
      .all(marketId) as Array<{ priceMinor: number; remainingQuantity: number }>;

    const sellRows = this.db
      .prepare(
        `SELECT limit_price_minor AS priceMinor, remaining_quantity AS remainingQuantity
         FROM exchange_orders
         WHERE market_id = ? AND side = 'SELL' AND order_type = 'LIMIT' AND status IN ('OPEN', 'PARTIALLY_FILLED')`,
      )
      .all(marketId) as Array<{ priceMinor: number; remainingQuantity: number }>;

    const bids = aggregateOrderBookLevels(buyRows, 'BUY').slice(0, depth);
    const asks = aggregateOrderBookLevels(sellRows, 'SELL').slice(0, depth);
    const bestBidMinor = bids.length > 0 ? bids[0].priceMinor : null;
    const bestAskMinor = asks.length > 0 ? asks[0].priceMinor : null;
    const spreadMinor =
      bestBidMinor !== null && bestAskMinor !== null ? bestAskMinor - bestBidMinor : null;

    return {
      marketId,
      bids,
      asks,
      spreadMinor,
      bestBidMinor,
      bestAskMinor,
      updatedAt: nowIso(),
    };
  }

  getUserBalances(userId: string): ExchangeUserBalances {
    const wallet = this.ledger.getWalletByUserId(userId);
    if (!wallet) throw new ExchangeError('WALLET_NOT_FOUND', 'Wallet not found', 404);

    const fundsAccountId = this.ensureUserFundsAccountId(wallet.id);
    const availableFundsMinor = this.getAccountBalance(fundsAccountId);

    const lockedFundsRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(locked_amount - consumed_amount - released_amount), 0) AS locked
         FROM exchange_reservations
         WHERE user_id = ? AND reservation_type = 'FUNDS' AND status IN ('ACTIVE', 'PARTIAL')`,
      )
      .get(userId) as { locked: number };

    const lockedCreditsRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(locked_amount - consumed_amount - released_amount), 0) AS locked
         FROM exchange_reservations
         WHERE user_id = ? AND reservation_type = 'CREDITS' AND status IN ('ACTIVE', 'PARTIAL')`,
      )
      .get(userId) as { locked: number };

    return {
      walletId: wallet.walletId,
      availableCredits: wallet.availableCredits,
      lockedCredits: Number(lockedCreditsRow.locked),
      availableFundsMinor,
      lockedFundsMinor: Number(lockedFundsRow.locked),
      currency: 'INR',
    };
  }

  depositSandboxFunds(userId: string, amountMinor: number): ExchangeUserBalances {
    if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > 100_000_000) {
      throw new ExchangeError(
        'INVALID_AMOUNT',
        'Sandbox deposit must be an integer between 1 and 100,000,000 paise',
        400,
      );
    }

    return this.ledger.runInImmediateTx(() => {
      const wallet = this.ledger.getWalletByUserId(userId);
      if (!wallet) throw new ExchangeError('WALLET_NOT_FOUND', 'Wallet not found', 404);
      if (wallet.status !== 'ACTIVE') {
        throw new ExchangeError('WALLET_INACTIVE', 'Wallet is not active', 403);
      }

      const sysIssuanceId = this.getSystemAccountId('SYS:FUNDS_ISSUANCE');
      const userFundsId = this.ensureUserFundsAccountId(wallet.id);
      const journalId = this.createJournalEntry({
        journalType: 'EXCHANGE_FUNDS_DEPOSIT',
        description: `Sandbox purchasing funds deposit (${genRef('DEP')})`,
        metadata: { userId, walletId: wallet.walletId, amountMinor, currency: 'INR_MINOR' },
        lines: [
          { accountId: sysIssuanceId, direction: 'DEBIT', amount: amountMinor },
          { accountId: userFundsId, direction: 'CREDIT', amount: amountMinor },
        ],
      });

      this.logExchangeAudit({
        userId,
        action: 'SANDBOX_FUNDS_DEPOSITED',
        resourceType: 'FUNDS_ACCOUNT',
        resourceId: userFundsId,
        metadata: { amountMinor, journalId },
      });

      return this.getUserBalances(userId);
    });
  }

  placeOrder(params: {
    userId: string;
    marketId?: string;
    side: ExchangeOrderSide;
    orderType: ExchangeOrderType;
    quantity: number;
    limitPriceMinor?: number | null;
    maxSlippageBps?: number;
    idempotencyKey: string;
  }): PlaceOrderResult {
    const marketId = params.marketId ?? 'OTT_SANDBOX-INR';
    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 4) {
      throw new ExchangeError('INVALID_IDEMPOTENCY_KEY', 'A valid Idempotency-Key is required', 400);
    }
    if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
      throw new ExchangeError('INVALID_QUANTITY', 'Order quantity must be a positive integer', 400);
    }
    if (params.orderType === 'LIMIT') {
      if (
        params.limitPriceMinor === undefined ||
        params.limitPriceMinor === null ||
        !Number.isInteger(params.limitPriceMinor) ||
        params.limitPriceMinor <= 0
      ) {
        throw new ExchangeError('INVALID_PRICE', 'Limit price must be a positive integer (minor units)', 400);
      }
    }

    const requestHash = hashRequestPayload({
      marketId,
      side: params.side,
      orderType: params.orderType,
      quantity: params.quantity,
      limitPriceMinor: params.limitPriceMinor ?? null,
      maxSlippageBps: params.maxSlippageBps ?? null,
    });

    return this.ledger.runInImmediateTx(() => {
      // Idempotency check
      const existingOrder = this.db
        .prepare(`SELECT * FROM exchange_orders WHERE user_id = ? AND idempotency_key = ?`)
        .get(params.userId, params.idempotencyKey.trim()) as Record<string, unknown> | undefined;

      if (existingOrder) {
        if (String(existingOrder.request_hash) && String(existingOrder.request_hash) !== requestHash) {
          throw new ExchangeError(
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with different order parameters',
            409,
          );
        }
        return {
          order: this.mapOrder(existingOrder),
          trades: [],
          balances: this.getUserBalances(params.userId),
          deduplicated: true,
        };
      }

      const market = this.db
        .prepare(`SELECT * FROM exchange_markets WHERE id = ?`)
        .get(marketId) as Record<string, unknown> | undefined;
      if (!market) throw new ExchangeError('MARKET_NOT_FOUND', `Market ${marketId} not found`, 404);
      if (String(market.status) !== 'ACTIVE') {
        throw new ExchangeError(
          'MARKET_SUSPENDED',
          `Market ${marketId} is currently ${String(market.status)}`,
          503,
        );
      }

      const asset = this.db
        .prepare(`SELECT * FROM exchange_assets WHERE id = ?`)
        .get(String(market.base_asset_id)) as Record<string, unknown> | undefined;
      if (!asset || String(asset.status) !== 'ACTIVE' || !Number(asset.transferable)) {
        throw new ExchangeError('ASSET_NOT_ELIGIBLE', 'Base asset is not eligible for trading', 422);
      }

      const minQty = Number(market.min_order_credits);
      const maxQty = Number(market.max_order_credits);
      if (params.quantity < minQty || params.quantity > maxQty) {
        throw new ExchangeError(
          'QUANTITY_OUT_OF_RANGE',
          `Order quantity must be between ${minQty} and ${maxQty} credits`,
          400,
        );
      }

      const wallet = this.ledger.getWalletByUserId(params.userId);
      if (!wallet) throw new ExchangeError('WALLET_NOT_FOUND', 'Wallet not found', 404);
      if (wallet.status !== 'ACTIVE') {
        throw new ExchangeError('WALLET_INACTIVE', 'Wallet is frozen or closed', 403);
      }

      const feeBps =
        params.side === 'BUY' ? Number(market.buyer_fee_bps) : Number(market.seller_fee_bps);
      const maxSlippageBps =
        params.maxSlippageBps !== undefined
          ? Math.max(0, Math.min(5000, Math.floor(params.maxSlippageBps)))
          : Number(market.default_max_slippage_bps);

      // Recent order velocity check for suspicious activity auditing
      const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
      const recentRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM exchange_orders WHERE user_id = ? AND created_at >= ?`)
        .get(params.userId, oneMinuteAgo) as { cnt: number };

      let effectiveLimitMinor: number | null = params.limitPriceMinor ?? null;
      let requiredLockAmount = 0;

      // Pre-validate MARKET order liquidity & slippage protection
      if (params.orderType === 'MARKET') {
        const oppSide = params.side === 'BUY' ? 'SELL' : 'BUY';
        const candidates = this.db
          .prepare(
            `SELECT * FROM exchange_orders
             WHERE market_id = ? AND side = ? AND order_type = 'LIMIT'
               AND status IN ('OPEN', 'PARTIALLY_FILLED')
               AND user_id <> ?
             ORDER BY limit_price_minor ${oppSide === 'SELL' ? 'ASC' : 'DESC'}, seq ASC`,
          )
          .all(marketId, oppSide, params.userId) as Record<string, unknown>[];

        if (candidates.length === 0) {
          throw new ExchangeError(
            'INSUFFICIENT_LIQUIDITY',
            'No compatible liquidity available for market order',
            422,
          );
        }

        const refPrice = Number(candidates[0].limit_price_minor);
        const boundPrice = computeSlippagePriceBound({
          side: params.side,
          referencePriceMinor: refPrice,
          maxSlippageBps,
        });

        let simQty = 0;
        let simGross = 0;
        let simBuyerFee = 0;
        for (const c of candidates) {
          const cPrice = Number(c.limit_price_minor);
          if (params.side === 'BUY' && cPrice > boundPrice) break;
          if (params.side === 'SELL' && cPrice < boundPrice) break;
          const take = Math.min(params.quantity - simQty, Number(c.remaining_quantity));
          const gross = take * cPrice;
          simQty += take;
          simGross += gross;
          if (params.side === 'BUY') simBuyerFee += computeFeeMinor(gross, feeBps);
          if (simQty >= params.quantity) break;
        }

        if (simQty < params.quantity) {
          throw new ExchangeError(
            'INSUFFICIENT_LIQUIDITY',
            `Insufficient liquidity within slippage bound (${maxSlippageBps} bps). Available: ${simQty}, requested: ${params.quantity}`,
            422,
          );
        }

        effectiveLimitMinor = boundPrice;
        requiredLockAmount = params.side === 'BUY' ? simGross + simBuyerFee : params.quantity;
      } else {
        const tick = Number(market.price_tick_minor);
        if (effectiveLimitMinor! % tick !== 0) {
          throw new ExchangeError(
            'INVALID_PRICE_TICK',
            `Price must be a multiple of ${tick} minor units`,
            400,
          );
        }
        if (params.side === 'BUY') {
          const gross = params.quantity * effectiveLimitMinor!;
          requiredLockAmount = gross + computeFeeMinor(gross, feeBps);
        } else {
          requiredLockAmount = params.quantity;
        }
      }

      // Lock funds or credits atomically via double-entry ledger
      const ts = nowIso();
      const orderId = crypto.randomUUID();
      const orderRef = genRef('ORD');
      let lockJournalId: string;

      if (params.side === 'BUY') {
        const userFundsId = this.ensureUserFundsAccountId(wallet.id);
        const sysFundsEscrowId = this.getSystemAccountId('SYS:FUNDS_ESCROW');
        const availFunds = this.getAccountBalance(userFundsId);
        if (availFunds < requiredLockAmount) {
          throw new ExchangeError(
            'INSUFFICIENT_FUNDS',
            `Insufficient sandbox purchasing funds. Required: ${requiredLockAmount} paise, available: ${availFunds} paise`,
            422,
          );
        }
        lockJournalId = this.createJournalEntry({
          journalType: 'EXCHANGE_ESCROW_LOCK',
          description: `Escrow lock for BUY order ${orderRef}`,
          metadata: { orderId, orderRef, marketId, amountMinor: requiredLockAmount },
          lines: [
            { accountId: userFundsId, direction: 'DEBIT', amount: requiredLockAmount },
            { accountId: sysFundsEscrowId, direction: 'CREDIT', amount: requiredLockAmount },
          ],
        });
      } else {
        if (wallet.availableCredits < requiredLockAmount) {
          throw new ExchangeError(
            'INSUFFICIENT_CREDITS',
            `Insufficient eligible credits. Required: ${requiredLockAmount}, available: ${wallet.availableCredits}`,
            422,
          );
        }
        const userCreditId = this.getCreditAccountId(wallet.id);
        const sysCreditEscrowId = this.getSystemAccountId('SYS:ESCROW');
        lockJournalId = this.createJournalEntry({
          journalType: 'EXCHANGE_ESCROW_LOCK',
          description: `Escrow lock for SELL order ${orderRef}`,
          metadata: { orderId, orderRef, marketId, credits: requiredLockAmount },
          lines: [
            { accountId: userCreditId, direction: 'DEBIT', amount: requiredLockAmount },
            { accountId: sysCreditEscrowId, direction: 'CREDIT', amount: requiredLockAmount },
          ],
        });
        this.db
          .prepare(
            `UPDATE wallets
             SET available_credits = available_credits - ?,
                 pending_credits = pending_credits + ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(requiredLockAmount, requiredLockAmount, ts, wallet.id);
      }

      const reservedUnit = params.side === 'BUY' ? 'INR_MINOR' : 'OTT_CREDIT';
      this.db
        .prepare(
          `INSERT INTO exchange_orders (
             id, order_reference, market_id, user_id, wallet_id, side, order_type,
             limit_price_minor, max_slippage_bps, quantity, filled_quantity, remaining_quantity,
             reserved_amount, reserved_unit, fee_bps, status, rejection_reason,
             idempotency_key, request_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'OPEN', '', ?, ?, ?, ?)`,
        )
        .run(
          orderId,
          orderRef,
          marketId,
          params.userId,
          wallet.id,
          params.side,
          params.orderType,
          effectiveLimitMinor,
          maxSlippageBps,
          params.quantity,
          params.quantity,
          requiredLockAmount,
          reservedUnit,
          feeBps,
          params.idempotencyKey.trim(),
          requestHash,
          ts,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO exchange_reservations (
             id, order_id, user_id, wallet_id, reservation_type, unit,
             locked_amount, consumed_amount, released_amount, lock_journal_id, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'ACTIVE', ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          orderId,
          params.userId,
          wallet.id,
          params.side === 'BUY' ? 'FUNDS' : 'CREDITS',
          reservedUnit,
          requiredLockAmount,
          lockJournalId,
          ts,
          ts,
        );

      const susp = detectSuspiciousActivity({ recentOrderCount1m: Number(recentRow.cnt) });
      this.logExchangeAudit({
        userId: params.userId,
        marketId,
        action: 'ORDER_PLACED',
        resourceType: 'ORDER',
        resourceId: orderId,
        severity: susp.flagged ? 'WARNING' : 'INFO',
        metadata: {
          orderRef,
          side: params.side,
          orderType: params.orderType,
          quantity: params.quantity,
          limitPriceMinor: effectiveLimitMinor,
          reservedAmount: requiredLockAmount,
          ...(susp.flagged ? { suspiciousReasons: susp.reasons } : {}),
        },
      });

      // Run deterministic price-time priority matcher
      const trades = this.matchOrder(orderId);

      // Refund price-improvement / residual funds on BUY orders when filled or partially filled
      const updatedOrderRow = this.db
        .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
        .get(orderId) as Record<string, unknown>;

      if (params.side === 'BUY') {
        this.releaseExcessBuyFunds(orderId);
      }

      const finalOrderRow = this.db
        .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
        .get(orderId) as Record<string, unknown>;

      return {
        order: this.mapOrder(updatedOrderRow ? finalOrderRow : updatedOrderRow),
        trades,
        balances: this.getUserBalances(params.userId),
        deduplicated: false,
      };
    });
  }

  private matchOrder(takerOrderId: string): ExchangeTrade[] {
    const takerRow = this.db
      .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
      .get(takerOrderId) as Record<string, unknown>;
    const marketId = String(takerRow.market_id);
    const takerSide = String(takerRow.side) as ExchangeOrderSide;
    const takerUserId = String(takerRow.user_id);
    const takerLimit = Number(takerRow.limit_price_minor);
    let takerRemaining = Number(takerRow.remaining_quantity);

    const oppSide: ExchangeOrderSide = takerSide === 'BUY' ? 'SELL' : 'BUY';
    const makerCandidates = this.db
      .prepare(
        `SELECT * FROM exchange_orders
         WHERE market_id = ? AND side = ? AND order_type = 'LIMIT'
           AND status IN ('OPEN', 'PARTIALLY_FILLED')
           AND limit_price_minor ${takerSide === 'BUY' ? '<=' : '>='} ?
         ORDER BY limit_price_minor ${oppSide === 'SELL' ? 'ASC' : 'DESC'}, seq ASC`,
      )
      .all(marketId, oppSide, takerLimit) as Record<string, unknown>[];

    const executedTrades: ExchangeTrade[] = [];

    for (const maker of makerCandidates) {
      if (takerRemaining <= 0) break;
      const makerUserId = String(maker.user_id);
      if (makerUserId === takerUserId) {
        this.logExchangeAudit({
          userId: takerUserId,
          marketId,
          action: 'SELF_TRADE_BLOCKED',
          resourceType: 'ORDER',
          resourceId: takerOrderId,
          severity: 'WARNING',
          metadata: { makerOrderId: String(maker.id) },
        });
        continue;
      }

      const makerRemaining = Number(maker.remaining_quantity);
      if (makerRemaining <= 0) continue;

      const fillQty = Math.min(takerRemaining, makerRemaining);
      const execPriceMinor = Number(maker.limit_price_minor);

      const buyerOrder = takerSide === 'BUY' ? takerRow : maker;
      const sellerOrder = takerSide === 'SELL' ? takerRow : maker;
      const trade = this.settleFill({
        marketId,
        buyerOrder,
        sellerOrder,
        fillQty,
        execPriceMinor,
        makerSide: oppSide,
      });
      executedTrades.push(trade);
      takerRemaining -= fillQty;
    }

    return executedTrades;
  }

  private settleFill(params: {
    marketId: string;
    buyerOrder: Record<string, unknown>;
    sellerOrder: Record<string, unknown>;
    fillQty: number;
    execPriceMinor: number;
    makerSide: ExchangeOrderSide;
  }): ExchangeTrade {
    const ts = nowIso();
    const { marketId, buyerOrder, sellerOrder, fillQty, execPriceMinor, makerSide } = params;

    const buyOrderId = String(buyerOrder.id);
    const sellOrderId = String(sellerOrder.id);
    const buyerUserId = String(buyerOrder.user_id);
    const sellerUserId = String(sellerOrder.user_id);
    const buyerWalletId = String(buyerOrder.wallet_id);
    const sellerWalletId = String(sellerOrder.wallet_id);

    const grossMinor = fillQty * execPriceMinor;
    const buyerFeeBps = Number(buyerOrder.fee_bps);
    const sellerFeeBps = Number(sellerOrder.fee_bps);
    const buyerFeeMinor = computeFeeMinor(grossMinor, buyerFeeBps);
    const sellerFeeMinor = computeFeeMinor(grossMinor, sellerFeeBps);
    const sellerProceedsMinor = grossMinor - sellerFeeMinor;
    const totalFeeMinor = buyerFeeMinor + sellerFeeMinor;
    const buyerFundsConsumed = grossMinor + buyerFeeMinor;

    const sysCreditEscrowId = this.getSystemAccountId('SYS:ESCROW');
    const buyerCreditAccountId = this.getCreditAccountId(buyerWalletId);
    const creditJournalId = this.createJournalEntry({
      journalType: 'EXCHANGE_SETTLEMENT',
      description: `Exchange credit settlement (${fillQty} OTT @ ${execPriceMinor} paise)`,
      metadata: { buyOrderId, sellOrderId, fillQty, execPriceMinor },
      lines: [
        { accountId: sysCreditEscrowId, direction: 'DEBIT', amount: fillQty },
        { accountId: buyerCreditAccountId, direction: 'CREDIT', amount: fillQty },
      ],
    });

    const sysFundsEscrowId = this.getSystemAccountId('SYS:FUNDS_ESCROW');
    const sellerFundsAccountId = this.ensureUserFundsAccountId(sellerWalletId);
    const sysExchangeFeeId = this.getSystemAccountId('SYS:EXCHANGE_FEE');
    const fundsJournalLines: Array<{ accountId: string; direction: 'DEBIT' | 'CREDIT'; amount: number }> = [
      { accountId: sysFundsEscrowId, direction: 'DEBIT', amount: buyerFundsConsumed },
      { accountId: sellerFundsAccountId, direction: 'CREDIT', amount: sellerProceedsMinor },
    ];
    if (totalFeeMinor > 0) {
      fundsJournalLines.push({ accountId: sysExchangeFeeId, direction: 'CREDIT', amount: totalFeeMinor });
    }
    const fundsJournalId = this.createJournalEntry({
      journalType: 'EXCHANGE_SETTLEMENT',
      description: `Exchange funds settlement (${grossMinor} paise gross, ${totalFeeMinor} paise fee)`,
      metadata: { buyOrderId, sellOrderId, grossMinor, buyerFeeMinor, sellerFeeMinor, sellerProceedsMinor },
      lines: fundsJournalLines,
    });

    // Update cached wallet credit balances (escrowed credits move from seller.pending to buyer.available)
    this.db
      .prepare(
        `UPDATE wallets SET pending_credits = pending_credits - ?, updated_at = ? WHERE id = ?`,
      )
      .run(fillQty, ts, sellerWalletId);
    this.db
      .prepare(
        `UPDATE wallets SET available_credits = available_credits + ?, updated_at = ? WHERE id = ?`,
      )
      .run(fillQty, ts, buyerWalletId);

    const tradeRef = genRef('TRD');
    const settlementRef = genRef('STL');

    // Record Wallet transaction receipts for both participants
    const buyerTxId = crypto.randomUUID();
    const sellerTxId = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO transactions (
           id, reference, type, status, sender_wallet_id, recipient_wallet_id,
           amount, fee_amount, note, journal_id, metadata, created_at, updated_at
         ) VALUES (?, ?, 'EXCHANGE_BUY', 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        buyerTxId,
        genRef('EXT'),
        sellerWalletId,
        buyerWalletId,
        fillQty,
        buyerFeeMinor,
        `Exchange buy ${fillQty} OTT @ ${execPriceMinor} paise (${tradeRef})`,
        creditJournalId,
        JSON.stringify({ tradeRef, settlementRef, priceMinor: execPriceMinor, grossMinor }),
        ts,
        ts,
      );
    this.db
      .prepare(
        `INSERT INTO transactions (
           id, reference, type, status, sender_wallet_id, recipient_wallet_id,
           amount, fee_amount, note, journal_id, metadata, created_at, updated_at
         ) VALUES (?, ?, 'EXCHANGE_SELL', 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sellerTxId,
        genRef('EXT'),
        sellerWalletId,
        buyerWalletId,
        fillQty,
        sellerFeeMinor,
        `Exchange sell ${fillQty} OTT @ ${execPriceMinor} paise (${tradeRef})`,
        creditJournalId,
        JSON.stringify({ tradeRef, settlementRef, priceMinor: execPriceMinor, grossMinor, sellerProceedsMinor }),
        ts,
        ts,
      );

    const settlementId = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO exchange_settlements (
           id, settlement_reference, market_id, credit_journal_id, funds_journal_id,
           buyer_transaction_id, seller_transaction_id, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SETTLED', ?)`,
      )
      .run(settlementId, settlementRef, marketId, creditJournalId, fundsJournalId, buyerTxId, sellerTxId, ts);

    const tradeId = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO exchange_trades (
           id, trade_reference, market_id, buy_order_id, sell_order_id,
           buyer_user_id, seller_user_id, buyer_wallet_id, seller_wallet_id,
           settlement_id, quantity, price_minor, gross_minor,
           buyer_fee_minor, seller_fee_minor, total_fee_minor, seller_proceeds_minor,
           maker_side, executed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tradeId,
        tradeRef,
        marketId,
        buyOrderId,
        sellOrderId,
        buyerUserId,
        sellerUserId,
        buyerWalletId,
        sellerWalletId,
        settlementId,
        fillQty,
        execPriceMinor,
        grossMinor,
        buyerFeeMinor,
        sellerFeeMinor,
        totalFeeMinor,
        sellerProceedsMinor,
        makerSide,
        ts,
      );

    if (buyerFeeMinor > 0) {
      this.db
        .prepare(
          `INSERT INTO exchange_fees (id, market_id, trade_id, user_id, fee_role, fee_bps, amount_minor, currency, created_at)
           VALUES (?, ?, ?, ?, 'BUYER', ?, ?, 'INR', ?)`,
        )
        .run(crypto.randomUUID(), marketId, tradeId, buyerUserId, buyerFeeBps, buyerFeeMinor, ts);
    }
    if (sellerFeeMinor > 0) {
      this.db
        .prepare(
          `INSERT INTO exchange_fees (id, market_id, trade_id, user_id, fee_role, fee_bps, amount_minor, currency, created_at)
           VALUES (?, ?, ?, ?, 'SELLER', ?, ?, 'INR', ?)`,
        )
        .run(crypto.randomUUID(), marketId, tradeId, sellerUserId, sellerFeeBps, sellerFeeMinor, ts);
    }

    this.db
      .prepare(
        `INSERT INTO exchange_price_history (id, market_id, trade_id, price_minor, quantity, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), marketId, tradeId, execPriceMinor, fillQty, ts);

    // Update orders
    this.db
      .prepare(
        `UPDATE exchange_orders
         SET filled_quantity = filled_quantity + ?,
             remaining_quantity = remaining_quantity - ?,
             status = CASE WHEN remaining_quantity - ? = 0 THEN 'FILLED' ELSE 'PARTIALLY_FILLED' END,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(fillQty, fillQty, fillQty, ts, buyOrderId);

    this.db
      .prepare(
        `UPDATE exchange_orders
         SET filled_quantity = filled_quantity + ?,
             remaining_quantity = remaining_quantity - ?,
             status = CASE WHEN remaining_quantity - ? = 0 THEN 'FILLED' ELSE 'PARTIALLY_FILLED' END,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(fillQty, fillQty, fillQty, ts, sellOrderId);

    // Update reservations
    this.db
      .prepare(
        `UPDATE exchange_reservations
         SET consumed_amount = consumed_amount + ?,
             status = CASE WHEN consumed_amount + ? + released_amount >= locked_amount THEN 'CONSUMED' ELSE 'PARTIAL' END,
             updated_at = ?
         WHERE order_id = ?`,
      )
      .run(buyerFundsConsumed, buyerFundsConsumed, ts, buyOrderId);

    this.db
      .prepare(
        `UPDATE exchange_reservations
         SET consumed_amount = consumed_amount + ?,
             status = CASE WHEN consumed_amount + ? + released_amount >= locked_amount THEN 'CONSUMED' ELSE 'PARTIAL' END,
             updated_at = ?
         WHERE order_id = ?`,
      )
      .run(fillQty, fillQty, ts, sellOrderId);

    this.logExchangeAudit({
      userId: buyerUserId,
      marketId,
      action: 'TRADE_SETTLED',
      resourceType: 'TRADE',
      resourceId: tradeId,
      metadata: {
        tradeRef,
        settlementRef,
        sellerUserId,
        fillQty,
        execPriceMinor,
        grossMinor,
        totalFeeMinor,
      },
    });

    const tradeRow = this.db
      .prepare(
        `SELECT t.*, bw.wallet_id AS buyer_public_id, sw.wallet_id AS seller_public_id
         FROM exchange_trades t
         JOIN wallets bw ON bw.id = t.buyer_wallet_id
         JOIN wallets sw ON sw.id = t.seller_wallet_id
         WHERE t.id = ?`,
      )
      .get(tradeId) as Record<string, unknown>;

    return this.mapTrade(tradeRow);
  }

  private releaseExcessBuyFunds(orderId: string): void {
    const order = this.db
      .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
      .get(orderId) as Record<string, unknown> | undefined;
    if (!order || String(order.side) !== 'BUY') return;

    const resv = this.db
      .prepare(`SELECT * FROM exchange_reservations WHERE order_id = ?`)
      .get(orderId) as Record<string, unknown> | undefined;
    if (!resv) return;

    const locked = Number(resv.locked_amount);
    const consumed = Number(resv.consumed_amount);
    const released = Number(resv.released_amount);
    const currentHeld = locked - consumed - released;
    if (currentHeld <= 0) return;

    const remQty = Number(order.remaining_quantity);
    let requiredForRemaining = 0;
    if (remQty > 0 && String(order.order_type) === 'LIMIT') {
      const remGross = remQty * Number(order.limit_price_minor);
      requiredForRemaining = remGross + computeFeeMinor(remGross, Number(order.fee_bps));
    }

    const excess = currentHeld - requiredForRemaining;
    if (excess <= 0) return;

    const sysFundsEscrowId = this.getSystemAccountId('SYS:FUNDS_ESCROW');
    const userFundsId = this.ensureUserFundsAccountId(String(order.wallet_id));
    this.createJournalEntry({
      journalType: 'EXCHANGE_ESCROW_RELEASE',
      description: `Release price-improvement/residual funds for ${String(order.order_reference)}`,
      metadata: { orderId, excessMinor: excess },
      lines: [
        { accountId: sysFundsEscrowId, direction: 'DEBIT', amount: excess },
        { accountId: userFundsId, direction: 'CREDIT', amount: excess },
      ],
    });

    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE exchange_reservations
         SET released_amount = released_amount + ?,
             status = CASE
               WHEN consumed_amount + released_amount + ? >= locked_amount
                 THEN CASE WHEN consumed_amount > 0 THEN 'CONSUMED' ELSE 'RELEASED' END
               ELSE 'PARTIAL'
             END,
             updated_at = ?
         WHERE order_id = ?`,
      )
      .run(excess, excess, ts, orderId);
  }

  cancelOrder(userId: string, orderId: string): { order: ExchangeOrder; balances: ExchangeUserBalances } {
    return this.ledger.runInImmediateTx(() => {
      const order = this.db
        .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
        .get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new ExchangeError('ORDER_NOT_FOUND', 'Order not found', 404);
      if (String(order.user_id) !== userId) {
        throw new ExchangeError('FORBIDDEN', 'You can only cancel your own orders', 403);
      }

      const status = String(order.status);
      if (status !== 'OPEN' && status !== 'PARTIALLY_FILLED') {
        throw new ExchangeError(
          'INVALID_ORDER_STATE',
          `Cannot cancel order in state ${status}`,
          409,
        );
      }

      const resv = this.db
        .prepare(`SELECT * FROM exchange_reservations WHERE order_id = ?`)
        .get(orderId) as Record<string, unknown> | undefined;

      const ts = nowIso();
      if (resv) {
        const remainingLocked =
          Number(resv.locked_amount) - Number(resv.consumed_amount) - Number(resv.released_amount);

        if (remainingLocked > 0) {
          if (String(order.side) === 'SELL') {
            const sysCreditEscrowId = this.getSystemAccountId('SYS:ESCROW');
            const userCreditId = this.getCreditAccountId(String(order.wallet_id));
            this.createJournalEntry({
              journalType: 'EXCHANGE_ESCROW_RELEASE',
              description: `Release escrowed credits for cancelled order ${String(order.order_reference)}`,
              metadata: { orderId, credits: remainingLocked },
              lines: [
                { accountId: sysCreditEscrowId, direction: 'DEBIT', amount: remainingLocked },
                { accountId: userCreditId, direction: 'CREDIT', amount: remainingLocked },
              ],
            });
            this.db
              .prepare(
                `UPDATE wallets
                 SET available_credits = available_credits + ?,
                     pending_credits = pending_credits - ?,
                     updated_at = ?
                 WHERE id = ?`,
              )
              .run(remainingLocked, remainingLocked, ts, String(order.wallet_id));
          } else {
            const sysFundsEscrowId = this.getSystemAccountId('SYS:FUNDS_ESCROW');
            const userFundsId = this.ensureUserFundsAccountId(String(order.wallet_id));
            this.createJournalEntry({
              journalType: 'EXCHANGE_ESCROW_RELEASE',
              description: `Release escrowed funds for cancelled order ${String(order.order_reference)}`,
              metadata: { orderId, amountMinor: remainingLocked },
              lines: [
                { accountId: sysFundsEscrowId, direction: 'DEBIT', amount: remainingLocked },
                { accountId: userFundsId, direction: 'CREDIT', amount: remainingLocked },
              ],
            });
          }

          this.db
            .prepare(
              `UPDATE exchange_reservations
               SET released_amount = released_amount + ?,
                   status = 'RELEASED',
                   updated_at = ?
               WHERE order_id = ?`,
            )
            .run(remainingLocked, ts, orderId);
        }
      }

      this.db
        .prepare(`UPDATE exchange_orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?`)
        .run(ts, orderId);

      this.logExchangeAudit({
        userId,
        marketId: String(order.market_id),
        action: 'ORDER_CANCELLED',
        resourceType: 'ORDER',
        resourceId: orderId,
        metadata: { orderRef: String(order.order_reference) },
      });

      const updated = this.db
        .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
        .get(orderId) as Record<string, unknown>;

      return {
        order: this.mapOrder(updated),
        balances: this.getUserBalances(userId),
      };
    });
  }

  getOrderById(userId: string, orderId: string): { order: ExchangeOrder; trades: ExchangeTrade[] } {
    const row = this.db
      .prepare(`SELECT * FROM exchange_orders WHERE id = ?`)
      .get(orderId) as Record<string, unknown> | undefined;
    if (!row) throw new ExchangeError('ORDER_NOT_FOUND', 'Order not found', 404);
    if (String(row.user_id) !== userId) {
      throw new ExchangeError('FORBIDDEN', 'You can only view your own orders', 403);
    }
    const tradeRows = this.db
      .prepare(
        `SELECT t.*, bw.wallet_id AS buyer_public_id, sw.wallet_id AS seller_public_id
         FROM exchange_trades t
         JOIN wallets bw ON bw.id = t.buyer_wallet_id
         JOIN wallets sw ON sw.id = t.seller_wallet_id
         WHERE t.buy_order_id = ? OR t.sell_order_id = ?
         ORDER BY t.executed_at DESC`,
      )
      .all(orderId, orderId) as Record<string, unknown>[];

    return {
      order: this.mapOrder(row),
      trades: tradeRows.map((r) => this.mapTrade(r)),
    };
  }

  listUserOrders(userId: string, marketId?: string, status?: string): ExchangeOrder[] {
    const conditions = ['user_id = ?'];
    const args: Array<string | number> = [userId];
    if (marketId) {
      conditions.push('market_id = ?');
      args.push(marketId);
    }
    if (status === 'ACTIVE') {
      conditions.push(`status IN ('OPEN', 'PARTIALLY_FILLED')`);
    } else if (status) {
      conditions.push('status = ?');
      args.push(status);
    }
    const rows = this.db
      .prepare(`SELECT * FROM exchange_orders WHERE ${conditions.join(' AND ')} ORDER BY seq DESC LIMIT 100`)
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => this.mapOrder(r));
  }

  listRecentTrades(marketId = 'OTT_SANDBOX-INR', limit = 50): ExchangeTrade[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, bw.wallet_id AS buyer_public_id, sw.wallet_id AS seller_public_id
         FROM exchange_trades t
         JOIN wallets bw ON bw.id = t.buyer_wallet_id
         JOIN wallets sw ON sw.id = t.seller_wallet_id
         WHERE t.market_id = ?
         ORDER BY t.executed_at DESC, t.rowid DESC
         LIMIT ?`,
      )
      .all(marketId, Math.min(200, Math.max(1, limit))) as Record<string, unknown>[];
    return rows.map((r) => this.mapTrade(r));
  }

  listUserTrades(userId: string, limit = 50): ExchangeUserTrade[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, bw.wallet_id AS buyer_public_id, sw.wallet_id AS seller_public_id
         FROM exchange_trades t
         JOIN wallets bw ON bw.id = t.buyer_wallet_id
         JOIN wallets sw ON sw.id = t.seller_wallet_id
         WHERE t.buyer_user_id = ? OR t.seller_user_id = ?
         ORDER BY t.executed_at DESC, t.rowid DESC
         LIMIT ?`,
      )
      .all(userId, userId, Math.min(200, Math.max(1, limit))) as Record<string, unknown>[];

    return rows.map((r) => {
      const base = this.mapTrade(r);
      const isBuyer = String(r.buyer_user_id) === userId;
      return {
        ...base,
        role: isBuyer ? 'BUYER' : 'SELLER',
        userFeeMinor: isBuyer ? base.buyerFeeMinor : base.sellerFeeMinor,
        netCashDeltaMinor: isBuyer ? -(base.grossMinor + base.buyerFeeMinor) : base.sellerProceedsMinor,
        creditDelta: isBuyer ? base.quantity : -base.quantity,
      };
    });
  }

  listPriceHistory(marketId = 'OTT_SANDBOX-INR', limit = 100): ExchangePricePoint[] {
    const rows = this.db
      .prepare(
        `SELECT trade_id, price_minor, quantity, recorded_at
         FROM exchange_price_history
         WHERE market_id = ?
         ORDER BY recorded_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(marketId, Math.min(500, Math.max(1, limit))) as Record<string, unknown>[];

    return rows.map((r) => ({
      tradeId: String(r.trade_id),
      priceMinor: Number(r.price_minor),
      quantity: Number(r.quantity),
      recordedAt: String(r.recorded_at),
    }));
  }

  listUserSettlements(userId: string, limit = 50): ExchangeSettlement[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, t.trade_reference, t.quantity, t.price_minor, t.gross_minor,
                t.buyer_fee_minor, t.seller_fee_minor, t.total_fee_minor,
                t.seller_proceeds_minor, t.buyer_user_id
         FROM exchange_settlements s
         JOIN exchange_trades t ON t.settlement_id = s.id
         WHERE t.buyer_user_id = ? OR t.seller_user_id = ?
         ORDER BY s.created_at DESC
         LIMIT ?`,
      )
      .all(userId, userId, Math.min(200, Math.max(1, limit))) as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      settlementReference: String(r.settlement_reference),
      marketId: String(r.market_id),
      tradeReference: String(r.trade_reference),
      creditJournalId: String(r.credit_journal_id),
      fundsJournalId: String(r.funds_journal_id),
      buyerTransactionId: r.buyer_transaction_id ? String(r.buyer_transaction_id) : null,
      sellerTransactionId: r.seller_transaction_id ? String(r.seller_transaction_id) : null,
      quantity: Number(r.quantity),
      priceMinor: Number(r.price_minor),
      grossMinor: Number(r.gross_minor),
      buyerFeeMinor: Number(r.buyer_fee_minor),
      sellerFeeMinor: Number(r.seller_fee_minor),
      totalFeeMinor: Number(r.total_fee_minor),
      sellerProceedsMinor: Number(r.seller_proceeds_minor),
      role: String(r.buyer_user_id) === userId ? 'BUYER' : 'SELLER',
      status: String(r.status) as ExchangeSettlement['status'],
      createdAt: String(r.created_at),
    }));
  }

  listUserFees(userId: string, limit = 50): {
    fees: ExchangeFeeRecord[];
    totalPaidByUserMinor: number;
    schedule: Array<{ marketId: string; buyerFeeBps: number; sellerFeeBps: number }>;
  } {
    const rows = this.db
      .prepare(
        `SELECT f.*, t.trade_reference
         FROM exchange_fees f
         JOIN exchange_trades t ON t.id = f.trade_id
         WHERE f.user_id = ?
         ORDER BY f.created_at DESC
         LIMIT ?`,
      )
      .all(userId, Math.min(200, Math.max(1, limit))) as Record<string, unknown>[];

    const sumRow = this.db
      .prepare(`SELECT COALESCE(SUM(amount_minor), 0) AS total FROM exchange_fees WHERE user_id = ?`)
      .get(userId) as { total: number };

    const markets = this.db
      .prepare(`SELECT id, buyer_fee_bps, seller_fee_bps FROM exchange_markets ORDER BY id ASC`)
      .all() as Array<{ id: string; buyer_fee_bps: number; seller_fee_bps: number }>;

    return {
      fees: rows.map((r) => ({
        id: String(r.id),
        marketId: String(r.market_id),
        tradeId: String(r.trade_id),
        tradeReference: String(r.trade_reference),
        feeRole: String(r.fee_role) as ExchangeFeeRecord['feeRole'],
        feeBps: Number(r.fee_bps),
        amountMinor: Number(r.amount_minor),
        currency: String(r.currency),
        createdAt: String(r.created_at),
      })),
      totalPaidByUserMinor: Number(sumRow.total),
      schedule: markets.map((m) => ({
        marketId: m.id,
        buyerFeeBps: Number(m.buyer_fee_bps),
        sellerFeeBps: Number(m.seller_fee_bps),
      })),
    };
  }

  setMarketStatus(params: {
    marketId: string;
    status: ExchangeMarketStatus;
    reason?: string;
    actorUserId?: string | null;
  }): ExchangeMarket {
    const ts = nowIso();
    const res = this.db
      .prepare(
        `UPDATE exchange_markets SET status = ?, suspension_reason = ?, updated_at = ? WHERE id = ?`,
      )
      .run(params.status, params.reason ?? '', ts, params.marketId);
    if (res.changes === 0) {
      throw new ExchangeError('MARKET_NOT_FOUND', `Market ${params.marketId} not found`, 404);
    }

    this.logExchangeAudit({
      userId: params.actorUserId ?? null,
      marketId: params.marketId,
      action: 'MARKET_STATUS_CHANGED',
      resourceType: 'MARKET',
      resourceId: params.marketId,
      severity: params.status === 'SUSPENDED' ? 'CRITICAL' : 'INFO',
      metadata: { status: params.status, reason: params.reason ?? '' },
    });

    const market = this.listMarkets().find((m) => m.id === params.marketId);
    if (!market) throw new ExchangeError('MARKET_NOT_FOUND', 'Market not found', 404);
    return market;
  }

  reconcileExchange(): ExchangeReconciliationReport {
    const creditsIssuance = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 0) AS v
         FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id
         WHERE la.account_code = 'SYS:ISSUANCE'`,
      )
      .get() as { v: number };

    const walletsSum = this.db
      .prepare(
        `SELECT COALESCE(SUM(available_credits), 0) AS avail, COALESCE(SUM(pending_credits), 0) AS pend
         FROM wallets`,
      )
      .get() as { avail: number; pend: number };

    const creditEscrowLedger = this.getAccountBalance(this.getSystemAccountId('SYS:ESCROW'));
    const totalCreditsIssued = Number(creditsIssuance.v);
    const totalCreditsAvailable = Number(walletsSum.avail);
    const totalCreditsEscrowed = Number(walletsSum.pend);

    const fundsIssuance = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 0) AS v
         FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id
         WHERE la.account_code = 'SYS:FUNDS_ISSUANCE'`,
      )
      .get() as { v: number };

    const fundsAvailableRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0) AS v
         FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id
         WHERE la.account_type = 'USER_CASH'`,
      )
      .get() as { v: number };

    const fundsEscrowLedger = this.getAccountBalance(this.getSystemAccountId('SYS:FUNDS_ESCROW'));
    const totalExchangeFeesMinor = this.getAccountBalance(this.getSystemAccountId('SYS:EXCHANGE_FEE'));

    const fundsResvRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(locked_amount - consumed_amount - released_amount), 0) AS v
         FROM exchange_reservations
         WHERE reservation_type = 'FUNDS' AND status IN ('ACTIVE', 'PARTIAL')`,
      )
      .get() as { v: number };

    const totalFundsIssuedMinor = Number(fundsIssuance.v);
    const totalFundsAvailableMinor = Number(fundsAvailableRow.v);
    const totalFundsEscrowedMinor = Number(fundsResvRow.v);

    return {
      totalCreditsIssued,
      totalCreditsAvailable,
      totalCreditsEscrowed,
      creditEscrowLedgerBalance: creditEscrowLedger,
      creditsBalanced:
        totalCreditsIssued === totalCreditsAvailable + totalCreditsEscrowed &&
        totalCreditsEscrowed === creditEscrowLedger,
      totalFundsIssuedMinor,
      totalFundsAvailableMinor,
      totalFundsEscrowedMinor,
      fundsEscrowLedgerBalanceMinor: fundsEscrowLedger,
      totalExchangeFeesMinor,
      fundsBalanced:
        totalFundsIssuedMinor ===
          totalFundsAvailableMinor + fundsEscrowLedger + totalExchangeFeesMinor &&
        totalFundsEscrowedMinor === fundsEscrowLedger,
    };
  }
}

const globalForExchange = globalThis as unknown as {
  __ottuneExchange?: OttuneExchangeStore;
  __ottuneExchangeDbPath?: string;
};

export function getExchangeStore(): OttuneExchangeStore {
  // Re-bind if tests swap OTTUNE_DB_PATH
  const currentPath = process.env.OTTUNE_DB_PATH ?? '';
  if (!globalForExchange.__ottuneExchange || globalForExchange.__ottuneExchangeDbPath !== currentPath) {
    globalForExchange.__ottuneExchange = new OttuneExchangeStore(getLedgerStore());
    globalForExchange.__ottuneExchangeDbPath = currentPath;
  }
  return globalForExchange.__ottuneExchange;
}
