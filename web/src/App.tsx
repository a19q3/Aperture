import { WalletHost } from './wallet/WalletHost';
import { useEffect, useRef } from 'react';
import { MotionConfig } from 'motion/react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { IrisProvider } from './components/Iris';
import { PageNote } from './components/PageNote';
import { SiteHeader } from './components/SiteHeader';
import { Aperture, Button } from './design';
import { applySpace, themeColorFor } from './design/space';
import { Cockpit } from './pages/Cockpit';
import { DevicePage } from './pages/Device';
import { Explore } from './pages/Explore';
import { FieldNotes } from './pages/FieldNotes';
import { Host } from './pages/Host';

/**
 * Two lighting conditions in the product's own stylesheets — daylight for
 * reading and deciding, the darkroom while a machine is yours — and three
 * spaces on top of them (design/space.ts). Both live on <html>, so the whole
 * document, including the browser chrome's theme colour, follows them.
 */
function useRoom(dark: boolean, pathname: string): void {
  useEffect(() => {
    document.documentElement.dataset.room = dark ? 'darkroom' : 'daylight';
    const theme = document.querySelector('meta[name="theme-color"]');
    if (theme) theme.setAttribute('content', themeColorFor(applySpace(pathname)));
  }, [dark, pathname]);
}

function Shell() {
  const location = useLocation();
  const dark = location.pathname.startsWith('/cockpit');
  const opening = location.pathname === '/';
  useRoom(dark, location.pathname);
  const previousPath = useRef<string | null>(null);

  useEffect(() => {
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
      {dark ? null : <SiteHeader room={opening ? 'darkroom' : undefined} />}
      <main id="main">
        <Routes>
          <Route path="/" element={<Explore />} />
          <Route path="/devices/:deviceId" element={<DevicePage />} />
          <Route path="/cockpit/:leaseId" element={<Cockpit />} />
          <Route path="/captures" element={<FieldNotes />} />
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
      {dark ? null : <SiteFooter />}
      <WalletHost />
    </>
  );
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="shell site-footer__inner">
        <span className="site-footer__mark">
          <Aperture open={0} size={14} />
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
