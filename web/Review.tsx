import { Fragment, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  CONFIDENCE_LIMIT, confidenceOf, isOptional, needsDecision, type Choice, type Group, type Song,
} from '../shared/types.ts';
import { post } from './api.ts';
import type { PartProps } from './SplitPage.tsx';
import { Cover, groupStyle, nameOf, percent, plural, PROBLEM, SERVICE, useSlashKey } from './ui.tsx';

type Order = 'playlist' | 'title' | 'artist' | 'unsure';
const ORDER: Record<Order, { label: string; compare?: (a: Song, b: Song) => number }> = {
  playlist: { label: 'By sub-playlist' },
  title: { label: 'By song', compare: (a, b) => a.title.localeCompare(b.title) },
  artist: { label: 'By artist', compare: (a, b) => a.artist.localeCompare(b.artist) },
  unsure: { label: 'Least sure first', compare: (a, b) => a.assignment!.confidence - b.assignment!.confidence },
};

/** Each sub-playlist shows this number of songs first. */
const FIRST_ROWS = { phone: 5, desktop: 10 };
const phone = matchMedia('(max-width: 720px)');
const usePhone = () => useSyncExternalStore((update) => {
  phone.addEventListener('change', update);
  return () => phone.removeEventListener('change', update);
}, () => phone.matches);

type Drafts = Record<string, string | null>;

export function Review({ split, act, busy, error }: PartProps) {
  const groups = split.plan!.groups;
  const open = split.songs.filter(needsDecision);
  const settled = split.songs.filter((s) => !needsDecision(s) && s.problem !== 'unavailable');
  const included = settled.filter((s) => s.assignment?.groupId);
  const optional = split.songs.filter(isOptional).sort((a, b) => confidenceOf(a) - confidenceOf(b));
  const used = groups.filter((g) => included.some((s) => s.assignment!.groupId === g.id));
  const missing = split.songs.filter((s) => s.problem === 'unavailable' || (!needsDecision(s) && !s.assignment?.groupId));

  const [message, setMessage] = useState('');
  const [renameFailed, setRenameFailed] = useState(false);
  const [pause, setPause] = useState(false);

  // The selections for the open decisions. The server saves each one immediately.
  const [drafts, setDrafts] = useState<Drafts>(() =>
    Object.fromEntries(split.songs.flatMap((s) => (s.draft ? [[s.key, s.draft.groupId]] : []))));
  const draft = (next: Drafts) => {
    setDrafts(next);
    const choices = Object.entries(next).map(([key, groupId]) => ({ key, groupId }));
    void post(`/api/splits/${split.id}/draft`, { choices }, { keepalive: true }).catch(() =>
      setMessage('The app could not save this selection. Make sure that the server runs.'));
  };
  const choiceOf = (song: Song) => (song.key in drafts ? drafts[song.key] : guessOf(song));
  const choices = open.flatMap((song): Choice[] => {
    const groupId = choiceOf(song);
    return groupId === undefined ? [] : [{ key: song.key, groupId }];
  });
  const left = open.length - choices.length;

  const change = async (path: string, body: unknown, done: string) => {
    setRenameFailed(false);
    const worked = await act(path, body);
    setMessage(worked ? done : '');
    if (path === 'rename') setRenameFailed(!worked);
    return worked;
  };
  const place: Place = (song, groupId) => {
    const target = groups.find((g) => g.id === groupId);
    return change('assign', { choices: [{ key: song.key, groupId }] },
      target ? `Moved "${song.title}" to ${target.name}.` : `Left out "${song.title}".`);
  };
  const accept = async () => {
    // "Create" appears at the same position. A double click must not start it.
    setPause(true);
    setTimeout(() => setPause(false), 800);
    if (await change('assign', { choices }, `Accepted ${plural(choices.length, 'choice')}.`)) setDrafts(Object.fromEntries(choices.map((c) => [c.key, c.groupId])));
  };

  // YouTube permits 10,000 units each day. A new playlist or an added song costs 50.
  const days = split.service === 'youtube' ? Math.ceil(((included.length + used.length) * 50) / 10_000) : 1;

  return (
    <>
      {open.length > 0 && <Decisions songs={open} more={optional.length > 0} groups={groups} choiceOf={choiceOf} drafts={drafts} setDrafts={draft} />}

      {/* This bar is always at the bottom of the screen. In the Tab order, it comes directly after the decisions. */}
      <div className="bar">
        <p role="status">
          {error && !renameFailed ? <span className="error">{error}</span>
            : message ? <>{message} {split.canUndo && <button className="link" onClick={() => void change('undo', {}, 'The last change is cancelled.')}>Undo</button>}</>
            : open.length > 0 ? <>Check {plural(open.length, 'item')}, then accept.<span className="wide"> You can change everything later.</span></>
            : days > 1 ? `YouTube permits approximately 200 songs each day, so this takes ${days} days. The app continues automatically.`
            : `${plural(included.length, 'song')} in ${plural(used.length, 'new private playlist')}.`}
        </p>
        {open.length > 0 ? (
          <button className="button primary" disabled={busy || left > 0} onClick={() => void accept()}>
            {left > 0 ? `Decide about ${left} more` : `Accept ${plural(choices.length, 'choice')}`}
          </button>
        ) : (
          <button className="button primary" disabled={busy || pause || used.length === 0} onClick={() => void act('write')}>
            <span>Create {plural(used.length, 'playlist')}<span className="wide"> in {SERVICE[split.service]}</span></span>
          </button>
        )}
      </div>

      {optional.length > 0 && <NotSure songs={optional} other={open.length > 0} groups={groups} place={place} />}

      <section>
        <h2>{plural(included.length, 'song')} sorted{missing.length > 0 && `, ${missing.length} not included`}</h2>
        <SongTable groups={groups} included={included} missing={missing} change={change} place={place} renameError={renameFailed ? error : undefined} />
      </section>
    </>
  );
}

type Change = (path: string, body: unknown, done: string) => Promise<boolean>;
/** Puts one song in a sub-playlist. groupId null = leave the song out. */
type Place = (song: Song, groupId: string | null) => Promise<boolean>;

// --- The songs that need a decision ---

const guessOf = (song: Song) => (song.problem === 'not_music' ? null : song.assignment?.groupId);

/** The best guess is already selected, so the user changes only what is wrong. */
function Decisions({ songs, more, groups, choiceOf, drafts, setDrafts }: {
  songs: Song[]; more: boolean; groups: Group[]; choiceOf: (song: Song) => string | null | undefined;
  drafts: Drafts; setDrafts: (drafts: Drafts) => void;
}) {
  const hasGuess = songs.some((s) => guessOf(s) !== undefined);
  const changed = songs.some((s) => s.key in drafts);
  return (
    <section className="panel decisions">
      <h2>{plural(songs.length, 'item')} {songs.length === 1 ? 'needs' : 'need'} your decision</h2>
      <p>
        {more ? 'These are the songs that the app is least sure about.'
          : `The app is less than ${percent(CONFIDENCE_LIMIT)} sure what ${songs.length === 1 ? 'this is' : 'these are'}.`}
        {hasGuess && ' The best guess is selected. Change what is wrong.'}
      </p>
      <ul>
        {songs.map((song) => {
          const choice = choiceOf(song);
          const guess = song.assignment?.groupId;
          const select = (groupId: string | null) => setDrafts({ ...drafts, [song.key]: groupId });
          return (
            <li key={song.key}>
              <Cover src={song.image} />
              <div className="decision-song">
                <p>
                  <b>{song.title}</b> <span className="muted">{song.artist}</span>{' '}
                  {song.url && <a href={song.url} target="_blank" rel="noreferrer">Listen</a>}
                </p>
                <p className="muted">{song.problem ? PROBLEM[song.problem] : song.profile?.summary}</p>
              </div>
              <fieldset>
                <legend className="sr">Sub-playlist for {nameOf(song)}</legend>
                {groups.map((g, i) => (
                  <label key={g.id} style={groupStyle(i)}>
                    <input type="radio" name={song.key} checked={choice === g.id} onChange={() => select(g.id)} />
                    {g.name}{guess === g.id && !song.problem && <small>{percent(song.assignment!.confidence)}</small>}
                  </label>
                ))}
                <label className="leave">
                  <input type="radio" name={song.key} checked={choice === null} onChange={() => select(null)} />
                  Leave out
                </label>
              </fieldset>
            </li>
          );
        })}
      </ul>
      <div className="actions">
        <button className="link" onClick={() => setDrafts({ ...drafts, ...Object.fromEntries(songs.map((s) => [s.key, null])) })}>Leave all out</button>
        {changed && hasGuess && <button className="link" onClick={() => setDrafts({})}>Back to the best guesses</button>}
      </div>
    </section>
  );
}

// --- The other songs that the app is not sure about ---

/** The user can ignore this list. It shows the controls only after the user asks for them. */
function NotSure({ songs, other, groups, place }: { songs: Song[]; other: boolean; groups: Group[]; place: Place }) {
  const [editing, setEditing] = useState(false);
  const [all, setAll] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const firstRows = FIRST_ROWS[usePhone() ? 'phone' : 'desktop'];
  const short = !all && songs.length > firstRows + 1;
  const rows = short ? songs.slice(0, firstRows) : songs;
  const leftOut = songs.filter((s) => !s.assignment?.groupId).length;

  const move: Move = async (song, groupId, byKey) => {
    const index = rows.indexOf(song);
    const next = rows[index + 1] ?? rows[index - 1];
    await place(song, groupId);
    // The song goes away from this list. Keep the keyboard on the song after it.
    if (byKey) requestAnimationFrame(() => (document.getElementById(`edit-${next?.key}`) ?? button.current)?.focus());
  };

  return (
    <section>
      <div className="not-sure">
        <h2>{plural(songs.length, other ? 'other song' : 'song')} with low confidence</h2>
        <button ref={button} className="button small" onClick={() => setEditing(!editing)}>{editing ? 'Stop editing' : 'Edit these songs'}</button>
      </div>
      <p className="muted">
        You can ignore this list. The app is less than {percent(CONFIDENCE_LIMIT)} sure about these songs, so it uses its best guess.
        {leftOut > 0 && ` It has no guess for ${leftOut} of them and leaves ${leftOut === 1 ? 'it' : 'them'} out.`}
      </p>
      <table className="songs">
        <thead>
          <tr>
            <th scope="col">Song</th>
            <th scope="col">Sub-playlist</th>
            <th scope="col">Sure</th>
            <th scope="col"><span className="sr">Reason</span></th>
            <th scope="col"><span className="sr">Move</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((song) => <SongRow key={song.key} song={song} groups={groups} move={editing ? move : undefined} list="edit" flat />)}
          {short && (
            <tr className="more"><td colSpan={5}>
              <button className="link" onClick={() => setAll(true)}>Show all {songs.length} songs with low confidence</button>
            </td></tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

// --- The table ---

/** By default the songs are in their sub-playlists. All other orders sort across the full list. */
function SongTable({ groups, included, missing, change, place, renameError }: {
  groups: Group[]; included: Song[]; missing: Song[]; change: Change; place: Place; renameError: string | undefined;
}) {
  const [text, setText] = useState('');
  const [order, setOrder] = useState<Order>('playlist');
  const [only, setOnly] = useState<string>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const firstRows = FIRST_ROWS[usePhone() ? 'phone' : 'desktop'];
  const field = useRef<HTMLInputElement>(null);
  const table = useRef<HTMLTableElement>(null);
  useSlashKey(field);

  const searching = text.trim() !== '';
  const matches = (s: Song) => nameOf(s).toLowerCase().includes(text.trim().toLowerCase());
  const found = included.filter((s) => matches(s) && (!only || s.assignment!.groupId === only));
  const missingFound = only ? [] : missing.filter(matches);
  const { compare } = ORDER[order];

  const move: Move = async (song, groupId, byKey) => {
    await place(song, groupId);
    // The song is now in a different part of the table. Keep the keyboard on it.
    if (byKey) requestAnimationFrame(() => (document.getElementById(`move-${song.key}`) ?? field.current)?.focus());
  };
  const sortButton = (to: Order, label: string) => (
    <button className="link" onClick={() => setOrder(order === to ? 'playlist' : to)}>{label}</button>
  );
  const sorted = (is: Order) => (order === is ? ('ascending' as const) : ('none' as const));

  return (
    <>
      <div className="legend" role="group" aria-label="Show">
        <button aria-pressed={!only} onClick={() => setOnly(undefined)}>All <b>{included.length}</b></button>
        {groups.map((g, i) => (
          <button key={g.id} style={groupStyle(i)} aria-pressed={only === g.id} onClick={() => setOnly(only === g.id ? undefined : g.id)}>
            <i className="dot" />{g.name} <b>{included.filter((s) => s.assignment!.groupId === g.id).length}</b>
          </button>
        ))}
      </div>
      <form className="tools" onSubmit={(e) => {
        e.preventDefault();
        table.current?.querySelector<HTMLElement>('select')?.focus();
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
        {searching && <span className="muted" role="status">{found.length} of {plural(included.length, 'song')}</span>}
      </form>

      <table className="songs" ref={table}>
        <thead>
          <tr>
            <th scope="col" aria-sort={sorted('title')}>{sortButton('title', 'Song')}</th>
            <th scope="col">{compare ? 'Sub-playlist' : 'Style'}</th>
            <th scope="col" aria-sort={sorted('unsure')}>{sortButton('unsure', 'Sure')}</th>
            <th scope="col"><span className="sr">Reason</span></th>
            <th scope="col"><span className="sr">Move</span></th>
          </tr>
        </thead>
        {compare ? (
          <tbody>
            {[...found].sort(compare).map((song) => <SongRow key={song.key} song={song} groups={groups} move={move} flat />)}
          </tbody>
        ) : groups.map((group, i) => {
          const all = included.filter((s) => s.assignment!.groupId === group.id);
          const rows = found.filter((s) => s.assignment!.groupId === group.id);
          if ((only && only !== group.id) || (searching && rows.length === 0)) return null;
          const short = !only && !searching && !expanded.includes(group.id) && rows.length > firstRows + 1;
          return (
            <tbody key={group.id} style={groupStyle(i)}>
              <tr className="group">
                <th colSpan={5} scope="rowgroup">
                  <GroupName group={group} count={searching ? `${rows.length} of ${plural(all.length, 'song')}` : plural(all.length, 'song')} error={renameError}
                    rename={(name) => change('rename', { groupId: group.id, name }, `Renamed "${group.name}" to "${name}".`)} />
                </th>
              </tr>
              {(short ? rows.slice(0, firstRows) : rows).map((song) => <SongRow key={song.key} song={song} groups={groups} move={move} />)}
              {short && (
                <tr className="more"><td colSpan={5}>
                  <button className="link" onClick={() => setExpanded([...expanded, group.id])}>Show all {rows.length} songs in {group.name}</button>
                </td></tr>
              )}
              {all.length === 0 && <tr className="more"><td colSpan={5} className="muted">No songs. The app does not create this playlist.</td></tr>}
            </tbody>
          );
        })}
        {missingFound.length > 0 && (
          <tbody className="out">
            <tr className="group"><th colSpan={5} scope="rowgroup"><div><span className="group-name">Not included</span> <span>{plural(missingFound.length, 'item')}</span></div></th></tr>
            {missingFound.map((song) => <SongRow key={song.key} song={song} groups={groups} move={move} />)}
          </tbody>
        )}
      </table>
    </>
  );
}

function GroupName({ group, count, rename, error }: {
  group: Group; count: string; rename: (name: string) => Promise<boolean>; error: string | undefined;
}) {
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
        <span className="group-name">{group.name}</span> <span>{count}</span>
        <button ref={button} className="link" aria-label={`Rename ${group.name}`} onClick={() => setEditing(true)}>Rename</button>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <input name="name" aria-label="New name" defaultValue={group.name} maxLength={60} autoFocus onFocus={(e) => e.target.select()} />
      <button className="link">Save</button>
      <button type="button" className="link" onClick={close}>Cancel</button>
      {error && <span className="error" role="alert">{error}</span>}
    </form>
  );
}

type Move = (song: Song, groupId: string | null, byKey: boolean) => Promise<void>;

/** Without `move`, the row only shows the song. `list` keeps the IDs unique, because a song can be in two lists. */
function SongRow({ song, groups, move, list = 'move', flat }: {
  song: Song; groups: Group[]; move: Move | undefined; list?: 'move' | 'edit'; flat?: boolean;
}) {
  const [why, setWhy] = useState(false);
  const a = song.assignment;
  const p = song.profile;
  const available = song.problem !== 'unavailable';
  const index = groups.findIndex((g) => g.id === a?.groupId);
  const color = flat && index >= 0 ? groupStyle(index) : undefined;
  const style = song.problem === 'not_music' ? 'Not a song' : [p?.genres[0], p?.era !== 'unknown' && p?.era].filter(Boolean).join(', ');
  return (
    <Fragment>
      <tr className={why ? 'song opened' : 'song'} style={color}>
        <td className="c-song"><div><Cover src={song.image} /><span><b>{song.title}</b> <span className="muted">{song.artist}</span></span></div></td>
        <td className={flat ? 'c-style c-group' : 'c-style muted'}>{flat ? <><i className={index < 0 ? 'dot out' : 'dot'} />{groups[index]?.name ?? 'Not included'}</> : available ? style : PROBLEM.unavailable}</td>
        <td className="c-sure">{a?.by === 'user' ? <span className="tag">Your choice</span> : available && percent(confidenceOf(song))}</td>
        <td className="c-why">
          {available && <button className="link" aria-expanded={why} aria-label={`Why is ${song.title} here?`} onClick={() => setWhy(!why)}>Why?</button>}
        </td>
        <td className="c-move">{available && move && <MoveSelect id={`${list}-${song.key}`} song={song} groups={groups} move={move} />}</td>
      </tr>
      {why && (
        <tr className="why" style={color}>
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
 * only after Enter. Esc or Tab cancels.
 */
function MoveSelect({ id, song, groups, move }: { id: string; song: Song; groups: Group[]; move: Move }) {
  const [draft, setDraft] = useState('');
  const byKey = useRef(false);
  const current = song.assignment?.groupId ?? OUT;
  const commit = (value: string, keepFocus: boolean) => {
    setDraft('');
    void move(song, value === OUT ? null : value, keepFocus);
  };
  return (
    <>
      <select id={id} aria-label={`Move ${song.title}`} value={draft}
        onPointerDown={() => { byKey.current = false; }}
        onKeyDown={(e) => {
          byKey.current = true;
          if (e.key === 'Enter' && draft) {
            e.preventDefault();
            commit(draft, true);
          } else if (e.key === 'Escape') setDraft('');
        }}
        onChange={(e) => (byKey.current ? setDraft(e.target.value) : commit(e.target.value, false))}
        onBlur={() => setDraft('')}>
        <option value="" disabled hidden>Move to</option>
        {groups.filter((g) => g.id !== current).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        {current !== OUT && <option value={OUT}>Leave out</option>}
      </select>
      {draft && <small role="status">Enter to move, Esc to cancel</small>}
    </>
  );
}
