import { needsDecision, type Group, type Song } from '../shared/types.ts';

/** A color always means a sub-playlist. The rest of the page has no strong colors. */
export const groupColor = (groups: Group[], id: string | null | undefined) => {
  const index = groups.findIndex((g) => g.id === id);
  return index < 0 ? undefined : `var(--group-${(index % 8) + 1})`;
};

interface Props {
  songs: Song[];
  groups?: Group[] | undefined;
  /** During the research: how many songs are complete. */
  done?: number | undefined;
}

/** One thin bar for each song. The bars get the color of their sub-playlist. */
export function Strip({ songs, groups = [], done }: Props) {
  const order = new Map(groups.map((g, i) => [g.id, i]));
  // A song that needs a decision gets no color, because the AI only guesses.
  const groupOf = (song: Song) => (needsDecision(song) ? undefined : song.assignment?.groupId);
  const rank = (song: Song) => order.get(groupOf(song) ?? '') ?? groups.length;
  const bars = groups.length ? [...songs].sort((a, b) => rank(a) - rank(b)) : songs;
  const assigned = songs.filter(groupOf).length;
  const label = groups.length
    ? `${assigned} of ${songs.length} songs are in a sub-playlist.`
    : `${songs.length} songs in the playlist.`;
  return (
    <div className="strip" role="img" aria-label={label} data-dense={songs.length > 150 || undefined}>
      {bars.map((song, index) => {
        const color = groupColor(groups, groupOf(song));
        const known = song.profile || (done !== undefined && index < done);
        return (
          <span
            key={song.key}
            className={color ? 'bar' : song.problem ? 'bar problem' : known ? 'bar known' : 'bar'}
            style={color ? { background: color } : undefined}
            title={song.title}
          />
        );
      })}
    </div>
  );
}
