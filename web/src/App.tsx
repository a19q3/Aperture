import { useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { IrisProvider } from './components/Iris';
import { PageNote } from './components/PageNote';
import { SiteHeader } from './components/SiteHeader';
import { Aperture, Button } from './design';
import { Cockpit } from './pages/Cockpit';
import { DevicePage } from './pages/Device';
import { Explore } from './pages/Explore';
import { FieldNotes } from './pages/FieldNotes';
import { Host } from './pages/Host';

/**
 * The product has two lighting conditions and moving between them is the
 * emotional beat: daylight for reading and deciding, the darkroom while a
 * machine is yours. The room lives on <html> so the whole document — including
 * the browser chrome's theme colour — changes with it.
 */
function useRoom(dark: boolean, opening: boolean): void {
  useEffect(() => {
    document.documentElement.dataset.room = dark ? 'darkroom' : 'daylight';
    const theme = document.querySelector('meta[name="theme-color"]');
    // The index opens in the darkroom even though the document is daylight, so
    // the browser chrome is told the truth about the first screen.
    // Scientific Romanticism: the observatory is dark on every page, so the
    // browser chrome is told the truth on every page.
    if (theme) theme.setAttribute('content', '#050608');
  }, [dark, opening]);
}

function Shell() {
  const location = useLocation();
  const dark = location.pathname.startsWith('/cockpit');
  const opening = location.pathname === '/';
  useRoom(dark, opening);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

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
    <BrowserRouter>
      <IrisProvider>
        <Shell />
      </IrisProvider>
    </BrowserRouter>
  );
}
