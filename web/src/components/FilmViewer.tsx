import { X } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useDialogMotion } from '../lib/interaction';
import { useRef, useState } from 'react';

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
  const close = useDialogMotion(dialog, onClose);
  const editorial = film === 'editorial';
  const [activeChapter, setActiveChapter] = useState(0);
  return (
    <dialog ref={dialog} className="screening" aria-labelledby="film-title" onCancel={event => { event.preventDefault(); close(); }}>
      <header>
        <h2 id="film-title">{editorial ? 'Editorial film' : 'Recorded demo'}</h2>
        <button type="button" onClick={close}>
          Close <Icon glyph={X} />
        </button>
      </header>
      <video
        ref={player}
        controls
        autoPlay
        playsInline
        preload="metadata"
        onTimeUpdate={(event) => {
          if (editorial) return;
          const next = chapters.findIndex((chapter) => chapter.time > event.currentTarget.currentTime);
          setActiveChapter(next < 0 ? chapters.length - 1 : next - 1);
        }}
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
          {chapters.map((chapter, index) => (
            <button
              key={chapter.time}
              type="button"
              aria-current={index === activeChapter ? 'step' : undefined}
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
