/**
 * Persistence for the host console.
 *
 * The device key is the only secret the agent holds, and it must survive a
 * reload so the machine keeps its listing. Storage can be unavailable (private
 * windows, blocked cookies); the agent then runs with an in-memory store and
 * says so, rather than pretending the key will still be there tomorrow.
 */

const PREFIX = 'aperture.agent.';

export const STORAGE_KEYS = {
  deviceKey: 'deviceKey',
  deviceId: 'deviceId',
  host: 'host',
} as const;

export interface AgentStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface StorageHandle {
  store: AgentStorage;
  /** False when nothing survives a reload. */
  persistent: boolean;
}

function wrap(storage: Storage): AgentStorage {
  return {
    get: (key) => {
      try {
        return storage.getItem(PREFIX + key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        storage.setItem(PREFIX + key, value);
      } catch {
        // A full or blocked store is not a reason to stop the machine.
      }
    },
    remove: (key) => {
      try {
        storage.removeItem(PREFIX + key);
      } catch {
        // Same as above.
      }
    },
  };
}

function memoryStorage(): AgentStorage {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => {
      map.set(key, value);
    },
    remove: (key) => {
      map.delete(key);
    },
  };
}

export function openStorage(): StorageHandle {
  try {
    const storage = window.localStorage;
    const probe = PREFIX + 'probe';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return { store: wrap(storage), persistent: true };
  } catch {
    return { store: memoryStorage(), persistent: false };
  }
}

/** A fresh 256-bit device key, used when the server cannot issue one. */
export function randomDeviceKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The most a host ever sees of the key: enough to tell two devices apart. */
export function maskDeviceKey(key: string | null): string | null {
  if (!key) return null;
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 3)}…${key.slice(-3)}`;
}
