import { cue, subscribe, setSoundEnabled, soundEnabled } from '@aperture/shared/sound';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Volume2, VolumeX, Aperture as Mark, ArrowLeft, ArrowRight, Bot, Camera, Microscope, Power, Save, Square, Telescope } from 'lucide-react';
import type { ControlSpec } from '@aperture/shared';
import { ADAPTER_CHOICES, type AdapterId } from './adapters/index.js';
import { readBootParams, resolveServerBase } from './lib/boot.js';
import { loadHost, saveHost, validateHost, type HostConfig } from './lib/host-config.js';
import { openStorage } from './lib/storage.js';
import { AgentRuntime, type AgentSnapshot } from './runtime.js';
import { Aperture } from './design/Aperture.js';
import { PhoneStudio } from './PhoneStudio.js';

const PHASE_LABEL: Record<AgentSnapshot['phase'], string> = {
  idle: 'Offline',
  starting: 'Starting',
  online: 'Online',
  leased: 'In use',
  offline: 'Reconnecting',
  error: 'Error',
};

const ADAPTER_GLYPH = { moon: Telescope, diatom: Microscope, phone: Camera, telescope: Telescope, rover: Bot, microscope: Microscope };

function ckb(shannons: string | null | undefined): string {
  if (!shannons) return '0.0000';
  return (Number(BigInt(shannons)) / 1e8).toFixed(4);
}

async function loadIceServers(base: string, override: string[] | null): Promise<RTCIceServer[]> {
  if (override && override.length > 0) return override.map((urls) => ({ urls }));
  try {
    const response = await fetch(`${base}/api/health`);
    if (!response.ok) return [];
    const body = (await response.json()) as { iceServers?: RTCIceServer[] };
    return Array.isArray(body.iceServers) ? body.iceServers : [];
  } catch {
    return [];
  }
}

export function App() {
  const params = useMemo(() => readBootParams(), []);
  const storage = useMemo(() => openStorage(), []);
  const serverBase = useMemo(() => resolveServerBase(params.server), [params.server]);

  const [adapterId, setAdapterId] = useState<AdapterId | null>(params.adapter);
  const [host, setHost] = useState<HostConfig>(() => {
    const stored = loadHost(storage.store);
    return params.adapter ? { ...stored, adapterId: params.adapter } : stored;
  });
  const [snapshot, setSnapshot] = useState<AgentSnapshot | null>(null);
  const [machineControls, setMachineControls] = useState<ControlSpec[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const runtimeRef = useRef<AgentRuntime | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const autostarted = useRef(false);

  const choice = ADAPTER_CHOICES.find((entry) => entry.id === adapterId) ?? null;
  const online = snapshot !== null && (snapshot.phase === 'online' || snapshot.phase === 'leased');
  const remaining = snapshot?.lease ? Math.max(0, Math.round((snapshot.lease.expiresAt - now) / 1000)) : null;
  /**
   * The machine's aperture, the same object the renter sees: a closed ring while
   * nobody is operating it, fully open while there is time, and closing over the
   * last ten seconds so the host watches the block run out.
   */
  const leaseOpen = !snapshot?.lease ? 0 : (remaining ?? 0) > 10 ? 1 : Math.max(0.05, (remaining ?? 0) / 10);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const goOnline = useCallback(async () => {
    if (!adapterId || runtimeRef.current) return;
    const problem = params.autostart ? null : validateHost(host);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    saveHost(storage.store, host);
    const runtime = new AgentRuntime({
      adapterId,
      serverBase,
      deviceKey: params.deviceKey,
      iceServers: await loadIceServers(serverBase, params.iceServers),
      storage,
      host,
      onChange: setSnapshot,
    });
    runtimeRef.current = runtime;
    try {
      await runtime.start();
      setMachineControls(runtime.machineManifest()?.controls ?? []);
      const stream = runtime.localStream();
      if (videoRef.current && stream) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => undefined);
      }
    } catch (err) {
      setError((err as Error).message);
      await runtime.stop().catch(() => undefined);
      runtimeRef.current = null;
    } finally {
      setBusy(false);
    }
  }, [adapterId, host, params.autostart, params.deviceKey, params.iceServers, serverBase, storage]);

  useEffect(() => {
    if (!params.autostart || !adapterId || autostarted.current) return;
    autostarted.current = true;
    void goOnline();
  }, [adapterId, goOnline, params.autostart]);

  const goOffline = useCallback(async () => {
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    setBusy(true);
    try {
      await runtime?.stop();
    } finally {
      setSnapshot(null);
      setMachineControls([]);
      setBusy(false);
    }
  }, []);

  const save = useCallback(async () => {
    const problem = validateHost(host);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    saveHost(storage.store, host);
    try {
      await runtimeRef.current?.setHost(host);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [host, storage]);

  const pullThePlug = useCallback(async () => {
    setBusy(true);
    try {
      await runtimeRef.current?.kill();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const isExposed = (id: string): boolean => host.exposedControls === null || host.exposedControls.includes(id);

  const toggleControl = (id: string): void => {
    const all = machineControls.map((control) => control.id);
    const current = host.exposedControls ?? all;
    const next = current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
    setHost({ ...host, exposedControls: next.length === all.length ? null : next });
  };

  const choose = (id: AdapterId | null): void => {
    setAdapterId(id);
    setError(null);
    if (id !== null) {
      setHost((previous) => ({
        ...previous,
        adapterId: id,
        exposedControls: previous.adapterId === id ? previous.exposedControls : null,
      }));
    }
  };

  const phase = snapshot?.phase ?? 'idle';
  const sound = useSyncExternalStore(subscribe, soundEnabled, () => false);
  const previous = useRef(phase);
  useEffect(() => {
    if (phase === previous.current) return;
    if (phase === 'leased') cue('live');
    else if (phase === 'error' || phase === 'offline') cue('error');
    else if (previous.current === 'leased') cue('ended');
    else if (phase === 'online') cue('ack');
    previous.current = phase;
  }, [phase]);
  const listingUrl = snapshot?.deviceId ? `${serverBase}/devices/${snapshot.deviceId}` : null;

  if (adapterId==='phone' && !params.autostart) return <PhoneStudio/>;
  const controls = (
    <main className="console">
      {snapshot?.lease && (
        <div className="actions">
          <button
            type="button"
            className="danger"
            data-testid="agent-kill"
            onClick={() => void pullThePlug()}
            disabled={busy}
          >
            <Square aria-hidden="true" size={15} strokeWidth={1.65} /> Stop the machine and refund the renter
          </button>
        </div>
      )}

      {!adapterId ? (
        <section className="block">
          <h1 className="title">Connect an instrument</h1>
          <p className="lede">
            Choose a camera or simulator. You can review the listing, price and controls before going online.
          </p>
          <div className="choices">
            {ADAPTER_CHOICES.map((entry) => {
              const Glyph = ADAPTER_GLYPH[entry.id];
              return (
                <button key={entry.id} type="button" className="choice" onClick={() => choose(entry.id)}>
                  <span className="choice__label">
                    <Glyph aria-hidden="true" size={18} strokeWidth={1.65} />
                    {entry.label}
                  </span>
                  <span className="choice__kind">{entry.simulation ? 'Simulation' : 'Real device'}</span>
                  <span className="choice__blurb">{entry.blurb}</span>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <>
          <section className="block">
            <div className="label">Machine</div>
            <h1 className="title">{snapshot?.manifest?.model ?? choice?.label}</h1>
            <p className="lede">{choice?.blurb}</p>
            {!busy && !runtimeRef.current && !params.autostart && (
              <button type="button" className="change-instrument" onClick={() => choose(null)}>
                <ArrowLeft aria-hidden="true" size={15} strokeWidth={1.65} /> Change instrument
              </button>
            )}
            {snapshot && snapshot.probeNotes.length > 0 && (
              <details className="hardware-details">
                <summary>Instrument diagnostics</summary>
                <ul className="notes">
                {snapshot.probeNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
                </ul>
              </details>
            )}
          </section>

          <section className="block">
            <div className="label">Listing</div>
            <div className="grid">
              <label className="field">
                <span>Name</span>
                <input
                  value={host.name}
                  placeholder={snapshot?.manifest?.name ?? 'Rooftop camera, east face'}
                  onChange={(event) => setHost({ ...host, name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Place</span>
                <input
                  value={host.place}
                  placeholder={snapshot?.manifest?.place.label ?? 'Shanghai'}
                  onChange={(event) => setHost({ ...host, place: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Price per second (CKB)</span>
                <input
                  value={host.pricePerSecondCkb}
                  inputMode="decimal"
                  onChange={(event) => setHost({ ...host, pricePerSecondCkb: event.target.value })}
                />
              </label>
              <label className="field field--wide">
                <span>Notes for renters</span>
                <input
                  value={host.notes}
                  placeholder="What is worth knowing before you take control"
                  onChange={(event) => setHost({ ...host, notes: event.target.value })}
                />
              </label>
            </div>

            {machineControls.length > 0 && (
              <div className="expose">
                <div className="label">Controls a renter may touch</div>
                <div className="expose__list">
                  {machineControls.map((control) => (
                    <label key={control.id} className="check">
                      <input
                        type="checkbox"
                        checked={isExposed(control.id)}
                        onChange={() => toggleControl(control.id)}
                      />
                      <span>{control.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="actions">
              {online ? (
                <>
                  <button type="button" className="primary" onClick={() => void save()} disabled={busy}>
                    <Save aria-hidden="true" size={15} strokeWidth={1.65} /> Save listing
                  </button>
                  <button type="button" onClick={() => void goOffline()} disabled={busy}>
                    <Power aria-hidden="true" size={15} strokeWidth={1.65} /> Take offline
                  </button>
                </>
              ) : (
                <button type="button" className="primary" onClick={() => void goOnline()} disabled={busy}>
                  <ArrowRight aria-hidden="true" size={15} strokeWidth={1.65} /> {busy ? 'Starting…' : 'Go online'}
                </button>
              )}
            </div>
            {error && <p className="error" role="alert">{error}</p>}
          </section>

          {snapshot && (
            <section className="block">
              <div className="label">Live</div>
              <div className="live">
                <video ref={videoRef} className="live__video" muted playsInline />
                <dl className="readout">
                  <div>
                    <dt>Lease</dt>
                    <dd data-testid="agent-lease">
                      {snapshot.lease ? `${snapshot.lease.id.slice(0, 13)}… · ${remaining} s left` : 'none'}
                    </dd>
                  </div>
                  <div>
                    <dt>Stream</dt>
                    <dd>{snapshot.streamUp ? 'up' : '—'}</dd>
                  </div>
                  <div>
                    <dt>Earned</dt>
                    <dd data-testid="agent-earnings">{ckb(snapshot.earningsShannons)} CKB</dd>
                  </div>
                  <div>
                    <dt>Device</dt>
                    <dd>{snapshot.deviceId ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Key</dt>
                    <dd>
                      {snapshot.deviceKeyMasked}
                      {snapshot.persistent ? '' : ' · not saved on this device'}
                    </dd>
                  </div>
                  <div>
                    <dt>Listing</dt>
                    <dd>{listingUrl ? <a href={listingUrl}>{listingUrl}</a> : '—'}</dd>
                  </div>
                </dl>
              </div>

              {snapshot.message && <p className="note">{snapshot.message}</p>}
            </section>
          )}
        </>
      )}
    </main>
  );

  return (
    <>
      <header className="head">
        <div className="head__inner">
          <div className="wordmark">
            <a href="/">
              <Mark size={27} strokeWidth={2.25} />
              Aperture
            </a>
            <span>Host workshop</span>
          </div>
          <button className="host-sound" type="button" aria-pressed={sound} aria-label={sound ? 'Mute sound' : 'Enable sound'}
            onClick={() => setSoundEnabled(!sound)}>
            {sound ? <Volume2 size={18}/> : <VolumeX size={18}/>}
          </button>
          <div className="status" data-testid="agent-status" data-phase={phase}>
            <Aperture
              open={leaseOpen}
              size={22}
              tone={snapshot?.lease ? 'signal' : 'ink'}
              label={snapshot?.lease ? `In use, ${remaining} seconds left` : 'Idle'}
            />
            {PHASE_LABEL[phase]}
          </div>
        </div>
      </header>
      {controls}
    </>
  );
}
