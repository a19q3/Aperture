import { editor } from './editor';
import { walletState, payWithBrowserWallet, approveLeaseBudget } from '../wallet/state';
import { describeCameraSource } from '@aperture/shared';
import type {
  Capture,
  CreateLeaseRequest,
  CreateLeaseResponse,
  Device,
  Lease,
  LeasePayment,
  LeaseQuote,
  LedgerSummary,
  NetworkStatus,
  RenewLeaseResponse,
  RenterSession,
} from '@aperture/shared';
import { renterToken } from './auth';
import { apiUrl } from './env';
interface RenewalIntent {
  key: string;
  expected: number;
}
const renewalIntents = new Map<string, RenewalIntent>();

/**
 * Typed REST client for docs/04-architecture.md §5.
 *
 * One deliberate tolerance: the architecture fixes the paths and the payloads
 * in `shared/src/protocol.ts`, but not the envelopes of the collection
 * endpoints. So `GET /api/devices` may answer `Device[]` or `{ devices: … }`
 * and the client accepts both rather than guessing wrong. See the report for
 * the list of shapes that are still unfixed.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string | null;

  constructor(status: number, message: string, detail: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }

  /** True when the request never reached the server. */
  get unreachable(): boolean {
    return this.status === 0;
  }
}

interface ErrorBody {
  error?: string;
  detail?: string;
}

/**
 * A key that makes a retry of this very request safe: the server answers a
 * repeated key with the lease it already created, paid or released.
 */
function idempotencyKey(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `web-${random}`;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  const token = renterToken();
  try {
    response = await fetch(apiUrl(path), {
      ...init,
      headers: {
        accept: 'application/json',
        ...(init?.body ? { 'content-type': 'application/json' } : null),
        ...(token ? { authorization: `Bearer ${token}` } : null),
        ...init?.headers,
      },
    });
  } catch (cause) {
    // Status 0 means "we never got an answer", which is a different fact from
    // "the server said no" and the UI says so.
    throw new ApiError(0, 'The server did not answer.', cause instanceof Error ? cause.message : null);
  }

  if (!response.ok) {
    let body: ErrorBody | null = null;
    try {
      body = (await response.json()) as ErrorBody;
    } catch {
      body = null;
    }
    throw new ApiError(response.status, body?.error ?? `The server answered ${response.status}.`, body?.detail ?? null);
  }

  return (await response.json()) as T;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickArray<T>(source: Record<string, unknown> | null, ...keys: string[]): T[] {
  if (!source) return [];
  for (const key of keys) {
    const value = source[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

/** Accepts either a bare array or an array under one of `keys`. */
function asList<T>(body: unknown, ...keys: string[]): T[] {
  if (Array.isArray(body)) return body as T[];
  return pickArray<T>(asRecord(body), ...keys);
}

/** Accepts either a bare lease or `{ lease }`. */
function asLease(body: unknown): Lease {
  const record = asRecord(body);
  const inner = record?.['lease'];
  return (inner && typeof inner === 'object' ? inner : body) as Lease;
}

function readDevice(device: Device): Device {
  return { ...device, manifest: describeCameraSource(device.manifest) };
}

export interface DeviceDetail {
  device: Device;
  fieldLog: Capture[];
}

/**
 * `GET /api/health`. The architecture only promises liveness; the fields below
 * are the ones this app would like, and every one of them is optional so a
 * server that does not send them still works.
 */
export interface HealthResponse {
  ok?: boolean;
  /** Where a host should open the agent page. */
  agentUrl?: string;
  /** LAN addresses the agent page is reachable on, for the host's QR code. */
  lanUrls?: string[];
  phoneOrigin?: string;
  phoneCertificate?: string;
  /** ICE servers the renter's browser should use. */
  iceServers?: RTCIceServer[];
  [key: string]: unknown;
}

export interface CaptureRequestResult {
  captureId: string | null;
  capture: Capture | null;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),

  network: () => request<NetworkStatus>('/api/network'),

  async devices(): Promise<Device[]> {
    return asList<Device>(await request<unknown>('/api/devices'), 'devices').map(readDevice);
  },

  async device(id: string): Promise<DeviceDetail> {
    const body = await request<unknown>(`/api/devices/${encodeURIComponent(id)}`);
    const record = asRecord(body);
    const inner = record?.['device'];
    if (inner && typeof inner === 'object') {
      return { device: readDevice(inner as Device), fieldLog: pickArray<Capture>(record, 'fieldLog', 'captures') };
    }
    // A bare device with its log attached.
    return { device: readDevice(body as Device), fieldLog: pickArray<Capture>(record, 'fieldLog', 'captures') };
  },

  /** Cache-busted so a 2 s refresh really asks for a new frame. */
  previewUrl(id: string, tick?: number): string {
    const base = apiUrl(`/api/devices/${encodeURIComponent(id)}/preview.jpg`);
    return tick == null ? base : `${base}?t=${tick}`;
  },

  quote(deviceId: string, seconds: number): Promise<LeaseQuote> {
    const query = new URLSearchParams({ deviceId, seconds: String(seconds) });
    return request<LeaseQuote>(`/api/quote?${query.toString()}`);
  },

  /** The renter behind the token, and what the shared wallet may still spend. */
  me(): Promise<{ renter: RenterSession }> {
    return request<{ renter: RenterSession }>('/api/me');
  },

  async createLease(body: CreateLeaseRequest): Promise<CreateLeaseResponse> {
    const own = walletState().mode === 'browser';
    const approved = walletState().budgetShannons;
    const response = await request<CreateLeaseResponse>('/api/leases', {
      method: 'POST',
      body: JSON.stringify(own ? { ...body, autoRenewBudgetShannons: approved } : body),
      headers: { 'idempotency-key': idempotencyKey(), 'x-aperture-editor': editor() },
    });
    if (own && response.lease.wallet?.mode !== 'browser')
      throw new Error('Reconnect your wallet before reserving this instrument.');
    if (own) approveLeaseBudget(response.lease, approved);
    return response;
  },

  /** Resolves when the renter's payment has locked in escrow. */
  async payLease(id: string): Promise<Lease> {
    const lease = await api.lease(id);
    if (lease.wallet?.mode === 'browser') {
      const invoice = lease.payments.find((p) => p.blockSeconds > 0 && p.status === 'pending');
      if (invoice) await payWithBrowserWallet(lease, invoice);
    }
    return asLease(
      await request<unknown>(`/api/leases/${encodeURIComponent(id)}/pay`, {
        method: 'POST',
        headers: { 'idempotency-key': idempotencyKey() },
      }),
    );
  },

  async abortLease(id: string): Promise<void> {
    await request<unknown>(`/api/leases/${encodeURIComponent(id)}/abort`, {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey() },
    });
  },

  async lease(id: string): Promise<Lease> {
    return asLease(await request<unknown>(`/api/leases/${encodeURIComponent(id)}`));
  },

  async renewLease(id: string, expectedPurchasedSeconds?: number): Promise<RenewLeaseResponse> {
    const before = await api.lease(id);
    const storageKey = 'aperture.renewal.' + id;
    let intent = renewalIntents.get(id) ?? null;
    let terminalHash: string | null = null;
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      if (!intent && typeof stored?.key === 'string' && Number.isInteger(stored?.expected) && stored.expected >= 0)
        intent = stored;
    } catch {
      /* Keep the active operation when storage is unavailable. */
    }
    if (intent) {
      const { payment } = await request<{ payment: LeasePayment | null }>(
        `/api/leases/${encodeURIComponent(id)}/renewal?key=${encodeURIComponent(intent.key)}`,
      );
      if (payment && ['failed', 'cancelled'].includes(payment.status)) {
        terminalHash = payment.paymentHash;
        renewalIntents.delete(id);
        intent = null;
        try {
          sessionStorage.removeItem(storageKey);
        } catch {
          /* The in-memory intent is already cleared. */
        }
      }
    }
    if (!intent) {
      const expected = expectedPurchasedSeconds ?? before.purchasedSeconds;
      const lastFailed = before.payments
        .filter((payment) => payment.blockSeconds > 0 && ['failed', 'cancelled'].includes(payment.status))
        .at(-1);
      intent = {
        key: 'renew:' + id + ':' + expected + ':' + (terminalHash ?? lastFailed?.paymentHash ?? 'first'),
        expected,
      };
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(intent));
      } catch {
        /* The stable block key still deduplicates retries. */
      }
    }
    renewalIntents.set(id, intent);
    let done = false;
    let failure: unknown;
    let response: RenewLeaseResponse | undefined;
    const operation = request<RenewLeaseResponse>(`/api/leases/${encodeURIComponent(id)}/renew`, {
      method: 'POST',
      headers: { 'idempotency-key': intent.key },
      body: JSON.stringify({ expectedPurchasedSeconds: intent.expected }),
    })
      .then(
        (value) => {
          response = value;
        },
        (error) => {
          failure = error;
        },
      )
      .finally(() => {
        done = true;
      });
    if (before.wallet?.mode === 'browser') {
      const deadline = Date.now() + 25_000;
      while (!done && Date.now() < deadline) {
        const { payment } = await request<{ payment: LeasePayment | null }>(
          `/api/leases/${encodeURIComponent(id)}/renewal?key=${encodeURIComponent(intent.key)}`,
        );
        if (payment?.status === 'pending') {
          await payWithBrowserWallet(await api.lease(id), payment);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    await operation;
    if (failure) throw failure;
    if (!response) throw new ApiError(0, 'The renewal is still awaiting confirmation.');
    renewalIntents.delete(id);
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* No persistent retry record was created. */
    }
    return response;
  },

  async releaseLease(id: string): Promise<Lease> {
    return asLease(
      await request<unknown>(`/api/leases/${encodeURIComponent(id)}/release`, {
        method: 'POST',
        headers: { 'idempotency-key': idempotencyKey() },
      }),
    );
  },

  async killLease(id: string): Promise<Lease> {
    return asLease(await request<unknown>(`/api/leases/${encodeURIComponent(id)}/kill`, { method: 'POST' }));
  },

  async capture(leaseId: string, caption: string): Promise<CaptureRequestResult> {
    const body = await request<unknown>(`/api/leases/${encodeURIComponent(leaseId)}/capture`, {
      method: 'POST',
      body: JSON.stringify({ caption }),
    });
    const record = asRecord(body);
    const captureId = typeof record?.['captureId'] === 'string' ? record['captureId'] : null;
    const captureValue = record?.['capture'];
    return {
      captureId,
      capture: captureValue && typeof captureValue === 'object' ? (captureValue as Capture) : null,
    };
  },

  async captures(leaseId?: string): Promise<Capture[]> {
    return asList<Capture>(
      await request<unknown>(leaseId ? '/api/captures?leaseId=' + encodeURIComponent(leaseId) : '/api/captures'),
      'captures',
    );
  },

  captureImageUrl(id: string): string {
    return apiUrl(`/api/captures/${encodeURIComponent(id)}/image.jpg`);
  },

  async ledger(): Promise<LedgerSummary> {
    const body = await request<unknown>('/api/ledger');
    const record = asRecord(body);
    const inner = record?.['ledger'];
    return (inner && typeof inner === 'object' ? inner : body) as LedgerSummary;
  },

  /**
   * Auto-renew and its budget are part of `CreateLeaseRequest`, but the
   * protocol has no way to change them once a lease is running — and the
   * cockpit's toggle needs one. This call is the client's proposal; a server
   * that does not implement it answers 404 or 405 and the UI says so instead
   * of pretending the setting was saved.
   */
  async setAutoRenew(id: string, autoRenew: boolean, budgetShannons: string | null): Promise<Lease> {
    const lease = asLease(
      await request<unknown>(`/api/leases/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ autoRenew, autoRenewBudgetShannons: budgetShannons }),
      }),
    );
    if (budgetShannons !== null) approveLeaseBudget(lease, budgetShannons);
    return lease;
  },

  /* Agent-side endpoints. The agent page uses them; the web app only needs
   * them to exist in the typed surface. */
  registerDevice(body: unknown): Promise<unknown> {
    return request<unknown>('/api/devices/register', { method: 'POST', body: JSON.stringify(body) });
  },

  patchDevice(id: string, body: unknown): Promise<unknown> {
    return request<unknown>(`/api/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  },
};
