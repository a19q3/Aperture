import { editor } from './editor';
import type { PairPlate, PhotoPair } from '@aperture/shared';
import { request } from './api';

function call<T>(suffix: string, method = 'GET', body?: object) {
  return request<T>('/api/pairs' + suffix, {
    method,
    headers: { 'x-aperture-editor': editor() },
    body: body ? JSON.stringify(body) : undefined,
  });
}
export const pairs = {
  mine: () => call<{ pairs: PhotoPair[]; plates: PairPlate[] }>(''),
  read: (id: string) => call<PhotoPair>('/' + encodeURIComponent(id)),
  invite: (plate: string, name: string) => call<PhotoPair>('', 'POST', { plate, name }),
  reply: (id: string, plate: string, name: string) =>
    call<PhotoPair>('/' + encodeURIComponent(id) + '/contribute', 'POST', { plate, name }),
  decide: (pair: PhotoPair, action: 'publish' | 'cancel' | 'decline' | 'withdraw') =>
    call<PhotoPair | null>('/' + encodeURIComponent(pair.id), 'PATCH', { action, revision: pair.revision }),
};

export function pendingPair(value?: string | null) {
  try {
    if (value === null) sessionStorage.removeItem('aperture.invitation');
    else if (value) sessionStorage.setItem('aperture.invitation', value);
    return sessionStorage.getItem('aperture.invitation');
  } catch {
    return null;
  }
}
