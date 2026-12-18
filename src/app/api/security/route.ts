import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { generateTotpSecret, verifyPassword, verifyTotpCode } from '@/lib/crypto';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

const SecurityActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setup_totp') }),
  z.object({ action: z.literal('enable_totp'), code: z.string().regex(/^\d{6}$/) }),
  z.object({ action: z.literal('disable_totp'), code: z.string().regex(/^\d{6}$/) }),
  z.object({ action: z.literal('update_threshold'), stepUpThreshold: z.number().int().min(100).max(1000000) }),
  z.object({ action: z.literal('step_up_password'), password: z.string().min(1) }),
]);

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const store = getLedgerStore();
  const sec = store.getSecuritySettings(user.id);
  const auditLogs = store.listAuditLogs(user.id, 15);

  return jsonOk({
    security: {
      userId: sec.userId,
      totpEnabled: sec.totpEnabled,
      stepUpThreshold: sec.stepUpThreshold,
      lastStepUpAt: sec.lastStepUpAt,
      suspiciousActivityFlag: sec.suspiciousActivityFlag,
      updatedAt: sec.updatedAt,
    },
    auditLogs,
  });
}

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = SecurityActionSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid security request', 400, parsed.error.flatten());
  }

  const store = getLedgerStore();
  const sec = store.getSecuritySettings(user.id);

  switch (parsed.data.action) {
    case 'setup_totp': {
      const { secretBase32, otpauthUri } = generateTotpSecret(user.email);
      store.updateSecuritySettings(user.id, { totpSecret: secretBase32, totpEnabled: false });
      return jsonOk({ secretBase32, otpauthUri });
    }
    case 'enable_totp': {
      if (!sec.totpSecret) {
        return jsonError('TOTP_NOT_INITIALIZED', 'Initialize 2FA setup first', 400);
      }
      if (!verifyTotpCode(sec.totpSecret, parsed.data.code)) {
        return jsonError('INVALID_TOTP', 'Invalid 6-digit authenticator code', 400);
      }
      const updated = store.updateSecuritySettings(user.id, { totpEnabled: true });
      return jsonOk({ security: updated });
    }
    case 'disable_totp': {
      if (!sec.totpEnabled || !sec.totpSecret) {
        return jsonError('TOTP_NOT_ENABLED', '2FA is not enabled', 400);
      }
      if (!verifyTotpCode(sec.totpSecret, parsed.data.code)) {
        return jsonError('INVALID_TOTP', 'Invalid 6-digit authenticator code', 400);
      }
      const updated = store.updateSecuritySettings(user.id, { totpEnabled: false, totpSecret: null });
      return jsonOk({ security: updated });
    }
    case 'update_threshold': {
      const updated = store.updateSecuritySettings(user.id, {
        stepUpThreshold: parsed.data.stepUpThreshold,
      });
      return jsonOk({ security: updated });
    }
    case 'step_up_password': {
      try {
        store.authenticateUser(user.email, parsed.data.password);
        const updated = store.updateSecuritySettings(user.id, {
          lastStepUpAt: new Date().toISOString(),
        });
        return jsonOk({ security: updated, verified: true });
      } catch {
        return jsonError('STEP_UP_FAILED', 'Incorrect password for step-up verification', 401);
      }
    }
  }
}
