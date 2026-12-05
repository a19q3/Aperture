import { useEffect, useRef } from 'react';

const chapters = [
  { title: 'Focus study', time: 0 },
  { title: 'Reserve', time: 5.6 },
  { title: 'Operate', time: 10.8 },
  { title: 'Capture', time: 13.2 },
  { title: 'Receipt', time: 18.8 },
  { title: 'Host stop', time: 22.4 },
  { title: 'Archive', time: 27.92 },
];

export type Film = 'editorial' | 'demo';

export function FilmViewer({ film, onClose }: { film: Film; onClose: () => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  const editorial = film === 'editorial';
  return (
    <dialog ref={dialog} className="screening" aria-labelledby="film-title" onCancel={onClose}>
      <header>
        <h2 id="film-title">{editorial ? 'Editorial film' : 'Recorded demo'}</h2>
        <button type="button" onClick={onClose}>
          Close ×
        </button>
      </header>
      <video
        ref={player}
        controls
        autoPlay
        playsInline
        preload="metadata"
        aria-label={editorial ? 'Twenty seconds of scientific field footage' : 'A recorded local rental session'}
      >
        {editorial && <source media="(max-width: 700px) and (max-resolution: 1dppx)" src="/media/field-film-small.mp4" type="video/mp4" />}
        <source src={editorial ? '/media/field-film.mp4' : '/media/recorded-demo.mp4'} type="video/mp4" />
        <track
          kind="captions"
          src={editorial ? '/media/field-film.vtt' : '/media/recorded-demo.vtt'}
          srcLang="en"
          label="Scene descriptions"
        />
      </video>
      {!editorial && (
        <nav className="screening__chapters" aria-label="Recorded session chapters">
          {chapters.map((chapter) => (
            <button
              key={chapter.time}
              onClick={() => {
                if (player.current) player.current.currentTime = chapter.time;
              }}
            >
              {chapter.title}
            </button>
          ))}
        </nav>
      )}
      {editorial ? (
        <p>
          Paranal · R. Wesson/ESO. Octopus · NOAA Ocean Exploration. Rotifer · Brandon Antonio Segura Torres &amp;
          Priscilla Vieto Bonilla. Archaeological ROV · U.S. Navy. <a href="/media/credits.html">Sources and licences</a>
        </p>
      ) : (
        <p>
          Recorded on Devnet with a simulated telescope and a file-backed camera. Play or skip between chapters to
          follow the rental.
        </p>
      )}
    </dialog>
  );
}
