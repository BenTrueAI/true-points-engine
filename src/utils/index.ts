import crypto from 'crypto';

/**
 * Generate a unique 8-character referral code.
 */
export function generateReferralCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

/**
 * Get the Monday (ISO date string) of the week containing the given date.
 */
export function getPayoutWeekMonday(date: Date = new Date()): string {
  const d = new Date(date);
  const day = d.getUTCDay(); // 0=Sun, 1=Mon, ...
  const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
  d.setUTCDate(diff);
  return d.toISOString().split('T')[0];
}

/**
 * Seconds remaining until next Monday 00:00 UTC.
 */
export function getSecondsUntilNextMonday(): number {
  const now = new Date();
  const dayOfWeek = now.getUTCDay(); // 0=Sun
  const daysUntilMonday = dayOfWeek === 0 ? 1 : (8 - dayOfWeek);
  const nextMonday = new Date(now);
  nextMonday.setUTCDate(now.getUTCDate() + daysUntilMonday);
  nextMonday.setUTCHours(0, 0, 0, 0);
  return Math.max(0, Math.floor((nextMonday.getTime() - now.getTime()) / 1000));
}

/**
 * Get today's date string in a given timezone.
 */
export function getTodayInTimezone(tz: string): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(new Date()); // returns YYYY-MM-DD
  } catch {
    return new Date().toISOString().split('T')[0];
  }
}

/**
 * Difference in calendar days between two date strings (YYYY-MM-DD).
 */
export function dayDiff(dateA: string, dateB: string): number {
  const a = new Date(dateA + 'T00:00:00Z');
  const b = new Date(dateB + 'T00:00:00Z');
  return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Truncate a wallet address for display: 0x1234...abcd
 */
export function truncateWallet(address: string): string {
  if (!address || address.length < 10) return address;
  return address.slice(0, 6) + '...' + address.slice(-4);
}

/**
 * Typed JSON response helper.
 */
export function apiResponse<T>(data: T, success = true) {
  return { success, data, timestamp: new Date().toISOString() };
}

export function apiError(message: string, code = 'INTERNAL_ERROR') {
  return { success: false, error: { message, code }, timestamp: new Date().toISOString() };
}
