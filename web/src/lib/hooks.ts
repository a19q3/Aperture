import { useCallback, useEffect, useRef, useState } from 'react';

/** True when the visitor asked for reduced motion. Live-updates on change. */
export function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState<boolean>(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = () => setReduced(mq.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * A clock for readouts that must be live. It only ticks while `enabled`, so a
 * finished lease stops costing renders.
 */
export function useNow(intervalMs = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}

/** setInterval with a callback that may change every render. */
export function useInterval(callback: () => void, ms: number | null): void {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  }, [callback]);

  useEffect(() => {
    if (ms == null) return;
    const id = window.setInterval(() => saved.current(), ms);
    return () => window.clearInterval(id);
  }, [ms]);
}

export interface PollState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** Milliseconds since the last successful read; null before the first. */
  updatedAt: number | null;
  refresh: () => void;
}

/**
 * Polls a loader. The last good value is kept when a request fails — a stale
 * index is more useful than an empty one — and the error is surfaced so the
 * page can say what actually went wrong.
 */
export function usePoll<T>(load: () => Promise<T>, intervalMs: number | null, key = ''): PollState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);
  const token = useRef(0);
  const saved = useRef(load);
  useEffect(() => {
    saved.current = load;
  }, [load]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let nextPoll: number | undefined;
    const mine = ++token.current;
    let cancelled = false;
    setLoading(true);
    saved
      .current()
      .then((value) => {
        if (cancelled || mine !== token.current) return;
        setData(value);
        setError(null);
        setUpdatedAt(Date.now());
      })
      .catch((err: unknown) => {
        if (cancelled || mine !== token.current) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (cancelled || mine !== token.current) return;
        setLoading(false);
        if (intervalMs !== null) nextPoll = window.setTimeout(refresh, intervalMs);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(nextPoll);
    };
  }, [key, nonce, intervalMs, refresh]);

  return { data, error, loading, updatedAt, refresh };
}

/** Reads a value from the URL query string, e.g. `?loopback=1`. */
export function useQueryFlag(name: string): boolean {
  if (typeof window === 'undefined') return false;
  const value = new URLSearchParams(window.location.search).get(name);
  return value === '1' || value === 'true';
}
