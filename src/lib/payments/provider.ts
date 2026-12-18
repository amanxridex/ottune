import crypto from 'node:crypto';
import { computeHmacSha256, verifyHmacSha256 } from '@/lib/crypto';

export interface CreateProviderOrderInput {
  orderReference: string;
  amountMinor: number;
  currency: string;
  notes?: Record<string, string>;
}

export interface ProviderOrderResult {
  provider: 'razorpay';
  providerOrderId: string;
  mode: 'live_test' | 'sandbox_sim';
  keyId: string;
  amountMinor: number;
  currency: string;
}

export interface PaymentProvider {
  readonly name: 'razorpay';
  createOrder(input: CreateProviderOrderInput): Promise<ProviderOrderResult>;
  verifyCheckoutSignature(params: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  signSandboxCheckout(providerOrderId: string, providerPaymentId: string): string;
  signSandboxWebhook(rawBody: string): string;
}

const DEFAULT_SANDBOX_SECRET = 'ottune_razorpay_test_secret_sandbox';
const DEFAULT_SANDBOX_WEBHOOK_SECRET = 'ottune_razorpay_webhook_secret_sandbox';

export class RazorpayPaymentProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;

  private get keyId(): string {
    return process.env.RAZORPAY_KEY_ID || 'rzp_test_ottune_sandbox';
  }

  private get keySecret(): string {
    return process.env.RAZORPAY_KEY_SECRET || DEFAULT_SANDBOX_SECRET;
  }

  private get webhookSecret(): string {
    return process.env.RAZORPAY_WEBHOOK_SECRET || DEFAULT_SANDBOX_WEBHOOK_SECRET;
  }

  private get hasLiveCredentials(): boolean {
    return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  }

  async createOrder(input: CreateProviderOrderInput): Promise<ProviderOrderResult> {
    if (this.hasLiveCredentials) {
      const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: input.amountMinor,
          currency: input.currency,
          receipt: input.orderReference,
          notes: input.notes ?? {},
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Razorpay order creation failed: ${res.status} ${text}`);
      }
      const data = (await res.json()) as { id: string };
      return {
        provider: 'razorpay',
        providerOrderId: data.id,
        mode: 'live_test',
        keyId: this.keyId,
        amountMinor: input.amountMinor,
        currency: input.currency,
      };
    }

    // Deterministic sandbox test-mode order (no external network call required)
    const providerOrderId = `order_test_${crypto.randomBytes(8).toString('hex')}`;
    return {
      provider: 'razorpay',
      providerOrderId,
      mode: 'sandbox_sim',
      keyId: this.keyId,
      amountMinor: input.amountMinor,
      currency: input.currency,
    };
  }

  verifyCheckoutSignature(params: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean {
    const payload = `${params.providerOrderId}|${params.providerPaymentId}`;
    return verifyHmacSha256(payload, params.signature, this.keySecret);
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    return verifyHmacSha256(rawBody, signature, this.webhookSecret);
  }

  signSandboxCheckout(providerOrderId: string, providerPaymentId: string): string {
    return computeHmacSha256(`${providerOrderId}|${providerPaymentId}`, this.keySecret);
  }

  signSandboxWebhook(rawBody: string): string {
    return computeHmacSha256(rawBody, this.webhookSecret);
  }
}

export const paymentProvider: PaymentProvider = new RazorpayPaymentProvider();
