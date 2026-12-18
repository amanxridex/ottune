import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { paymentProvider } from '@/lib/payments/provider';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function POST(req: Request) {
  const rawBody = await req.text();
  const signature = req.headers.get('x-razorpay-signature') || '';
  const signatureValid = paymentProvider.verifyWebhookSignature(rawBody, signature);

  let parsed: {
    id?: string;
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
        };
      };
    };
  };

  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return jsonError('INVALID_JSON', 'Malformed webhook payload', 400);
  }

  const providerEventId = parsed.id || req.headers.get('x-razorpay-event-id') || '';
  const eventType = parsed.event || '';
  const paymentEntity = parsed.payload?.payment?.entity;
  const providerOrderId = paymentEntity?.order_id || '';
  const providerPaymentId = paymentEntity?.id || '';

  if (!providerEventId || !eventType || !providerOrderId) {
    return jsonError('INVALID_WEBHOOK', 'Missing required webhook fields', 400);
  }

  const store = getLedgerStore();
  const result = store.recordPaymentEventAndCredit({
    providerOrderId,
    providerPaymentId,
    providerEventId,
    eventType,
    signatureValid,
    payload: parsed,
  });

  if (!signatureValid) {
    return jsonError('INVALID_SIGNATURE', 'Webhook signature verification failed', 401);
  }

  return jsonOk({
    processed: true,
    deduplicated: result.deduplicated,
    orderStatus: result.order?.status ?? null,
    transactionReference: result.transaction?.reference ?? null,
  });
}
