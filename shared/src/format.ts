/**
 * Formatting helpers shared by the server, the agent and the web app.
 * Everything here is pure: no Node or browser APIs.
 */

const SHANNONS_PER_CKB = 100_000_000n;

/** Shannons (string | bigint) → CKB as a fixed-precision string. */
export function shannonsToCkb(shannons: string | bigint, decimals = 4): string {
  const v = typeof shannons === 'string' ? BigInt(shannons || '0') : shannons;
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const whole = abs / SHANNONS_PER_CKB;
  const frac = abs % SHANNONS_PER_CKB;
  if (decimals === 0) return `${negative ? '-' : ''}${whole.toString()}`;
  const fracStr = frac.toString().padStart(8, '0').slice(0, decimals);
  return `${negative ? '-' : ''}${whole.toString()}.${fracStr}`;
}

/** CKB (number | string) → shannons as a decimal string. */
export function ckbToShannons(ckb: number | string): string {
  const [whole, frac = ''] = String(ckb).split('.');
  const padded = (frac + '00000000').slice(0, 8);
  return (BigInt(whole || '0') * SHANNONS_PER_CKB + BigInt(padded)).toString();
}

/** "1.2040 CKB" with a thin space, for display. */
export function formatCkb(shannons: string | bigint, decimals = 4): string {
  return `${shannonsToCkb(shannons, decimals)} CKB`;
}

/** Human duration from seconds: "45 s", "3 min 20 s", "2 h 05 min". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem === 0 ? `${m} min` : `${m} min ${String(rem).padStart(2, '0')} s`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h ${String(m).padStart(2, '0')} min`;
}

/** mm:ss.s countdown for the cockpit meter. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const tenths = Math.floor((total * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

/** "41 ms" / "<1 ms" / "1.2 s" */
export function formatLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  // A round trip under a millisecond is real (two processes on one machine),
  // and "0 ms" would read as a measurement that never happened.
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** Relative time for field-log entries: "just now", "4 min ago", "3 d ago". */
export function formatRelative(ts: number, now = Date.now()): string {
  const delta = Math.max(0, now - ts);
  const s = Math.floor(delta / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return `${d} d ago`;
}

/** ISO-like stamp used on plates: "2026-12-04 21:14:07". */
export function formatStamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}`;
}

/** Shorten a hash for display: "0x76d24361…07ad". */
export function shortHash(hash: string | null | undefined, lead = 10, tail = 6): string {
  if (!hash) return '—';
  if (hash.length <= lead + tail + 1) return hash;
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

/** Median of a numeric sample, or null when empty. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/** Clamp helper used by controls. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
