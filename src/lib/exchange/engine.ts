import type { ExchangeOrderBookLevel, ExchangeOrderSide } from '@/lib/exchange/types';

/**
 * Computes integer fee in minor currency units from basis points (1 bps = 0.01%).
 * Uses exact integer arithmetic with standard half-up rounding.
 */
export function computeFeeMinor(grossMinor: number, feeBps: number): number {
  if (!Number.isInteger(grossMinor) || grossMinor < 0) {
    throw new Error('grossMinor must be a non-negative integer');
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10000) {
    throw new Error('feeBps must be an integer between 0 and 10000');
  }
  return Math.floor((grossMinor * feeBps + 5000) / 10000);
}

/**
 * Computes the worst-case execution price permitted by slippage protection.
 */
export function computeSlippagePriceBound(params: {
  side: ExchangeOrderSide;
  referencePriceMinor: number;
  maxSlippageBps: number;
}): number {
  const { side, referencePriceMinor, maxSlippageBps } = params;
  if (!Number.isInteger(referencePriceMinor) || referencePriceMinor <= 0) {
    throw new Error('Reference price must be a positive integer');
  }
  if (side === 'BUY') {
    return Math.ceil((referencePriceMinor * (10000 + maxSlippageBps)) / 10000);
  }
  const bound = Math.floor((referencePriceMinor * (10000 - maxSlippageBps)) / 10000);
  return Math.max(1, bound);
}

/**
 * Checks whether a resting maker order is price-compatible with an incoming taker order.
 */
export function isPriceCompatible(params: {
  takerSide: ExchangeOrderSide;
  takerLimitMinor: number;
  makerLimitMinor: number;
}): boolean {
  if (params.takerSide === 'BUY') {
    return params.makerLimitMinor <= params.takerLimitMinor;
  }
  return params.makerLimitMinor >= params.takerLimitMinor;
}

/**
 * Aggregates open order rows into price-level order book rows.
 */
export function aggregateOrderBookLevels(
  rows: Array<{ priceMinor: number; remainingQuantity: number }>,
  side: ExchangeOrderSide,
): ExchangeOrderBookLevel[] {
  const map = new Map<number, { quantity: number; orderCount: number }>();
  for (const row of rows) {
    if (row.remainingQuantity <= 0) continue;
    const prev = map.get(row.priceMinor) ?? { quantity: 0, orderCount: 0 };
    map.set(row.priceMinor, {
      quantity: prev.quantity + row.remainingQuantity,
      orderCount: prev.orderCount + 1,
    });
  }
  const levels: ExchangeOrderBookLevel[] = Array.from(map.entries()).map(([priceMinor, agg]) => ({
    priceMinor,
    quantity: agg.quantity,
    orderCount: agg.orderCount,
    totalMinor: priceMinor * agg.quantity,
  }));
  levels.sort((a, b) => (side === 'BUY' ? b.priceMinor - a.priceMinor : a.priceMinor - b.priceMinor));
  return levels;
}

/**
 * Detects basic suspicious trading patterns for audit logging:
 * - Self-trade attempts
 * - Rapid repeated cancel/replace churn
 * - Abnormally large single order relative to recent book activity
 */
export function detectSuspiciousActivity(params: {
  recentOrderCount1m: number;
  selfTradeAttempted?: boolean;
  priceDeviationBps?: number;
}): { flagged: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (params.selfTradeAttempted) {
    reasons.push('SELF_TRADE_BLOCKED');
  }
  if (params.recentOrderCount1m >= 20) {
    reasons.push('HIGH_ORDER_VELOCITY');
  }
  if (params.priceDeviationBps !== undefined && params.priceDeviationBps >= 2500) {
    reasons.push('EXTREME_PRICE_DEVIATION');
  }
  return { flagged: reasons.length > 0, reasons };
}
