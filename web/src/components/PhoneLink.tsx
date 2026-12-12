import { useEffect, useState } from 'react';
import { OpticalField } from './OpticalField';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  RefreshCw,
  ScanLine,
  Smartphone,
  WifiOff,
  Camera,
  Aperture,
} from 'lucide-react';
import QRCode from 'qrcode';
import { api, request, ApiError, type HealthResponse } from '../lib/api';
import { cue } from '../lib/sound';
import '../design/phone-link.css';

const steps = {
  waiting: [
    'Lend your lens.',
    'Scan with your iPhone or Android camera. Preview the shot on your phone before anyone else can see it.',
  ],
  opened: ['Phone found.', 'On your phone, tap Open camera and allow camera access. Your microphone stays off.'],
  denied: ['Camera blocked.', 'Allow the camera in your phone’s browser settings, then try again on your phone.'],
  preview: [
    'Just for you.',
    'Your preview is private. Check the framing and price on your phone, then tap Go online.',
  ],
  joining: ['Almost there.', 'Waiting for a live connection to your camera. Keep the phone screen on.'],
  available: ['You’re live.', 'Your camera is ready for a session. Keep Aperture open and the phone screen on.'],
  leased: [
    'In session.',
    'Someone is using your camera. The public preview is paused. You can stop the session on your phone.',
  ],
  paused: [
    'Camera paused.',
    'Return to the camera page on your phone. Preview the frame again before you go online.',
  ],
  offline: ['All done.', 'Your camera is offline. Open it again on your phone, or pair another phone here.'],
  lost: ['Phone out of reach.', 'Check your connection and bring Aperture back to the foreground on your phone.'],
  reconnecting: [
    'Reconnecting.',
    'Keep Aperture open on your phone. We’ll check the camera before showing it as available.',
  ],
  unreachable: ['Checking the link.', 'The server is not responding. We’ll retry automatically.'],
  local: ['Lend your lens.', 'Use this device now, or enable the local HTTPS camera link to pair a phone.'],
  loading: ['Lend your lens.', 'Getting the camera link ready.'],
} as const;
type Step = keyof typeof steps;
type Progress = { step: Step; validFor?: number; device?: { id: string; name: string; preview: number | null } };
const camera = '/agent/?adapter=phone';

function address(health: HealthResponse) {
  const origins = [health.phoneOrigin, location.origin, ...(health.lanUrls ?? [])];
  for (const value of origins) {
    if (typeof value !== 'string') continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    if (url.protocol === 'https:' && !/^(localhost|127\..*|\[::1\]|0\.0\.0\.0)$/.test(url.hostname))
      return url.origin;
  }
  return null;
}

function saved(value?: string) {
  try {
    const key = 'aperture.phone.code';
    if (value !== undefined) sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function usePhone(health: HealthResponse | null, version: number) {
  const origin = health && address(health);
  const [progress, set] = useState<Progress>({ step: 'loading' });
  const [link, linkTo] = useState<{ url: string; qr: string } | null>(null);
  useEffect(() => {
    if (!origin) {
      set({ step: health ? 'local' : 'loading' });
      return;
    }
    let alive = true,
      timer = 0,
      code = saved(),
      shown = '',
      prior: Step = 'loading';
    const tick = async () => {
      timer = 0;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 3500);
      try {
        if (!code) {
          const fresh = await request<{ code: string }>('/api/phones', {
            method: 'POST',
            signal: controller.signal,
          });
          if (!alive) return;
          code = fresh.code;
          saved(code);
        }
        const status = await request<Progress>('/api/phones/' + code, { signal: controller.signal });
        if (!alive) return;
        if (status.step === 'waiting' && shown !== code) {
          const url = origin + camera + '#pair=' + code;
          const qr = await QRCode.toDataURL(url, { margin: 4, width: 540, errorCorrectionLevel: 'M' });
          if (!alive) return;
          linkTo({ url, qr });
          shown = code;
        }
        if (prior !== status.step && ['available', 'opened'].includes(status.step))
          cue(status.step === 'available' ? 'live' : 'ack');
        prior = status.step;
        set(status);
      } catch (error) {
        if (!alive) return;
        if (error instanceof ApiError && error.status === 410) {
          code = '';
          saved('');
          linkTo(null);
          set({ step: 'loading' });
        } else set({ step: 'unreachable' });
      } finally {
        clearTimeout(timeout);
        if (alive) timer = window.setTimeout(tick, document.hidden ? 4000 : 1000);
      }
    };
    const refresh = () => {
      if (!document.hidden && timer) {
        clearTimeout(timer);
        timer = 0;
        void tick();
      }
    };
    timer = window.setTimeout(() => {
      timer = 0;
      void tick();
    }, 0);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [origin, !!health, version]);
  return { progress, link };
}

export function PhoneLink({ health, failed }: { health: HealthResponse | null; failed: boolean }) {
  const [version, renew] = useState(0);
  const [copy, setCopy] = useState('');
  const { progress, link } = usePhone(health, version);
  const { device } = progress;
  const step = failed && !health ? 'unreachable' : progress.step;
  const waiting = step === 'waiting' && link;
  const live = step === 'available' || step === 'leased';
  const local = step === 'local';
  const stopped = ['paused', 'denied', 'offline', 'unreachable', 'lost', 'reconnecting'].includes(step);
  const [title, body] = steps[step];
  const setup = health?.phoneCertificate;
  const Symbol = stopped ? WifiOff : step === 'opened' ? Smartphone : live ? Check : local ? Camera : Aperture;
  const [badImage, failedFrame] = useState<number | null>(null);
  const [manual, setManual] = useState(false);
  const qr = waiting && link;
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 790px)').matches);
  useEffect(() => {
    const size = matchMedia('(max-width: 790px)');
    const resize = () => setCompact(size.matches);
    size.addEventListener('change', resize);
    return () => size.removeEventListener('change', resize);
  }, []);
  const direct = !live &&
    (waiting || local || step === 'loading' || step === 'offline' || step === 'unreachable') && (
      <a className="lens-here" href={camera}>
        <Smartphone size={18} />
        Use this device’s camera
        <ArrowRight size={18} />
      </a>
    );
  const origin = health && address(health);
  const lan = origin && /^https:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(origin);
  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopy('Copied');
      cue('ack');
      setTimeout(() => setCopy(''), 2000);
    } catch {
      setManual(true);
    }
  };
  const reset = () => {
    const previous = saved();
    if (previous) void request('/api/phones/' + previous, { method: 'DELETE' }).catch(() => {});
    saved('');
    renew((n) => n + 1);
    setManual(false);
    setCopy('');
  };
  return (
    <section className="lens-link" data-step={step} aria-label="Connect a phone camera">
      <div className="lens-intro">
        <div className="lens-index">
          <span /> Phone camera
        </div>
        <h1>{title}</h1>
        <p role="status">
          {compact && step === 'waiting'
            ? 'Preview here, or scan the code with another iPhone or Android phone.'
            : step === 'waiting' && setup
              ? 'On the same Wi-Fi, scan with your iPhone or Android camera. First visit? Check the local setup below.'
              : body}
        </p>
        {compact && direct}
        <div className="lens-flow" aria-label="Camera setup" hidden={!!(compact && direct) || local}>
          {['Scan', 'Preview', 'Online'].map((s, i) => {
            const n = live
              ? 3
              : ['preview', 'joining'].includes(step)
                ? 2
                : ['opened', 'denied'].includes(step)
                  ? 1
                  : 0;
            return (
              <span key={s} data-done={i < n} aria-current={i === n ? 'step' : undefined}>
                <b>{i < n ? <Check size={15} /> : '0' + (i + 1)}</b>
                {s}
              </span>
            );
          })}
        </div>
      </div>
      <div className="lens-scope">
        <div className="lens-rim" aria-hidden="true" />
        <div className="lens-disc" aria-hidden="true" inert>
          <OpticalField subject="moon" />
          <OpticalField subject="diatom" />
        </div>
        {qr ? (
          <img
            data-testid="phone-qr"
            className="lens-code"
            src={qr.qr}
            alt="Scan to connect an iPhone or Android camera"
          />
        ) : device?.preview && device.preview !== badImage ? (
          <img
            className="lens-view"
            src={api.previewUrl(device.id, device.preview)}
            alt="Latest shared camera preview"
            onError={() => failedFrame(device.preview)}
          />
        ) : (
          <div className="lens-core" aria-hidden="true">
            <Symbol strokeWidth={1.2} />
          </div>
        )}
      </div>
      <div className="lens-foot">
        {qr ? (
          <div className="lens-tools">
            <button type="button" onClick={copyLink} data-testid="agent-url" aria-live="polite">
              {copy ? <Check /> : <Copy />}
              {copy || 'Copy link'}
            </button>
            <button type="button" onClick={reset} title="Replace this code and invalidate the old link">
              <RefreshCw />
              New code
            </button>
          </div>
        ) : live && device ? (
          <Link className="lens-action" to={'/devices/' + device.id}>
            View {device.name}
            <ArrowRight size={21} />
          </Link>
        ) : !local && step !== 'loading' && step !== 'unreachable' ? (
          <button className="lens-retry" onClick={reset}>
            <ScanLine size={19} /> Pair another phone
          </button>
        ) : null}
        {manual && qr && (
          <input
            readOnly
            value={qr.url}
            aria-label="Camera link"
            onFocus={(event) => event.currentTarget.select()}
          />
        )}
        {!compact && direct}
        <details>
          <summary>
            {local
              ? 'How to enable phone pairing'
              : setup
                ? 'First visit · Local setup'
                : lan
                  ? 'Same Wi-Fi · Connection help'
                  : 'Connection help'}{' '}
            <ChevronDown size={15} />
          </summary>
          {setup && (
            <div className="lens-setup">
              <p>
                This desktop uses a local certificate. If your phone shows a warning, stop there. For a test device
                you manage, transfer this public certificate from your desktop and verify its SHA-256 fingerprint
                before trusting it. Remove it after testing.
              </p>
              <a href="/api/phones/certificate.crt" download="Aperture-local.crt">
                Save test certificate
              </a>
              <code>{setup}</code>
              <p>
                Follow the{' '}
                <a href="https://support.apple.com/en-us/102390" target="_blank" rel="noreferrer">
                  iPhone guide
                </a>{' '}
                or the{' '}
                <a href="https://support.google.com/pixelphone/answer/2844832" target="_blank" rel="noreferrer">
                  Android guide
                </a>
                , then scan again.
              </p>
            </div>
          )}
          {local ? (
            <p>
              Use a reachable HTTPS site. For local development, run <code>pnpm phone</code> and open the host
              address it prints.
            </p>
          ) : (
            <p>
              {lan && !setup
                ? 'Connect both devices to the same local network. This local setup needs a certificate your phone trusts. '
                : ''}
              Open in Safari on iPhone or Chrome on Android. Keep the camera page visible. To switch phones, make a
              new code.
              {origin && <span className="lens-address">{origin}</span>}
            </p>
          )}
        </details>
      </div>
    </section>
  );
}
