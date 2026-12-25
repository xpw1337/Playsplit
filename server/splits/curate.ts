import {
  confidenceOf, isOpen, MAX_DECISIONS,
  type BasisCheck, type GroupIdea, type Plan, type Recommendation, type ServiceName,
} from '../../shared/types.ts';
import { inBatches, type OpenRouter } from '../ai/openrouter.ts';
import {
  assignPrompt, assignSchema, checkPrompt, checkSchema, recommendPrompt, recommendSchema,
} from '../ai/prompts.ts';
import { describeSong } from '../research/evidence.ts';
import { toFraction } from '../research/research.ts';
import type { StoredSong } from './store.ts';

const MAX_GROUPS = 8;
const MAX_NAME = 60;
/** A longer list costs more and does not make the recommendation better. */
const SAMPLE = 400;
const ASSIGN_BATCH = 25;

const usable = (songs: StoredSong[]) => songs.filter((song) => song.profile && !song.problem);

function describePlaylist(service: ServiceName, songs: StoredSong[]) {
  const all = usable(songs);
  const step = Math.max(1, all.length / SAMPLE);
  const sample = Array.from({ length: Math.min(all.length, SAMPLE) }, (_, i) => all[Math.floor(i * step)]!);
  return {
    total_songs: all.length,
    songs: sample.map((song) => describeSong(service, song, song.profile!)),
  };
}

/** Makes sure that each group has a unique name that the music services accept. */
export function cleanGroups(groups: GroupIdea[]): GroupIdea[] {
  const seen = new Set<string>();
  return groups.flatMap((g) => {
    const name = cleanName(g.name);
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    return [{ name, description: g.description.trim().slice(0, 300) }];
  }).slice(0, MAX_GROUPS);
}

/** YouTube refuses the characters < and > in a playlist name. */
export const cleanName = (name: string) => name.replace(/[<>\p{Cc}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

export async function recommend(service: ServiceName, songs: StoredSong[], ai: OpenRouter): Promise<Recommendation> {
  const count = usable(songs).length;
  if (count < 4) {
    return {
      verdict: 'poor',
      message: `The app understands only ${count} of the ${songs.length} items in this playlist. ` +
        'A split needs 4 songs or more.',
      options: [],
      outliers: [],
    };
  }
  const answer = await ai.json('recommendation', recommendSchema, recommendPrompt, describePlaylist(service, songs));
  const keys = new Set(songs.map((song) => song.key));
  return {
    verdict: answer.verdict,
    message: answer.message,
    options: answer.options
      .map((option) => ({ ...option, groups: cleanGroups(option.groups) }))
      .filter((option) => option.groups.length >= 2)
      .slice(0, 4),
    outliers: answer.outliers.filter((o) => keys.has(o.key)),
  };
}

export async function checkBasis(
  service: ServiceName, songs: StoredSong[], text: string, ai: OpenRouter,
): Promise<BasisCheck> {
  const answer = await ai.json('basis_check', checkSchema, checkPrompt, {
    basis: text,
    ...describePlaylist(service, songs),
  });
  const groups = cleanGroups(answer.groups);
  // A split needs two groups. Do not trust a "yes" that has fewer.
  const verdict = groups.length < 2 ? 'no' : answer.verdict;
  return { text, verdict, message: answer.message, groups: verdict === 'no' ? [] : groups };
}

/**
 * Selects the songs that the user must decide about: the songs with the lowest
 * confidence. The app saves this selection. Without it, new songs would take
 * the place of the songs that the user already decided about.
 */
export function selectDecisions(songs: StoredSong[]): void {
  const lowest = songs.filter(isOpen).sort((a, b) => confidenceOf(a) - confidenceOf(b)).slice(0, MAX_DECISIONS);
  const selected = new Set(lowest);
  for (const song of songs) song.ask = selected.has(song);
}

/** Puts each song in a group. A song that the AI does not understand gets no group. */
export async function assignSongs(
  service: ServiceName, songs: StoredSong[], plan: Plan, ai: OpenRouter, report: (done: number, total: number) => void,
): Promise<void> {
  const todo = usable(songs).filter((song) => !song.assignment);
  const groups = plan.groups.map(({ id, name, description }) => ({ id, name, description }));
  const ids = new Set(groups.map((g) => g.id));
  const total = todo.length;
  let done = 0;
  report(0, total);

  const ask = async (batch: StoredSong[]) => {
    const answer = await ai.json('assignments', assignSchema, assignPrompt, {
      basis: plan.title,
      groups,
      songs: batch.map((song) => describeSong(service, song, song.profile!)),
    });
    const waiting = new Map(batch.map((song) => [song.key, song]));
    for (const a of answer.songs) {
      const song = waiting.get(a.key);
      if (!song || (a.group !== 'none' && !ids.has(a.group))) continue;
      song.assignment = {
        groupId: a.group === 'none' ? null : a.group,
        // The decision cannot be more certain than the knowledge of the song.
        confidence: Math.min(toFraction(a.confidence), song.profile!.confidence),
        reason: a.reason,
        by: 'ai',
      };
      waiting.delete(a.key);
    }
    report((done += batch.length - waiting.size), total);
    return [...waiting.values()];
  };

  const missed: StoredSong[] = [];
  await inBatches(todo, ASSIGN_BATCH, async (batch) => void missed.push(...(await ask(batch))));
  await inBatches(missed, ASSIGN_BATCH, async (batch) => void (await ask(batch)));
}
