import { z } from 'zod';
import { NextResponse } from 'next/server';
import { createSessionCookieValue, SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { verifyTotpCode } from '@/lib/crypto';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { getClientIp, jsonError } from '@/lib/api/http';
import { checkRateLimit } from '@/lib/rate-limit';

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().optional(),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`login:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many sign-in attempts. Try again shortly.', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Request body must be valid JSON', 400);
  }

  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Email and password are required', 400);
  }

  try {
    const store = getLedgerStore();
    const profile = store.authenticateUser(parsed.data.email, parsed.data.password);
    const sec = store.getSecuritySettings(profile.id);

    if (sec.totpEnabled && sec.totpSecret) {
      if (!parsed.data.totpCode) {
        return jsonError('TOTP_REQUIRED', 'Two-factor authentication code required', 401);
      }
      if (!verifyTotpCode(sec.totpSecret, parsed.data.totpCode)) {
        return jsonError('INVALID_TOTP', 'Invalid two-factor authentication code', 401);
      }
    }

    const wallet = store.getWalletByUserId(profile.id);
    const token = createSessionCookieValue(profile);

    const res = NextResponse.json({
      ok: true,
      data: { profile, wallet, token },
    });

    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    return res;
  } catch (err) {
    return jsonError(
      'AUTH_FAILED',
      err instanceof Error ? err.message : 'Invalid credentials',
      401,
    );
  }
}
