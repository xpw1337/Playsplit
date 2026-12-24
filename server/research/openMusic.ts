import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../config.ts';
import { sha256 } from '../crypto.ts';
import type { Cache } from '../db.ts';
import { ApiError, requestJson } from '../http.ts';
import type { Source } from '../../shared/types.ts';
import { Lastfm, type LastfmSong } from './lastfm.ts';
import { artistSimilarity, cleanTitle, normalize, similarity } from './text.ts';

const MUSICBRAINZ = 'https://musicbrainz.org/ws/2';
const KEEP_DAYS = 30;
/** With this number of song tags, the less exact artist tags add nothing. */
const ENOUGH_TAGS = 3;
/** With Last.fm as the second source, the app does not wait long for a busy MusicBrainz. */
const SHORT_ATTEMPTS = 4;
/** After some songs in sequence without an answer, use only Last.fm for a short time. */
const REST_AFTER = 3;
const REST_MS = 60_000;

/** A song as the open music databases describe it. */
export interface OpenSong {
  /** Unique for each song in its database, for example "mb:..." or "lastfm:...". */
  id: string;
  title: string;
  artist: string;
  /** The year of the oldest version, not of a remaster or a compilation. */
  year?: string | undefined;
  /** Tags of the song itself. */
  tags: string[];
  /** Tags of the artist. These are less exact than the song tags. */
  artistTags: string[];
  artistCountry?: string | undefined;
  /** A short text about the song from Last.fm. */
  about?: string | undefined;
  sources: Source[];
}

export interface SongQuery {
  title: string;
  artist: string;
  isrc?: string | undefined;
  durationMs?: number | undefined;
}

interface Tag {
  name: string;
  count: number;
}
interface Recording {
  id: string;
  title: string;
  length?: number | null;
  'artist-credit'?: { name?: string; joinphrase?: string; artist?: { id: string; name: string } }[];
  'first-release-date'?: string;
  tags?: Tag[];
}
interface Artist {
  country?: string | null;
  genres?: Tag[];
  tags?: Tag[];
}

const topTags = (tags: Tag[] = [], count = 10) =>
  tags.filter((t) => t.count > 0).sort((a, b) => b.count - a.count).slice(0, count).map((t) => t.name);

const phrase = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;

const creditOf = (r: Recording) =>
  (r['artist-credit'] ?? []).map((c) => (c.name ?? c.artist?.name ?? '') + (c.joinphrase ?? '')).join('');

/** The first artist is sufficient. A list of all artists finds fewer entries. */
const firstArtist = (query: SongQuery) => query.artist.split(',')[0]!.trim();

const lastfmSource = (song: LastfmSong): Source => ({ label: 'Last.fm', url: song.url });

/** Finds songs in MusicBrainz. Last.fm is the second source, if there is a key. */
export class OpenMusic {
  #config: Config;
  #cache: Cache;
  #lastfm: Lastfm | undefined;
  #turn: Promise<unknown> = Promise.resolve();
  #intervalMs: number;
  #artists = new Map<string, Promise<Artist | undefined>>();
  #busyInSequence = 0;
  #restUntil = 0;

  constructor(config: Config, cache: Cache, intervalMs = 1100) {
    this.#config = config;
    this.#cache = cache;
    this.#lastfm = config.lastfmKey ? new Lastfm(config.lastfmKey) : undefined;
    this.#intervalMs = intervalMs;
  }

  /**
   * Finds the song for one of the possible names. Returns null if no database
   * has a good match. Throws an error if MusicBrainz stays busy and Last.fm
   * does not have the song. `attempts` is the maximum number of tries for each
   * MusicBrainz request.
   */
  async find(guesses: SongQuery[], attempts: number): Promise<OpenSong | null> {
    if (guesses.length === 0) return null;
    const names = guesses.map((q) => [q.isrc ?? '', normalize(q.artist), normalize(q.title)].join('|'));
    const key = `song:${this.#lastfm ? 'lastfm:' : ''}${sha256(names.join('||'))}`;
    const saved = this.#cache.get<OpenSong | null>(key);
    if (saved !== undefined) return saved;

    const first = this.#lastfm ? Math.min(attempts, SHORT_ATTEMPTS) : attempts;
    let { song, busy } = await this.#findInMusicBrainz(guesses, this.#isResting() ? 0 : first);
    if (!song) song = await this.#findInLastfm(guesses);
    // Last.fm does not have the song, so MusicBrainz is the only hope. Use the other attempts.
    if (!song && busy && attempts > first) {
      ({ song, busy } = await this.#findInMusicBrainz(guesses, attempts - first));
    }
    if (!song && busy) throw busy;
    // If MusicBrainz was busy, ask it again after some days. Its data is more complete.
    this.#cache.set(key, song, song && !busy ? KEEP_DAYS : 3);
    return song;
  }

  /** True if a busy MusicBrainz is not a reason to stop the research. */
  get hasSecondSource(): boolean {
    return this.#lastfm !== undefined;
  }

  #isResting(): boolean {
    return this.#lastfm !== undefined && Date.now() < this.#restUntil;
  }

  async #findInMusicBrainz(
    guesses: SongQuery[], attempts: number,
  ): Promise<{ song: OpenSong | null; busy?: ApiError }> {
    if (attempts === 0) return { song: null, busy: new ApiError('MusicBrainz', 503, 'busy', 'MusicBrainz is busy.') };
    try {
      for (const query of guesses) {
        const match = await this.#search(query, attempts);
        this.#busyInSequence = 0;
        if (match) return { song: await this.#describe(match) };
      }
      return { song: null };
    } catch (error) {
      if (!(error instanceof ApiError) || error.service !== 'MusicBrainz') throw error;
      if (++this.#busyInSequence >= REST_AFTER) {
        this.#busyInSequence = 0;
        this.#restUntil = Date.now() + REST_MS;
      }
      return { song: null, busy: error };
    }
  }

  async #findInLastfm(guesses: SongQuery[]): Promise<OpenSong | null> {
    const lastfm = this.#lastfm;
    if (!lastfm) return null;
    const found = await Promise.all(guesses.map((q) =>
      q.artist ? lastfm.song(cleanTitle(q.title), firstArtist(q)) : undefined));
    // Last.fm also has songs with the title and the artist in the wrong positions.
    // The correct entry has more listeners.
    const best = found.filter((song) => song !== undefined).sort((a, b) => b.listeners - a.listeners)[0];
    if (!best) return null;
    return {
      id: `lastfm:${sha256(`${normalize(best.artist)}|${normalize(best.title)}`)}`,
      title: best.title,
      artist: best.artist,
      tags: best.tags,
      artistTags: best.tags.length < ENOUGH_TAGS ? await lastfm.artistTags(best.artist) : [],
      about: best.about,
      sources: [lastfmSource(best)],
    };
  }

  async #search(query: SongQuery, attempts: number): Promise<Match | null> {
    const title = cleanTitle(query.title);
    if (query.artist) {
      const found = await this.#recordings(
        `recording:${phrase(title)} AND artist:${phrase(firstArtist(query))}`, attempts,
      );
      const match = pickBest(found, { ...query, title }, 0.75);
      if (match) return match;
    }
    if (query.isrc && /^[A-Za-z0-9]{12}$/.test(query.isrc)) {
      // The recording code finds a song that has a different spelling in MusicBrainz.
      return pickBest(await this.#recordings(`isrc:${query.isrc}`, attempts), { ...query, title }, 0.5);
    }
    return null;
  }

  async #recordings(query: string, attempts: number): Promise<Recording[]> {
    const params = { query, limit: '100' };
    const answer = await this.#musicBrainz<{ recordings?: Recording[] }>('recording', params, attempts);
    return answer.recordings ?? [];
  }

  async #describe({ recording, year, tags: songTags }: Match): Promise<OpenSong> {
    const credit = recording['artist-credit']?.[0]?.artist;
    const extra = await this.#lastfm?.song(cleanTitle(recording.title), credit?.name ?? creditOf(recording));
    const tags = [...new Set([...(extra?.tags ?? []), ...songTags])];
    const artist = credit && tags.length < ENOUGH_TAGS ? await this.#artist(credit.id) : undefined;
    return {
      id: `mb:${recording.id}`,
      title: recording.title,
      artist: creditOf(recording),
      year,
      tags,
      artistTags: artist ? [...new Set([...topTags(artist.genres, 6), ...topTags(artist.tags, 6)])] : [],
      artistCountry: artist?.country ?? undefined,
      about: extra?.about,
      sources: [
        { label: 'MusicBrainz', url: `https://musicbrainz.org/recording/${recording.id}` },
        ...(extra ? [lastfmSource(extra)] : []),
      ],
    };
  }

  /** Songs of the same artist, at the same time, use one request. */
  #artist(id: string): Promise<Artist | undefined> {
    let running = this.#artists.get(id);
    if (!running) {
      running = this.#loadArtist(id).finally(() => this.#artists.delete(id));
      this.#artists.set(id, running);
    }
    return running;
  }

  /** The artist data is only an addition, so a busy MusicBrainz does not stop the song. */
  async #loadArtist(id: string): Promise<Artist | undefined> {
    const key = `artist:${id}`;
    const saved = this.#cache.get<Artist>(key);
    if (saved) return saved;
    try {
      const { country, genres, tags } = await this.#musicBrainz<Artist>(
        `artist/${id}`, { inc: 'genres+tags' }, SHORT_ATTEMPTS,
      );
      const artist: Artist = { country: country ?? null, genres: genres ?? [], tags: tags ?? [] };
      this.#cache.set(key, artist, KEEP_DAYS);
      return artist;
    } catch (error) {
      if (error instanceof ApiError) return undefined;
      throw error;
    }
  }

  /**
   * MusicBrainz permits one request each second, but an answer can take some
   * seconds. The queue thus controls the start of each request, also for retries.
   *
   * "Busy" (503) usually refers to all users of MusicBrainz together, so a much
   * longer wait does not help. The queue keeps the retries at a polite rate.
   */
  async #musicBrainz<T>(path: string, params: Record<string, string>, attempts: number): Promise<T> {
    // MusicBrainz reads "+" in "inc" as a separator, so it must not become %2B.
    const search = new URLSearchParams({ ...params, fmt: 'json' }).toString().replaceAll('%2B', '+');
    const contact = this.#config.musicBrainzContact;
    for (let attempt = 0; ; attempt++) {
      const turn = this.#turn;
      this.#turn = turn.then(() => sleep(this.#intervalMs));
      await turn;
      try {
        return await requestJson<T>('MusicBrainz', `${MUSICBRAINZ}/${path}?${search}`, {
          headers: { 'User-Agent': contact ? `Playsplit/2.0 ( ${contact} )` : 'PlaylistSplitter/2.0' },
          timeoutMs: 30_000,
          retries: 0,
        });
      } catch (error) {
        if (!(error instanceof ApiError) || !error.temporary || attempt + 1 >= attempts) throw error;
        await sleep(Math.min(error.retryAfterMs ?? this.#intervalMs, 30_000));
      }
    }
  }
}

export interface Match {
  recording: Recording;
  year: string | undefined;
  tags: string[];
}

/**
 * Selects the entry that agrees best with the title, the artist and the duration.
 *
 * MusicBrainz has many entries for a known song: the original, remasters, live
 * versions. One entry often has no tags or a late date. The year and the tags
 * thus come from all entries with the same name.
 */
export function pickBest(recordings: Recording[], query: SongQuery, minimum: number): Match | null {
  let best: Recording | undefined;
  let bestScore = 0;
  const same: Recording[] = [];
  for (const recording of recordings) {
    const title = Math.max(
      similarity(cleanTitle(recording.title), query.title),
      similarity(recording.title, query.title),
    );
    const artist = query.artist ? artistSimilarity(creditOf(recording), query.artist) : 0;
    if (title < minimum || artist < minimum) continue;
    if (title > 0.9 && artist > 0.9) same.push(recording);
    const difference = recording.length && query.durationMs
      ? Math.abs(recording.length - query.durationMs) / 1000
      : 15;
    const score = title + artist - Math.min(difference, 60) / 200;
    if (score > bestScore) {
      best = recording;
      bestScore = score;
    }
  }
  if (!best) return null;
  if (!same.includes(best)) same.push(best);

  const counts = new Map<string, number>();
  for (const tag of same.flatMap((r) => r.tags ?? [])) {
    counts.set(tag.name, (counts.get(tag.name) ?? 0) + tag.count);
  }
  return {
    recording: best,
    year: same.flatMap((r) => r['first-release-date']?.slice(0, 4) || []).sort()[0],
    tags: topTags([...counts].map(([name, count]) => ({ name, count }))),
  };
}
