import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, Aperture, Play, Volume2, VolumeX, X } from 'lucide-react';
import { subjects, type Subject } from '@aperture/shared';
import { openSound } from '@aperture/shared/sound';
import './styles';
import './design/preview.css';
import { OtherHalf } from './components/OtherHalf';
import { useSound } from './lib/sound';

// The public build contains no wallet, API client or access to guest funds.
const films = {
  film: { path: 'demo.mp4', label: 'Everyone gets a turn', caption: 'Devnet · 2 min · English narration and subtitles' },
  testnet: { path: 'testnet.mp4', label: 'One turn on Testnet', caption: 'CKB Testnet · 47 s · Silent screen recording' },
};
type Film = keyof typeof films;
const initialFilm = (): Film | undefined =>
  location.hash === '#film' ? 'film' : location.hash === '#testnet' ? 'testnet' : undefined;
type Plan = { subject: Subject; focus: number };

function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = el.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog className="demo-sheet" aria-label={title} ref={el} onCancel={close}
      onClick={e => { if (e.target === el.current) close(); }}>
      <div>
        <button aria-label="Close" type="button" className="demo-close" onClick={close}><X size={22} /></button>
        {children}
      </div>
    </dialog>
  );
}

function Quote({ plan }: { plan: Plan }) {
  const [seconds, setSeconds] = useState(120);
  const price = seconds * 0.02;
  const fee = price * 0.001;
  return <div className="demo-quote">
    <p className="demo-kicker">Sample quote · {plan.focus} µm</p>
    <h2>{subjects[plan.subject].model}</h2>
    <div className="demo-durations" role="group" aria-label="Reservation length">
      {[30, 60, 120, 300].map(n =>
        <button key={n} aria-pressed={seconds === n} onClick={() => setSeconds(n)}>{n < 60 ? n + ' s' : n / 60 + ' min'}</button>)}
    </div>
    <dl aria-live="polite">
      <div><dt>{seconds} s × 0.0200 CKB</dt><dd>{price.toFixed(4)}</dd></div>
      <div><dt>Example routing fee</dt><dd>{fee.toFixed(4)}</dd></div>
      <div><dt>Total</dt><dd>{(price + fee).toFixed(4)} CKB</dd></div>
    </dl>
    <p>This preview takes no payment. Watch a two-minute reservation on the lunar simulator end after 14 billable seconds.</p>
    <a href="#testnet" className="white-key"><Play size={15} fill="currentColor"/> Watch Testnet rental</a>
  </div>;
}

function Showcase() {
  const sound = useSound();
  const [plan, setPlan] = useState<Plan>();
  const [film, setFilm] = useState(initialFilm);
  useEffect(() => {
    function sync() {
      setFilm(initialFilm());
      setPlan(undefined);
    }
    window.addEventListener('hashchange', sync);
    if (location.hash === '#index') document.getElementById('index')?.scrollIntoView();
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  function dismiss() {
    if (film) history.replaceState(null, '', location.pathname + location.search);
    setFilm(undefined);
    setPlan(undefined);
  }
  return <>
    <header className="site-header" data-room="darkroom">
      <div className="shell site-header__inner">
        <a className="site-header__brand" href="./" aria-label="Aperture home">
          <Aperture size={28} strokeWidth={2.25}/><span className="site-header__word">Aperture</span>
        </a>
        <a className="demo-top" href="#testnet">Testnet replay <ArrowUpRight size={16}/></a>
        <div className="header-actions">
          <button type="button" className="site-header__sound" aria-pressed={sound.on}
            aria-label={sound.on ? 'Mute sound' : 'Enable sound'} onClick={sound.toggle}>
            {sound.on ? <Volume2 size={18}/> : <VolumeX size={18}/>}
          </button>
          <a className="demo-play" href="#film"><Play size={14} fill="currentColor"/> Watch demo</a>
        </div>
      </div>
    </header>
    <main id="main" className="site-main" data-full-bleed>
      <OtherHalf devices={[]} previewQuote={(subject, focus) => setPlan({subject, focus})} />
      <section className="demo-story" id="index">
        <div>
          <p className="demo-kicker">01 / Tycho · Testnet receipt</p>
          <h2>Two minutes booked.<br/>Fourteen seconds used.</h2>
          <p>On December 17, 2026, Aperture held 2.4000 test CKB for a turn on the lunar simulator. We focused, captured the crater and left early. Fiber sent the unused time back in a separate payment.</p>
          <a href="#testnet" className="white-key"><Play size={15} fill="currentColor"/> Watch the rental · 0:47</a>
        </div>
        <div>
          <dl>
            <div><dt>Reserved · 120 s</dt><dd>2.4000</dd></div>
            <div><dt>Returned · 106 s</dt><dd>−2.1200</dd></div>
            <div><dt>Renter routing fee</dt><dd>+0.0024</dd></div>
            <div><dt>Paid on Testnet</dt><dd>0.2824 CKB</dd></div>
          </dl>
          <p>Try either recorded subject above. The public trial and quote are free. The films show self-hosted Fiber payments with platform test funds and simulated instruments.</p>
        </div>
      </section>
    </main>
    <footer className="demo-links">
      <a href="#film">Two-minute film</a><a href="./media/credits.html">Image credits</a>
      <a href="https://github.com/a19q3/Aperture">Source &amp; setup <ArrowUpRight size={15}/></a>
    </footer>
    {plan && <Sheet title="Sample reservation" close={dismiss}><Quote plan={plan}/></Sheet>}
    {film && <Sheet title={films[film].label} close={dismiss}>
      <div className="demo-film">
        <h2>{films[film].label}</h2>
        <video key={film} controls playsInline autoPlay preload="metadata" src={'./' + films[film].path}
          poster={'./' + film + '.jpg'} aria-label={films[film].label}>
          {film === 'testnet' && <track kind="captions" src="./testnet.vtt" srcLang="en" label="English" default/>}
        </video>
        <p>{films[film].caption} · Simulated optics · Guest test funds</p>
        <div className="demo-links">
          <a href={film === 'testnet' ? '#film' : '#testnet'}>{film === 'testnet' ? 'Full Devnet film' : 'Testnet replay'}</a>
          <a href={'./' + films[film].path}>Open MP4</a>
          <a href="./media/credits.html">Credits</a>
        </div>
      </div>
    </Sheet>}
  </>;
}

document.documentElement.dataset.space = 'observatory';
if (!initialFilm()) openSound();
createRoot(document.getElementById('root')!).render(<Showcase/>);
