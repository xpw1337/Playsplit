import { MADE_BY, type PlaylistSummary } from '../../shared/types.ts';
import { ApiError, requestJson, type RequestOptions } from '../http.ts';
import type { MusicService, Track } from './types.ts';

const API = 'https://www.googleapis.com/youtube/v3';
const MUSIC_CATEGORY = '10';

interface Page<T> {
  items?: T[];
  nextPageToken?: string;
}
type Thumbnails = Record<string, { url?: string } | undefined>;
interface PlaylistItem {
  snippet?: { title?: string; description?: string; thumbnails?: Thumbnails };
  contentDetails?: { itemCount?: number };
  id: string;
}
interface PlaylistEntry {
  snippet?: {
    title?: string;
    thumbnails?: Thumbnails;
    videoOwnerChannelTitle?: string;
    resourceId?: { videoId?: string };
  };
}
interface Video {
  id: string;
  snippet?: { description?: string; tags?: string[]; categoryId?: string };
  contentDetails?: { duration?: string };
  topicDetails?: { topicCategories?: string[] };
}

function call<T>(token: string, path: string, params: Record<string, string>, options: RequestOptions = {}) {
  const url = `${API}/${path}?${new URLSearchParams(params)}`;
  return requestJson<T>('YouTube', url, { ...options, headers: { Authorization: `Bearer ${token}` } });
}

async function listAll<T>(token: string, path: string, params: Record<string, string>): Promise<T[]> {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await call<Page<T>>(token, path, {
      ...params,
      maxResults: '50',
      ...(pageToken && { pageToken }),
    });
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

const image = (t?: Thumbnails) => t?.['medium']?.url ?? t?.['default']?.url;
/** A list of many songs needs small images. */
const smallImage = (t?: Thumbnails) => t?.['default']?.url ?? t?.['medium']?.url;
const playlistUrl = (id: string) => `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`;

/** Converts an ISO 8601 duration, for example PT1H2M3S. */
export function parseDuration(text = ''): number | undefined {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(text);
  if (!m) return undefined;
  const [days, hours, minutes, seconds] = m.slice(1).map((n) => Number(n ?? 0));
  return (((days! * 24 + hours!) * 60 + minutes!) * 60 + seconds!) * 1000 || undefined;
}

export const youtube: MusicService = {
  maxBatch: 1,

  async getProfile(token) {
    const page = await call<Page<{ id: string; snippet?: { title?: string; thumbnails?: Thumbnails } }>>(
      token, 'channels', { part: 'snippet', mine: 'true' },
    );
    const channel = page.items?.[0];
    if (!channel) throw new ApiError('YouTube', 404, 'no_channel', 'This Google account has no YouTube channel.');
    return {
      externalId: channel.id,
      name: channel.snippet?.title ?? 'YouTube account',
      image: image(channel.snippet?.thumbnails),
    };
  },

  async listPlaylists(token) {
    const items = await listAll<PlaylistItem>(token, 'playlists', { part: 'snippet,contentDetails', mine: 'true' });
    return items.map((p): PlaylistSummary => ({
      id: p.id,
      name: p.snippet?.title ?? 'Playlist with no name',
      songCount: p.contentDetails?.itemCount ?? 0,
      url: playlistUrl(p.id),
      image: image(p.snippet?.thumbnails),
      made: p.snippet?.description?.startsWith(MADE_BY),
    }));
  },

  async listTracks(token, playlistId) {
    const entries = await listAll<PlaylistEntry>(token, 'playlistItems', { part: 'snippet', playlistId });
    const ids = [...new Set(entries.flatMap((e) => e.snippet?.resourceId?.videoId ?? []))];

    // The video data tells us which videos still exist. It also gives us the
    // category, the keywords and the music topics. 50 videos cost 1 quota unit.
    const videos = new Map<string, Video>();
    for (let i = 0; i < ids.length; i += 50) {
      const page = await call<Page<Video>>(token, 'videos', {
        part: 'snippet,contentDetails,topicDetails',
        id: ids.slice(i, i + 50).join(','),
        maxResults: '50',
      });
      for (const video of page.items ?? []) videos.set(video.id, video);
    }

    return entries.flatMap((entry): Track[] => {
      const id = entry.snippet?.resourceId?.videoId;
      if (!id) return [];
      const video = videos.get(id);
      const channel = entry.snippet?.videoOwnerChannelTitle ?? '';
      return [{
        id,
        title: entry.snippet?.title ?? 'Video with no title',
        artist: channel.replace(/ - Topic$/, ''),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
        image: smallImage(entry.snippet?.thumbnails),
        durationMs: parseDuration(video?.contentDetails?.duration),
        available: video !== undefined,
        youtube: video && {
          channel,
          description: (video.snippet?.description ?? '').slice(0, 400),
          keywords: (video.snippet?.tags ?? []).slice(0, 15),
          topics: (video.topicDetails?.topicCategories ?? []).map((url) =>
            decodeURIComponent(url.split('/').pop() ?? '').replaceAll('_', ' ')),
          isMusicCategory: video.snippet?.categoryId === MUSIC_CATEGORY,
        },
      }];
    });
  },

  async listTrackIds(token, playlistId) {
    const entries = await listAll<PlaylistEntry>(token, 'playlistItems', { part: 'snippet', playlistId });
    return entries.flatMap((e) => e.snippet?.resourceId?.videoId ?? []);
  },

  async createPlaylist(token, name, description) {
    const created = await call<{ id: string }>(token, 'playlists', { part: 'snippet,status' }, {
      method: 'POST',
      retries: 0,
      json: { snippet: { title: name, description }, status: { privacyStatus: 'private' } },
    });
    return { id: created.id, url: playlistUrl(created.id) };
  },

  async findPlaylist(token, marker) {
    const items = await listAll<PlaylistItem>(token, 'playlists', { part: 'snippet', mine: 'true' });
    const found = items.find((p) => p.snippet?.description?.includes(marker));
    return found && { id: found.id, url: playlistUrl(found.id) };
  },

  async addTracks(token, playlistId, trackIds) {
    for (const videoId of trackIds) {
      await call(token, 'playlistItems', { part: 'snippet' }, {
        method: 'POST',
        retries: 0,
        json: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } },
      });
    }
  },
};
