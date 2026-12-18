import { cookies } from 'next/headers';
import { signSessionToken, verifySessionToken } from '@/lib/crypto';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import type { UserProfile } from '@/lib/types';

export const SESSION_COOKIE_NAME = 'ottune_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createSessionCookieValue(user: UserProfile): string {
  return signSessionToken({
    userId: user.id,
    email: user.email,
    exp: Date.now() + SESSION_TTL_MS,
  });
}

export async function getAuthenticatedUser(req?: Request): Promise<UserProfile | null> {
  let token: string | undefined;

  if (req) {
    const authHeader = req.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }
    if (!token) {
      const cookieHeader = req.headers.get('cookie') || '';
      const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE_NAME}=([^;]+)`));
      if (match?.[1]) token = decodeURIComponent(match[1]);
    }
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  }

  if (!token) return null;
  const verified = verifySessionToken(token);
  if (!verified) return null;

  return getLedgerStore().getProfileById(verified.userId);
}
