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
 * On the index it sits over the darkroom optical entrance as a translucent bar
 * so the first screen bleeds edge-to-edge while keeping navigation reachable.
 */
export function SiteHeader({ room }: { room?: 'darkroom' }) {
  const { data: network } = usePoll(() => api.network(), 15000, 'network');
  const sound = useSound();
  const wallet = useWalletState();

  const networkLine = network
    ? `${network.profile} · ${network.nodes.length} nodes · ${network.ready ? 'ready' : 'not ready'}`
    : null;
  const walletReady = wallet.mode === 'browser' && wallet.phase === 'ready';
  const walletLabel = walletReady
    ? `${shannonsToCkb(wallet.spendableShannons, 2)} CKB`
    : wallet.mode === 'browser'
      ? 'Wallet'
      : 'Connect wallet';

  return (
    <header className="site-header" data-room={room}>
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
          <span className="site-header__sound-dot" aria-hidden="true" />
          Sound {sound.on ? 'on' : 'off'}
        </button>

        <button type="button" className="wallet-trigger" onClick={openWallet} aria-label="Open wallet">
          <span className="wallet-trigger__state" data-ready={walletReady} aria-hidden="true" />
          <span className="wallet-trigger__full">{walletLabel}</span>
          <span className="wallet-trigger__short">Wallet</span>
        </button>

        {networkLine ? (
          <span className="site-header__net t-label" data-ready={network?.ready || undefined}>
            <span className="site-header__net-dot" aria-hidden="true" />
            {networkLine}
          </span>
        ) : null}
      </div>
    </header>
  );
}
