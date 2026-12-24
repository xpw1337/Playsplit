import { useEffect, useRef, useState } from 'react';
import type { MeView, PlaylistSummary, ServiceName, SplitListItem, SplitStatus } from '../shared/types.ts';
import { get, post, useAction, useLoad, type RequestError } from './api.ts';
import { Run } from './Shelf.tsx';
import { Cover, dateAndTime, plural, SERVICE, ServiceIcon, shortDate, useSlashKey, useStored } from './ui.tsx';

const STATUS: Record<SplitStatus, string> = {
  researching: 'Checking the songs',
  choosing: 'Continue: choose a split',
  checking: 'Checking your idea',
  assigning: 'Sorting the songs',
  review: 'Continue: review the songs',
  writing: 'Creating the playlists',
  paused: 'Paused',
  failed: 'Stopped with an error',
  done: 'Done',
};
const RUNNING: SplitStatus[] = ['researching', 'checking', 'assigning', 'writing'];
const YOUR_TURN: SplitStatus[] = ['choosing', 'review', 'failed'];

export function Home({ me }: { me: MeView }) {
  const splits = useLoad<SplitListItem[]>('/api/splits', (list) => list.some((s) => RUNNING.includes(s.status)), 4000);
  return (
    <div className="home">
      {splits.data && splits.data.length > 0 && <Splits splits={splits.data} reload={splits.reload} />}
      <Playlists me={me} splits={splits.data ?? []} />
    </div>
  );
}

// --- The splits of this user ---

/** The page shows this number of splits first. */
const FIRST_SPLITS = 3;

function Splits({ splits, reload }: { splits: SplitListItem[]; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [all, setAll] = useState(false);
  const remove = (split: SplitListItem) => {
    if (!confirm(`Remove the split of "${split.playlistName}" from this list? The playlists in your account stay.`)) return;
    void run(async () => {
      await post(`/api/splits/${split.id}/delete`);
      await reload();
    });
  };
  return (
    <section className="your-splits">
      <h2>Your splits</h2>
      {error && <p className="note bad" role="alert">{error.message}</p>}
      <ul className="splits">
        {(all ? splits : splits.slice(0, FIRST_SPLITS)).map((s) => (
          <li key={s.id}>
            {/* The link covers the full card, so a click at any position works. */}
            <a className="cardlink" href={`#/split/${s.id}`}>{s.playlistName}</a>
            <p className="muted">{[s.basis, dateAndTime(s.updatedAt)].filter(Boolean).join(', ')}</p>
            {s.sizes.some(Boolean) && <div className="shelf mini" aria-hidden="true">{s.sizes.map((n, i) => <Run key={i} count={n} group={i} />)}</div>}
            <p className="split-end">
              <span className={YOUR_TURN.includes(s.status) ? 'tag turn' : 'tag'}>
                {s.status === 'done' ? `${plural(s.created, 'playlist')} created` : STATUS[s.status]}
              </span>
              <button className="link" disabled={busy || s.status === 'writing'} aria-label={`Remove the split of ${s.playlistName}`}
                onClick={() => remove(s)}>Remove</button>
            </p>
          </li>
        ))}
      </ul>
      {!all && splits.length > FIRST_SPLITS && <button className="link" onClick={() => setAll(true)}>Show all {splits.length} splits</button>}
    </section>
  );
}

// --- The playlists of all connected services ---

interface Entry extends PlaylistSummary {
  service: ServiceName;
}

/** Loads the playlists of all services. An error of one service does not hide the others. */
function usePlaylists(services: ServiceName[]) {
  const [lists, setLists] = useState<Partial<Record<ServiceName, Entry[]>>>({});
  const [errors, setErrors] = useState<Partial<Record<ServiceName, RequestError>>>({});
  const load = async (service: ServiceName) => {
    setErrors((e) => ({ ...e, [service]: undefined }));
    try {
      const list = await get<PlaylistSummary[]>(`/api/playlists/${service}`);
      setLists((l) => ({ ...l, [service]: list.map((p) => ({ ...p, service })) }));
    } catch (cause) {
      setErrors((e) => ({ ...e, [service]: cause as RequestError }));
    }
  };
  useEffect(() => services.forEach((s) => void load(s)), [services.join()]);
  return { lists, errors, load };
}

const ORDER = {
  service: { label: 'Default order', compare: undefined },
  name: { label: 'By name', compare: (a: Entry, b: Entry) => a.name.localeCompare(b.name) },
  size: { label: 'Most songs', compare: (a: Entry, b: Entry) => b.songCount - a.songCount },
};

function Playlists({ me, splits }: { me: MeView; splits: SplitListItem[] }) {
  const services = me.accounts.map((a) => a.service);
  const { lists, errors, load } = usePlaylists(services);
  const { busy, error, run } = useAction();
  const [show, setShow] = useStored<ServiceName | 'all'>('show', 'all', (v) => services.includes(v as ServiceName));
  const [text, setText] = useState('');
  const [order, setOrder] = useStored<keyof typeof ORDER>('order', 'service', (v) => v in ORDER);
  const field = useRef<HTMLInputElement>(null);
  useSlashKey(field);

  const all = services.flatMap((s) => (show === 'all' || show === s ? lists[s] ?? [] : []));
  const found = all.filter((p) => p.name.toLowerCase().includes(text.trim().toLowerCase()));
  const { compare } = ORDER[order];
  // The playlists that this app created go to the end, because the user already split them.
  const visible = compare ? [...found].sort(compare) : [...found].sort((a, b) => Number(a.made ?? false) - Number(b.made ?? false));
  const loading = services.filter((s) => !lists[s] && !errors[s]);
  const splitOf = (p: Entry) => splits.find((s) => s.service === p.service && s.playlistId === p.id);

  const start = (p: Entry) => void run(async () => {
    const { id } = await post<{ id: string }>('/api/splits', { service: p.service, playlistId: p.id });
    location.hash = `#/split/${id}`;
  });
  const only = visible.length === 1 && text.trim() && visible[0]!.songCount > 0 ? visible[0] : undefined;
  const openOnly = () => {
    if (!only) return;
    const split = splitOf(only);
    if (split) location.hash = `#/split/${split.id}`;
    else if (me.aiReady && !busy) start(only);
  };

  return (
    <section>
      <h1>Which playlist do you want to split?</h1>
      <form className="tools" onSubmit={(e) => { e.preventDefault(); openOnly(); }}>
        <label className="search">
          <span className="sr">Find a playlist</span>
          <input ref={field} type="search" placeholder="Find a playlist" value={text} onChange={(e) => setText(e.target.value)} />
          <kbd aria-hidden="true">/</kbd>
        </label>
        {services.length > 1 && (
          <div className="switch" role="group" aria-label="Music service">
            {(['all', ...services] as const).map((s) => (
              <button key={s} type="button" aria-pressed={s === show} onClick={() => setShow(s)}>{s === 'all' ? 'All' : SERVICE[s]}</button>
            ))}
          </div>
        )}
        <label className="order"><span>Order</span>
          <select aria-label="Order" value={order} onChange={(e) => setOrder(e.target.value as keyof typeof ORDER)}>
            {Object.entries(ORDER).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </form>
      <p className="muted hint" role="status">
        {loading.length > 0 ? `Loading your ${loading.map((s) => SERVICE[s]).join(' and ')} playlists.`
          : only ? `1 playlist. Press Enter to open it.`
          : visible.length === 0 ? (text ? 'No playlist has this name.' : 'There are no playlists in this account.')
          : plural(visible.length, 'playlist')}
      </p>
      {services.map((s) => errors[s] && (
        <p key={s} className="note bad" role="alert">
          {errors[s].message}{' '}
          {errors[s].reconnect ? <a href={`/auth/${s}/start`}>Connect {SERVICE[s]}</a> : <button className="link" onClick={() => void load(s)}>Try again</button>}
        </p>
      ))}
      {error && <p className="note bad" role="alert">{error.message}</p>}
      <ul className="playlists">
        {visible.map((p) => {
          const split = splitOf(p);
          const inside = (
            <>
              <Cover src={p.image} />
              <span className="grow">
                <b title={p.name}>{p.name}</b>
                <span className="muted">
                  {p.songCount === 0 ? 'Empty' : plural(p.songCount, 'song')}
                  {split && (split.created > 0 ? `, split ${shortDate(split.updatedAt)}` : ', not finished')}
                  {p.made && !split && ', made by Playsplit'}
                </span>
              </span>
              {services.length > 1 && show === 'all' && <ServiceIcon service={p.service} />}
            </>
          );
          return (
            <li key={p.service + p.id}>
              {split
                ? <a className="playlist has-split" href={`#/split/${split.id}`}>{inside}</a>
                : <button className="playlist" disabled={busy || !me.aiReady || p.songCount === 0} onClick={() => start(p)}>{inside}</button>}
              {split && (
                <button className="link again" disabled={busy || !me.aiReady} aria-label={`${split.created > 0 ? 'Split again' : 'Start again'}: ${p.name}`} onClick={() => start(p)}>{split.created > 0 ? 'Split again' : 'Start again'}</button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
