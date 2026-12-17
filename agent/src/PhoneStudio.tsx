import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Aperture,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Eye,
  MicOff,
  Power,
  RefreshCw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { photographicField } from '@aperture/shared';
import { cue, setSoundEnabled, soundEnabled, subscribe } from '@aperture/shared/sound';
import { AgentRuntime, type AgentSnapshot } from './runtime.js';
import { loadHost, saveHost, validateHost, type HostConfig } from './lib/host-config.js';
import { openStorage, type StorageHandle } from './lib/storage.js';
import { usePhoneLink, useScreenLock, type PhoneStep } from './lib/phone-link.js';
import './phone.css';

type Stage = 'ready' | 'opening' | 'private' | 'joining' | 'shared' | 'paused' | 'failed' | 'done';
const chinese = navigator.language.toLowerCase().startsWith('zh');
const t = (english: string, zh: string) => (chinese ? zh : english);
const apple =
  /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const phoneName = apple ? 'iPhone' : /Android/i.test(navigator.userAgent) ? 'Android' : 'Studio';
const secure = window.isSecureContext;
const help = () => {
  if (!secure) return t('Open the HTTPS link on the pairing screen.', '请打开配对页上的 HTTPS 链接。');
  if (!navigator.mediaDevices?.getUserMedia) {
    return apple
      ? t('Open this page in Safari to use the camera.', '请用 Safari 打开此页以使用相机。')
      : t('Open this page in Chrome to use the camera.', '请用 Chrome 打开此页以使用相机。');
  }
  return apple
    ? t(
        'In Safari, open the page menu, choose Website Settings and allow Camera. Then try again.',
        '在 Safari 的页面菜单中打开网站设置，允许使用相机，再试一次。',
      )
    : t(
        'Allow Camera in your browser’s site settings, then try again.',
        '请在浏览器的网站权限中允许使用相机，再试一次。',
      );
};

function phoneStorage(): StorageHandle {
  // Avoid replacing a simulator listing running in a different tab.
  const { store, persistent } = openStorage();
  return {
    persistent,
    store: {
      get: (key) => store.get('handset.' + key),
      set: (key, val) => store.set('handset.' + key, val),
      remove: (key) => store.remove('handset.' + key),
    },
  };
}
function Cover() {
  const art = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([photographicField('moon', false, true), photographicField('diatom', false, true)])
      .then(([a, b]) => {
        const pen = art.current?.getContext('2d');
        if (!alive || !pen) return;
        pen.drawImage(a, 0, 0, 840, 840);
        pen.save();
        pen.beginPath();
        pen.rect(420, 0, 420, 840);
        pen.clip();
        pen.drawImage(b, 0, 0, 840, 840);
        pen.restore();
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return <canvas ref={art} width="840" height="840" aria-hidden="true" />;
}

export function PhoneStudio() {
  const storage = useMemo(phoneStorage, []);
  const [host, update] = useState<HostConfig>(() => {
    const h = loadHost(storage.store);
    return {
      ...h,
      adapterId: 'phone',
      name: h.name || phoneName + t(' camera', ' 相机'),
      place: h.place || t('Home studio', '个人工作室'),
    };
  });
  const [stage, change] = useState<Stage>('ready');
  const [snapshot, setSnapshot] = useState<AgentSnapshot | null>(null);
  const [issue, explain] = useState('');
  const [waiting, wait] = useState(false);
  const [frame, ready] = useState(false);
  const [time, clock] = useState(Date.now());
  const [notice, notify] = useState('');
  const [manualLink, showLink] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const runtime = useRef<AgentRuntime | null>(null);
  const ice = useRef<RTCIceServer[]>([]);
  const settings = useRef<HTMLDetailsElement>(null);
  const [retryCountdown, count] = useState(0);
  const sound = useSyncExternalStore(subscribe, soundEnabled, () => false);
  const lease = snapshot?.lease;
  const started = stage === 'shared';
  const online = started && snapshot?.connected;
  const live = !!lease && online;
  const media = stage === 'private' || started || stage === 'joining';
  const awake = useScreenLock(media);
  const step: PhoneStep = started
    ? online
      ? 'online'
      : 'reconnecting'
    : stage === 'paused'
      ? 'paused'
      : stage === 'done'
        ? 'offline'
        : stage === 'failed'
          ? 'denied'
          : stage === 'private' && frame
            ? 'preview'
            : stage === 'joining'
              ? 'joining'
              : 'opened';
  const link = usePhoneLink(step, storage, snapshot?.deviceId);
  const invalid = link === 'expired' || link === 'taken';
  const current = runtime.current?.localStream();
  const track = current?.getVideoTracks()[0];

  const stop = useCallback((next: Stage, message = '') => {
    const instance = runtime.current;
    runtime.current = null;
    // Stop sharing synchronously even if a pending camera permission resolves later.
    if (instance) void instance.stop();
    if (video.current) video.current.srcObject = null;
    ready(false);
    setSnapshot(null);
    explain(message);
    notify('');
    change(next);
    wait(false);
  }, []);
  const pause = useCallback(
    () =>
      stop(
        'paused',
        t(
          'Camera off. Your settings are saved. Preview again to resume.',
          '镜头已关闭。设置已保留，重新预览后再上线。',
        ),
      ),
    [stop],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal })
      .then((r) => r.json())
      .then((b) => {
        if (Array.isArray(b.iceServers)) ice.current = b.iceServers;
      })
      .catch(() => {});
    const hide = () => {
      if (runtime.current) pause();
    };
    const check = () => {
      if (document.hidden) hide();
    };
    const lost = () => runtime.current?.networkLost();
    const back = () => runtime.current?.reconnectNow();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', hide);
    window.addEventListener('offline', lost);
    window.addEventListener('online', back);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('offline', lost);
      window.removeEventListener('online', back);
      const host = runtime.current;
      runtime.current = null;
      void host?.stop();
    };
  }, [pause]);

  useEffect(() => {
    if (!media || !current || !track || !video.current) return;
    const el = video.current;
    const fail = () =>
      stop(
        'paused',
        t(
          'The camera stopped sending frames. Close other camera apps, then reopen it here.',
          '相机已停止传送画面。请关闭占用镜头的应用，再重新预览。',
        ),
      );
    const vfc = typeof el.requestVideoFrameCallback === 'function';
    let last = performance.now(),
      lastTime = -1,
      callback = 0,
      seen = false,
      gone = false;
    const accept = () => {
      if (gone || track.muted || track.readyState !== 'live' || !track.enabled || el.videoWidth === 0) return;
      last = performance.now();
      if (!seen) {
        seen = true;
        ready(true);
      }
    };
    const tick = () => {
      if (!gone) {
        accept();
        callback = el.requestVideoFrameCallback(tick);
      }
    };
    const ended = () => {
      if (runtime.current?.localStream()?.getVideoTracks()[0] === track) fail();
    };
    ready(false);
    if (el.srcObject !== current) el.srcObject = current;
    el.muted = true;
    void el.play().catch(() => {
      if (!gone) fail();
    });
    if (vfc) callback = el.requestVideoFrameCallback(tick);
    track.addEventListener('ended', ended);
    const checker = setInterval(() => {
      if (document.hidden) {
        pause();
        return;
      }
      if (track.readyState === 'ended') {
        ended();
        return;
      }
      if (!vfc && el.readyState >= 2 && !el.paused && el.currentTime !== lastTime) {
        lastTime = el.currentTime;
        accept();
      }
      if (performance.now() - last > (seen ? 2800 : 9000)) fail();
    }, 450);
    return () => {
      gone = true;
      if (vfc) el.cancelVideoFrameCallback(callback);
      track.removeEventListener('ended', ended);
      clearInterval(checker);
    };
  }, [current, track, media, stop, pause]);

  useEffect(() => {
    if (snapshot?.phase === 'error' && started)
      stop('paused', t('This camera was opened in another tab.', '另一标签页打开了此相机。'));
    if (step !== 'reconnecting') return;
    const began = Date.now();
    count(45);
    const timer = setInterval(() => {
      const left = Math.ceil((began + 45000 - Date.now()) / 1000);
      count(left);
      if (left <= 0)
        stop(
          'paused',
          t('No connection. Check Wi-Fi and reopen your camera.', '连接中断。请检查 Wi-Fi，重新打开相机。'),
        );
    }, 1000);
    return () => clearInterval(timer);
  }, [step, started, snapshot?.phase, stop]);
  useEffect(() => {
    if (!live) return;
    cue('live');
    clock(Date.now());
    const timer = setInterval(() => clock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [live]);
  useEffect(() => {
    if (stage !== 'opening') return;
    const timer = setTimeout(
      () =>
        stop(
          'failed',
          t(
            'No camera response. Check the permission prompt and try again.',
            '相机未响应。请检查权限提示并重试。',
          ),
        ),
      30000,
    );
    return () => clearTimeout(timer);
  }, [stage, stop]);

  async function open() {
    if (runtime.current || invalid) return;
    explain('');
    notify('');
    change('opening');
    cue('enter');
    const app: AgentRuntime = new AgentRuntime({
      adapterId: 'phone',
      deviceKey: null,
      host,
      storage,
      preview: video.current,
      serverBase: location.origin,
      iceServers: ice.current,
      onChange: (next) => {
        if (runtime.current === app) setSnapshot(next);
      },
    });
    runtime.current = app;
    try {
      await app.prepare();
      if (runtime.current !== app) return;
      if (document.hidden) {
        pause();
        return;
      }
      if (!host.exposedControls) {
        const defaults =
          app
            .machineManifest()
            ?.controls.filter((c) => c.id !== 'facing' && c.id !== 'torch')
            .map((c) => c.id) ?? [];
        update({ ...host, exposedControls: defaults });
      }
      change('private');
      cue('ack');
    } catch (e) {
      if (runtime.current !== app) return;
      const why = String(e);
      stop(
        'failed',
        /denied|permission/i.test(why)
          ? help()
          : /busy/i.test(why)
            ? t(
                'Another app is using the camera. Close it and try again.',
                '请关闭正在使用相机的其他应用，再重试。',
              )
            : t(
                'Open this link in Safari or Chrome and check that a camera is available.',
                '请用 Safari 或 Chrome 打开链接，并确认相机可用。',
              ),
      );
    }
  }
  async function publish() {
    const app = runtime.current;
    if (!app || !frame || invalid || stage !== 'private' || link === 'retrying') return;
    const problem = validateHost(host);
    if (problem) {
      if (settings.current) settings.current.open = true;
      const key = !host.name.trim() ? 0 : !host.place.trim() ? 1 : 2;
      settings.current?.querySelectorAll('input')[key]?.focus();
      notify(t(problem, ['请填写设备名。', '请填写地点。', '请填写大于零的每秒价格。'][key]!));
      return;
    }
    if (document.hidden || !track || track.readyState !== 'live' || track.muted) {
      pause();
      return;
    }
    change('joining');
    notify('');
    saveHost(storage.store, host);
    try {
      await app.setHost(host);
      if (runtime.current !== app) return;
      await app.start();
      if (runtime.current !== app) return;
      change('shared');
      cue('live');
    } catch {
      if (runtime.current === app)
        stop(
          'paused',
          t(
            'We couldn’t reach the host. Check Wi-Fi and the secure link.',
            '暂时无法连接。请检查 Wi-Fi 和安全链接。',
          ),
        );
    }
  }
  async function end() {
    const app = runtime.current;
    if (!app) return;
    wait(true);
    try {
      await app.kill();
      cue('ended');
    } catch {
      if (runtime.current === app)
        stop(
          'paused',
          t(
            'Camera stopped. Check the final receipt on the other screen.',
            '相机已停止。请在另一屏幕上核对收据。',
          ),
        );
    } finally {
      wait(false);
    }
  }
  const controls = runtime.current?.machineManifest()?.controls ?? [];
  const labels: Record<string, string> = {
    capture: '拍照',
    resolution: '分辨率',
    facing: '切换前后镜头',
    focusMode: '对焦模式',
    focusDistance: '对焦距离',
    zoom: '变焦',
    exposureCompensation: '曝光补偿',
    whiteBalance: '白平衡',
  };
  const available = !invalid && !!navigator.mediaDevices?.getUserMedia && secure;
  const toggle = (id: string) => {
    const chosen = host.exposedControls ?? controls.map((c) => c.id);
    update({ ...host, exposedControls: chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id] });
  };
  const remaining = lease ? Math.max(0, Math.ceil((lease.expiresAt - time) / 1000)) : 0;
  const status = live
    ? t('In use', '使用中')
    : online
      ? t('Online', '已上线')
      : step === 'reconnecting'
        ? t('Reconnecting', '重连中')
        : stage === 'joining'
          ? t('Connecting', '连接中')
          : stage === 'private'
            ? t('Private', '仅自己可见')
            : stage === 'paused'
              ? t('Paused', '已暂停')
              : stage === 'done'
                ? t('Offline', '离线')
                : t('Phone camera', '手机相机');
  const heading = live
    ? t('In session.', '拍摄中。')
    : online
      ? t('You’re live.', '已上线。')
      : started
        ? t('Reconnecting…', '正在重连…')
        : stage === 'joining'
          ? t('Going online…', '正在上线…')
          : invalid
            ? t('Scan a new code.', '请重新扫码。')
            : stage === 'private'
              ? t('Your preview.', '先看取景。')
              : stage === 'opening'
                ? t('Allow camera access.', '请允许相机访问。')
                : stage === 'failed'
                  ? t('Check the camera.', '检查相机。')
                  : stage === 'paused'
                    ? t('Camera paused.', '镜头已暂停。')
                    : stage === 'done'
                      ? t('Camera off.', '镜头已关闭。')
                      : t('Lend your lens.', '分享你的镜头。');
  const body = live
    ? t(
        'A renter has control. You can end their session at any time.',
        '租用者正在操作相机。你随时可以结束本次拍摄。',
      )
    : online
      ? t(
          'Keep this tab visible. Switching apps or locking the screen pauses sharing.',
          '请保持此页在前台。切换应用或锁屏将暂停共享。',
        )
      : started
        ? t('Check Wi-Fi. No new sessions until your camera reconnects.', '请检查 Wi-Fi。重连后才会接受新租约。')
        : stage === 'joining'
          ? t('Waiting for confirmation from the host.', '正在等待主机确认。')
          : invalid
            ? link === 'taken'
              ? t(
                  'Another phone used this code. Choose New code on the host screen.',
                  '这枚码已被另一台手机使用。请在电脑上点击 New code。',
                )
              : t(
                  'This link expired. Scan the current code on the host screen.',
                  '链接已过期，请重新扫描电脑上的二维码。',
                )
            : !available
              ? help()
              : issue ||
                (stage === 'private'
                  ? host.exposedControls?.includes('capture') === false
                    ? t(
                        'Going online shares a public preview. In-app capture is off.',
                        '上线后会公开预览。已关闭应用内拍照。',
                      )
                    : t(
                        'Going online shares a public preview. Renters can take photos that appear in Field notes.',
                        '上线后会公开预览。租用者拍摄的照片将在 Field notes 中公开。',
                      )
                  : stage === 'done'
                    ? t(
                        'Nothing is streaming. Your listing settings are saved here.',
                        '画面已停止传送。设置已保存在此设备上。',
                      )
                    : t(
                        'Start with a private preview. Nothing is shared until you go online.',
                        '先看看镜头里的画面。只有你确认上线，才会与他人分享。',
                      ));
  return (
    <div className="handset" lang={chinese ? 'zh-CN' : 'en'} data-stage={stage} data-live={!!online}>
      <header className="phone-bar">
        <div>
          <Aperture size={26} strokeWidth={2.2} />
          Aperture
        </div>
        <button
          aria-label={sound ? 'Mute sound' : 'Enable sound'}
          aria-pressed={sound}
          onClick={() => setSoundEnabled(!sound)}
        >
          {sound ? <Volume2 /> : <VolumeX />}
        </button>
        <span data-testid="agent-status" data-phase={snapshot?.phase ?? stage} role="status">
          {status}
        </span>
      </header>
      <main className="phone-main">
        <div className="phone-glass" data-show={media && frame}>
          <div className="phone-cover">
            <Cover />
            <Camera size={44} />
          </div>
          <video ref={video} muted autoPlay playsInline aria-label={t('Camera preview', '相机预览')} />
          <div className="phone-sights" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </div>
          {media && frame && (
            <span className="phone-caption">
              <MicOff size={15} />
              {t('Microphone off', '未开启麦克风')}
            </span>
          )}
        </div>
        <section className="phone-story">
          <div className="phone-eyebrow">
            {media ? (
              <>
                <Sun size={16} />
                {awake ? t('Screen kept awake', '已保持亮屏') : t('Keep your screen on', '请保持屏幕常亮')}
              </>
            ) : (
              <>
                <Eye size={16} />
                {t('Camera only · No microphone', '仅使用相机 · 不开启麦克风')}
              </>
            )}
          </div>
          <h1>{heading === 'Lend your lens.' ? <>Lend your <em>lens.</em></> : heading}</h1>
          <p className="phone-about" aria-live="polite">
            {body}
          </p>
          {stage === 'private' && (
            <details ref={settings} className="phone-settings">
              <summary>
                <span>{host.name || t('Camera', '相机')}</span>
                <b>{host.pricePerSecondCkb} CKB/s</b>
                <ChevronDown size={18} />
              </summary>
              <div className="phone-fields">
                <label>
                  {t('Name', '设备名')}
                  <input
                    maxLength={56}
                    value={host.name}
                    onChange={(e) => update({ ...host, name: e.target.value })}
                  />
                </label>
                <label>
                  {t('Place', '地点')}
                  <input
                    maxLength={56}
                    value={host.place}
                    onChange={(e) => update({ ...host, place: e.target.value })}
                  />
                </label>
                <label>
                  {t('Price per second (CKB)', '每秒价格 (CKB)')}
                  <input
                    inputMode="decimal"
                    value={host.pricePerSecondCkb}
                    onChange={(e) => update({ ...host, pricePerSecondCkb: e.target.value })}
                  />
                </label>
              </div>
              <fieldset>
                <legend>{t('Renter controls', '允许租用者操作')}</legend>
                {controls.map((c) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={host.exposedControls?.includes(c.id) ?? true}
                      onChange={() => toggle(c.id)}
                    />
                    {chinese ? (labels[c.id] ?? c.label) : c.label}
                  </label>
                ))}
              </fieldset>
              <button
                className="phone-secondary"
                onClick={() => {
                  if (settings.current) settings.current.open = false;
                }}
              >
                <Check size={17} />
                {t('Done', '完成')}
              </button>
            </details>
          )}
          {(started || stage === 'joining') && (
            <div className="phone-session">
              <strong>{host.name}</strong>
              <span>
                {live
                  ? remaining + ' s'
                  : step === 'reconnecting'
                    ? retryCountdown + ' s'
                    : host.pricePerSecondCkb + ' CKB/s'}
              </span>
            </div>
          )}
          {notice && <p role="alert">{notice}</p>}
          {started && snapshot?.message && snapshot.connected && <p className="phone-note">{snapshot.message}</p>}
          {!storage.persistent && (
            <p className="phone-note">
              {t('This browser won’t save settings after you close the tab.', '关闭标签页后，本次设置将丢失。')}
            </p>
          )}
          {link === 'retrying' && (
            <p className="phone-note">
              {t('Waiting for a connection to the pairing screen…', '正在尝试与电脑重新连接…')}
            </p>
          )}
          {started && invalid && (
            <p className="phone-note">
              {t('The pairing screen has expired. You can still stop here.', '配对页已过期，你仍可在这里停止。')}
            </p>
          )}
          <div className="phone-actions">
            {!media && stage !== 'opening' && available && (
              <button className="phone-primary" onClick={open} disabled={link === 'checking'}>
                <Camera />
                {stage === 'ready' || stage === 'done'
                  ? t('Open camera', '打开相机')
                  : t('Reopen camera', '重新预览')}
                <ArrowRight />
              </button>
            )}
            {!media && !available && !invalid && (
              <>
                <button
                  className="phone-primary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(location.href);
                      notify(t('Link copied. Open it in your browser.', '链接已复制。请在系统浏览器中打开。'));
                    } catch {
                      showLink(true);
                    }
                  }}
                >
                  {t('Copy camera link', '复制相机链接')}
                  <ArrowRight />
                </button>
                {manualLink && (
                  <input
                    className="phone-url"
                    aria-label={t('Camera link', '相机链接')}
                    value={location.href}
                    readOnly
                    onFocus={(e) => e.currentTarget.select()}
                  />
                )}
                <button className="phone-secondary" onClick={() => location.reload()}>
                  <RefreshCw /> {t('Check again', '重新检测')}
                </button>
              </>
            )}
            {stage === 'private' && !invalid && (
              <button className="phone-primary" onClick={publish} disabled={!frame || link === 'retrying'}>
                <Power />
                {frame ? t('Go online', '确认上线') : t('Waiting for video…', '等待画面…')}
                <ArrowRight />
              </button>
            )}
            {step === 'reconnecting' && (
              <button className="phone-primary" onClick={() => runtime.current?.reconnectNow()}>
                <RefreshCw />
                {t('Retry now', '立即重连')}
              </button>
            )}
            {live && (
              <button className="phone-primary" data-testid="agent-kill" disabled={waiting} onClick={end}>
                {t('End session & refund', '结束拍摄并退款')}
              </button>
            )}
            {started ? (
              <button
                className={online && !live ? 'phone-primary' : 'phone-secondary'}
                onClick={() => stop('done')}
              >
                <Power />
                {t('Take offline', '停止共享')}
              </button>
            ) : (
              (media || stage === 'opening') && (
                <button className="phone-secondary" onClick={() => stop('done')}>
                  {t('Cancel', '取消')}
                </button>
              )
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
