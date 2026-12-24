import { ApiError, requestJson } from '../http.ts';
import { artistSimilarity, cleanTitle, similarity } from './text.ts';

const API = 'https://ws.audioscrobbler.com/2.0/';
const NOT_FOUND = '6';
/** Wrong key, stopped key, or no permission. */
const KEY_ERRORS = ['4', '10', '26'];

export interface LastfmSong {
  title: string;
  artist: string;
  url?: string | undefined;
  tags: string[];
  /** A short text about the song. People write these texts. */
  about?: string | undefined;
  listeners: number;
}

interface TagList {
  // Last.fm sends one object, a list, or an empty text.
  tag?: { name: string; count?: number }[] | { name: string; count?: number };
}
interface TrackInfo {
  track?: {
    name?: string;
    url?: string;
    listeners?: string;
    artist?: { name?: string };
    toptags?: TagList | '';
    wiki?: { summary?: string };
  };
}

const tagNames = (list: TagList | '' | undefined, count: number): string[] =>
  [(list || {}).tag ?? []].flat()
    .filter((t) => t.count === undefined || t.count >= 5)
    .slice(0, count)
    .map((t) => t.name.toLowerCase());

/** Removes the HTML and the "Read more on Last.fm" link. */
export function cleanAbout(html = ''): string | undefined {
  const text = html
    .replace(/<a\b[^>]*>\s*Read more on Last\.fm\s*<\/a>\.?/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, 600) : undefined;
}

export class Lastfm {
  #key: string;

  constructor(key: string) {
    this.#key = key;
  }

  /**
   * Returns undefined if Last.fm does not know the song or does not answer.
   * Throws an error only if the key is wrong, because the owner must correct that.
   */
  async #call<T>(params: Record<string, string>): Promise<T | undefined> {
    const search = new URLSearchParams({ ...params, autocorrect: '1', api_key: this.#key, format: 'json' });
    try {
      const answer = await requestJson<T & { error?: number; message?: string }>('Last.fm', `${API}?${search}`, { retries: 1 });
      // Last.fm can send an error with the HTTP status 200.
      if (answer.error) throw new ApiError('Last.fm', 400, String(answer.error), answer.message ?? '');
      return answer;
    } catch (error) {
      if (!(error instanceof ApiError) || KEY_ERRORS.includes(error.reason)) throw error;
      if (error.reason !== NOT_FOUND) console.warn(`Last.fm: ${error.message}`);
      return undefined;
    }
  }

  async song(title: string, artist: string): Promise<LastfmSong | undefined> {
    const answer = await this.#call<TrackInfo>({ method: 'track.getInfo', track: title, artist });
    const track = answer?.track;
    const name = track?.name;
    const by = track?.artist?.name;
    // "autocorrect" can select a different song, so compare the names.
    if (!name || !by || artistSimilarity(by, artist) < 0.75) return undefined;
    if (Math.max(similarity(name, title), similarity(cleanTitle(name), title)) < 0.75) return undefined;
    return {
      title: name,
      artist: by,
      url: track.url && /^https?:\/\//.test(track.url) ? track.url : undefined,
      tags: tagNames(track.toptags, 10),
      about: cleanAbout(track.wiki?.summary),
      listeners: Number(track.listeners) || 0,
    };
  }

  async artistTags(artist: string): Promise<string[]> {
    const answer = await this.#call<{ toptags?: TagList }>({ method: 'artist.getTopTags', artist });
    return tagNames(answer?.toptags, 6);
  }
}
