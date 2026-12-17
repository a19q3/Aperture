import { VolumeX, Wallet, Menu, X, Aperture } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../design/Icon';
import { openWallet, useWalletState } from '../wallet/state';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { shannonsToCkb } from '@aperture/shared';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { useSound, onSound } from '../lib/sound';

function SoundWave() {
  const wave = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      onSound((name) => {
        if (!wave.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const duration = name === 'opening' ? 1500 : name === 'detent' ? 150 : 420;
        Array.from(wave.current.children).forEach((bar, i) => {
          bar.getAnimations().forEach((animation) => animation.cancel());
          bar.animate(
            [
              { transform: 'scaleY(1)' },
              { transform: 'scaleY(' + (i % 2 ? 1.35 : 1.95) + ')', offset: 0.16 },
              { transform: 'scaleY(1)' },
            ],
            { duration, delay: i * 9, easing: 'ease-out' },
          );
        });
      }),
    [],
  );
  return (
    <span className="sound-wave" aria-hidden="true" ref={wave}>
      {[5, 11, 8, 16, 7, 12, 4].map((h) => (
        <i key={h} style={{ height: h }} />
      ))}
    </span>
  );
}

export function SiteHeader() {
  const { data: network } = usePoll(() => api.network(), 15000, 'network');
  const sound = useSound();
  const wallet = useWalletState();
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  const location = useLocation();
  useEffect(() => {
    setMenu(false);
  }, [location]);
  useEffect(() => {
    if (!menu) return;
    function dismiss(e: Event) {
      if (!header.current?.contains(e.target as Node)) setMenu(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMenu(false);
        toggle.current?.focus();
      }
    }
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [menu]);
  const networkLine = network
    ? network.profile + ' · ' + network.nodes.length + ' nodes · ' + (network.ready ? 'ready' : 'not ready')
    : 'Checking network';
  const ready = wallet.mode === 'browser' && wallet.phase === 'ready';
  return (
    <header className="site-header" data-room="darkroom" ref={header} data-menu={menu}>
      <div className="shell site-header__inner">
        <Link
          viewTransition
          className="site-header__brand"
          to="/"
          aria-label="Aperture home"
          onClick={() => {
            if (location.pathname === '/') window.scrollTo(0, 0);
          }}
        >
          <Aperture size={28} strokeWidth={2.25} />
          <span className="site-header__word">Aperture</span>
        </Link>
        <div className="header-actions">
          <button
            type="button"
            className="site-header__sound"
            aria-pressed={sound.on}
            aria-label={sound.on ? 'Mute sound' : 'Enable sound'}
            title={networkLine + ' · Sound ' + (sound.on ? 'on' : 'off')}
            data-testid="sound-toggle"
            data-sound-toggle=""
            onClick={sound.toggle}
          >
            {sound.on ? <SoundWave /> : <Icon glyph={VolumeX} size={17} />}
          </button>
          <button
            type="button"
            className="wallet-trigger"
            onClick={() => {
              setMenu(false);
              openWallet();
            }}
            aria-label="Open wallet"
            title={networkLine}
          >
            <Icon glyph={Wallet} size={19} />
            <span>{ready ? shannonsToCkb(wallet.spendableShannons, 2) + ' CKB' : network?.profile === 'testnet' ? 'Testnet wallet' : 'Wallet'}</span>
          </button>
          <button
            type="button"
            ref={toggle}
            className="nav-toggle"
            aria-controls="main-nav"
            aria-expanded={menu}
            aria-label={menu ? 'Close menu' : 'Open menu'}
            onClick={() => setMenu(!menu)}
          >
            <Icon glyph={menu ? X : Menu} size={22} />
          </button>
        </div>
        <nav className="site-header__nav" id="main-nav" aria-label="Primary">
          <NavLink viewTransition className="site-header__link" to="/" end onClick={() => window.scrollTo(0, 0)}>
            Explore
          </NavLink>
          <NavLink viewTransition className="site-header__link" to="/captures">
            Field notes
          </NavLink>
          <NavLink viewTransition className="site-header__link" to="/host">
            Host
          </NavLink>
          <span className="site-header__net t-label">{networkLine}</span>
        </nav>
      </div>
    </header>
  );
}
