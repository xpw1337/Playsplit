import { Fragment, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { CONFIDENCE_LIMIT, needsDecision, type Choice, type Group, type Song } from '../shared/types.ts';
import { Shelf } from './Shelf.tsx';
import type { PartProps } from './SplitPage.tsx';
import { Cover, groupStyle, nameOf, percent, plural, PROBLEM, SERVICE, useSlashKey } from './ui.tsx';

type Order = 'playlist' | 'title' | 'artist' | 'unsure';
const ORDER: Record<Order, { label: string; compare?: (a: Song, b: Song) => number }> = {
  playlist: { label: 'Default order' },
  title: { label: 'By song', compare: (a, b) => a.title.localeCompare(b.title) },
  artist: { label: 'By artist', compare: (a, b) => a.artist.localeCompare(b.artist) },
  unsure: { label: 'Least sure first', compare: (a, b) => a.assignment!.confidence - b.assignment!.confidence },
};

/** On a phone, each sub-playlist shows this number of songs first. */
const FIRST_ROWS = 5;
const phone = matchMedia('(max-width: 720px)');
const usePhone = () => useSyncExternalStore((update) => {
  phone.addEventListener('change', update);
  return () => phone.removeEventListener('change', update);
}, () => phone.matches);

export function Review({ split, act, busy, error }: PartProps) {
  const groups = split.plan!.groups;
  const [message, setMessage] = useState('');
  const [text, setText] = useState('');
  const [order, setOrder] = useState<Order>('playlist');
  const [only, setOnly] = useState<string>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const isPhone = usePhone();
  const field = useRef<HTMLInputElement>(null);
  useSlashKey(field);

  const open = split.songs.filter(needsDecision);
  const settled = split.songs.filter((s) => !needsDecision(s) && s.problem !== 'unavailable');
  const included = settled.filter((s) => s.assignment!.groupId);
  const used = groups.filter((g) => included.some((s) => s.assignment!.groupId === g.id));
  const matches = (s: Song) => nameOf(s).toLowerCase().includes(text.trim().toLowerCase());
  const { compare } = ORDER[order];
  const rowsOf = (songs: Song[]) => (compare ? songs.filter(matches).sort(compare) : songs.filter(matches));
  const notIncluded = split.songs.filter((s) => (s.problem === 'unavailable' || (!needsDecision(s) && !s.assignment?.groupId)) && matches(s));

  const change = async (path: string, body: unknown, done: string) => {
    const worked = await act(path, body);
    setMessage(worked ? done : '');
    return worked;
  };
  const move = async (song: Song, groupId: string | null, byKey: boolean) => {
    const target = groups.find((g) => g.id === groupId);
    await change('assign', { choices: [{ key: song.key, groupId }] },
      target ? `Moved "${song.title}" to ${target.name}.` : `Left out "${song.title}".`);
    // The song is now in a different part of the table. Keep the keyboard on it.
    if (byKey) requestAnimationFrame(() => (document.getElementById(`move-${song.key}`) ?? field.current)?.focus());
  };
  const row = { groups, move };

  // YouTube permits 10,000 units each day. A new playlist or an added song costs 50.
  const days = split.service === 'youtube' ? Math.ceil(((included.length + used.length) * 50) / 10_000) : 1;

  return (
    <>
      {open.length > 0 && (
        <Decisions key={open.map((s) => s.key).join()} songs={open} groups={groups} busy={busy}
          accept={(choices) => void change('assign', { choices }, `Accepted ${plural(choices.length, 'choice')}.`)} />
      )}

      <section>
        <h2>{open.length > 0 ? `The other ${plural(settled.length, 'song')}` : 'All songs have a place'}</h2>
        <Shelf split={split} />
        <div className="legend" role="group" aria-label="Show">
          <button aria-pressed={!only} onClick={() => setOnly(undefined)}>All <b>{included.length}</b></button>
          {groups.map((g, i) => (
            <button key={g.id} style={groupStyle(i)} aria-pressed={only === g.id} onClick={() => setOnly(only === g.id ? undefined : g.id)}>
              <i className="dot" />{g.name} <b>{included.filter((s) => s.assignment!.groupId === g.id).length}</b>
            </button>
          ))}
          {open.length > 0 && <span className="turn"><i className="dot" />Your decision <b>{open.length}</b></span>}
        </div>
        <form className="tools" onSubmit={(e) => {
          e.preventDefault();
          document.querySelector<HTMLElement>('.songs select')?.focus();
        }}>
          <label className="search">
            <span className="sr">Find a song or an artist</span>
            <input ref={field} type="search" placeholder="Find a song or an artist" value={text} onChange={(e) => setText(e.target.value)} />
            <kbd aria-hidden="true">/</kbd>
          </label>
          <label className="order"><span>Order</span>
            <select aria-label="Order" value={order} onChange={(e) => setOrder(e.target.value as Order)}>
              {Object.entries(ORDER).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </form>

        <table className="songs">
          <thead>
            <tr><th scope="col">Song</th><th scope="col">Style</th><th scope="col">Sure</th><th scope="col"><span className="sr">Reason</span></th><th scope="col"><span className="sr">Move</span></th></tr>
          </thead>
          {groups.map((group, i) => {
            const songs = included.filter((s) => s.assignment!.groupId === group.id);
            const rows = rowsOf(songs);
            if ((only && only !== group.id) || (text.trim() && rows.length === 0)) return null;
            const short = isPhone && !only && !text.trim() && !expanded.includes(group.id) && rows.length > FIRST_ROWS + 1;
            return (
              <tbody key={group.id} style={groupStyle(i)}>
                <tr className="group">
                  <th colSpan={5} scope="rowgroup">
                    <GroupName group={group} count={songs.length}
                      rename={(name) => change('rename', { groupId: group.id, name }, `Renamed "${group.name}" to "${name}".`)} />
                  </th>
                </tr>
                {(short ? rows.slice(0, FIRST_ROWS) : rows).map((song) => <SongRow key={song.key} song={song} {...row} />)}
                {short && (
                  <tr className="more"><td colSpan={5}>
                    <button className="link" onClick={() => setExpanded([...expanded, group.id])}>Show all {rows.length} songs in {group.name}</button>
                  </td></tr>
                )}
                {songs.length === 0 && <tr><td colSpan={5} className="muted">No songs. The app does not create this playlist.</td></tr>}
              </tbody>
            );
          })}
          {notIncluded.length > 0 && !only && (
            <tbody className="out">
              <tr className="group"><th colSpan={5} scope="rowgroup"><div><span className="group-name">Not included</span> <span>{plural(notIncluded.length, 'item')}</span></div></th></tr>
              {notIncluded.map((song) => <SongRow key={song.key} song={song} {...row} />)}
            </tbody>
          )}
        </table>
      </section>

      <footer className="bar">
        <p role="status">
          {error ? <span className="error">{error}</span>
            : message ? <>{message} {split.canUndo && <button className="link" onClick={() => void change('undo', {}, 'The last change is cancelled.')}>Undo</button>}</>
            : open.length > 0 ? `Accept your ${plural(open.length, 'choice')} first.`
            : days > 1 ? `YouTube permits approximately 200 songs each day, so this takes ${days} days. The app continues automatically.`
            : `${plural(included.length, 'song')} in ${plural(used.length, 'new private playlist')}.`}
        </p>
        <button className={open.length > 0 ? 'button' : 'button primary'} disabled={busy || open.length > 0 || used.length === 0}
          onClick={() => void act('write')}>
          <span>Create {plural(used.length, 'playlist')}<span className="wide"> in {SERVICE[split.service]}</span></span>
        </button>
      </footer>
    </>
  );
}

// --- The songs that need a decision ---

/** The best guess is already selected. The user changes what is wrong, and accepts all with one button. */
function Decisions({ songs, groups, busy, accept }: {
  songs: Song[]; groups: Group[]; busy: boolean; accept: (choices: Choice[]) => void;
}) {
  const guessOf = (song: Song) => (song.problem === 'not_music' ? null : song.assignment?.groupId);
  const [changed, setChanged] = useState<Record<string, string | null>>({});
  const choiceOf = (song: Song) => (song.key in changed ? changed[song.key] : guessOf(song));
  const choices = songs.flatMap((song): Choice[] => {
    const groupId = choiceOf(song);
    return groupId === undefined ? [] : [{ key: song.key, groupId }];
  });
  const left = songs.length - choices.length;
  const hasGuess = songs.some((s) => guessOf(s) !== undefined);
  return (
    <section className="panel decisions">
      <h2>{plural(songs.length, 'item')} {songs.length === 1 ? 'needs' : 'need'} your decision</h2>
      <p>
        The app is less than {percent(CONFIDENCE_LIMIT)} sure what {songs.length === 1 ? 'this is' : 'these are'}.
        {hasGuess && ' The best guess is selected. Change what is wrong, then accept.'}
      </p>
      <ul>
        {songs.map((song) => {
          const choice = choiceOf(song);
          const guess = song.assignment?.groupId;
          return (
            <li key={song.key}>
              <Cover src={song.image} />
              <div className="grow">
                <p className="decision-song">
                  <b>{song.title}</b> <span className="muted">{song.artist}</span>
                  {song.url && <a href={song.url} target="_blank" rel="noreferrer">Listen</a>}
                </p>
                <p className="muted">{song.problem ? PROBLEM[song.problem] : song.profile?.summary}</p>
                <fieldset>
                  <legend className="sr">Sub-playlist for {nameOf(song)}</legend>
                  {groups.map((g, i) => (
                    <label key={g.id} style={groupStyle(i)}>
                      <input type="radio" name={song.key} checked={choice === g.id} onChange={() => setChanged({ ...changed, [song.key]: g.id })} />
                      {g.name}{guess === g.id && !song.problem && <small>{percent(song.assignment!.confidence)}</small>}
                    </label>
                  ))}
                  <label className="leave">
                    <input type="radio" name={song.key} checked={choice === null} onChange={() => setChanged({ ...changed, [song.key]: null })} />
                    Leave out
                  </label>
                </fieldset>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="actions">
        <button className="button primary" disabled={busy || left > 0} onClick={() => accept(choices)}>
          {left > 0 ? `Decide about ${plural(left, 'more song')}` : `Accept ${plural(choices.length, 'choice')}`}
        </button>
        <button className="link" onClick={() => setChanged(Object.fromEntries(songs.map((s) => [s.key, null])))}>Leave all out</button>
        {Object.keys(changed).length > 0 && hasGuess && <button className="link" onClick={() => setChanged({})}>Back to the best guesses</button>}
      </div>
    </section>
  );
}

// --- The table ---

function GroupName({ group, count, rename }: { group: Group; count: number; rename: (name: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => button.current?.focus());
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    if (!name || name === group.name || (await rename(name))) close();
  };
  if (!editing) {
    return (
      <div>
        <span className="group-name">{group.name}</span> <span>{plural(count, 'song')}</span>
        <button ref={button} className="link" aria-label={`Rename ${group.name}`} onClick={() => setEditing(true)}>Rename</button>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <input name="name" aria-label="New name" defaultValue={group.name} maxLength={60} autoFocus onFocus={(e) => e.target.select()} />
      <button className="link">Save</button>
      <button type="button" className="link" onClick={close}>Cancel</button>
    </form>
  );
}

type Move = (song: Song, groupId: string | null, byKey: boolean) => Promise<void>;

function SongRow({ song, groups, move }: { song: Song; groups: Group[]; move: Move }) {
  const [why, setWhy] = useState(false);
  const a = song.assignment;
  const p = song.profile;
  const available = song.problem !== 'unavailable';
  return (
    <Fragment>
      <tr className={why ? 'song opened' : 'song'}>
        <td className="c-song"><div><Cover src={song.image} /><span><b>{song.title}</b> <span className="muted">{song.artist}</span></span></div></td>
        <td className="c-style muted">{available ? [p?.genres[0], p?.era !== 'unknown' && p?.era].filter(Boolean).join(', ') : PROBLEM.unavailable}</td>
        <td className="c-sure">{a?.by === 'user' ? 'You' : a && percent(a.confidence)}</td>
        <td className="c-why">
          {available && <button className="link" aria-expanded={why} aria-label={`Why is ${song.title} here?`} onClick={() => setWhy(!why)}>Why?</button>}
        </td>
        <td className="c-move">{available && <MoveSelect song={song} groups={groups} move={move} />}</td>
      </tr>
      {why && (
        <tr className="why">
          <td colSpan={5}>
            {a && <p><b>{a.by === 'user' ? 'You put this song here.' : `${a.reason}`}</b></p>}
            <p>{song.problem ? PROBLEM[song.problem] : p?.summary}</p>
            {p && (
              <p className="muted">
                {[p.genres.length && `Style: ${p.genres.join(', ')}`, p.moods.length && `Mood: ${p.moods.join(', ').toLowerCase()}`, p.themes.length && `Subject: ${p.themes.join(', ').toLowerCase()}`,
                  p.energy !== 'unknown' && `Energy: ${p.energy}`, p.language !== 'unknown' && `Language: ${p.language}`].filter(Boolean).join('. ')}.
              </p>
            )}
            {p && p.sources.length > 0 && (
              <p className="muted">Sources:{' '}
                {p.sources.map((s, i) => (
                  <Fragment key={i}>{i > 0 && ', '}{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.label}</a> : s.label}</Fragment>
                ))}
              </p>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const OUT = 'out';

/**
 * A native list. With the mouse, a selection moves the song immediately. With
 * the arrow keys, the browser selects each name on the way, so the song moves
 * only after Enter, or when the user leaves the field. Esc cancels.
 */
function MoveSelect({ song, groups, move }: { song: Song; groups: Group[]; move: Move }) {
  const [draft, setDraft] = useState('');
  const byKey = useRef(false);
  const current = song.assignment?.groupId ?? OUT;
  const commit = (value: string, keepFocus: boolean) => {
    setDraft('');
    void move(song, value === OUT ? null : value, keepFocus);
  };
  return (
    <>
      <select id={`move-${song.key}`} aria-label={`Move ${song.title}`} value={draft}
        onPointerDown={() => { byKey.current = false; }}
        onKeyDown={(e) => {
          byKey.current = true;
          if (e.key === 'Enter' && draft) {
            e.preventDefault();
            commit(draft, true);
          } else if (e.key === 'Escape') setDraft('');
        }}
        onChange={(e) => (byKey.current ? setDraft(e.target.value) : commit(e.target.value, false))}
        onBlur={() => { if (draft) commit(draft, false); }}>
        <option value="" disabled hidden>Move to</option>
        {groups.filter((g) => g.id !== current).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        {current !== OUT && <option value={OUT}>Leave out</option>}
      </select>
      {draft && <small role="status">Enter to move, Esc to cancel</small>}
    </>
  );
}
