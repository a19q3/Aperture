import type { Device, DeviceManifest, DevicePricing, LedgerSummary } from '@aperture/shared';

/**
 * REST calls the host console makes.
 *
 * Authentication: the server reads the device key from `x-device-key`
 * (`deviceKeyFrom` in server/src/http/routes.ts also accepts `?deviceKey=` or a
 * body field). The bearer header is sent as well so a future deployment can
 * move to standard auth without touching the call sites.
 */

export function deviceAuthHeaders(deviceKey: string): Record<string, string> {
  return { 'x-device-key': deviceKey, authorization: `Bearer ${deviceKey}` };
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string; detail?: string };
    const text = [body.error, body.detail].filter(Boolean).join(': ');
    if (text) return text;
  } catch {
    // Not JSON; fall through to the status line.
  }
  return `${response.status} ${response.statusText}`;
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as T;
}

/**
 * Ask the server for a device key. The protocol has no typed registration
 * payload, so the response is read defensively and the caller falls back to a
 * locally generated key when the shape is not what we expect.
 */
export async function registerDevice(
  base: string,
  body: { manifest: DeviceManifest; agentInfo: { userAgent: string; platform: string } },
): Promise<{ deviceKey: string; deviceId?: string } | null> {
  const response = await fetch(`${base}/api/devices/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as Record<string, unknown>;
  const device = (payload.device ?? payload) as Record<string, unknown>;
  const key = payload.deviceKey ?? device.deviceKey ?? payload.key;
  if (typeof key !== 'string' || key.length === 0) return null;
  const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId : typeof device.id === 'string' ? device.id : undefined;
  return { deviceKey: key, deviceId };
}

export function getDevice(base: string, deviceId: string, deviceKey: string): Promise<Device> {
  return request<Device>(`${base}/api/devices/${encodeURIComponent(deviceId)}`, {
    headers: { ...deviceAuthHeaders(deviceKey) },
  });
}

/** The machine's own earnings: a device key gets that device's scope. */
export function getLedger(base: string, deviceKey: string): Promise<LedgerSummary> {
  return request<LedgerSummary>(`${base}/api/ledger`, { headers: { ...deviceAuthHeaders(deviceKey) } });
}

/** Host-side edits: name, place, description, which controls are exposed, price. */
export function patchDevice(
  base: string,
  deviceId: string,
  deviceKey: string,
  body: { manifest?: DeviceManifest; pricing?: DevicePricing },
): Promise<Device> {
  return request<Device>(`${base}/api/devices/${encodeURIComponent(deviceId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...deviceAuthHeaders(deviceKey) },
    body: JSON.stringify(body),
  });
}

/** The host kill switch: ends the lease and refunds the renter. */
export async function killLease(base: string, leaseId: string, deviceKey: string): Promise<void> {
  const response = await fetch(`${base}/api/leases/${encodeURIComponent(leaseId)}/kill`, {
    method: 'POST',
    headers: { ...deviceAuthHeaders(deviceKey) },
  });
  if (!response.ok) throw new Error(await readError(response));
}
