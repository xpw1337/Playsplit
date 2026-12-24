import { MADE_BY, type PlaylistSummary } from '../../shared/types.ts';
import { requestJson, type RequestOptions } from '../http.ts';
import type { MusicService, Track } from './types.ts';

const API = 'https://api.spotify.com/v1';

interface Page<T> {
  items?: (T | null)[];
  next?: string | null;
}
interface Playlist {
  id: string;
  name?: string;
  description?: string | null;
  images?: { url: string }[] | null;
  external_urls?: { spotify?: string };
  // Spotify changed the name of "tracks" to "items" in February 2026.
  items?: { total?: number };
  tracks?: { total?: number };
}
interface PlayableItem {
  type?: 'track' | 'episode';
  uri: string;
  name?: string;
  duration_ms?: number;
  is_local?: boolean;
  artists?: { name?: string }[];
  show?: { name?: string };
  album?: { images?: { url: string }[] };
  images?: { url: string }[];
  external_ids?: { isrc?: string };
  external_urls?: { spotify?: string };
}
interface PlaylistEntry {
  is_local?: boolean;
  item?: PlayableItem | null;
  track?: PlayableItem | null;
}

function call<T>(token: string, url: string, options: RequestOptions = {}) {
  return requestJson<T>('Spotify', url, { ...options, headers: { Authorization: `Bearer ${token}` } });
}

async function listAll<T>(token: string, path: string): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += 50) {
    const page = await call<Page<T>>(token, `${API}${path}?limit=50&offset=${offset}`);
    const items = page.items ?? [];
    all.push(...items.filter((item) => item !== null));
    if (!page.next || items.length === 0) return all;
  }
}

const listEntries = (token: string, playlistId: string) =>
  listAll<PlaylistEntry>(token, `/playlists/${encodeURIComponent(playlistId)}/items`);

const playlistUrl = (p: Playlist) =>
  p.external_urls?.spotify ?? `https://open.spotify.com/playlist/${encodeURIComponent(p.id)}`;

export const spotify: MusicService = {
  maxBatch: 100,

  async getProfile(token) {
    const me = await call<{ id: string; display_name?: string | null; images?: { url: string }[] }>(token, `${API}/me`);
    return { externalId: me.id, name: me.display_name || me.id, image: me.images?.[0]?.url };
  },

  async listPlaylists(token) {
    const items = await listAll<Playlist>(token, '/me/playlists');
    return items.map((p): PlaylistSummary => ({
      id: p.id,
      name: p.name || 'Playlist with no name',
      songCount: p.items?.total ?? p.tracks?.total ?? 0,
      url: playlistUrl(p),
      image: p.images?.[0]?.url,
      made: p.description?.startsWith(MADE_BY),
    }));
  },

  async listTracks(token, playlistId) {
    const entries = await listEntries(token, playlistId);
    return entries.flatMap((entry): Track[] => {
      const item = entry.item ?? entry.track;
      if (!item) return [];
      const isEpisode = item.type === 'episode';
      const isLocal = Boolean(entry.is_local || item.is_local);
      return [{
        id: item.uri,
        title: item.name || 'Song with no title',
        artist: isEpisode
          ? item.show?.name ?? ''
          : (item.artists ?? []).flatMap((a) => a.name || []).join(', '),
        url: item.external_urls?.spotify ?? '',
        image: (item.album?.images ?? item.images)?.at(-1)?.url,
        durationMs: item.duration_ms,
        isrc: item.external_ids?.isrc,
        // The Spotify API cannot add local files to a playlist.
        available: !isLocal,
        notMusic: isEpisode,
      }];
    });
  },

  async listTrackIds(token, playlistId) {
    const entries = await listEntries(token, playlistId);
    return entries.flatMap((e) => (e.item ?? e.track)?.uri ?? []);
  },

  async createPlaylist(token, name, description) {
    const created = await call<Playlist>(token, `${API}/me/playlists`, {
      method: 'POST',
      retries: 0,
      json: { name, description, public: false },
    });
    return { id: created.id, url: playlistUrl(created) };
  },

  async findPlaylist(token, marker) {
    const items = await listAll<Playlist>(token, '/me/playlists');
    const found = items.find((p) => p.description?.includes(marker));
    return found && { id: found.id, url: playlistUrl(found) };
  },

  async addTracks(token, playlistId, trackIds) {
    await call(token, `${API}/playlists/${encodeURIComponent(playlistId)}/items`, {
      method: 'POST',
      retries: 0,
      json: { uris: trackIds },
    });
  },
};
