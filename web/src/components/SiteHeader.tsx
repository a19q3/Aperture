import { openWallet, useWalletState } from '../wallet/state';
import { Link, NavLink } from 'react-router-dom';
import { Aperture } from '../design';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { useSound } from '../lib/sound';

/**
 * The daylight header: the mark, three words of navigation, and the state of
 * the payment network — which is plumbing, so it is one quiet line of mono.
 *
 * It takes the room it is given. On the index that is the darkroom, so the first
 * screen is one unbroken field rather than a bar above a poster.
 */
export function SiteHeader({ room }: { room?: 'darkroom' }) {
  const { data: network } = usePoll(() => api.network(), 15000, 'network');
  const sound = useSound();
  const wallet = useWalletState();

  const networkLine = network
    ? `${network.profile} · ${network.nodes.length} nodes · ${network.ready ? 'ready' : 'not ready'}`
    : null;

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
          Sound {sound.on ? 'on' : 'off'}
        </button>

        <button type="button" className="wallet-trigger" onClick={openWallet} aria-label="Open wallet">
          <span className="wallet-trigger__state" data-ready={wallet.mode === 'browser' && wallet.phase === 'ready'} aria-hidden="true" />
          <span className="wallet-trigger__full">{wallet.mode === 'browser' ? 'Wallet' : 'Connect wallet'}</span><span className="wallet-trigger__short">Wallet</span>
        </button>
        {networkLine ? <span className="site-header__net t-label">{networkLine}</span> : null}
      </div>
    </header>
  );
}
