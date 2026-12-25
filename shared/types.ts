// The types that the server and the web page use together.

export type ServiceName = 'youtube' | 'spotify';

/** Below this confidence, the app is not sure about a song. */
export const CONFIDENCE_LIMIT = 0.8;

/** The user must decide about this number of songs or fewer in each split. */
export const MAX_DECISIONS = 10;

export interface PlaylistSummary {
  id: string;
  name: string;
  songCount: number;
  url: string;
  image?: string | undefined;
  /** True if this app created the playlist. */
  made?: boolean | undefined;
}

/** The start of the description of each playlist that this app creates. */
export const MADE_BY = 'Made by Playsplit';

export interface Source {
  label: string;
  url?: string | undefined;
}

/** What the app knows about the nature of a song. */
export interface SongProfile {
  isMusic: boolean;
  genres: string[];
  moods: string[];
  themes: string[];
  energy: 'low' | 'medium' | 'high' | 'unknown';
  language: string;
  era: string;
  summary: string;
  /** 0 to 1: how well the AI understands this song. */
  confidence: number;
  sources: Source[];
}

export type SongProblem =
  | 'unavailable' // The service cannot add this item to a playlist.
  | 'no_match' // Open music data has no entry for this Spotify song.
  | 'not_music' // A podcast, a talk, or some other item that is not a song.
  | 'not_analyzed'; // The AI gave no usable answer.

export interface Assignment {
  /** null = leave the song out of all sub-playlists. */
  groupId: string | null;
  confidence: number;
  reason: string;
  by: 'ai' | 'user';
}

export interface Song {
  key: string;
  title: string;
  artist: string;
  url: string;
  image?: string | undefined;
  profile?: SongProfile | undefined;
  problem?: SongProblem | undefined;
  assignment?: Assignment | undefined;
  /** False if the user does not have to decide about this song, because other songs are less clear. */
  ask?: boolean | undefined;
  /** What the user selected for a song that needs a decision. It stays after "Undo". */
  draft?: { groupId: string | null } | undefined;
  written?: boolean | undefined;
  writeError?: string | undefined;
}

export interface GroupIdea {
  name: string;
  description: string;
}

export interface BasisOption {
  title: string;
  why: string;
  groups: GroupIdea[];
}

export interface Recommendation {
  verdict: 'clean' | 'mixed' | 'poor';
  message: string;
  options: BasisOption[];
  outliers: { key: string; reason: string }[];
}

export interface BasisCheck {
  text: string;
  verdict: 'yes' | 'partly' | 'no';
  message: string;
  groups: GroupIdea[];
}

export interface Group extends GroupIdea {
  id: string;
  playlistId?: string | undefined;
  playlistUrl?: string | undefined;
}

export interface Plan {
  title: string;
  groups: Group[];
}

export type SplitStatus =
  | 'researching'
  | 'choosing'
  | 'checking'
  | 'assigning'
  | 'review'
  | 'writing'
  | 'paused'
  | 'failed'
  | 'done';

/** The first step of the research. The web page shows the covers one by one during this step. */
export const FIND_LABEL = 'Looking up each song';

export interface Progress {
  label: string;
  done: number;
  total: number;
}

export interface SplitView {
  id: string;
  service: ServiceName;
  playlistName: string;
  playlistUrl: string;
  playlistImage?: string | undefined;
  status: SplitStatus;
  /** The error or pause message for the user. */
  message?: string | undefined;
  /** True if the user must connect the account again. */
  reconnect?: boolean | undefined;
  /** When a paused split continues (milliseconds). */
  resumeAt?: number | undefined;
  progress?: Progress | undefined;
  /** Information that does not stop the split. */
  notice?: string | undefined;
  duplicates: number;
  songs: Song[];
  recommendation?: Recommendation | undefined;
  basisCheck?: BasisCheck | undefined;
  plan?: Plan | undefined;
  /** True if the user can cancel the last change in the review. */
  canUndo: boolean;
}

/** One decision of the user. groupId null = leave the song out. */
export interface Choice {
  key: string;
  groupId: string | null;
}

export interface SplitListItem {
  id: string;
  service: ServiceName;
  playlistId: string;
  playlistName: string;
  playlistImage?: string | undefined;
  status: SplitStatus;
  /** The basis of the split, for example "By mood". */
  basis?: string | undefined;
  /** The number of songs in each sub-playlist. */
  sizes: number[];
  /** How many playlists the app created. */
  created: number;
  updatedAt: number;
}

export interface AccountView {
  service: ServiceName;
  name: string;
  image?: string | undefined;
}

export interface MeView {
  accounts: AccountView[];
  /** The services that have a client ID and a secret in the server settings. */
  available: ServiceName[];
  aiReady: boolean;
}

/** 0 to 1: how sure the app is about the position of this song. */
export function confidenceOf(song: Song): number {
  if (song.assignment) return song.assignment.confidence;
  // Nothing sorts an item that is not music. Without a profile, the music service itself says what it is.
  return song.problem === 'not_music' ? song.profile?.confidence ?? 1 : 0;
}

/** True if a decision of the user is useful: the app is not sure, or it found no sub-playlist. */
export function isOpen(song: Song): boolean {
  if (song.problem === 'unavailable' || song.assignment?.by === 'user') return false;
  return !song.assignment?.groupId || song.assignment.confidence < CONFIDENCE_LIMIT;
}

/** True if a person must decide where this song goes. */
export const needsDecision = (song: Song): boolean => song.ask !== false && isOpen(song);

/** True if the app is not sure about this song, but the user does not have to decide. */
export const isOptional = (song: Song): boolean =>
  song.ask === false && isOpen(song) && confidenceOf(song) < CONFIDENCE_LIMIT;
