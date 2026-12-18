export async function apiFetch<T>(
  url: string,
  options?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; code: string; message: string }> {
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      },
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      return {
        ok: false,
        code: json?.error?.code || `HTTP_${res.status}`,
        message: json?.error?.message || 'Request failed',
      };
    }
    return { ok: true, data: json.data as T };
  } catch (err) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function formatMinorCurrency(minor: number, currency = 'INR'): string {
  const major = (minor / 100).toFixed(2);
  return currency === 'INR' ? `₹${major}` : `${currency} ${major}`;
}

export function formatCredits(amount: number): string {
  return new Intl.NumberFormat('en-US').format(amount);
}
