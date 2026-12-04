/**
 * Where the API lives.
 *
 * Same-origin by default: the built app is served by the server itself, so
 * `/api/...` and `/ws/...` resolve against the page's own origin and the
 * WebSocket scheme follows the page's scheme (`wss:` over HTTPS, which the
 * phone path needs). `VITE_API_URL` is the only override, for running the dev
 * server against a backend somewhere else.
 */

export const API_BASE: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

/** An absolute URL for an API path. */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** A WebSocket URL for `path`, derived from the page (or from VITE_API_URL). */
export function socketUrl(path: string, query: Record<string, string> = {}): string {
  const base = new URL(API_BASE || window.location.href, window.location.href);
  const url = new URL(path, base);
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

/** ICE servers from the environment, if the deployment configured any. */
export function configuredIceServers(): RTCIceServer[] {
  const raw = import.meta.env.VITE_ICE_SERVERS;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RTCIceServer[]) : [];
  } catch {
    return [];
  }
}
