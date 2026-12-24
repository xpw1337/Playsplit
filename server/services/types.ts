import type { PlaylistSummary } from '../../shared/types.ts';

/** One item of a playlist, as the music service describes it. */
export interface Track {
  /** The value that the service needs to add this item to a playlist. */
  id: string;
  title: string;
  artist: string;
  url: string;
  image?: string | undefined;
  durationMs?: number | undefined;
  isrc?: string | undefined;
  /** False if the item cannot go into a new playlist (deleted, private, local file). */
  available: boolean;
  /** True if the service itself says that this is not a song, for example a podcast. */
  notMusic?: boolean | undefined;
  /** Public YouTube data that helps the AI to understand the video. */
  youtube?: YouTubeDetails | undefined;
}

export interface YouTubeDetails {
  channel: string;
  description: string;
  keywords: string[];
  topics: string[];
  isMusicCategory: boolean;
}

export interface Profile {
  externalId: string;
  name: string;
  image?: string | undefined;
}

export interface NewPlaylist {
  id: string;
  url: string;
}

/** The operations that each music service must supply. */
export interface MusicService {
  /** The maximum number of songs in one addTracks call. */
  maxBatch: number;
  getProfile(token: string): Promise<Profile>;
  listPlaylists(token: string): Promise<PlaylistSummary[]>;
  listTracks(token: string, playlistId: string): Promise<Track[]>;
  /** Returns the IDs of the songs that are in a playlist now. */
  listTrackIds(token: string, playlistId: string): Promise<string[]>;
  createPlaylist(token: string, name: string, description: string): Promise<NewPlaylist>;
  /** Finds a playlist of the user by a text in its description. */
  findPlaylist(token: string, marker: string): Promise<NewPlaylist | undefined>;
  addTracks(token: string, playlistId: string, trackIds: string[]): Promise<void>;
}
