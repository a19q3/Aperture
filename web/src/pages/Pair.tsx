import { cue } from '../lib/sound';
import { formatState } from '../lib/format';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Aperture, Plus, Share2 } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { formatStamp, type PairPlate } from '@aperture/shared';
import { SplitDisc } from '../components/SplitDisc';
import { Button } from '../design';
import { api } from '../lib/api';
import { useRenterToken } from '../lib/auth';
import { usePoll } from '../lib/hooks';
import { pairs, pendingPair } from '../lib/pairs';
import { openWallet } from '../wallet/state';

const status = { open: 'Waiting for a partner', proposed: 'Awaiting approval', published: 'Published' };
function photo(plate: PairPlate) {
  return <img src={api.captureImageUrl(plate.id)} alt={plate.caption || plate.subject} draggable={false} />;
}

export function MyPairs() {
  const token = useRenterToken();
  const mine = usePoll(() => (token ? pairs.mine() : Promise.resolve(null)), token ? 10000 : null, token ?? '');
  const invitation = pendingPair();
  const albums = mine.data?.pairs ?? [];
  if (!albums.length && !invitation && !mine.data?.plates.length) return null;
  return (
    <section className="my-pairs" aria-label="Your photo pairs">
      <div className="pair-toolbar">
        <h2>Two of a kind</h2>
        {invitation && <Link to={'/pairs/' + invitation}>Return to invitation ↗</Link>}
        {!!mine.data?.plates.length && (
          <Link className="type-link" to="/pairs/new">
            <Plus size={17} /> Invite a friend
          </Link>
        )}
      </div>
      {albums.map((item) => (
        <Link key={item.id} className="pair-item" to={'/pairs/' + item.id}>
          <span className="pair-mini">
            {photo(item.first)}
            {item.second && photo(item.second)}
          </span>
          <span>
            {item.first.byline}
            {item.second ? ' & ' + item.second.byline : ''}
          </span>
          <small>{status[item.status]}</small>
          <ArrowUpRight size={18} />
        </Link>
      ))}
    </section>
  );
}

export function Pair() {
  const { pairId = 'new' } = useParams();
  const token = useRenterToken();
  return <PairDetail key={pairId + ':' + token} id={pairId} signedIn={!!token} />;
}
function PairDetail({ id, signedIn }: { id: string; signedIn: boolean }) {
  const creating = id === 'new';
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [selected, setSelected] = useState(query.get('plate'));
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState('');
  const [removing, setRemoving] = useState(false);
  const [show, setShow] = useState<PairPlate | null>(null);
  const devices = usePoll(() => (show ? api.devices() : Promise.resolve([])), null, show?.id);
  const manifest = devices.data?.find((d) => d.id === show?.deviceId)?.manifest;
  useEffect(() => {
    if (show) document.querySelector('.pair-proof')?.scrollIntoView({ block: 'nearest' });
  }, [show]);
  const current = usePoll(() => (creating ? Promise.resolve(null) : pairs.read(id)), creating ? null : 3500, id);
  const pair = current.data;
  const author = pair?.role === 'creator';
  useEffect(() => {
    setShared('');
    setShow(null);
    setRemoving(false);
  }, [pair?.revision]);
  const lastStatus = useRef(pair?.status);
  useEffect(() => {
    if (pair?.role === 'contributor' && lastStatus.current === 'proposed' && pair.status === 'published')
      cue('pair');
    if (pair?.role === 'creator' && lastStatus.current === 'open' && pair.status === 'proposed') cue('half', 0.75);
    lastStatus.current = pair?.status;
  }, [pair?.status, pair?.role]);
  const published = pair?.status === 'published';
  const contribute = pair?.status === 'open' && !author;
  const picking = creating || contribute;
  const mine = usePoll(() => (signedIn && picking ? pairs.mine() : Promise.resolve(null)), null, String(picking));
  const options = (mine.data?.plates ?? []).filter((p) => p.id !== pair?.first.id);
  const candidate = options.find((p) => p.id === selected) ?? (!selected ? options[0] : undefined);
  const first = creating ? candidate : pair?.first;
  const second = contribute ? candidate : pair?.second;
  useEffect(() => {
    if (contribute) pendingPair(id);
    else if (pair && pendingPair() === id) pendingPair(null);
  }, [contribute, id, pair, current.error]);
  async function submit(action: 'send' | 'publish' | 'decline' | 'withdraw' | 'cancel') {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'send' && candidate && name.trim()) {
        const result = creating
          ? await pairs.invite(candidate.id, name.trim())
          : await pairs.reply(id, candidate.id, name.trim());
        cue('half', creating ? -0.75 : 0.75);
        window.scrollTo(0, 0);
        if (creating) navigate('/pairs/' + result.id, { replace: true });
        else {
          pendingPair(null);
          current.refresh();
        }
      } else if (action !== 'send' && pair) {
        const result = await pairs.decide(pair, action);
        cue(action === 'publish' ? 'pair' : 'cancel');
        window.scrollTo(0, 0);
        setRemoving(false);
        if (!result || action === 'withdraw') navigate('/captures', { replace: true });
        else current.refresh();
      }
    } catch (e) {
      cue('error');
      setMessage(e instanceof Error ? e.message : 'Please retry.');
      current.refresh();
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    const url = new URL('/pairs/' + id, location.origin).href;
    try {
      if (navigator.share && matchMedia('(pointer:coarse)').matches)
        await navigator.share({ title: 'Aperture · Two of a kind', url });
      else {
        await navigator.clipboard.writeText(url);
        setShared('Link copied');
        cue('select');
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setShared(url);
    }
  }
  const credit = (plate: PairPlate) => (
    <button
      className="pair-credit"
      type="button"
      onClick={() => {
        cue('select', plate.id === first?.id ? -0.7 : 0.7);
        setShow(plate);
      }}
    >
      <strong>
        {plate.subject.split(' · ')[0]} <ArrowUpRight size={17} />
      </strong>
      <span>{plate.byline ? 'By ' + plate.byline : name.trim() || 'Your photograph'}</span>
    </button>
  );
  if (!creating && !pair && current.loading && !current.error)
    return (
      <div className="pair-page shell page" role="status">
        Loading photographs…
      </div>
    );
  return (
    <div className="pair-page shell page">
      <Link className="type-link" to="/captures">
        <ArrowLeft size={16} /> Field notes
      </Link>
      <div className="pair-layout">
        <header>
          <p className="field-kind">
            {published ? 'Field notes' : creating ? 'New invitation' : 'The other half'}
          </p>
          <h1>
            {published
              ? 'Two of a kind'
              : creating
                ? 'Send half a picture.'
                : contribute
                  ? 'Complete the circle.'
                  : author && pair?.second
                    ? 'Your turn to review.'
                    : 'Two of a kind'}
          </h1>
          {published && (
            <p role="status">
              By {pair.first.byline} and {pair.second?.byline}. Drag across the circle to reveal either frame.
              Select a credit to see the original and its settings.
            </p>
          )}
          {pair && !current.error && !published && !contribute && (
            <p role="status">
              {author && pair.status === 'open'
                ? 'Send the link to a friend. Review their photograph here before publishing.'
                : author
                  ? 'Your partner has approved this pair. Check both frames before you publish.'
                  : pair.role === 'contributor'
                    ? 'Your photograph was submitted. The first photographer will review it.'
                    : 'The photographers are reviewing their pair.'}
            </p>
          )}
        </header>
        {current.error ? (
          <div role="alert">
            {current.error} <button onClick={current.refresh}>Retry</button>
          </div>
        ) : (
          <>
            <div className="pair-art">
              {first && second ? (
                <SplitDisc
                  key={first.id + second.id}
                  left={photo(first)}
                  right={photo(second)}
                  label="Reveal either original photograph"
                />
              ) : (
                <div className="pair-empty">
                  {first && photo(first)}
                  <span aria-hidden="true">{first ? <Aperture size={52} strokeWidth={1.1} /> : <Plus size={48} />}</span>
                </div>
              )}
              <div className="pair-credits">
                {first && credit(first)}
                {second && credit(second)}
              </div>
              {(first?.simulation || second?.simulation) && (
                <p className="t-small">Includes simulated observations</p>
              )}
            </div>
            <div className="pair-actions" aria-busy={busy}>
              {show && [first?.id, second?.id].includes(show.id) && (
                <section className="pair-proof">
                  <button onClick={() => setShow(null)}>Close original ×</button>
                  {photo(show)}
                  <strong>{show.instrument}</strong>
                  <small>
                    {formatStamp(show.capturedAt)} · Plate {show.plate}
                    {show.simulation ? ' · Simulation' : ''}
                  </small>
                  {show.caption && <p>{show.caption}</p>}
                  <dl>
                    {formatState(manifest, show.telemetry, 16).map((entry) => (
                      <div key={entry.label}>
                        <dt>{entry.label}</dt>
                        <dd>{entry.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}
              {picking && (
                <>
                  <p>
                    {creating ? 'Pick a frame you captured.' : 'Choose another frame from your sessions.'} Pairing
                    is free. The link shares photographs and credits only.
                  </p>
                  {!signedIn ? (
                    <Button variant="primary" onClick={openWallet}>
                      Connect to select a plate
                    </Button>
                  ) : mine.error ? (
                    <p role="alert">
                      {mine.error} <button onClick={mine.refresh}>Retry</button>
                    </p>
                  ) : options.length ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submit('send');
                      }}
                    >
                      <div className="plate-picker" aria-label="Your plates">
                        {options.map((plate) => (
                          <button
                            key={plate.id}
                            type="button"
                            aria-pressed={plate.id === candidate?.id}
                            onClick={() => {
                              cue('select');
                              setSelected(plate.id);
                              setShow(null);
                            }}
                          >
                            {photo(plate)}
                            <small>#{plate.plate}</small>
                          </button>
                        ))}
                      </div>
                      {!candidate && <p>Choose one of your own photographs to continue.</p>}
                      <label>
                        Your public credit
                        <input
                          value={name}
                          placeholder="Name or alias"
                          required
                          maxLength={36}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </label>
                      <p className="t-small">
                        {creating
                          ? 'Your friend can see this frame and credit. Only you can publish the finished pair.'
                          : 'By submitting, you agree to show both credits and images to anyone with the link once approved.'}
                      </p>
                      <button className="white-key" disabled={busy || !candidate || !name.trim()}>
                        {creating ? 'Create invitation' : 'Approve & send my half'} <ArrowUpRight size={20} />
                      </button>
                    </form>
                  ) : (
                    <p>{mine.loading ? 'Reading your plates…' : 'No other saved plates yet.'}</p>
                  )}
                  <Link
                    to="/#index"
                    className="type-link"
                    onClick={() => {
                      if (contribute) pendingPair(id);
                    }}
                  >
                    Rent an instrument <ArrowUpRight size={18} />
                  </Link>
                </>
              )}
              {pair && (published || (author && pair.status === 'open')) && (
                <>
                  <button className="white-key" onClick={share}>
                    {published ? 'Share pair' : 'Copy invitation link'}
                    <Share2 size={17} />
                  </button>
                  {shared && (
                    <span className="t-small" role="status">
                      {shared}
                    </span>
                  )}
                </>
              )}
              {pair?.status === 'proposed' && author && (
                <>
                  <button className="white-key" disabled={busy} onClick={() => void submit('publish')}>
                    Approve & publish pair
                  </button>
                  <button disabled={busy} onClick={() => void submit('decline')}>
                    Decline this photograph
                  </button>
                </>
              )}
              {pair && pair.role !== 'viewer' && (
                <div className="pair-revoke">
                  {removing ? (
                    <>
                      <span>
                        Keep both originals and remove {published ? 'this pair' : 'your invitation or reply'}?
                      </span>
                      <button disabled={busy} onClick={() => void submit(author ? 'cancel' : 'withdraw')}>
                        Confirm
                      </button>
                      <button onClick={() => setRemoving(false)}>Back</button>
                    </>
                  ) : (
                    <button onClick={() => setRemoving(true)}>
                      {published ? 'Unpublish pair' : author ? 'Cancel invitation' : 'Withdraw my half'}
                    </button>
                  )}
                </div>
              )}
              {published && pair.role === 'viewer' && (
                <Link to="/" className="type-link">
                  Try both instruments <ArrowUpRight size={18} />
                </Link>
              )}
              {message && <p role="alert">{message}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
