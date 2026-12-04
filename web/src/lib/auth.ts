/**
 * The renter token.
 *
 * The server leases only to a token it issued: the lease's renter comes from
 * the token, never from the request, and the token also carries the cap on what
 * the shared wallet may spend. A token reaches the app one of two ways — in the
 * page URL (`?token=…`, which is how the server hands the demo renter theirs
 * when it starts) or typed into the field on a machine's page — and is then
 * kept in localStorage so a reload keeps working.
 */
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'aperture.renterToken';

let cached: string | null | undefined;
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value && value.trim() !== '' ? value : null;
  } catch {
    // Private mode, or storage disabled: the token then lives for this page only.
    return null;
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function renterToken(): string | null {
  if (cached === undefined) cached = read();
  return cached;
}

export function setRenterToken(token: string): void {
  const trimmed = token.trim();
  cached = trimmed === '' ? null : trimmed;
  try {
    if (cached) window.localStorage.setItem(STORAGE_KEY, cached);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Keep it in memory for this page.
  }
  notify();
}

export function subscribeRenterToken(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React binding for the token, so a page re-renders when it is set. */
export function useRenterToken(): string | null {
  return useSyncExternalStore(subscribeRenterToken, renterToken, () => null);
}

/**
 * Take a token out of the URL and keep it, then clean the address bar so the
 * token is not left in history, in a screenshot, or in a shared link.
 */
export function adoptTokenFromUrl(): void {
  const url = new URL(window.location.href);
  const token = url.searchParams.get('token');
  if (!token) return;
  setRenterToken(token);
  url.searchParams.delete('token');
  window.history.replaceState({}, '', url.toString());
}
