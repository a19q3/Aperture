import type { Lease } from '@aperture/shared';
import { ApiError } from './api';

/**
 * The product's voice for things going wrong. Sentences, not error codes, and
 * every one of them says what happened to the money — that is the only thing a
 * renter actually needs to know when a machine misbehaves.
 */

export type FailureKind =
  | 'unauthorized'
  | 'device-taken'
  | 'device-offline'
  | 'payment-failed'
  | 'payment-unavailable'
  | 'server-unreachable'
  | 'no-such-lease'
  | 'machine-silent'
  | 'no-video'
  | 'rejected'
  | 'unknown';

export interface Failure {
  kind: FailureKind;
  /** One sentence for the operator. */
  message: string;
  /** The server's own words, kept for the receipt drawer. */
  detail: string | null;
}

export function describeFailure(error: unknown): Failure {
  if (error instanceof ApiError) {
    const detail = [error.message, error.detail].filter(Boolean).join(' — ') || null;
    switch (error.status) {
      case 401:
        return {
          kind: 'unauthorized',
          message: 'This server leases only to a renter token it issued. Nothing was charged.',
          detail,
        };
      case 403:
        return {
          kind: 'rejected',
          message: 'That lease is not yours, or this token may no longer act on it. Nothing was charged.',
          detail,
        };
      case 0:
        return { kind: 'server-unreachable', message: 'The server did not answer. Your money did not move.', detail };
      case 402:
        return { kind: 'payment-failed', message: 'The payment did not reach the host. Nothing was charged.', detail };
      case 409:
        return { kind: 'device-taken', message: 'Someone else holds this machine. Nothing was charged.', detail };
      case 404:
        return { kind: 'no-such-lease', message: 'That lease is not here any more.', detail };
      case 503:
        return {
          kind: 'payment-unavailable',
          message: 'The payment network is not ready. Nothing was charged.',
          detail,
        };
      default:
        return { kind: 'unknown', message: 'The server refused the request. Nothing was charged.', detail };
    }
  }
  if (error instanceof Error) {
    return { kind: 'unknown', message: 'Something interrupted the request. Nothing was charged.', detail: error.message };
  }
  return { kind: 'unknown', message: 'Something interrupted the request. Nothing was charged.', detail: null };
}

/** A device that cannot be leased, stated plainly. */
export function describeUnavailable(status: string): string {
  if (status === 'leased') return 'Someone else is operating this machine right now.';
  if (status === 'offline') return 'This machine is not answering. It will be back when its host reconnects.';
  return 'This machine is not ready to be leased.';
}

/**
 * Why a lease ended, in one sentence, with the money's fate.
 * `endReason` is the server's own string; unknown reasons fall back to the
 * state, which is always enough to say whether the renter paid.
 */
export function describeEnd(lease: Lease): string {
  // Money that is still open decides nothing: no sentence here may say the
  // renter was charged, or was not, or that a refund was sent.
  if (lease.moneyPending) {
    return 'The lease has ended. The payment is still being confirmed, so nothing here is final yet.';
  }

  const reason = (lease.endReason ?? '').toLowerCase();

  if (reason.includes('kill') || reason.includes('host')) {
    return 'The host ended the lease. The unused time was returned.';
  }
  if (reason.includes('heartbeat') || reason.includes('silent') || reason.includes('agent')) {
    return 'The machine stopped answering. Nothing was charged.';
  }
  if (reason.includes('stream') || reason.includes('video') || reason.includes('webrtc')) {
    return 'The machine never sent an image. Nothing was charged.';
  }
  if (reason.includes('release')) {
    return 'You let go. The unused time was returned.';
  }
  if (reason.includes('expir')) {
    return 'Your time ran out. The machine parked itself.';
  }

  switch (lease.state) {
    case 'refunding':
    case 'refunded':
      return 'The machine did not deliver. Nothing was charged.';
    case 'expired':
      return 'Your time ran out. The machine parked itself.';
    case 'settling':
    case 'settled':
      return 'The lease is complete.';
    case 'failed':
      return 'The lease ended before the machine answered. Nothing was charged.';
    default:
      return 'The lease has ended.';
  }
}

/** True once the lease can no longer be operated. */
export function isEnded(lease: Lease | null): boolean {
  if (!lease) return false;
  return ['settling', 'settled', 'refunding', 'refunded', 'expired', 'failed'].includes(lease.state);
}

/** True while the renter may send control commands. */
export function isControllable(lease: Lease | null): boolean {
  return lease?.state === 'active';
}
