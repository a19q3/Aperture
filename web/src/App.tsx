import { Pair } from './pages/Pair';
import { WalletHost } from './wallet/WalletHost';
import { useEffect, useRef } from 'react';
import { MotionConfig } from 'motion/react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { IrisProvider } from './components/Iris';
import { PageNote } from './components/PageNote';
import { SiteHeader } from './components/SiteHeader';
import { Aperture, Button } from './design';
import { cue } from './lib/sound';
import { applySpace } from './design/space';
import { Cockpit } from './pages/Cockpit';
import { DevicePage } from './pages/Device';
import { Explore } from './pages/Explore';
import { FieldNotes } from './pages/FieldNotes';
import { Host } from './pages/Host';

function Shell() {
  const location = useLocation();
  const opening = location.pathname === '/';
  useEffect(() => { applySpace(location.pathname); }, [location.pathname]);
  const previousPath = useRef<string | null>(null);

  useEffect(() => {
    const previous = previousPath.current;
    // Live control, settlement and pair publication have their own confirmations.
    if (previous && previous !== location.pathname && !/\/(cockpit|pairs)\//.test(previous + location.pathname)) {
      cue('turn', location.pathname === '/' ? -0.4 : 0.4);
    }
    const anchor = location.hash && document.getElementById(location.hash.slice(1));
    if (anchor) anchor.scrollIntoView();
    else if (previousPath.current !== location.pathname) window.scrollTo(0, 0);
    previousPath.current = location.pathname;
  }, [location.pathname, location.hash]);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="site-main" data-full-bleed={opening || undefined}>
        <Routes>
          <Route path="/" element={<Explore />} />
          <Route path="/devices/:deviceId" element={<DevicePage />} />
          <Route path="/cockpit/:leaseId" element={<Cockpit />} />
          <Route path="/captures" element={<FieldNotes />} />
          <Route path="/pairs/:pairId" element={<Pair />} />
          <Route path="/host" element={<Host />} />
          <Route
            path="*"
            element={
              <div className="shell page">
                <PageNote label="Not found" action={<Button to="/">Back to the index</Button>}>
                  There is no page at this address. The index lists every machine that is online.
                </PageNote>
              </div>
            }
          />
        </Routes>
      </main>
      {location.pathname.startsWith('/cockpit') ? null : <SiteFooter />}
      <WalletHost />
    </>
  );
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="shell site-footer__inner">
        <span className="site-footer__mark">
          <a href="/media/credits.html">Image credits</a> · <Aperture open={0} size={14} />
          Aperture — The Internet of Machines
        </span>
        <span className="t-label">Time on a machine, paid per second over the Fiber Network in native CKB</span>
      </div>
    </footer>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: .24, ease: [0.22, 1, 0.36, 1] }}>
      <BrowserRouter>
        <IrisProvider>
          <Shell />
        </IrisProvider>
      </BrowserRouter>
    </MotionConfig>
  );
}
