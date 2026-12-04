import type {
  Capture,
  ControlValue,
  Device,
  Lease,
  RenterToServer,
  ServerToRenter,
  SignalPayload,
  TelemetryValues,
} from '@aperture/shared';
import { median } from '@aperture/shared';
import { socketUrl } from './env';

export type SocketStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ControlAck {
  seq: number;
  clientTs: number;
  agentTs: number;
  /** Browser → server → machine → server → browser, measured from the echoed clientTs. */
  rttMs: number;
}

export interface RenterHandlers {
  onStatus?: (status: SocketStatus) => void;
  onWelcome?: (lease: Lease, device: Device, serverTs: number) => void;
  onLease?: (lease: Lease) => void;
  onSignal?: (signal: SignalPayload) => void;
  onTelemetry?: (values: TelemetryValues, agentTs: number) => void;
  onControlAck?: (ack: ControlAck) => void;
  onCaptureSaved?: (capture: Capture) => void;
  onPong?: (rttMs: number) => void;
  onError?: (message: string, fatal: boolean) => void;
}

const SAMPLE_WINDOW = 32;
const PING_INTERVAL_MS = 5000;
const MAX_RECONNECTS = 8;

/**
 * The renter's half of `ws://…/ws/renter?leaseId=…`.
 *
 * It carries three kinds of traffic: signalling (relayed to the machine's
 * agent), control commands (authorised by the server against the lease), and
 * the lease's own state. Media never passes through here.
 *
 * Every control command is stamped with a monotonic `seq` and the sender's
 * clock. The machine echoes both back, so the round trip shown in the cockpit
 * is measured rather than asserted.
 */
export class RenterSocket {
  private socket: WebSocket | null = null;
  private status: SocketStatus = 'idle';
  private seq = 0;
  private attempts = 0;
  private closedByUs = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private readonly samples: number[] = [];
  private latestRtt: number | null = null;

  constructor(
    private readonly leaseId: string,
    private readonly handlers: RenterHandlers,
    /** The renter token. The server refuses a socket without one. */
    private readonly token: string | null = null,
  ) {}

  connect(): void {
    this.closedByUs = false;
    this.open();
  }

  close(): void {
    this.closedByUs = true;
    if (this.reconnectTimer != null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopPing();
    this.socket?.close();
    this.socket = null;
    this.setStatus('closed');
  }

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Median control round trip over the last few dozen commands. */
  get medianRttMs(): number | null {
    return median(this.samples);
  }

  get latestRttMs(): number | null {
    return this.latestRtt;
  }

  send(message: RenterToServer): boolean {
    if (!this.isOpen) return false;
    this.socket?.send(JSON.stringify(message));
    return true;
  }

  /** Queues one control command. Returns the sequence number it was stamped with. */
  control(controlId: string, value: ControlValue): number {
    this.seq += 1;
    this.send({
      type: 'renter.control',
      leaseId: this.leaseId,
      command: { controlId, value, seq: this.seq, clientTs: Date.now() },
    });
    return this.seq;
  }

  signal(payload: SignalPayload): void {
    this.send({ type: 'renter.signal', leaseId: this.leaseId, signal: payload });
  }

  capture(caption: string): void {
    this.send({ type: 'renter.capture', leaseId: this.leaseId, caption });
  }

  release(): void {
    this.send({ type: 'renter.release', leaseId: this.leaseId });
  }

  private open(): void {
    this.setStatus(this.attempts === 0 ? 'connecting' : 'reconnecting');
    // Derived from the page's own origin, so the scheme is wss: over HTTPS.
    const socket = new WebSocket(
      socketUrl('/ws/renter', {
        leaseId: this.leaseId,
        ...(this.token ? { token: this.token } : {}),
      }),
    );
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.attempts = 0;
      this.setStatus('open');
      this.send({ type: 'renter.hello', leaseId: this.leaseId });
      this.startPing();
    });

    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let message: ServerToRenter;
      try {
        message = JSON.parse(event.data) as ServerToRenter;
      } catch {
        return;
      }
      this.dispatch(message);
    });

    socket.addEventListener('error', () => {
      // `close` always follows and does the reconnecting; this event carries no
      // usable detail in browsers.
    });

    socket.addEventListener('close', () => {
      this.stopPing();
      if (this.socket === socket) this.socket = null;
      if (this.closedByUs) {
        this.setStatus('closed');
        return;
      }
      this.scheduleReconnect();
    });
  }

  private dispatch(message: ServerToRenter): void {
    switch (message.type) {
      case 'renter.welcome':
        this.handlers.onWelcome?.(message.lease, message.device, message.serverTs);
        break;
      case 'renter.lease':
        this.handlers.onLease?.(message.lease);
        break;
      case 'renter.signal':
        this.handlers.onSignal?.(message.signal);
        break;
      case 'renter.telemetry':
        this.handlers.onTelemetry?.(message.values, message.agentTs);
        break;
      case 'renter.control.ack': {
        const rttMs = Math.max(0, Date.now() - message.clientTs);
        this.recordRtt(rttMs);
        this.handlers.onControlAck?.({
          seq: message.seq,
          clientTs: message.clientTs,
          agentTs: message.agentTs,
          rttMs,
        });
        break;
      }
      case 'renter.capture.saved':
        this.handlers.onCaptureSaved?.(message.capture);
        break;
      case 'renter.pong':
        this.handlers.onPong?.(Math.max(0, Date.now() - message.ts));
        break;
      case 'renter.error':
        this.handlers.onError?.(message.message, message.fatal === true);
        break;
    }
  }

  private recordRtt(rttMs: number): void {
    this.latestRtt = rttMs;
    this.samples.push(rttMs);
    if (this.samples.length > SAMPLE_WINDOW) this.samples.shift();
  }

  private scheduleReconnect(): void {
    if (this.attempts >= MAX_RECONNECTS) {
      this.setStatus('closed');
      this.handlers.onError?.('The control channel did not come back.', false);
      return;
    }
    this.attempts += 1;
    this.setStatus('reconnecting');
    // 400 ms, 800 ms, 1.6 s … capped at 5 s. A lease is short; do not wait long.
    const delay = Math.min(5000, 400 * 2 ** (this.attempts - 1));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUs) this.open();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'renter.ping', ts: Date.now() });
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer != null) window.clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.handlers.onStatus?.(status);
  }
}
