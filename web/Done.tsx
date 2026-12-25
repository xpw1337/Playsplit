import type { RefObject } from 'react';
import type { Song, SplitView } from '../shared/types.ts';
import { Shelf } from './Shelf.tsx';
import { Cover, groupStyle, inGroup, nameOf, plural, PROBLEM, SERVICE } from './ui.tsx';

function whyMissing(song: Song): string {
  if (song.problem) return PROBLEM[song.problem];
  if (song.assignment?.by === 'user') return 'You left this song out.';
  return song.assignment?.reason || PROBLEM.not_analyzed;
}

export function Done({ split, heading }: { split: SplitView; heading: RefObject<HTMLHeadingElement | null> }) {
  const made = split.plan!.groups.map((group, index) => ({ group, index, songs: inGroup(split, group).filter((s) => s.written) }))
    .filter(({ group }) => group.playlistUrl);
  const refused = split.songs.filter((s) => s.writeError);
  const missing = split.songs.filter((s) => !s.written && !s.writeError);
  const service = SERVICE[split.service];
  return (
    <article className="done">
      <a className="backlink" href="#/">Your playlists</a>
      <h1 ref={heading} tabIndex={-1}>
        {made.length === 1 ? 'Your new playlist is ready' : `Your ${made.length} new playlists are ready`}
      </h1>
      <p className="lead">
        They are in your {service} account, and only you can see them.
        Your original playlist, <a href={split.playlistUrl} target="_blank" rel="noreferrer">{split.playlistName}</a>, did not change.
      </p>
      <Shelf split={split} />
      <ul className="results">
        {made.map(({ group, index, songs }) => (
          <li key={group.id} style={groupStyle(index)}>
            <a href={group.playlistUrl} target="_blank" rel="noreferrer">
              <b>{group.name}</b>
              <span>{plural(songs.length, 'song')}</span>
              <span className="covers">{songs.slice(0, 5).map((s) => <Cover key={s.key} src={s.image} />)}</span>
              <span className="open">Open in {service}</span>
            </a>
          </li>
        ))}
      </ul>
      <p><a className="button primary" href="#/">Split another playlist</a></p>
      {refused.length > 0 && (
        <div className="note bad">
          {service} did not accept {plural(refused.length, 'song')}:
          <ul>{refused.map((s) => <li key={s.key}><b>{nameOf(s)}</b>. {s.writeError}</li>)}</ul>
        </div>
      )}
      {missing.length > 0 && (
        <details className="note plain" open={missing.length <= 5}>
          <summary>{plural(missing.length, 'item')} not included</summary>
          <ul>
            {missing.map((s) => (
              <li key={s.key}><b>{nameOf(s)}</b>. {whyMissing(s)}</li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
