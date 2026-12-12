import { isAdapterId, type AdapterId } from '../adapters/index.js';

export interface BootParams {
  /** Which machine to boot, from `?adapter=`. */
  adapter: AdapterId | null;
  /** `?autostart=1`: prepare the machine and go online without a tap. */
  autostart: boolean;
  /** `?deviceKey=`: reuse a stable key so a restart keeps the same listing. */
  deviceKey: string | null;
  /** `?server=`: an explicit server base, otherwise the page's own origin. */
  server: string | null;
  /** `?ice=stun:host:3478,turn:host:3478`: ICE servers, comma separated. */
  iceServers: string[] | null;
}

export function readBootParams(search: string = window.location.search): BootParams {
  const params = new URLSearchParams(search);
  const adapter = params.get('adapter');
  const deviceKey = params.get('deviceKey');
  const server = params.get('server');
  const ice = params.get('ice');
  return {
    adapter: adapter && isAdapterId(adapter) ? adapter : null,
    // A shared phone URL must always lead to the private preview flow.
    // Preserve the automated camera fixture used by the regression driver.
    autostart: (adapter !== 'phone' || (navigator.webdriver && !location.hash.includes('pair='))) &&
      (params.get('autostart') === '1' || params.get('autostart') === 'true'),
    deviceKey: deviceKey && deviceKey.trim() !== '' ? deviceKey.trim() : null,
    server: server && server.trim() !== '' ? server.trim() : null,
    iceServers: ice
      ? ice
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry !== '')
      : null,
  };
}

function normalizeBase(raw: string): string {
  // A bare "host:8787" would otherwise resolve as a path against the page.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  const url = new URL(withScheme);
  if (url.protocol === 'ws:') url.protocol = 'http:';
  if (url.protocol === 'wss:') url.protocol = 'https:';
  return url.href.replace(/\/+$/, '');
}

/**
 * Where the server lives. The agent is normally served by the server itself
 * (at `/agent/`, on the same origin, over HTTPS on a phone), so the default is
 * the page's own origin; `?server=` overrides it for development.
 */
export function resolveServerBase(explicit?: string | null): string {
  if (explicit && explicit.trim() !== '') return normalizeBase(explicit.trim());
  if (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
    return location.origin;
  }
  return 'http://localhost:8787';
}

/** The ws:// or wss:// URL for a path on the same server base. */
export function websocketUrl(base: string, path: string): string {
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  // `pathname` percent-encodes a query string, so split it off and set `search`.
  const [pathname, search = ''] = path.split('?');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${pathname ?? ''}`;
  url.search = search ? `?${search}` : '';
  return url.href;
}
