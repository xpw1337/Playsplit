import { useState } from 'react';
import {
  CONFIDENCE_LIMIT, needsDecision, type BasisCheck, type Group, type GroupIdea, type Song, type SongProblem,
  type SplitStatus, type SplitView,
} from '../shared/types.ts';
import { percent, plural, post, SERVICE, useAction, useLoad } from './api.ts';
import { groupColor, Strip } from './Strip.tsx';

const RUNNING: SplitStatus[] = ['researching', 'checking', 'assigning', 'writing'];
const STEPS = ['Examine the songs', 'Select how to split', 'Review', 'Create the playlists'];

const PROBLEM: Record<SongProblem, string> = {
  unavailable: 'Not available. It is deleted, private or a local file, so the app cannot add it to a playlist.',
  no_match: 'Not found in the open music databases.',
  not_music: 'This is not a song.',
  not_analyzed: 'The AI gave no answer for this song.',
};

function stepOf(split: SplitView): number {
  if (split.status === 'done') return 4;
  if (split.status === 'writing' || split.plan?.groups.some((g) => g.playlistId)) return 3;
  if (split.status === 'review' || split.status === 'assigning' || split.plan) return 2;
  return split.recommendation ? 1 : 0;
}

type Act = (path: string, body?: unknown) => void;

export function SplitPage({ id }: { id: string }) {
  const { data: split, error, reload, setData } = useLoad<SplitView>(
    `/api/splits/${id}`, (s) => RUNNING.includes(s.status) || s.status === 'paused',
  );
  const action = useAction();

  if (!split) {
    return error
      ? <p className="note bad" role="alert">{error.message} <a href="#/">Go to your playlists</a></p>
      : <p className="muted" role="status">Loading the split.</p>;
  }

  /** Sends an operation. Some operations return the new split, the others start a step. */
  const act: Act = (path, body) => void action.run(async () => {
    const answer = await post<Partial<SplitView>>(`/api/splits/${id}/${path}`, body);
    if (answer.id) setData(answer as SplitView);
    else await reload();
  });
  const props = { split, act, busy: action.busy };
  const current = stepOf(split);

  return (
    <article>
      <p><a href="#/">All playlists</a></p>
      <h1>{split.playlistName}</h1>
      <p className="muted">
        <a href={split.playlistUrl} target="_blank" rel="noreferrer">Open in {SERVICE[split.service]}</a>
        {split.songs.length > 0 && <>, {plural(split.songs.length, 'song')}</>}
        {split.duplicates > 0 && <> ({plural(split.duplicates, 'repeated song')} not included)</>}
      </p>
      <ol className="steps">
        {STEPS.map((name, i) => (
          <li key={name} className={i < current ? 'past' : ''} aria-current={i === current ? 'step' : undefined}>{name}</li>
        ))}
      </ol>
      {split.songs.length > 0 && (
        <Strip songs={split.songs} groups={split.plan?.groups}
          done={split.status === 'researching' ? split.progress?.done : undefined} />
      )}
      {(action.error ?? error) && <p className="note bad" role="alert">{(action.error ?? error)!.message}</p>}
      {split.notice && <p className="note warn">{split.notice}</p>}

      {RUNNING.includes(split.status) && <Working split={split} />}
      {(split.status === 'paused' || split.status === 'failed') && <Stopped {...props} />}
      {split.status === 'choosing' && <Choose {...props} />}
      {split.status === 'review' && <Review {...props} />}
      {split.status === 'done' && <Done split={split} />}
    </article>
  );
}

interface PartProps {
  split: SplitView;
  act: Act;
  busy: boolean;
}

function Working({ split }: { split: SplitView }) {
  const p = split.progress;
  const names: Partial<Record<SplitStatus, string>> = {
    checking: 'The AI examines your idea',
    assigning: 'Put each song in a sub-playlist',
    writing: 'Create the playlists',
  };
  return (
    <section className="card" role="status">
      <h2>{p?.label ?? names[split.status] ?? 'Start'}</h2>
      {p && p.total > 0
        ? <><progress value={p.done} max={p.total} /><p>{p.done} of {p.total}</p></>
        : <progress />}
      <p className="muted">
        {split.status === 'researching' && 'The music database permits one request each second, so a large playlist takes some minutes. It takes longer when the database is busy. '}
        You can close this page. The work continues on the server.
      </p>
    </section>
  );
}

function Stopped({ split, act, busy }: PartProps) {
  const resume = split.resumeAt && new Date(split.resumeAt).toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' });
  return (
    <section className="card">
      <h2>{split.status === 'paused' ? 'The app waits' : 'The app stopped'}</h2>
      <p>{split.message}</p>
      {resume && <p>The app continues on {resume}. The server must run at that time.</p>}
      <div className="actions">
        {split.reconnect && <a className="button" href={`/auth/${split.service}/start`}>Connect {SERVICE[split.service]}</a>}
        <button className={split.reconnect ? 'button quiet' : 'button'} disabled={busy} onClick={() => act('retry')}>
          {split.status === 'paused' ? 'Try now' : 'Try again'}
        </button>
      </div>
    </section>
  );
}

// --- Step 2: select the basis ---

const VERDICT = { clean: 'This playlist splits well', mixed: 'A split is possible, but it is not perfect', poor: 'This playlist does not split well' };

function Choose({ split, act, busy }: PartProps) {
  const r = split.recommendation;
  return (
    <>
      {r && (
        <section>
          <h2>{VERDICT[r.verdict]}</h2>
          <p className="lead">{r.message}</p>
          <ProblemSongs split={split} />
          {r.options.length > 0 && <h2>Recommendations</h2>}
          <div className="options">
            {r.options.map((option, i) => (
              <div className="card" key={i}>
                <h3>{option.title}</h3>
                <p>{option.why}</p>
                <Groups groups={option.groups} />
                <button className="button" disabled={busy} onClick={() => act('choose', { option: i })}>Use this split</button>
              </div>
            ))}
          </div>
        </section>
      )}
      <Custom key={split.basisCheck?.text ?? ''} check={split.basisCheck} act={act} busy={busy} />
    </>
  );
}

function Groups({ groups }: { groups: GroupIdea[] }) {
  return (
    <dl className="groups">
      {groups.map((g, i) => (
        <div key={g.name}>
          <dt><i className="dot" style={{ background: `var(--group-${i + 1})` }} />{g.name}</dt>
          <dd>{g.description}</dd>
        </div>
      ))}
    </dl>
  );
}

const ANSWER = { yes: 'This split works', partly: 'This split works for some of the songs', no: 'This split does not work' };

function Custom({ check, act, busy }: { check: BasisCheck | undefined; act: Act; busy: boolean }) {
  const [text, setText] = useState(check?.text ?? '');
  const showResult = check && check.message !== '';
  return (
    <section className="card">
      <h2>Your own idea</h2>
      <form onSubmit={(e) => { e.preventDefault(); act('check', { text }); }}>
        <label htmlFor="basis">Tell the app how to split the playlist. The AI then examines if this is possible.</label>
        <textarea id="basis" rows={2} maxLength={500} required minLength={2} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="For example: songs for the gym, songs for study, songs for a party" />
        <button className={showResult && check.verdict !== 'no' ? 'button quiet' : 'button'} disabled={busy || text.trim().length < 2}>Examine my idea</button>
      </form>
      {showResult && (
        <div className="result" role="status">
          <h3>{ANSWER[check.verdict]}</h3>
          <p>{check.message}</p>
          {check.verdict !== 'no' && (
            <>
              <Groups groups={check.groups} />
              <button className="button" disabled={busy} onClick={() => act('choose', { option: 'custom' })}>Use this split</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** The items that do not fit in the playlist, or that the app does not understand. */
function ProblemSongs({ split }: { split: SplitView }) {
  const outliers = new Map(split.recommendation?.outliers.map((o) => [o.key, o.reason]));
  const list = split.songs.flatMap((song) => {
    const reason = song.problem
      ? PROBLEM[song.problem]
      : outliers.get(song.key) ??
        (song.profile && song.profile.confidence < CONFIDENCE_LIMIT
          ? `The app is not sure about this song (${percent(song.profile.confidence)}). You will decide in the review.`
          : undefined);
    return reason ? [{ song, reason }] : [];
  });
  if (list.length === 0) return null;
  return (
    <details className="note warn" open={list.length <= 5}>
      <summary>{plural(list.length, 'item')} without a clear place in a split</summary>
      <ul>
        {list.map(({ song, reason }) => <li key={song.key}><b>{song.title}</b>. {reason}</li>)}
      </ul>
    </details>
  );
}

// --- Step 3: review ---

function Review({ split, act, busy }: PartProps) {
  const groups = split.plan!.groups;
  const open = split.songs.filter(needsDecision);
  const isOpen = new Set(open.map((s) => s.key));
  const settled = split.songs.filter((s) => !isOpen.has(s.key) && s.problem !== 'unavailable');
  const included = settled.filter((s) => s.assignment?.groupId);
  const leftOut = settled.filter((s) => !s.assignment?.groupId);
  const used = groups.filter((g) => included.some((s) => s.assignment!.groupId === g.id));
  const units = (included.length + used.length) * 50;
  const assign = (keys: string[], groupId: string | null) => act('assign', { keys, groupId });

  return (
    <>
      {open.length > 0 && (
        <section>
          <div className="heading">
            <h2>{plural(open.length, 'song')} {open.length === 1 ? 'needs' : 'need'} your decision</h2>
            <button className="button small quiet" disabled={busy} onClick={() => assign(open.map((s) => s.key), null)}>
              Leave out {open.length === 1 ? 'this song' : `all ${open.length} songs`}
            </button>
          </div>
          <p className="muted">The app is less than {percent(CONFIDENCE_LIMIT)} sure about these songs. Select a sub-playlist for each one.</p>
          <ul className="decide">
            {open.map((song) => <Decide key={song.key} song={song} groups={groups} busy={busy} assign={assign} />)}
          </ul>
        </section>
      )}

      <section>
        <h2>Sub-playlists</h2>
        <div className="columns">
          {groups.map((group) => (
            <GroupColumn key={group.id} group={group} groups={groups} busy={busy} assign={assign}
              rename={(name) => act('rename', { groupId: group.id, name })}
              songs={included.filter((s) => s.assignment!.groupId === group.id)} />
          ))}
        </div>
        {leftOut.length > 0 && (
          <details className="card">
            <summary>{plural(leftOut.length, 'song')} left out</summary>
            <SongList songs={leftOut} groups={groups} busy={busy} assign={assign} />
          </details>
        )}
      </section>

      <footer className="confirm">
        <div>
          <b>{plural(used.length, 'new private playlist')} with {plural(included.length, 'song')}</b>
          {open.length > 0 && <span> Decide about {plural(open.length, 'more song')} first.</span>}
          {split.service === 'youtube' && units > 10_000 && (
            <span> YouTube permits approximately 200 songs each day, so this takes approximately {Math.ceil(units / 10_000)} days. The app continues automatically.</span>
          )}
        </div>
        <div className="actions">
          <button className="button quiet" disabled={busy} onClick={() => {
            if (confirm('Go back? This deletes the decisions that you made in this review.')) act('back');
          }}>Select a different split</button>
          <button className="button" disabled={busy || open.length > 0 || included.length === 0} onClick={() => act('write')}>
            Create in {SERVICE[split.service]}
          </button>
        </div>
      </footer>
    </>
  );
}

type Assign = (keys: string[], groupId: string | null) => void;

function Decide({ song, groups, busy, assign }: { song: Song; groups: Group[]; busy: boolean; assign: Assign }) {
  const a = song.assignment;
  const guess = groups.find((g) => g.id === a?.groupId);
  return (
    <li className="card">
      <SongName song={song} />
      <p>
        {song.problem ? PROBLEM[song.problem] : song.profile?.summary}{' '}
        {a && !song.problem && (guess
          ? `The best guess is "${guess.name}" with ${percent(a.confidence)} confidence. ${a.reason}`
          : `No sub-playlist fits. ${a.reason}`)}
      </p>
      <Sources song={song} />
      <div className="choices">
        {groups.map((g) => (
          <button key={g.id} disabled={busy} onClick={() => assign([song.key], g.id)}>
            <i className="dot" style={{ background: groupColor(groups, g.id) }} />{g.name}
          </button>
        ))}
        <button disabled={busy} onClick={() => assign([song.key], null)}>Leave out</button>
      </div>
    </li>
  );
}

function GroupColumn({ group, groups, songs, busy, assign, rename }: {
  group: Group; groups: Group[]; songs: Song[]; busy: boolean; assign: Assign; rename: (name: string) => void;
}) {
  return (
    <section className="card column" style={{ borderTopColor: groupColor(groups, group.id) }}>
      <input key={group.name} className="name" defaultValue={group.name} maxLength={60} aria-label="Name of the sub-playlist"
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={(e) => {
          const name = e.target.value.trim();
          if (!name) e.target.value = group.name;
          else if (name !== group.name) rename(name);
        }} />
      <p className="muted">{songs.length === 0 ? 'Empty. The app does not create this playlist.' : plural(songs.length, 'song')}</p>
      <SongList songs={songs} groups={groups} busy={busy} assign={assign} />
    </section>
  );
}

function SongList({ songs, groups, busy, assign }: { songs: Song[]; groups: Group[]; busy: boolean; assign: Assign }) {
  return (
    <ul className="songs">
      {songs.map((song) => (
        <li key={song.key}>
          <details>
            <summary><SongName song={song} /></summary>
            <p>{song.problem ? PROBLEM[song.problem] : song.profile?.summary}</p>
            {song.assignment && (
              <p className="muted">
                {song.assignment.reason}
                {song.assignment.by === 'ai' && ` Confidence: ${percent(song.assignment.confidence)}.`}
              </p>
            )}
            <Sources song={song} />
          </details>
          <select aria-label={`Move ${song.title}`} disabled={busy} value={song.assignment?.groupId ?? ''}
            onChange={(e) => assign([song.key], e.target.value || null)}>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            <option value="">Leave out</option>
          </select>
        </li>
      ))}
    </ul>
  );
}

const SongName = ({ song }: { song: Song }) => (
  <span className="song"><b>{song.title}</b>{song.artist && <span className="muted">{song.artist}</span>}</span>
);

function Sources({ song }: { song: Song }) {
  const sources = song.profile?.sources ?? (song.url ? [{ label: 'Open the song', url: song.url }] : []);
  if (sources.length === 0) return null;
  return (
    <p className="sources">
      {sources.map((s) => s.url
        ? <a key={s.label + s.url} href={s.url} target="_blank" rel="noreferrer">{s.label}</a>
        : <span key={s.label}>{s.label}</span>)}
    </p>
  );
}

// --- Step 4: the result ---

function Done({ split }: { split: SplitView }) {
  const groups = split.plan!.groups;
  const failed = split.songs.filter((s) => s.writeError);
  const leftOut = split.songs.filter((s) => !s.written && !s.writeError);
  return (
    <section>
      <h2>Your new playlists are ready</h2>
      <ul className="rows">
        {groups.filter((g) => g.playlistUrl).map((g) => (
          <li key={g.id}>
            <i className="dot" style={{ background: groupColor(groups, g.id) }} />
            <b className="grow">{g.name}</b>
            <span className="muted">{plural(split.songs.filter((s) => s.written && s.assignment?.groupId === g.id).length, 'song')}</span>
            <a className="button small" href={g.playlistUrl} target="_blank" rel="noreferrer">Open in {SERVICE[split.service]}</a>
          </li>
        ))}
      </ul>
      <p className="muted">The new playlists are private. The original playlist did not change.</p>
      {failed.length > 0 && (
        <div className="note bad">
          {SERVICE[split.service]} did not accept {plural(failed.length, 'song')}:
          <ul>{failed.map((s) => <li key={s.key}><b>{s.title}</b>. {s.writeError}</li>)}</ul>
        </div>
      )}
      {leftOut.length > 0 && (
        <details className="note">
          <summary>{plural(leftOut.length, 'song')} not in a new playlist</summary>
          <ul>{leftOut.map((s) => <li key={s.key}><b>{s.title}</b>. {s.problem ? PROBLEM[s.problem] : 'You left this song out.'}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
