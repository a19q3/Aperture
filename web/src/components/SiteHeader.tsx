import { Volume2, VolumeX, Wallet } from 'lucide-react';
import { Icon } from '../design/Icon';
import { openWallet, useWalletState } from '../wallet/state';
import { Link, NavLink } from 'react-router-dom';
import { shannonsToCkb } from '@aperture/shared';
import { Aperture } from '../design';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { useSound } from '../lib/sound';

/**
 * The site header: brand mark, three words of navigation, sound preference,
 * wallet trigger and network telemetry line.
 *
 * It stays mounted while the page changes under it.
 */
export function SiteHeader() {
  const { data: network } = usePoll(() => api.network(), 15000, 'network');
  const sound = useSound();
  const wallet = useWalletState();

  const networkLine = network
    ? `${network.profile} · ${network.nodes.length} nodes · ${network.ready ? 'ready' : 'not ready'}`
    : 'Checking network';
  const walletReady = wallet.mode === 'browser' && wallet.phase === 'ready';
  const walletLabel = walletReady
    ? `${shannonsToCkb(wallet.spendableShannons, 2)} CKB`
    : wallet.mode === 'browser'
      ? 'Wallet'
      : 'Connect wallet';

  return (
    <header className="site-header" data-room="darkroom">
      <div className="shell site-header__inner">
        <Link viewTransition className="site-header__brand" to="/" aria-label="Aperture home">
          <Aperture open={0} size={20} />
          <span className="site-header__word">Aperture</span>
        </Link>

        <nav className="site-header__nav" aria-label="Primary">
          <NavLink viewTransition className="site-header__link" to="/" end>
            Explore
          </NavLink>
          <NavLink viewTransition className="site-header__link" to="/captures">
            Field notes
          </NavLink>
          <NavLink viewTransition className="site-header__link" to="/host">
            Host
          </NavLink>
        </nav>

        <button
          type="button"
          className="site-header__sound t-label"
          aria-pressed={sound.on}
          data-testid="sound-toggle"
          onClick={sound.toggle}
        >
          <Icon glyph={sound.on ? Volume2 : VolumeX} />
          Sound {sound.on ? 'on' : 'off'}
        </button>

        <button type="button" className="wallet-trigger" onClick={openWallet} aria-label="Open wallet">
          <Icon glyph={Wallet} />
          {walletReady && <span className="wallet-trigger__state" data-ready="true" aria-hidden="true" />}
          <span className="wallet-trigger__full">{walletLabel}</span>
          <span className="wallet-trigger__short">Wallet</span>
        </button>

        <span className="site-header__net t-label" data-ready={network?.ready || undefined}>
          <span className="site-header__net-dot" aria-hidden="true" />
          <span className="site-header__net-text">{networkLine}</span>
        </span>
      </div>
    </header>
  );
}
