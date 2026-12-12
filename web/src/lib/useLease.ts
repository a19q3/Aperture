import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Capture,
  ControlValue,
  CreateLeaseRequest,
  Device,
  Lease,
  RoutePreview,
  SignalPayload,
  TelemetryValues,
} from '@aperture/shared';
import { ApiError, api } from './api';
import { renterToken } from './auth';
import { describeFailure, isEnded, type Failure } from './copy';
import { configuredIceServers } from './env';
import { useInterval, useNow } from './hooks';
import { createLoopbackStream } from './loopback';
import { RenterSocket, type ControlAck, type SocketStatus } from './realtime';
import { createRenterVideo, type RenterVideo, type VideoState } from './webrtc';

/**
 * One hook owns a lease from end to end: create → pay → active → renew →
 * release, plus the socket, the media path and the clock that drives the
 * aperture. Every failure it reports is a sentence about what happened to the
 * money, never a status code.
 */

export type LeasePhase = 'idle' | 'creating' | 'invoiced' | 'paying' | 'escrowed' | 'active' | 'ended';

export type LeaseBusy = 'renew' | 'release' | 'capture' | 'auto-renew' | null;

export interface LeaseClock {
  /** Milliseconds of purchased time left on the current block. */
  remainingMs: number;
  /** Seconds consumed, interpolated between server updates so the meter moves. */
  consumedSeconds: number;
  /** Cost of the seconds consumed, in shannons. */
  costShannons: string;
  /** The aperture. 1 = a full block, 0 = closed. */
  open: number;
}

export interface UseLeaseOptions {
  /** Publish a local canvas as the "remote" video. See loopback.ts. */
  loopback?: boolean;
}

export interface UseLease {
  lease: Lease | null;
  device: Device | null;
  /** The route preview for the block being bought, when there is one. */
  route: RoutePreview | null;
  phase: LeasePhase;
  busy: LeaseBusy;
  failure: Failure | null;
  clock: LeaseClock;
  connection: SocketStatus;
  video: VideoState;
  stream: MediaStream | null;
  telemetry: TelemetryValues;
  /** The most recent control acknowledgement, with the control it belongs to. */
  lastAck: (ControlAck & { controlId: string | null }) | null;
  /** Control round trip, measured from the echoed clientTs. */
  controlRtt: { latest: number | null; median: number | null };
  /** Browser → server round trip, from renter.ping. */
  linkRtt: number | null;
  /** Milliseconds since the machine last said anything. */
  silentForMs: number;
  /** Plates captured during this lease, newest first. */
  captures: Capture[];
  create(request: CreateLeaseRequest): Promise<Lease | null>;
  pay(): Promise<boolean>;
  abort(): Promise<void>;
  renew(): Promise<void>;
  release(): Promise<void>;
  setAutoRenew(on: boolean, budgetShannons: string | null): Promise<void>;
  sendControl(controlId: string, value: ControlValue): number | null;
  sendCapture(caption: string): Promise<boolean>;
  clearFailure(): void;
}

/** How long a live lease may go without a picture before we say so. */
const NO_VIDEO_AFTER_MS = 10_000;
/** The server's own dead-man's switch, mirrored here so the cockpit can be honest early. */
const MACHINE_SILENT_AFTER_MS = 3000;

export function useLease(leaseId: string | null, options: UseLeaseOptions = {}): UseLease {
  const { loopback = false } = options;

  // `attachedId` follows the route's id, and is also set by create().
  const [attachedId, setAttachedId] = useState<string | null>(leaseId);
  const [routeId, setRouteId] = useState<string | null>(leaseId);
  if (routeId !== leaseId) {
    setRouteId(leaseId);
    setAttachedId(leaseId);
  }
  const attachedIdRef = useRef<string | null>(attachedId);

  const [lease, setLease] = useState<Lease | null>(null);
  const [device, setDevice] = useState<Device | null>(null);
  const [route, setRoute] = useState<RoutePreview | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState<LeaseBusy>(null);

  const [connection, setConnection] = useState<SocketStatus>('idle');
  const [video, setVideo] = useState<VideoState>('idle');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryValues>({});
  const [lastAck, setLastAck] = useState<(ControlAck & { controlId: string | null }) | null>(null);
  const [controlRtt, setControlRtt] = useState<{ latest: number | null; median: number | null }>({
    latest: null,
    median: null,
  });
  const [linkRtt, setLinkRtt] = useState<number | null>(null);
  const [machineSignalAt, setMachineSignalAt] = useState<number | null>(null);
  const [captures, setCaptures] = useState<Capture[]>([]);

  /** serverTs − Date.now() at the last welcome, so the countdown ignores clock skew. */
  const [serverOffset, setServerOffset] = useState(0);
  const [leaseReceivedAt, setLeaseReceivedAt] = useState(() => Date.now());

  const socketRef = useRef<RenterSocket | null>(null);
  const videoRef = useRef<(RenterVideo & { start(): Promise<void> }) | null>(null);
  /** Signals that arrived before the media path existed, replayed once it does. */
  const pendingSignals = useRef<SignalPayload[]>([]);
  const seqControl = useRef(new Map<number, string>());
  const iceServers = useRef<RTCIceServer[]>(configuredIceServers());

  const applyLease = useCallback((next: Lease) => {
    setLease(next);
    setLeaseReceivedAt(Date.now());
  }, []);

  useEffect(() => {
    attachedIdRef.current = attachedId;
  }, [attachedId]);

  /* ── The lease itself ─────────────────────────────────────────────────── */

  useEffect(() => {
    if (!attachedId) return;
    let cancelled = false;
    api
      .lease(attachedId)
      .then((value) => {
        if (!cancelled) applyLease(value);
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(describeFailure(error));
      });
    return () => {
      cancelled = true;
    };
  }, [attachedId, applyLease]);

  // The control surface is generated from the manifest, so we need it even if
  // the socket never says hello.
  useEffect(() => {
    const id = lease?.deviceId;
    if (!id || device?.id === id) return;
    let cancelled = false;
    api
      .device(id)
      .then((detail) => {
        if (!cancelled) setDevice(detail.device);
      })
      .catch(() => {
        // `renter.welcome` carries the device too; a failure here is not fatal.
      });
    return () => {
      cancelled = true;
    };
  }, [lease?.deviceId, device?.id]);

  // ICE configuration may also come from the server, which knows the deployment.
  useEffect(() => {
    if (iceServers.current.length > 0) return;
    let cancelled = false;
    api
      .health()
      .then((health) => {
        if (!cancelled && Array.isArray(health.iceServers) && health.iceServers.length > 0) {
          iceServers.current = health.iceServers;
        }
      })
      .catch(() => {
        // Same-origin with no STUN is the normal local case.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* ── The renter socket ────────────────────────────────────────────────── */

  useEffect(() => {
    if (!attachedId) return;
    const socket = new RenterSocket(
      attachedId,
      {
        onStatus: setConnection,
        onWelcome: (welcomeLease, welcomeDevice, serverTs) => {
          applyLease(welcomeLease);
          setDevice(welcomeDevice);
          setServerOffset(serverTs - Date.now());
        },
        onLease: applyLease,
        onSignal: (payload) => {
          const session = videoRef.current;
          if (session) void session.handleSignal(payload);
          else pendingSignals.current.push(payload);
        },
        onTelemetry: (values) => {
          setTelemetry((previous) => ({ ...previous, ...values }));
          setMachineSignalAt(Date.now());
        },
        onControlAck: (ack) => {
          setLastAck({ ...ack, controlId: seqControl.current.get(ack.seq) ?? null });
          setMachineSignalAt(Date.now());
          setControlRtt({ latest: ack.rttMs, median: socket.medianRttMs });
        },
        onCaptureSaved: (capture) => {
          setCaptures((previous) => (previous.some((c) => c.id === capture.id) ? previous : [capture, ...previous]));
        },
        onPong: setLinkRtt,
        onError: (message) => setFailure({ kind: 'unknown', message, detail: null }),
      },
      renterToken(),
    );
    socketRef.current = socket;
    socket.connect();
    return () => {
      socket.close();
      socketRef.current = null;
      // A new socket is a new signalling exchange; nothing old may be replayed.
      pendingSignals.current.length = 0;
    };
  }, [attachedId, applyLease]);

  // If the socket is down, the lease is still the truth and REST can say it.
  const shouldPoll = Boolean(attachedId) && connection !== 'open' && lease != null && !isEnded(lease);
  useInterval(
    () => {
      const id = attachedIdRef.current;
      if (!id) return;
      api
        .lease(id)
        .then(applyLease)
        .catch(() => {
          // The next tick tries again; a transient failure is not a lease failure.
        });
    },
    shouldPoll ? 1000 : null,
  );

  /* ── The media path ───────────────────────────────────────────────────── */

  useEffect(() => {
    if (loopback) return;
    if (lease?.state !== 'active' || connection !== 'open' || videoRef.current) return;
    const session = createRenterVideo({
      iceServers: iceServers.current,
      sendSignal: (payload) => socketRef.current?.signal(payload),
      onStream: (media) => setStream(media),
      onState: (state, detail) => {
        setVideo(state);
        if (state === 'failed') {
          setFailure({
            kind: 'no-video',
            message: 'The video connection could not be established. The lease is being refunded.',
            detail: detail ?? null,
          });
        }
      },
    });
    videoRef.current = session;
    void session.start();
    // The machine's offer usually arrived with the welcome, before this effect
    // ran; hand everything that was waiting to the new session.
    for (const payload of pendingSignals.current.splice(0)) {
      void session.handleSignal(payload);
    }
  }, [lease?.state, connection, loopback]);

  // Anything other than `active` means the machine is not ours: drop the media.
  useEffect(() => {
    if (lease?.state === 'active') return;
    videoRef.current?.close();
    videoRef.current = null;
    pendingSignals.current.length = 0;
    setStream(null);
    setVideo('idle');
  }, [lease?.state]);

  useEffect(
    () => () => {
      videoRef.current?.close();
      videoRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!loopback || lease?.state !== 'active') return;
    const local = createLoopbackStream();
    setStream(local.stream);
    setVideo('connected');
    return () => {
      local.stop();
      setStream(null);
      setVideo('idle');
    };
  }, [loopback, lease?.state]);

  // The architecture gives a machine 10 s to produce an image. Say so before the
  // refund arrives, not after.
  useEffect(() => {
    if (lease?.state !== 'active' || stream) return;
    const id = window.setTimeout(() => {
      setFailure({
        kind: 'no-video',
        message: 'The machine has not sent an image. The lease is being refunded.',
        detail: null,
      });
    }, NO_VIDEO_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [lease?.state, stream]);

  /* ── The clock ────────────────────────────────────────────────────────── */

  const now = useNow(100, lease?.state === 'active');

  const clock = useMemo<LeaseClock>(() => {
    if (!lease) return { remainingMs: 0, consumedSeconds: 0, costShannons: '0', open: 0 };

    const serverNow = now + serverOffset;
    const remainingMs = lease.expiresAt ? Math.max(0, lease.expiresAt - serverNow) : 0;

    // The aperture measures the block being consumed, so a renewal re-opens it.
    const lastPayment = lease.payments[lease.payments.length - 1];
    const blockMs = lastPayment ? lastPayment.blockSeconds * 1000 : 0;

    const sinceUpdate = lease.state === 'active' ? Math.max(0, now - leaseReceivedAt) : 0;
    const consumedMs = Math.min(lease.purchasedSeconds * 1000, lease.consumedSeconds * 1000 + sinceUpdate);
    const price = BigInt(lease.pricePerSecondShannons || '0');
    const cost = (price * BigInt(Math.round(consumedMs))) / 1000n;

    const open = lease.state === 'active' && blockMs > 0 ? Math.min(1, Math.max(0, remainingMs / blockMs)) : 0;

    return {
      remainingMs,
      consumedSeconds: consumedMs / 1000,
      costShannons: cost.toString(),
      open,
    };
  }, [lease, now, serverOffset, leaseReceivedAt]);

  const silentForMs = lease?.state === 'active' && machineSignalAt != null ? Math.max(0, now - machineSignalAt) : 0;
  const machineSilent = silentForMs > MACHINE_SILENT_AFTER_MS;

  /* ── Actions ──────────────────────────────────────────────────────────── */

  const create = useCallback(
    async (request: CreateLeaseRequest): Promise<Lease | null> => {
      setCreating(true);
      setFailure(null);
      try {
        const response = await api.createLease(request);
        applyLease(response.lease);
        setRoute(response.route);
        // Set the ref synchronously: the caller may pay immediately.
        attachedIdRef.current = response.lease.id;
        setAttachedId(response.lease.id);
        return response.lease;
      } catch (error) {
        setFailure(describeFailure(error));
        return null;
      } finally {
        setCreating(false);
      }
    },
    [applyLease],
  );

  const pay = useCallback(async (): Promise<boolean> => {
    const id = attachedIdRef.current;
    if (!id) return false;
    setPaying(true);
    setFailure(null);
    try {
      applyLease(await api.payLease(id));
      return true;
    } catch (error) {
      setFailure(describeFailure(error));
      return false;
    } finally {
      setPaying(false);
    }
  }, [applyLease]);

  const abort = useCallback(async (): Promise<void> => {
    const id = attachedIdRef.current;
    if (!id) return;
    try {
      await api.abortLease(id);
    } catch (error) {
      // If the payment had already locked, the lease state is the truth and the
      // flow carries on; anything else is worth saying.
      const described = describeFailure(error);
      if (described.kind !== 'device-taken' && described.kind !== 'no-such-lease') setFailure(described);
    }
    try {
      applyLease(await api.lease(id));
    } catch {
      // The socket will report the state.
    }
  }, [applyLease]);

  const renew = useCallback(async (): Promise<void> => {
    const id = attachedIdRef.current;
    if (!id) return;
    setBusy('renew');
    setFailure(null);
    try {
      const response = await api.renewLease(id, lease?.purchasedSeconds);
      applyLease(response.lease);
      setRoute(response.route);
    } catch (error) {
      setFailure(describeFailure(error));
    } finally {
      setBusy(null);
    }
  }, [applyLease, lease?.purchasedSeconds]);

  const automaticBlock = useRef<string | null>(null);
  useEffect(() => {
    if (
      lease?.wallet?.mode !== 'browser' ||
      lease.state !== 'active' ||
      !lease.autoRenew ||
      busy ||
      clock.remainingMs > 8000
    )
      return;
    const block = lease.id + ':' + lease.purchasedSeconds;
    if (automaticBlock.current === block) return;
    automaticBlock.current = block;
    void renew();
  }, [lease, busy, clock.remainingMs, renew]);

  const release = useCallback(async (): Promise<void> => {
    const id = attachedIdRef.current;
    if (!id) return;
    setBusy('release');
    try {
      applyLease(await api.releaseLease(id));
    } catch (error) {
      setFailure(describeFailure(error));
    } finally {
      setBusy(null);
    }
  }, [applyLease]);

  const setAutoRenew = useCallback(
    async (on: boolean, budgetShannons: string | null): Promise<void> => {
      const id = attachedIdRef.current;
      if (!id) return;
      setBusy('auto-renew');
      try {
        applyLease(await api.setAutoRenew(id, on, budgetShannons));
      } catch (error) {
        const described = describeFailure(error);
        const unsupported =
          error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501);
        setFailure(
          unsupported
            ? {
                kind: 'rejected',
                message:
                  'This server does not change renewal settings on a live lease. Renew by hand, or choose it when you take control.',
                detail: described.detail,
              }
            : described,
        );
      } finally {
        setBusy(null);
      }
    },
    [applyLease],
  );

  const sendControl = useCallback((controlId: string, value: ControlValue): number | null => {
    const socket = socketRef.current;
    if (!socket) return null;
    const seq = socket.control(controlId, value);
    const map = seqControl.current;
    map.set(seq, controlId);
    if (map.size > 512) {
      // Keep the map from growing without bound on a long lease.
      const keys = [...map.keys()].slice(0, 256);
      for (const key of keys) map.delete(key);
    }
    return seq;
  }, []);

  const sendCapture = useCallback(async (caption: string): Promise<boolean> => {
    const id = attachedIdRef.current;
    if (!id) return false;
    setBusy('capture');
    setFailure(null);
    try {
      const result = await api.capture(id, caption);
      const capture = result.capture;
      if (capture) {
        setCaptures((previous) => (previous.some((c) => c.id === capture.id) ? previous : [capture, ...previous]));
      }
      return true;
    } catch (error) {
      setFailure(describeFailure(error));
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  const clearFailure = useCallback(() => setFailure(null), []);

  const phase: LeasePhase = creating
    ? 'creating'
    : paying
      ? 'paying'
      : !lease
        ? 'idle'
        : lease.state === 'requested'
          ? 'creating'
          : lease.state === 'invoiced'
            ? 'invoiced'
            : lease.state === 'escrowed'
              ? 'escrowed'
              : lease.state === 'active'
                ? 'active'
                : 'ended';

  return {
    lease,
    device,
    route,
    phase,
    busy,
    failure:
      machineSilent && !failure
        ? {
            kind: 'machine-silent',
            message: 'The machine has stopped answering. The lease is ending and nothing more will be charged.',
            detail: null,
          }
        : failure,
    clock,
    connection,
    video,
    stream,
    telemetry,
    lastAck,
    controlRtt,
    linkRtt,
    silentForMs,
    captures,
    create,
    pay,
    abort,
    renew,
    release,
    setAutoRenew,
    sendControl,
    sendCapture,
    clearFailure,
  };
}
