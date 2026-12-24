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

/** A part of the shelf with its name and number below it. */
const Block = ({ name, ...run }: RunProps & { name: string }) =>
  run.count === 0 ? null : (
    <div className="block" style={{ flexGrow: run.count }}>
      <Run {...run} />
      <span className="block-name">{name} <b>{run.count}</b></span>
    </div>
  );

/** The songs before the split: one spine for each song, with its cover when the app knows it. */
export function Covers({ split, revealed = Infinity }: { split: SplitView; revealed?: number }) {
  const { songs } = split;
  const images = songs.length <= MAX_COVERS;
  return (
    <div className="shelf" aria-hidden="true">
      <span className="run covers" data-dense={!images || undefined}>
        {songs.map((song, i) => (
          <i key={song.key} className={i < revealed ? 'known' : ''}
            style={images && i < revealed && song.image ? { backgroundImage: `url(${JSON.stringify(song.image)})` } : undefined} />
        ))}
      </span>
    </div>
  );
}

/** The songs after the split: one spine for each song, in the color of its sub-playlist. */
export function Shelf({ split }: { split: SplitView }) {
  const { songs, plan } = split;
  const open = songs.filter(needsDecision).length;
  const sizes = plan!.groups.map((g) =>
    songs.filter((s) => s.assignment?.groupId === g.id && s.problem !== 'unavailable' && !needsDecision(s)).length);
  const out = songs.length - open - sizes.reduce((sum, n) => sum + n, 0);
  const blocks: (RunProps & { name: string })[] = [
    { name: 'To decide', count: open, kind: 'open' },
    ...sizes.map((count, group) => ({ name: plan!.groups[group]!.name, count, group })),
    { name: 'Not included', count: out, kind: 'out' },
  ];
  return (
    <>
      <div className="shelf named" aria-hidden="true">{blocks.map((block, i) => <Block key={i} {...block} />)}</div>
      {/* A phone has no space for the names below the blocks. */}
      <ul className="legend names">
        {blocks.filter((b) => b.count > 0).map((b, i) => (
          <li key={i} style={b.group !== undefined ? groupStyle(b.group) : undefined}><i className={`dot ${b.kind ?? ''}`} />{b.name} <b>{b.count}</b></li>
        ))}
      </ul>
    </>
  );
}
