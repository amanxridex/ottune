import { z } from 'zod';
import { NextResponse } from 'next/server';
import { createSessionCookieValue, SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { getClientIp, jsonError } from '@/lib/api/http';
import { checkRateLimit } from '@/lib/rate-limit';

const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().max(80).optional(),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,24}$/).optional().or(z.literal('')),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`register:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many registration attempts. Try again shortly.', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Request body must be valid JSON', 400);
  }

  const parsed = RegisterSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid registration details', 400, parsed.error.flatten());
  }

  try {
    const store = getLedgerStore();
    const { profile, wallet, verificationCode } = store.registerUser({
      email: parsed.data.email,
      password: parsed.data.password,
      fullName: parsed.data.fullName,
      username: parsed.data.username || undefined,
    });

    const token = createSessionCookieValue(profile);
    const isSandbox = process.env.NODE_ENV !== 'production' || process.env.OTTUNE_SANDBOX_MODE !== 'false';

    const res = NextResponse.json(
      {
        ok: true,
        data: {
          profile,
          wallet,
          token,
          ...(isSandbox ? { sandboxVerificationCode: verificationCode } : {}),
        },
      },
      { status: 201 },
    );

    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Registration failed';
    const status = message.includes('already') ? 409 : 400;
    return jsonError('REGISTER_FAILED', message, status);
  }
}
