import type { ServiceName } from '../../shared/types.ts';
import { ReconnectError, services, type Accounts } from '../accounts.ts';
import { BadAnswerError } from '../ai/openrouter.ts';
import { ApiError } from '../http.ts';
import { researchSongs, type ResearchFailures, type ResearchTools } from '../research/research.ts';
import { assignSongs, checkBasis, recommend, selectDecisions } from './curate.ts';
import { SplitGoneError, type Split, type SplitStore, type Step, type StoredSong } from './store.ts';
import { PauseError, toPause, writePlaylists } from './write.ts';

const RUNNING = { research: 'researching', check: 'checking', assign: 'assigning', write: 'writing' } as const;
/** Saving a large split for each song is slow, so save the progress at this interval. */
const SAVE_MS = 700;

/** Runs the long steps in the background. The web page asks for the progress. */
export class Runner {
  #store: SplitStore;
  #accounts: Accounts;
  #tools: ResearchTools;
  #waitMs: number;
  #active = new Set<string>();

  constructor(store: SplitStore, accounts: Accounts, tools: ResearchTools, waitMs = 1000) {
    this.#store = store;
    this.#accounts = accounts;
    this.#tools = tools;
    this.#waitMs = waitMs;
  }

  /** Starts a step. The split has the new status when this function returns. */
  start(split: Split, step: Step): void {
    if (this.#active.has(split.id)) return;
    this.#active.add(split.id);
    split.step = step;
    split.status = RUNNING[step];
    split.message = undefined;
    split.reconnect = undefined;
    split.resumeAt = undefined;
    split.progress = undefined;
    this.#store.save(split);
    void this.#run(split, step).finally(() => this.#active.delete(split.id));
  }

  /** Continues the work that a server stop interrupted. */
  resumeInterrupted(): void {
    for (const id of this.#store.idsWithStatus(...Object.values(RUNNING))) {
      const split = this.#store.get(id);
      if (split) this.start(split, split.step);
    }
  }

  /** Continues the paused splits when the wait is over. */
  resumePaused(now = Date.now()): void {
    for (const id of this.#store.idsWithStatus('paused')) {
      const split = this.#store.get(id);
      if (split?.resumeAt && split.resumeAt <= now) this.start(split, split.step);
    }
  }

  async #run(split: Split, step: Step): Promise<void> {
    try {
      await this.#steps[step](split);
      split.progress = undefined;
      this.#store.save(split);
    } catch (error) {
      if (error instanceof SplitGoneError) return;
      const pause = error instanceof PauseError ? error : toPause(error);
      split.status = pause ? 'paused' : 'failed';
      split.resumeAt = pause?.resumeAt;
      split.message = pause?.message ?? explain(error);
      split.reconnect = error instanceof ReconnectError || undefined;
      split.progress = undefined;
      if (!pause) console.error(`Split ${split.id}, step "${step}":`, error);
      try {
        this.#store.save(split);
      } catch (saveError) {
        if (!(saveError instanceof SplitGoneError)) console.error(saveError);
      }
    }
  }

  #reporter(split: Split) {
    let label = '';
    let saved = 0;
    return (nextLabel: string, done: number, total: number) => {
      split.progress = { label: nextLabel, done, total };
      if (nextLabel === label && Date.now() - saved < SAVE_MS) return;
      label = nextLabel;
      saved = Date.now();
      this.#store.save(split);
    };
  }

  #steps: Record<Step, (split: Split) => Promise<void>> = {
    research: async (split) => {
      const report = this.#reporter(split);
      if (!split.loaded) {
        report('Reading the playlist', 0, 0);
        await this.#load(split);
      }
      const failures = await researchSongs(split.service, split.songs, this.#tools, report);
      split.notice = describeFailures(failures);
      report('Looking for good ways to split', 0, 0);
      split.recommendation = await recommend(split.service, split.songs, this.#tools.ai);
      split.status = 'choosing';
    },

    check: async (split) => {
      split.basisCheck = await checkBasis(split.service, split.songs, split.basisCheck!.text, this.#tools.ai);
      split.status = 'choosing';
    },

    assign: async (split) => {
      const report = this.#reporter(split);
      await assignSongs(split.service, split.songs, split.plan!, this.#tools.ai, (done, total) =>
        report('Sorting the songs', done, total));
      selectDecisions(split.songs);
      split.status = 'review';
    },

    write: async (split) => {
      await writePlaylists(split, {
        accounts: this.#accounts,
        save: (s) => this.#store.save(s),
        waitMs: this.#waitMs,
      });
      split.status = 'done';
    },
  };

  async #load(split: Split): Promise<void> {
    const ref = { service: split.service, externalId: split.externalId };
    const tracks = await this.#accounts.withToken(ref, (token) =>
      services[split.service].listTracks(token, split.playlistId));
    const seen = new Set<string>();
    split.songs = [];
    split.duplicates = 0;
    for (const track of tracks) {
      if (seen.has(track.id)) {
        split.duplicates++;
        continue;
      }
      seen.add(track.id);
      const song: StoredSong = {
        key: `s${split.songs.length + 1}`,
        title: track.title,
        artist: track.artist,
        url: track.url,
        image: track.image,
        track,
      };
      if (!track.available) song.problem = 'unavailable';
      else if (track.notMusic) song.problem = 'not_music';
      split.songs.push(song);
    }
    split.loaded = true;
  }
}

function describeFailures({ database, search }: ResearchFailures): string | undefined {
  const parts = [
    database && `The music database did not answer for ${database} of the songs.`,
    search && `The web search did not work for ${search} of the songs.`,
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return `${parts.join(' ')} The app is possibly less sure about these songs.`;
}

const NAMES: Record<string, string> = { youtube: 'YouTube', spotify: 'Spotify' } satisfies Record<ServiceName, string>;

/** Converts an error into a sentence that tells the user what to do. */
export function explain(error: unknown): string {
  if (error instanceof ReconnectError) return error.message;
  if (error instanceof BadAnswerError) return 'The AI model gave an answer that the app cannot use. Try again.';
  if (error instanceof ApiError) {
    const service = NAMES[error.service] ?? error.service;
    if (error.service === 'OpenRouter') {
      if (error.status === 401) return 'OpenRouter refused the API key. Examine OPENROUTER_API_KEY in the server settings.';
      if (error.status === 402) return 'Your OpenRouter account has no credit. Add credit, then try again.';
      if (error.status === 404) return 'OpenRouter cannot use this AI model with this request. Examine OPENROUTER_MODEL in the server settings.';
    }
    if (error.service === 'Last.fm') {
      return 'Last.fm refused the API key. Correct LASTFM_API_KEY in the server settings, or remove it.';
    }
    if (error.service === 'Spotify' && error.status === 403) {
      return `Spotify refused the request: ${error.message} In the Spotify dashboard, make sure that this user is in the user list and that the app owner has Premium.`;
    }
    if (error.status === 404) return `${service} cannot find this playlist, or the app cannot read it.`;
    if (error.status === 0 || error.status >= 500) return `${service} does not answer correctly at this time. Try again later.`;
    return `${service} refused the request: ${error.message}`;
  }
  return 'An unexpected error occurred. The server log has the details.';
}
