import type { Assignment, PlaylistSummary, Song, Source, SplitListItem, SplitView } from '../../shared/types.ts';
import type { AccountRef } from '../accounts.ts';
import { randomId } from '../crypto.ts';
import type { Db } from '../db.ts';
import type { OpenSong } from '../research/openMusic.ts';
import { displayName } from '../research/text.ts';
import type { Track } from '../services/types.ts';

/** A song with the data that stays on the server. */
export interface StoredSong extends Song {
  track: Track;
  open?: OpenSong | undefined;
  webNotes?: string | undefined;
  webSources?: Source[] | undefined;
}

export type Step = 'research' | 'check' | 'assign' | 'write';

export interface Split extends Omit<SplitView, 'songs' | 'canUndo'> {
  externalId: string;
  playlistId: string;
  /** The step that runs now, or that runs again after a pause or an error. */
  step: Step;
  loaded: boolean;
  /** The ID of the group for which the app creates a playlist at this moment. */
  creating?: string | undefined;
  songs: StoredSong[];
  /** The assignments before the last change in the review. */
  undo?: { key: string; assignment?: Assignment | undefined }[] | undefined;
}

/** The user deleted the split while a step was in progress. */
export class SplitGoneError extends Error {}

export class SplitStore {
  #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  create(ref: AccountRef, playlist: PlaylistSummary): Split {
    const split: Split = {
      id: randomId(12),
      service: ref.service,
      externalId: ref.externalId,
      playlistId: playlist.id,
      playlistName: playlist.name,
      playlistUrl: playlist.url,
      playlistImage: playlist.image,
      status: 'researching',
      step: 'research',
      loaded: false,
      duplicates: 0,
      songs: [],
    };
    this.#db
      .prepare('INSERT INTO splits VALUES (?, ?, ?, ?, ?, ?)')
      .run(split.id, split.service, split.externalId, split.status, JSON.stringify(split), Date.now());
    return split;
  }

  save(split: Split): void {
    const { changes } = this.#db
      .prepare('UPDATE splits SET status = ?, doc = ?, updated_at = ? WHERE id = ?')
      .run(split.status, JSON.stringify(split), Date.now(), split.id);
    if (changes === 0) throw new SplitGoneError();
  }

  get(id: string): Split | undefined {
    const row = this.#db.prepare('SELECT doc FROM splits WHERE id = ?').get(id);
    return row && (JSON.parse(row['doc'] as string) as Split);
  }

  delete(id: string): void {
    this.#db.prepare('DELETE FROM splits WHERE id = ?').run(id);
  }

  list(ref: AccountRef): SplitListItem[] {
    return this.#db
      .prepare('SELECT doc, updated_at FROM splits WHERE service = ? AND external_id = ? ORDER BY updated_at DESC LIMIT 30')
      .all(ref.service, ref.externalId)
      .map((row) => {
        const split = JSON.parse(row['doc'] as string) as Split;
        return {
          id: split.id,
          service: split.service,
          playlistId: split.playlistId,
          playlistName: split.playlistName,
          playlistImage: split.playlistImage,
          status: split.status,
          basis: split.plan?.title,
          sizes: (split.plan?.groups ?? []).map((g) =>
            split.songs.filter((song) => song.assignment?.groupId === g.id).length),
          created: (split.plan?.groups ?? []).filter((g) => g.playlistId).length,
          updatedAt: row['updated_at'] as number,
        };
      });
  }

  idsWithStatus(...statuses: SplitView['status'][]): string[] {
    return this.#db
      .prepare(`SELECT id FROM splits WHERE status IN (${statuses.map(() => '?').join(',')})`)
      .all(...statuses)
      .map((row) => row['id'] as string);
  }
}

/** Removes the data that the web page does not need. */
export function toView(split: Split): SplitView {
  const { externalId: _a, playlistId: _b, step: _c, loaded: _d, creating: _e, undo, songs, ...view } = split;
  return {
    ...view,
    canUndo: undo !== undefined,
    songs: songs.map(({ track, open, webNotes: _n, webSources: _s, ...song }) =>
      // YouTube titles contain the artist and texts such as "(Official Video)".
      split.service === 'youtube' ? { ...song, ...displayName(track.title, track.youtube?.channel ?? track.artist, open) } : song),
  };
}
