import { cue } from '../lib/sound';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown } from 'lucide-react';
import { subjects, subjectFor, hasFocus, type Device, type Subject } from '@aperture/shared';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Icon } from '../design/Icon';
import { useReducedMotion } from '../lib/hooks';
import { OpticalField } from './OpticalField';
import { Loupe } from './Loupe';
import { FocusRing } from './FocusRing';
import { SplitDisc } from './SplitDisc';

gsap.registerPlugin(ScrollTrigger);
function readPose() {
  try {
    const value = JSON.parse(sessionStorage.getItem('aperture.half') || '{}');
    if (
      ['moon', 'diatom'].includes(value.subject) &&
      value.split >= 0 &&
      value.split <= 100 &&
      value.focus >= 40 &&
      value.focus <= 60
    )
      return { subject: value.subject as Subject, split: Number(value.split), focus: Number(value.focus) };
  } catch {
    /* optional tab history */
  }
  return { subject: 'moon' as Subject, split: 50, focus: 50 };
}

export function OtherHalf({ devices, previewQuote }: {
  devices: Device[];
  previewQuote?: (subject: Subject, focus: number) => void;
}) {
  const [pose, setPose] = useState(readPose);
  const { subject, focus, split } = pose;
  const latest = useRef(pose);
  const [inside, setInside] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const destination = useRef(false);
  const { title, detail: scene } = subjects[subject];
  const match = devices.find((d) => subjectFor(d) === subject && d.status === 'available' && hasFocus(d, focus));
  function remember(next: typeof pose) {
    latest.current = next;
    setPose(next);
    try {
      sessionStorage.setItem('aperture.half', JSON.stringify(next));
    } catch {
      /* optional */
    }
  }
  useLayoutEffect(() => {
    if (!destination.current) return;
    destination.current = false;
    cue(inside ? 'enter' : 'back', latest.current.subject === 'moon' ? -0.7 : 0.7);
    (inside ? detail : top).current?.focus({ preventScroll: true });
  }, [inside]);
  useLayoutEffect(() => {
    const track = rail.current!;
    const stage = top.current!;
    const view = detail.current!;
    if (reduced) {
      const sync = () => {
        const distance = track.offsetHeight - stage.offsetHeight;
        setInside(window.scrollY - track.offsetTop >= distance / 2);
      };
      window.addEventListener('scroll', sync, { passive: true });
      window.addEventListener('resize', sync);
      sync();
      return () => {
        window.removeEventListener('scroll', sync);
        window.removeEventListener('resize', sync);
      };
    }
    const context = gsap.context(() => {
      const transition = gsap.timeline({ paused: true });
      transition
        .to('.cover-type, .split-scale, .disc-rule, .optical-rim, .night-sky', { autoAlpha: 0, duration: 0.25, ease: 'power1.out' }, 0)
        .fromTo(view, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.23, ease: 'power1.inOut' }, 0.65)
        .fromTo(
          '.trial-copy, .trial-tools',
          { autoAlpha: 0, y: 12 },
          { y: 0, autoAlpha: 1, duration: 0.26 },
          0.74,
        );
      const disc = stage.querySelector<HTMLElement>('.disc')!;
      const layer = stage.querySelector<HTMLElement>('.disc-left')!;
      const axis = disc.parentElement!;
      const field = view.querySelector<HTMLElement>('.trial-field')!;
      // Cache the two projection geometries at layout time. Only composited
      // properties and the boundary change while the wheel is moving.
      const measure = () => {
        const bounds = axis.getBoundingClientRect();
        const target = field.getBoundingClientRect();
        const width = Math.max(target.width, (target.height * 16) / 9);
        const microDiameter = width / 0.69;
        const lunarDiameter = Math.max(bounds.width * 3.6, width * 1.8);
        const dy = target.y + target.height / 2 - bounds.y - bounds.height / 2;
        return {
          moon: { scale: lunarDiameter / bounds.width, x: 0.095 * lunarDiameter, y: dy - 0.276 * lunarDiameter },
          diatom: {
            scale: microDiameter / bounds.width,
            x: 0,
            y: dy - (0.67 - 0.5) * (microDiameter - (width * 9) / 16),
          },
        };
      };
      let geometry = measure();
      let last: boolean | undefined;
      transition.eventCallback('onUpdate', () => {
        const progress = transition.progress();
        // Complete the chosen photograph before passing through it. Scrubbing
        // backwards always reconstructs the exact division the visitor left.
        const { subject, split } = latest.current;
        const t = Math.min(1, progress / 0.44);
        const amount = t * t * (3 - 2 * t);
        const boundary = split + ((subject === 'moon' ? 100 : 0) - split) * amount;
        layer.style.clipPath = 'inset(0 ' + (100 - boundary) + '% 0 0)';
        const z = Math.min(1, progress / 0.7);
        const zoom = z * z * (3 - 2 * z);
        const { scale, x, y } = geometry[subject];
        disc.style.transform = !progress
          ? 'none'
          : 'translate3d(' + x * zoom + 'px,' + y * zoom + 'px,0) scale(' + (1 + (scale - 1) * zoom) + ')';
        const next = progress > 0.67;
        if (next === last) return;
        last = next;
        setInside(next);
      });
      ScrollTrigger.create({
        trigger: track,
        start: 'top top',
        end: () => '+=' + (track.offsetHeight - stage.offsetHeight),
        animation: transition,
        scrub: 0.2,
        onRefreshInit: () => {
          geometry = measure();
        },
        invalidateOnRefresh: true,
      });
    }, track);
    return () => {
      context.revert();
      stage.querySelector<HTMLElement>('.disc')!.style.removeProperty('transform');
      stage.querySelector<HTMLElement>('.disc-left')!.style.clipPath =
        'inset(0 ' + (100 - latest.current.split) + '% 0 0)';
    };
  }, [reduced]);
  function go(next?: Subject) {
    const track = rail.current!,
      stage = top.current!;
    cue('select', next === 'moon' ? -0.7 : next === 'diatom' ? 0.7 : 0);
    if (next) remember({ ...pose, subject: next, focus: subject === next ? focus : 50 });
    destination.current = true;
    if (reduced) setInside(Boolean(next));
    const target = next ? track.offsetTop + track.offsetHeight - stage.offsetHeight : track.offsetTop;
    window.scrollTo({ top: target, behavior: reduced ? 'instant' : 'smooth' });
  }
  const option = (key: Subject) => (
    <button type="button" className={'cover-type subject subject--' + key} onClick={() => go(key)}>
      <small>
        {key === 'moon' ? '01' : '02'} / {subjects[key].kind}
      </small>
      <strong>{subjects[key].title}</strong>
      <span>
        Try {subjects[key].kind} <Icon glyph={ArrowUpRight} />
      </span>
    </button>
  );
  return (
    <section className="half-rail" aria-label="The Other Half" ref={rail}>
      <span id="trial" className="trial-anchor" aria-hidden="true" />
      <div className="half-stage" ref={top} tabIndex={-1} data-inside={inside}>
        <div className="cover" inert={inside}>
          <div className="night-sky" aria-hidden="true" />
          <h1 className="cover-type cover-line">
            Control remote instruments
            <br /> by the second.
          </h1>
          {option('moon')}
          <SplitDisc
            label="Reveal Moon or Diatom"
            initial={split}
            left={<OpticalField subject="moon" />}
            right={<OpticalField subject="diatom" />}
            onRest={(value) =>
              remember({ ...pose, split: value, subject: value > 50 ? 'moon' : value < 50 ? 'diatom' : subject })
            }
            onSelect={(side) => go(side === 'left' ? 'moon' : 'diatom')}
          />
          {option('diatom')}
          {previewQuote ? (
            <a className="cover-type all-link" href="#index">
              See the receipt <Icon glyph={ArrowRight} />
            </a>
          ) : <Link
            className="cover-type all-link"
            to="/#index"
            onClick={(event) => {
              if (
                window.location.hash === '#index' &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                document.getElementById('index')?.scrollIntoView();
              }
            }}
          >
            All instruments <Icon glyph={ArrowRight} />
          </Link>}
        </div>
        <div className="trial" tabIndex={-1} ref={detail} inert={!inside} aria-label={title + ' free trial'}>
          <div className="trial-field">
            <OpticalField subject={subject} focus={focus} />
            <div className="trial-copy">
              <div>
                <span className="field-kind">Free trial · Simulation</span>
                <h2>{title}</h2>
                <a className="trial-source" href={import.meta.env.BASE_URL + 'media/credits.html'}>
                  {scene} · Recorded source <Icon glyph={ArrowUpRight} size={14} />
                </a>
              </div>
              <button className="type-link" type="button" onClick={() => go()}>
                <Icon glyph={ArrowLeft} /> Both views
              </button>
            </div>
            <i className="focus-target" aria-hidden="true" />
            <Loupe />
          </div>
          <div className="trial-tools">
            <div className="trial-switch" data-subject={subject}>
              {(['moon', 'diatom'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={subject === key}
                  onClick={() => {
                    if (subject !== key) {
                      cue('enter', key === 'moon' ? -0.7 : 0.7);
                      remember({ ...pose, subject: key });
                    }
                  }}
                >
                  {subjects[key].title}
                </button>
              ))}
            </div>
            <FocusRing label="Trial focus" value={focus} onChange={(n) => remember({ ...pose, focus: n })} />
            {previewQuote ? (
              <button className="white-key" type="button" onClick={() => previewQuote(subject, focus)}>
                Reserve time <Icon glyph={ArrowRight} />
              </button>
            ) : match ? (
              <Link className="white-key" to={'/devices/' + match.id + '?frame=f' + focus} viewTransition>
                Reserve time <Icon glyph={ArrowRight} />
              </Link>
            ) : (
              <a className="type-link" href="#index">
                Other instruments <Icon glyph={ChevronDown} />
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
