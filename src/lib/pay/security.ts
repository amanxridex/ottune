import crypto from 'node:crypto';
import type { PayFeeSchedule } from '@/lib/pay/types';

/**
 * Computes exact integer merchant payment fee using a frozen fee schedule.
 * Guarantees grossCredits === feeCredits + merchantNetCredits.
 */
export function calculatePayFee(
  amountCredits: number,
  schedule: Pick<PayFeeSchedule, 'percentageBps' | 'fixedFeeCredits' | 'minFeeCredits' | 'maxFeeCredits'>,
): { feeCredits: number; merchantNetCredits: number } {
  if (!Number.isInteger(amountCredits) || amountCredits <= 0) {
    throw new Error('amountCredits must be a positive integer');
  }
  let fee = Math.floor((amountCredits * schedule.percentageBps + 5000) / 10000) + schedule.fixedFeeCredits;
  if (fee < schedule.minFeeCredits) fee = schedule.minFeeCredits;
  if (schedule.maxFeeCredits !== null && fee > schedule.maxFeeCredits) fee = schedule.maxFeeCredits;
  if (fee > amountCredits) fee = amountCredits;
  return {
    feeCredits: fee,
    merchantNetCredits: amountCredits - fee,
  };
}

/**
 * Generates SHA-256 hash for API key storage (plaintext keys are never persisted).
 */
export function hashApiKey(secretKey: string): string {
  return crypto.createHash('sha256').update(secretKey, 'utf8').digest('hex');
}

/**
 * Signs an outbound merchant webhook payload with HMAC-SHA256 over `<timestamp>.<rawBody>`.
 */
export function signWebhookPayload(params: {
  secret: string;
  timestamp: number;
  rawBody: string;
}): string {
  const signedPayload = `${params.timestamp}.${params.rawBody}`;
  return crypto.createHmac('sha256', params.secret).update(signedPayload, 'utf8').digest('hex');
}

/**
 * Verifies an HMAC-SHA256 webhook signature with timestamp replay protection (default 300s).
 */
export function verifyWebhookSignature(params: {
  secret: string;
  timestamp: number;
  rawBody: string;
  signature: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): { valid: boolean; reason?: string } {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = params.toleranceSeconds ?? 300;
  if (!Number.isFinite(params.timestamp) || Math.abs(now - params.timestamp) > tolerance) {
    return { valid: false, reason: 'TIMESTAMP_OUT_OF_RANGE' };
  }
  const expected = signWebhookPayload({
    secret: params.secret,
    timestamp: params.timestamp,
    rawBody: params.rawBody,
  });
  const a = Buffer.from(params.signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { valid: true };
}

/**
 * Validates outbound webhook URLs against SSRF, private/loopback/metadata IPs,
 * and unsafe protocols.
 */
export function validateSafeWebhookUrl(rawUrl: string): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { safe: false, reason: 'INVALID_URL' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { safe: false, reason: 'UNSUPPORTED_PROTOCOL' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return { safe: false, reason: 'PRIVATE_HOST_BLOCKED' };
  }

  // IPv4 private / loopback / link-local / metadata ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return { safe: false, reason: 'PRIVATE_IP_BLOCKED' };
    }
  }

  return { safe: true };
}

/**
 * Validates merchant redirect/return URLs (allows only http/https without javascript:/data:).
 */
export function sanitizeReturnUrl(rawUrl: string | undefined): string {
  if (!rawUrl || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getAppBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    'http://localhost:3000'
  );
}
