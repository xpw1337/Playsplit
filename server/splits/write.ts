import { setTimeout as sleep } from 'node:timers/promises';
import { MADE_BY, type Group } from '../../shared/types.ts';
import type { Accounts, AccountRef } from '../accounts.ts';
import { services } from '../accounts.ts';
import { ApiError } from '../http.ts';
import type { Split, StoredSong } from './store.ts';

/** The service refuses more requests for some time. The split continues later. */
export class PauseError extends Error {
  resumeAt: number;

  constructor(message: string, resumeAt: number) {
    super(message);
    this.resumeAt = resumeAt;
  }
}

const MAX_TRIES = 6;

export interface WriteTools {
  accounts: Accounts;
  save: (split: Split) => void;
  /** The first wait after a temporary error, in milliseconds. */
  waitMs: number;
}

const songsOf = (split: Split, group: Group) =>
  split.songs.filter((s) => s.assignment?.groupId === group.id && s.problem !== 'unavailable');

/**
 * Creates the sub-playlists and adds the songs.
 *
 * This function can stop at any point and run again. It never trusts its own
 * notes after an error. It reads the playlist and adds only the songs that are
 * not there, so a song cannot go into a playlist two times.
 */
export async function writePlaylists(split: Split, tools: WriteTools): Promise<void> {
  const ref: AccountRef = { service: split.service, externalId: split.externalId };
  const service = services[split.service];
  const groups = split.plan!.groups.filter((g) => songsOf(split, g).length > 0);
  const total = groups.reduce((sum, g) => sum + songsOf(split, g).length, 0);

  const save = (label: string) => {
    split.progress = { label, done: split.songs.filter((s) => s.written || s.writeError).length, total };
    tools.save(split);
  };

  for (const group of groups) {
    let mustRead = Boolean(group.playlistId);
    if (!group.playlistId) await createPlaylist(split, group, tools, save);
    const playlistId = group.playlistId!;

    for (let attempt = 0; ; attempt++) {
      try {
        if (mustRead) {
          const present = new Set(await tools.accounts.withToken(ref, (t) => service.listTrackIds(t, playlistId)));
          for (const song of songsOf(split, group)) if (present.has(song.track.id)) song.written = true;
          mustRead = false;
        }
        const missing = songsOf(split, group).filter((s) => !s.written && !s.writeError);
        for (let i = 0; i < missing.length; i += service.maxBatch) {
          await addBatch(missing.slice(i, i + service.maxBatch));
          save(`Adding songs to "${group.name}"`);
          attempt = 0;
        }
        break;
      } catch (error) {
        const wait = await handleError(error, attempt);
        mustRead = true;
        await sleep(wait);
      }
    }

    async function addBatch(songs: StoredSong[]): Promise<void> {
      try {
        await tools.accounts.withToken(ref, (t) => service.addTracks(t, playlistId, songs.map((s) => s.track.id)));
        for (const song of songs) song.written = true;
      } catch (error) {
        if (!isSongError(error)) throw error;
        // The service refuses one of these songs. Divide the list to find it.
        if (songs.length === 1) {
          songs[0]!.writeError = error.message;
          return;
        }
        const middle = Math.ceil(songs.length / 2);
        await addBatch(songs.slice(0, middle));
        await addBatch(songs.slice(middle));
      }
    }
  }

  async function handleError(error: unknown, attempt: number): Promise<number> {
    const pause = toPause(error);
    if (pause) throw pause;
    if (!(error instanceof ApiError) || !error.temporary || attempt + 1 >= MAX_TRIES) throw error;
    return Math.max(error.retryAfterMs ?? 0, tools.waitMs * 2 ** attempt);
  }
}

async function createPlaylist(
  split: Split, group: Group, tools: WriteTools, save: (label: string) => void,
): Promise<void> {
  const ref: AccountRef = { service: split.service, externalId: split.externalId };
  const service = services[split.service];
  const marker = `[${split.id}-${group.id}]`;
  const label = `Creating "${group.name}"`;

  for (let attempt = 0; ; attempt++) {
    try {
      // An earlier attempt possibly created the playlist, but its answer did not arrive.
      let playlist = split.creating === group.id
        ? await tools.accounts.withToken(ref, (t) => service.findPlaylist(t, marker))
        : undefined;
      if (!playlist) {
        split.creating = group.id;
        save(label);
        playlist = await tools.accounts.withToken(ref, (t) =>
          service.createPlaylist(t, group.name, `${MADE_BY} from "${cleanText(split.playlistName)}". ${marker}`));
      }
      group.playlistId = playlist.id;
      group.playlistUrl = playlist.url;
      split.creating = undefined;
      save(label);
      return;
    } catch (error) {
      const pause = toPause(error);
      if (pause) throw pause;
      if (!(error instanceof ApiError) || !error.temporary || attempt + 1 >= MAX_TRIES) throw error;
      await sleep(Math.max(error.retryAfterMs ?? 0, tools.waitMs * 2 ** attempt));
    }
  }
}

const cleanText = (text: string) => text.replace(/[<>]/g, '');

/** True if the service refuses this song, but other songs can still work. */
function isSongError(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) return false;
  if (error.service === 'Spotify') return error.status === 400;
  return ['videoNotFound', 'failedPrecondition', 'playlistItemsNotAccessible', 'invalidResourceType'].includes(error.reason);
}

/** Converts a daily limit or a long wait into a pause. */
export function toPause(error: unknown, now = Date.now()): PauseError | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.reason === 'quotaExceeded' || error.reason === 'dailyLimitExceeded') {
    return new PauseError(
      'The app reached the daily YouTube limit. The progress is saved. The app continues after the limit resets.',
      nextQuotaReset(now),
    );
  }
  if (error.status === 429 && (error.retryAfterMs ?? 0) > 60_000) {
    return new PauseError(
      `${error.service} told the app to wait. The progress is saved. The app continues automatically.`,
      now + error.retryAfterMs! + 5_000,
    );
  }
  return undefined;
}

/** YouTube resets the limit at midnight Pacific Time. Adds 5 minutes to be safe. */
export function nextQuotaReset(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const sinceMidnight = ((value('hour') * 60 + value('minute')) * 60 + value('second')) * 1000;
  const hour = 60 * 60 * 1000;
  // On a day with a clock change this is 1 hour wrong. If it is too early, the app pauses again.
  return now - sinceMidnight + 24 * hour + 5 * 60 * 1000;
}
