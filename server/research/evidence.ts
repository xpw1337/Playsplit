import type { ServiceName, SongProfile } from '../../shared/types.ts';
import type { StoredSong } from '../splits/store.ts';

/**
 * This file is the only place that prepares song data for the AI.
 *
 * The Spotify Developer Policy does not permit Spotify content in an AI model.
 * For a Spotify song, these functions thus use only the entry from the open
 * music databases (MusicBrainz or Last.fm). A Spotify song without such an entry never goes to the AI.
 */

export interface OpenEvidence {
  title: string;
  artist: string;
  oldest_year_found?: string | undefined;
  tags: string[];
  artist_tags: string[];
  artist_country?: string | undefined;
  about?: string | undefined;
}

export interface Evidence {
  key: string;
  music_database?: OpenEvidence | undefined;
  youtube_video?: Record<string, unknown> | undefined;
  web_notes?: string | undefined;
}

export function buildEvidence(service: ServiceName, song: StoredSong): Evidence | undefined {
  const open = song.open;
  const evidence: Evidence = {
    key: song.key,
    music_database: open && {
      title: open.title,
      artist: open.artist,
      oldest_year_found: open.year,
      tags: open.tags,
      artist_tags: open.artistTags,
      artist_country: open.artistCountry,
      about: open.about,
    },
    web_notes: song.webNotes,
  };
  if (service === 'spotify') return open ? evidence : undefined;

  evidence.youtube_video = {
    title: song.title,
    channel: song.track.youtube?.channel,
    minutes: song.track.durationMs && Math.round(song.track.durationMs / 6000) / 10,
    in_music_category: song.track.youtube?.isMusicCategory,
    topics: song.track.youtube?.topics,
    keywords: song.track.youtube?.keywords,
    description: song.track.youtube?.description,
  };
  return evidence;
}

/** The song name and artist that the AI and the web search can use. */
export function safeName(service: ServiceName, song: StoredSong): { title: string; artist: string } | undefined {
  if (song.open) return { title: song.open.title, artist: song.open.artist };
  return service === 'spotify' ? undefined : { title: song.title, artist: song.artist };
}

/** One short entry for each song, for the steps that look at the full playlist. */
export function describeSong(service: ServiceName, song: StoredSong, profile: SongProfile) {
  const name = safeName(service, song);
  return {
    key: song.key,
    song: name && `${name.artist}: ${name.title}`,
    genres: profile.genres,
    moods: profile.moods,
    themes: profile.themes,
    energy: profile.energy,
    language: profile.language,
    era: profile.era,
    country: song.open?.artistCountry,
    summary: profile.summary,
  };
}
