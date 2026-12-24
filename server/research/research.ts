import { CONFIDENCE_LIMIT, type ServiceName, type SongProfile, type Source } from '../../shared/types.ts';
import { inBatches, type OpenRouter } from '../ai/openrouter.ts';
import { profilePrompt, profileSchema, searchQuestion } from '../ai/prompts.ts';
import type { Cache } from '../db.ts';
import { ApiError, forEachLimit } from '../http.ts';
import type { StoredSong } from '../splits/store.ts';
import { buildEvidence, safeName } from './evidence.ts';
import type { OpenMusic } from './openMusic.ts';
import { guessSongs } from './text.ts';

const BATCH = 15;
const PROFILE_DAYS = 30;
/**
 * How many times the app asks MusicBrainz if it is busy. A YouTube song has
 * other evidence, but a Spotify song cannot go to the AI without this data.
 */
const DATABASE_ATTEMPTS: Record<ServiceName, number> = { youtube: 4, spotify: 20 };
/** After this number of failures in sequence, the only music database is not available. */
const MAX_FAILURES = 5;

export interface ResearchTools {
  ai: OpenRouter;
  openMusic: OpenMusic;
  cache: Cache;
  model: string;
  webSearchLimit: number;
}

export interface ResearchFailures {
  database: number;
  search: number;
}

type Report = (label: string, done: number, total: number) => void;

/** Finds the nature of each song. Writes the result into the songs. Returns the number of requests that failed. */
export async function researchSongs(
  service: ServiceName, songs: StoredSong[], tools: ResearchTools, report: Report,
): Promise<ResearchFailures> {
  const open = songs.filter((song) => !song.problem && !song.profile);

  // Step 1: the free music databases.
  const findLabel = 'Find each song in the open music databases';
  const failures: ResearchFailures = { database: 0, search: 0 };
  let found = 0;
  let inSequence = 0;
  const maxFailures = tools.openMusic.hasSecondSource ? Infinity : MAX_FAILURES;
  report(findLabel, 0, open.length);
  await forEachLimit(open, 6, async (song) => {
    if (song.open === undefined && inSequence < maxFailures) {
      try {
        song.open = (await findOpenSong(service, song, tools.openMusic)) ?? undefined;
        inSequence = 0;
      } catch (error) {
        // An error from Last.fm means that its key is wrong. The app owner must know that.
        if (!(error instanceof ApiError) || error.service === 'Last.fm') throw error;
        failures.database++;
        // A YouTube song has other evidence. A Spotify song has none, so the user must try again later.
        if (++inSequence >= maxFailures && service === 'spotify') throw error;
      }
    } else if (song.open === undefined) {
      failures.database++;
    }
    report(findLabel, ++found, open.length);
  });
  if (service === 'spotify') for (const song of open) if (!song.open) song.problem = 'no_match';

  // A song that a different split already examined needs no new AI request.
  const cacheKey = (song: StoredSong) =>
    `profile:${service}:${tools.model}:${song.open ? song.open.id : `yt:${song.track.id}`}`;
  for (const song of open) {
    if (!song.problem) song.profile = tools.cache.get<SongProfile>(cacheKey(song));
  }

  // Step 2: the AI reads the evidence and says how confident it is.
  const toProfile = open.filter((song) => !song.problem && !song.profile);
  await profileSongs(service, toProfile, tools.ai, (done) => report('Examine the nature of each song', done, toProfile.length));

  // Step 3: a web search, only for the songs that the AI does not understand well.
  const unclear = toProfile
    .filter((song) => song.profile && isUnclear(song.profile))
    .slice(0, tools.webSearchLimit);
  let searched = 0;
  const label = 'Search the web for the songs that are not clear';
  report(label, 0, unclear.length);
  await forEachLimit(unclear, 4, async (song) => {
    const name = safeName(service, song);
    if (name) {
      const { text, sources } = await tools.ai.search(searchQuestion(name.title, name.artist)).catch((error) => {
        // A wrong key or no credit stops the split. After other errors, the user decides about the song.
        if (!(error instanceof ApiError) || error.status === 401 || error.status === 402) throw error;
        failures.search++;
        return { text: '', sources: [] };
      });
      if (text && !/^\W*NOT FOUND/i.test(text)) {
        song.webNotes = text.slice(0, 1200);
        song.webSources = sources;
      }
    }
    report(label, ++searched, unclear.length);
  });
  const improved = unclear.filter((song) => song.webNotes);
  await profileSongs(service, improved, tools.ai, (done) =>
    report('Examine the web search results', done, improved.length));

  for (const song of toProfile) {
    if (!song.profile) song.problem = 'not_analyzed';
    else if (!song.profile.isMusic) song.problem = 'not_music';
    if (song.profile && !isUnclear(song.profile)) tools.cache.set(cacheKey(song), song.profile, PROFILE_DAYS);
  }
  // The cache can also contain items that are not music.
  for (const song of open) if (song.profile && !song.profile.isMusic) song.problem = 'not_music';
  return failures;
}

const isUnclear = (profile: SongProfile) => profile.confidence < CONFIDENCE_LIMIT;

async function findOpenSong(service: ServiceName, song: StoredSong, openMusic: OpenMusic) {
  const { durationMs, isrc, youtube } = song.track;
  if (service === 'spotify') {
    return openMusic.find([{ title: song.title, artist: song.artist, isrc, durationMs }], DATABASE_ATTEMPTS.spotify);
  }
  // A video that is clearly not music needs no search in a music database.
  if (youtube && !youtube.isMusicCategory && youtube.topics.length > 0 && !youtube.topics.some((t) => /music/i.test(t))) {
    return null;
  }
  const guesses = guessSongs(song.title, youtube?.channel ?? song.artist);
  return openMusic.find(guesses.map((guess) => ({ ...guess, durationMs })), DATABASE_ATTEMPTS.youtube);
}

async function profileSongs(
  service: ServiceName, songs: StoredSong[], ai: OpenRouter, report: (done: number) => void,
): Promise<void> {
  let done = 0;
  report(0);
  const ask = async (batch: StoredSong[]) => {
    const evidence = batch.flatMap((song) => buildEvidence(service, song) ?? []);
    const answer = await ai.json('song_profiles', profileSchema, profilePrompt, { songs: evidence });
    const byKey = new Map(batch.map((song) => [song.key, song]));
    for (const p of answer.songs) {
      const song = byKey.get(p.key);
      if (!song) continue;
      song.profile = {
        isMusic: p.is_music,
        genres: p.genres.slice(0, 3),
        moods: p.moods.slice(0, 3),
        themes: p.themes.slice(0, 3),
        energy: p.energy,
        language: p.language,
        era: p.era,
        summary: p.summary,
        confidence: toFraction(p.confidence),
        sources: sourcesOf(service, song),
      };
      byKey.delete(p.key);
    }
    report((done += batch.length));
    return [...byKey.values()];
  };

  const missed: StoredSong[] = [];
  await inBatches(songs, BATCH, async (batch) => void missed.push(...(await ask(batch))));
  // The AI can forget a song in a long list, so ask one more time.
  done = songs.length - missed.length;
  await inBatches(missed, BATCH, async (batch) => void (await ask(batch)));
}

/** Some models write 85 and not 0.85. */
export function toFraction(value: number): number {
  const fraction = value > 1 ? value / 100 : value;
  return Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
}

function sourcesOf(service: ServiceName, song: StoredSong): Source[] {
  const sources: Source[] = [...(song.open?.sources ?? [])];
  if (service === 'youtube') sources.push({ label: 'YouTube', url: song.url });
  return [...sources, ...(song.webSources ?? [])];
}
