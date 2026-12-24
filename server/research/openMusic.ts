import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../config.ts';
import { sha256 } from '../crypto.ts';
import type { Cache } from '../db.ts';
import { ApiError, requestJson } from '../http.ts';
import { artistSimilarity, cleanTitle, normalize, similarity } from './text.ts';

const MUSICBRAINZ = 'https://musicbrainz.org/ws/2';
const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const KEEP_DAYS = 30;
/** With this number of song tags, the less exact artist tags add nothing. */
const ENOUGH_TAGS = 3;

/** A song as the open music databases describe it. */
export interface OpenSong {
  mbid: string;
  title: string;
  artist: string;
  /** The year of the oldest version, not of a remaster or a compilation. */
  year?: string | undefined;
  /** Tags of the song itself. */
  tags: string[];
  /** Tags of the artist. These are less exact than the song tags. */
  artistTags: string[];
  artistCountry?: string | undefined;
  hasLastfm: boolean;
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

/** Finds songs in MusicBrainz, and adds tags from Last.fm if there is a key. */
export class OpenMusic {
  #config: Config;
  #cache: Cache;
  #turn: Promise<unknown> = Promise.resolve();
  #intervalMs: number;
  #artists = new Map<string, Promise<Artist>>();

  constructor(config: Config, cache: Cache, intervalMs = 1100) {
    this.#config = config;
    this.#cache = cache;
    this.#intervalMs = intervalMs;
  }

  /**
   * Returns null if no entry is a good match. MusicBrainz frequently answers
   * that it is busy. `attempts` is the maximum number of tries for each request.
   */
  async find(query: SongQuery, attempts: number): Promise<OpenSong | null> {
    const key = `open:${this.#config.lastfmKey ? 'lastfm:' : ''}${sha256(
      [query.isrc ?? '', normalize(query.artist), normalize(query.title)].join('|'),
    )}`;
    const saved = this.#cache.get<OpenSong | null>(key);
    if (saved !== undefined) return saved;

    const match = await this.#search(query, attempts);
    const song = match && (await this.#describe(match, attempts));
    this.#cache.set(key, song, song ? KEEP_DAYS : 3);
    return song;
  }

  async #search(query: SongQuery, attempts: number): Promise<Match | null> {
    const title = cleanTitle(query.title);
    if (query.artist) {
      // The first artist is sufficient. A list of all artists finds fewer entries.
      const artist = query.artist.split(',')[0]!.trim();
      const found = await this.#recordings(`recording:${phrase(title)} AND artist:${phrase(artist)}`, attempts);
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

  async #describe({ recording, year, tags: songTags }: Match, attempts: number): Promise<OpenSong> {
    const credit = recording['artist-credit']?.[0]?.artist;
    const lastfm = await this.#lastfmTags(credit?.name ?? creditOf(recording), recording.title);
    const tags = [...new Set([...lastfm, ...songTags])];
    const artist = credit && tags.length < ENOUGH_TAGS ? await this.#artist(credit.id, attempts) : undefined;
    return {
      mbid: recording.id,
      title: recording.title,
      artist: creditOf(recording),
      year,
      tags,
      artistTags: artist ? [...new Set([...topTags(artist.genres, 6), ...topTags(artist.tags, 6)])] : [],
      artistCountry: artist?.country ?? undefined,
      hasLastfm: lastfm.length > 0,
    };
  }

  /** Songs of the same artist, at the same time, use one request. */
  #artist(id: string, attempts: number): Promise<Artist> {
    let running = this.#artists.get(id);
    if (!running) {
      running = this.#loadArtist(id, attempts).finally(() => this.#artists.delete(id));
      this.#artists.set(id, running);
    }
    return running;
  }

  async #loadArtist(id: string, attempts: number): Promise<Artist> {
    const key = `artist:${id}`;
    const saved = this.#cache.get<Artist>(key);
    if (saved) return saved;
    const { country, genres, tags } = await this.#musicBrainz<Artist>(
      `artist/${id}`, { inc: 'genres+tags' }, attempts,
    );
    const artist: Artist = { country: country ?? null, genres: genres ?? [], tags: tags ?? [] };
    this.#cache.set(key, artist, KEEP_DAYS);
    return artist;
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

  /** Last.fm only adds data. If it does not answer, the research continues. */
  async #lastfmTags(artist: string, track: string): Promise<string[]> {
    const key = this.#config.lastfmKey;
    if (!key || !artist) return [];
    const params = { method: 'track.getTopTags', artist, track, autocorrect: '1', api_key: key, format: 'json' };
    try {
      const answer = await requestJson<{ toptags?: { tag?: Tag[] } }>(
        'Last.fm', `${LASTFM}?${new URLSearchParams(params)}`, { retries: 1 },
      );
      return topTags((answer.toptags?.tag ?? []).filter((t) => t.count >= 5), 12).map((t) => t.toLowerCase());
    } catch (error) {
      if (error instanceof ApiError) return [];
      throw error;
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
