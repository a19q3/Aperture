import type { DevicePricing } from '@aperture/shared';
import { ckbToShannons } from '@aperture/shared';
import type { AdapterId } from '../adapters/index.js';
import { STORAGE_KEYS, type AgentStorage } from './storage.js';

/**
 * What the host decides about the machine: what it is called, where it is,
 * what a second of it costs, and which of its controls a renter may touch.
 * The adapter knows nothing about any of this.
 */
export interface HostConfig {
  adapterId: AdapterId;
  name: string;
  place: string;
  /** Price per second in CKB, kept as a string so no float rounding sneaks in. */
  pricePerSecondCkb: string;
  /** Control ids the host exposes. Null means every control the machine reports. */
  exposedControls: string[] | null;
  notes: string;
}

export const DEFAULT_HOST: HostConfig = {
  adapterId: 'phone',
  name: '',
  place: '',
  pricePerSecondCkb: '0.02',
  exposedControls: null,
  notes: '',
};

/** Block sizes used when the server has not told us its own limits yet. */
export const DEFAULT_MIN_BLOCK_SECONDS = 30;
export const DEFAULT_MAX_BLOCK_SECONDS = 600;

export function loadHost(storage: AgentStorage): HostConfig {
  const raw = storage.get(STORAGE_KEYS.host);
  if (!raw) return { ...DEFAULT_HOST };
  try {
    const parsed = JSON.parse(raw) as Partial<HostConfig>;
    return {
      adapterId: parsed.adapterId ?? DEFAULT_HOST.adapterId,
      name: typeof parsed.name === 'string' ? parsed.name : '',
      place: typeof parsed.place === 'string' ? parsed.place : '',
      pricePerSecondCkb: typeof parsed.pricePerSecondCkb === 'string' ? parsed.pricePerSecondCkb : DEFAULT_HOST.pricePerSecondCkb,
      exposedControls: Array.isArray(parsed.exposedControls) ? parsed.exposedControls.filter((id): id is string => typeof id === 'string') : null,
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    };
  } catch {
    return { ...DEFAULT_HOST };
  }
}

export function saveHost(storage: AgentStorage, host: HostConfig): void {
  storage.set(STORAGE_KEYS.host, JSON.stringify(host));
}

/** Null when the config is usable, otherwise the reason it is not. */
export function validateHost(host: HostConfig): string | null {
  if (!host.name.trim()) return 'Give the machine a name.';
  if (!host.place.trim()) return 'Say where the machine is.';
  const price = Number(host.pricePerSecondCkb);
  if (!Number.isFinite(price) || price <= 0) return 'Set a price per second above zero.';
  try {
    ckbToShannons(host.pricePerSecondCkb);
  } catch {
    return 'That price is not a number of CKB.';
  }
  return null;
}

/**
 * The pricing the host asks for. `agent.hello` carries no pricing — the server
 * answers with its own — so this is what the agent PATCHes onto the device.
 */
export function hostPricing(host: HostConfig, current?: DevicePricing | null): DevicePricing {
  return {
    pricePerSecondShannons: ckbToShannons(host.pricePerSecondCkb),
    minBlockSeconds: current?.minBlockSeconds ?? DEFAULT_MIN_BLOCK_SECONDS,
    maxBlockSeconds: current?.maxBlockSeconds ?? DEFAULT_MAX_BLOCK_SECONDS,
  };
}
