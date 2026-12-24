import { useState } from 'react';
import type { MeView, PlaylistSummary, ServiceName, SplitListItem, SplitStatus } from '../shared/types.ts';
import { plural, post, SERVICE, useAction, useLoad } from './api.ts';

const STATUS: Record<SplitStatus, string> = {
  researching: 'The app examines the songs',
  choosing: 'Select how to split',
  checking: 'The AI examines your idea',
  assigning: 'The app sorts the songs',
  review: 'Ready for your review',
  writing: 'The app creates the playlists',
  paused: 'Paused',
  failed: 'Stopped with an error',
  done: 'Complete',
};

export function Home({ me }: { me: MeView }) {
  const connected = me.accounts.map((a) => a.service);
  const [selected, setSelected] = useState<ServiceName>(connected[0]!);
  const service = connected.includes(selected) ? selected : connected[0]!;
  return (
    <>
      <Splits />
      <section>
        <div className="heading">
          <h1>Select a playlist to split</h1>
          {connected.length > 1 && (
            <div className="tabs" role="group" aria-label="Music service">
              {connected.map((s) => (
                <button key={s} aria-pressed={s === service} onClick={() => setSelected(s)}>{SERVICE[s]}</button>
              ))}
            </div>
          )}
        </div>
        <Playlists key={service} service={service} aiReady={me.aiReady} />
      </section>
    </>
  );
}

function Splits() {
  const splits = useLoad<SplitListItem[]>('/api/splits');
  const { busy, error, run } = useAction();
  if (!splits.data?.length) return null;
  const remove = (split: SplitListItem) => {
    if (!confirm(`Remove the split of "${split.playlistName}" from this list? The playlists in your account stay.`)) return;
    void run(async () => {
      await post(`/api/splits/${split.id}/delete`);
      await splits.reload();
    });
  };
  return (
    <section>
      <h2>Your splits</h2>
      {error && <p className="note bad" role="alert">{error.message}</p>}
      <ul className="rows">
        {splits.data.map((s) => (
          <li key={s.id}>
            <a className="grow" href={`#/split/${s.id}`}><b>{s.playlistName}</b></a>
            <span className="muted">{SERVICE[s.service]}, {plural(s.songCount, 'song')}</span>
            <span className={`badge ${s.status}`}>{STATUS[s.status]}</span>
            <button className="link" disabled={busy || s.status === 'writing'} onClick={() => remove(s)}>Remove</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Playlists({ service, aiReady }: { service: ServiceName; aiReady: boolean }) {
  const playlists = useLoad<PlaylistSummary[]>(`/api/playlists/${service}`);
  const { busy, error, run } = useAction();
  const [filter, setFilter] = useState('');

  const problem = error ?? playlists.error;
  if (problem?.reconnect) {
    return (
      <p className="note bad" role="alert">
        {problem.message} <a className="button small" href={`/auth/${service}/start`}>Connect {SERVICE[service]}</a>
      </p>
    );
  }
  if (playlists.error) {
    return (
      <p className="note bad" role="alert">
        {playlists.error.message} <button className="link" onClick={() => void playlists.reload()}>Try again</button>
      </p>
    );
  }
  if (!playlists.data) return <p className="muted" role="status">Loading your {SERVICE[service]} playlists.</p>;
  if (playlists.data.length === 0) return <p className="muted">This {SERVICE[service]} account has no playlists.</p>;

  const text = filter.trim().toLowerCase();
  const visible = playlists.data.filter((p) => p.name.toLowerCase().includes(text));
  const start = (playlist: PlaylistSummary) => run(async () => {
    const { id } = await post<{ id: string }>('/api/splits', { service, playlistId: playlist.id });
    location.hash = `#/split/${id}`;
  });

  return (
    <>
      {error && <p className="note bad" role="alert">{error.message}</p>}
      {playlists.data.length > 8 && (
        <input className="filter" type="search" placeholder="Find a playlist" aria-label="Find a playlist"
          value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      {visible.length === 0 && <p className="muted">No playlist has this name.</p>}
      <ul className="grid">
        {visible.map((p) => (
          <li key={p.id}>
            <button className="playlist" disabled={busy || !aiReady || p.songCount === 0} onClick={() => void start(p)}>
              {p.image ? <img src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="noimage" />}
              <b>{p.name}</b>
              <span className="muted">{p.songCount === 0 ? 'Empty' : plural(p.songCount, 'song')}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
