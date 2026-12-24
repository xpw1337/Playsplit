import { needsDecision, type SplitView } from '../shared/types.ts';
import { groupStyle } from './ui.tsx';

/** More songs than this would load too many images. */
const MAX_COVERS = 150;

interface RunProps {
  count: number;
  kind?: 'open' | 'out';
  /** The number of the sub-playlist, for its color. */
  group?: number;
}

/** Some spines with one color: a sub-playlist, the open decisions, or the songs that are not included. */
export const Run = ({ count, kind, group }: RunProps) =>
  count === 0 ? null : (
    <span className={`run ${kind ?? ''}`} style={{ flexGrow: count, ...(group !== undefined && groupStyle(group)) }}>
      {Array.from({ length: count }, (_, i) => <i key={i} />)}
    </span>
  );

/**
 * The playlist as a shelf: one spine for each song.
 * Before the split, the spines show the covers. After it, they show the sub-playlists.
 */
export function Shelf({ split, revealed = Infinity }: { split: SplitView; revealed?: number }) {
  const { songs, plan } = split;
  if (!plan || songs.every((s) => !s.assignment)) {
    const covers = songs.length <= MAX_COVERS;
    return (
      <div className="shelf" aria-hidden="true">
        <span className="run covers" data-dense={songs.length > MAX_COVERS || undefined}>
          {songs.map((song, i) => (
            <i key={song.key} className={i < revealed ? 'known' : ''}
              style={covers && i < revealed && song.image ? { backgroundImage: `url(${JSON.stringify(song.image)})` } : undefined} />
          ))}
        </span>
      </div>
    );
  }
  const open = songs.filter(needsDecision).length;
  const sizes = plan.groups.map((g) =>
    songs.filter((s) => s.assignment?.groupId === g.id && s.problem !== 'unavailable' && !needsDecision(s)).length);
  const out = songs.length - open - sizes.reduce((sum, n) => sum + n, 0);
  return (
    <div className="shelf" aria-hidden="true">
      <Run count={open} kind="open" />
      {sizes.map((count, i) => <Run key={plan.groups[i]!.id} count={count} group={i} />)}
      <Run count={out} kind="out" />
    </div>
  );
}
