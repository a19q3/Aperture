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

  const networkLine = network
    ? `${network.profile} · ${network.nodes.length} nodes · ${network.ready ? 'ready' : 'not ready'}`
    : null;

  return (
    <header className="site-header" data-room={room}>
      <div className="shell site-header__inner">
        <Link className="site-header__brand" to="/">
          <Aperture open={0} size={20} />
          <span className="site-header__word">Aperture</span>
        </Link>

        <nav className="site-header__nav" aria-label="Primary">
          <NavLink className="site-header__link" to="/" end>
            Explore
          </NavLink>
          <NavLink className="site-header__link" to="/captures">
            Field notes
          </NavLink>
          <NavLink className="site-header__link" to="/host">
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

        {networkLine ? <span className="site-header__net t-label">{networkLine}</span> : null}
      </div>
    </header>
  );
}
