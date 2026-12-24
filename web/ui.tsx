import { useEffect, useState, type CSSProperties, type RefObject } from 'react';
import type { Group, ServiceName, Song, SongProblem, SplitView } from '../shared/types.ts';

export const SERVICE: Record<ServiceName, string> = { youtube: 'YouTube', spotify: 'Spotify' };

export const PROBLEM: Record<SongProblem, string> = {
  unavailable: 'It is deleted, private or a local file, so the app cannot add it to a playlist.',
  no_match: 'The music databases do not have this song, so the app knows nothing about it.',
  not_music: 'This is not a song.',
  not_analyzed: 'The AI gave no answer for this song.',
};

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
export const percent = (value: number) => `${Math.floor(value * 100)}%`;
export const shortDate = (time: number) => new Date(time).toLocaleDateString([], { day: 'numeric', month: 'short' });
export const dateAndTime = (time: number) =>
  new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A strong color always means a sub-playlist. Yellow means that the user must do something. */
export const groupStyle = (index: number) => ({ '--g': `var(--group-${(index % 8) + 1})` }) as CSSProperties;

export const nameOf = (song: Song) => (song.artist ? `${song.artist}: ${song.title}` : song.title);

/** One line that explains the number of items. It is the same on each step. */
export function describeItems(split: SplitView): string {
  const count = (problem: SongProblem) => split.songs.filter((s) => s.problem === problem).length;
  const gone = count('unavailable');
  const other = count('not_music');
  const parts = [
    plural(split.songs.length - gone - other, 'song'),
    other && `${other} not a song`,
    split.duplicates && `${split.duplicates} repeated`,
    gone && `${gone} not available`,
  ].filter(Boolean);
  const total = split.songs.length + split.duplicates;
  return parts.length === 1 ? String(parts[0]) : `${total} items: ${parts.join(', ')}`;
}

export const inGroup = (split: SplitView, group: Group) =>
  split.songs.filter((s) => s.assignment?.groupId === group.id && s.problem !== 'unavailable');

/** Like useState, but the value stays after a reload of the page. `valid` refuses old values. */
export function useStored<T extends string>(key: string, first: T, valid: (value: string) => boolean) {
  const [value, setValue] = useState<T>(() => {
    const saved = sessionStorage.getItem(key);
    return saved !== null && valid(saved) ? (saved as T) : first;
  });
  return [value, (next: T) => { sessionStorage.setItem(key, next); setValue(next); }] as const;
}

/** The "/" key moves the focus to the search field. */
export function useSlashKey(field: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key !== '/' || event.ctrlKey || event.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      event.preventDefault();
      field.current?.focus();
    };
    addEventListener('keydown', listen);
    return () => removeEventListener('keydown', listen);
  }, [field]);
}

export const Cover = ({ src }: { src?: string | undefined }) =>
  src ? <img className="cover" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="cover" />;

export function ServiceIcon({ service }: { service: ServiceName }) {
  return service === 'youtube' ? (
    <svg className="service" viewBox="0 0 24 24" role="img" aria-label="YouTube">
      <rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#f03" />
      <path d="M10 8.7v6.6l5.7-3.3z" fill="#fff" />
    </svg>
  ) : (
    <svg className="service" viewBox="0 0 24 24" role="img" aria-label="Spotify">
      <circle cx="12" cy="12" r="11" fill="#1ed760" />
      <path d="M6.2 9.2c3.9-1.1 8-.8 11.4 1M6.8 12.5c3.2-.9 6.5-.6 9.3.9M7.4 15.6c2.5-.6 5-.4 7.2.8" fill="none" stroke="#111" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export const Logo = () => (
  <a className="logo" href="#/"><span aria-hidden="true"><i /><i /><i /></span>Playsplit</a>
);
