import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { signWebhookPayload, validateSafeWebhookUrl } from '@/lib/pay/security';

export interface WebhookDispatchSummary {
  claimed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  blockedSsrf: number;
}

const MAX_ATTEMPTS = 5;

/**
 * Durable outbound webhook delivery worker with SSRF protection,
 * HMAC-SHA256 signing, exponential backoff retry, and dead-letter handling.
 *
 * NOTE: Ottune Pay V1 runs in sandbox mode locally. Calling this worker performs
 * real HTTP POST requests only to validated public URLs; private/loopback/metadata
 * destinations are permanently blocked as BLOCKED_SSRF.
 */
export async function dispatchPendingWebhooks(options?: {
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<WebhookDispatchSummary> {
  const db = getLedgerStore().getDatabase();
  const limit = Math.min(50, Math.max(1, options?.limit ?? 10));
  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowIso = new Date().toISOString();

  const rows = db
    .prepare(
      `SELECT d.id, d.attempt_count, o.event_id, o.event_type, o.payload, e.url, e.signing_secret
       FROM pay_webhook_deliveries d
       JOIN pay_event_outbox o ON o.id = d.outbox_event_id
       JOIN pay_webhook_endpoints e ON e.id = d.endpoint_id
       WHERE d.status = 'PENDING' AND (d.next_retry_at IS NULL OR d.next_retry_at <= ?)
       ORDER BY d.created_at ASC
       LIMIT ?`,
    )
    .all(nowIso, limit) as Array<{
      id: string;
      attempt_count: number;
      event_id: string;
      event_type: string;
      payload: string;
      url: string;
      signing_secret: string;
    }>;

  const summary: WebhookDispatchSummary = {
    claimed: rows.length,
    delivered: 0,
    retried: 0,
    deadLettered: 0,
    blockedSsrf: 0,
  };

  for (const row of rows) {
    const check = validateSafeWebhookUrl(row.url);
    if (!check.safe) {
      db.prepare(
        `UPDATE pay_webhook_deliveries SET status = 'BLOCKED_SSRF', last_error = ? WHERE id = ?`,
      ).run(check.reason || 'SSRF_BLOCKED', row.id);
      summary.blockedSsrf += 1;
      continue;
    }

    const attempt = Number(row.attempt_count) + 1;
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signWebhookPayload({
      secret: row.signing_secret,
      timestamp,
      rawBody: row.payload,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl(row.url, {
        method: 'POST',
        redirect: 'error', // Block unsafe redirect SSRF bypasses
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Ottune-Event-Id': row.event_id,
          'X-Ottune-Event-Type': row.event_type,
          'X-Ottune-Timestamp': String(timestamp),
          'X-Ottune-Signature': signature,
        },
        body: row.payload,
      });
      clearTimeout(timer);

      if (res.ok) {
        db.prepare(
          `UPDATE pay_webhook_deliveries
           SET status = 'DELIVERED', attempt_count = ?, http_status = ?,
               signature_header = ?, timestamp_header = ?, delivered_at = ?, last_error = ''
           WHERE id = ?`,
        ).run(attempt, res.status, signature, String(timestamp), new Date().toISOString(), row.id);
        summary.delivered += 1;
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (err) {
      clearTimeout(timer);
      const errMsg = err instanceof Error ? err.message : 'Delivery error';
      if (attempt >= MAX_ATTEMPTS) {
        db.prepare(
          `UPDATE pay_webhook_deliveries
           SET status = 'FAILED', attempt_count = ?, last_error = ?
           WHERE id = ?`,
        ).run(attempt, errMsg, row.id);
        summary.deadLettered += 1;
      } else {
        const backoffSec = Math.min(3600, Math.pow(2, attempt) * 15);
        const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
        db.prepare(
          `UPDATE pay_webhook_deliveries
           SET status = 'PENDING', attempt_count = ?, last_error = ?, next_retry_at = ?
           WHERE id = ?`,
        ).run(attempt, errMsg, nextRetry, row.id);
        summary.retried += 1;
      }
    }
  }

  return summary;
}
