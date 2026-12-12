import { useEffect, useState } from 'react';
import { randomDeviceKey, STORAGE_KEYS, type StorageHandle } from './storage.js';

export type PhoneStep =
  | 'opened'
  | 'preview'
  | 'joining'
  | 'online'
  | 'paused'
  | 'reconnecting'
  | 'offline'
  | 'denied';
export type PairState = 'direct' | 'checking' | 'paired' | 'retrying' | 'expired' | 'taken';

const code = new URLSearchParams(location.hash.slice(1)).get('pair');
function clientId() {
  const id = randomDeviceKey().slice(0, 32);
  try {
    const key = 'aperture.handset';
    const value = sessionStorage.getItem(key) || id;
    sessionStorage.setItem(key, value);
    return value;
  } catch {
    return id;
  }
}
const client = clientId();
let sequence = Date.now() * 1000;

export function usePhoneLink(step: PhoneStep, storage: StorageHandle, device?: string | null) {
  const [status, set] = useState<PairState>(code ? 'checking' : 'direct');
  useEffect(() => {
    if (!code || status === 'taken' || status === 'expired') return;
    if (!/^[\w-]{22}$/.test(code)) {
      set('expired');
      return;
    }
    let disposed = false,
      lastReceived = 0;
    const send = async (next: PhoneStep) => {
      const ticket = ++sequence;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3800);
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (next === 'online') headers['x-device-key'] = storage.store.get(STORAGE_KEYS.deviceKey) || '';
        const res = await fetch('/api/phones/' + code, {
          method: 'POST',
          headers,
          keepalive: next === 'paused' || next === 'offline',
          signal: controller.signal,
          body: JSON.stringify({ client, sequence: ticket, step: next, device: device ?? undefined }),
        });
        if (!disposed && ticket > lastReceived) {
          lastReceived = ticket;
          set(res.ok ? 'paired' : res.status === 410 ? 'expired' : res.status === 409 ? 'taken' : 'retrying');
        }
      } catch {
        if (!disposed && ticket > lastReceived) set('retrying');
      } finally {
        clearTimeout(timeout);
      }
    };
    const pulse = () => void send(step);
    const hide = () => void send('paused');
    pulse();
    const id = setInterval(pulse, 2400);
    window.addEventListener('pagehide', hide);
    window.addEventListener('online', pulse);
    return () => {
      disposed = true;
      clearInterval(id);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('online', pulse);
    };
  }, [step, device, storage, status === 'taken' || status === 'expired']);
  return status;
}

// The screen lock belongs to the visible preview, never to the page lifetime.
export function useScreenLock(wanted: boolean) {
  const [awake, set] = useState(false);
  useEffect(() => {
    if (!wanted || !navigator.wakeLock) {
      set(false);
      return;
    }
    let alive = true;
    let lock: WakeLockSentinel | undefined;
    let pending = false;
    const acquire = async () => {
      if (!alive || pending || document.hidden || (lock && !lock.released)) return;
      pending = true;
      try {
        const current = await navigator.wakeLock.request('screen');
        if (!alive || document.hidden) {
          await current.release();
          return;
        }
        lock = current;
        set(true);
        current.addEventListener(
          'release',
          () => {
            if (alive && current === lock) set(false);
          },
          { once: true },
        );
      } catch {
        if (alive) set(false);
      } finally {
        pending = false;
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    document.addEventListener('pointerdown', acquire);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', acquire);
      document.removeEventListener('pointerdown', acquire);
      void lock?.release().catch(() => {});
    };
  }, [wanted]);
  return awake;
}
