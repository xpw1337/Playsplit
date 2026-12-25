import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { MeView, ServiceName } from '../shared/types.ts';
import { needsDecision } from '../shared/types.ts';
import { Accounts, ReconnectError, services, SESSION_MS, type AccountRef } from './accounts.ts';
import { OpenRouter } from './ai/openrouter.ts';
import type { Config } from './config.ts';
import { Cache, type Db } from './db.ts';
import { ApiError } from './http.ts';
import { OpenMusic } from './research/openMusic.ts';
import { cleanName } from './splits/curate.ts';
import { explain, Runner } from './splits/runner.ts';
import { SplitStore, toView, type Split } from './splits/store.ts';

const COOKIE = 'playsplit_session';
const serviceSchema = z.enum(['youtube', 'spotify']);

/** An error for the web page, with a text for the user. */
class UserError extends Error {
  status: 400 | 401 | 404 | 409;

  constructor(status: UserError['status'], message: string) {
    super(message);
    this.status = status;
  }
}

export interface AppOptions {
  /** The time between two MusicBrainz requests. Tests use a short time. */
  musicBrainzIntervalMs?: number;
  writeWaitMs?: number;
}

export function createApp(config: Config, db: Db, options: AppOptions = {}) {
  const accounts = new Accounts(config, db);
  const store = new SplitStore(db);
  const cache = new Cache(db);
  const runner = new Runner(store, accounts, {
    ai: new OpenRouter(config),
    openMusic: new OpenMusic(config, cache, options.musicBrainzIntervalMs),
    cache,
    model: config.model,
    webSearchLimit: config.webSearchLimit,
  }, options.writeWaitMs);

  const app = new Hono();
  const secure = config.baseUrl.startsWith('https:');

  const startSession = (c: Context, userId: string | null) => {
    const id = accounts.createSession(userId);
    setCookie(c, COOKIE, id, {
      httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: SESSION_MS / 1000,
    });
    return id;
  };

  const requireUser = (c: Context): string => {
    const user = accounts.sessionUser(getCookie(c, COOKIE));
    if (!user) throw new UserError(401, 'Log in first.');
    return user;
  };

  const requireAccount = (c: Context, service: ServiceName): AccountRef => {
    const ref = accounts.find(requireUser(c), service);
    if (!ref) throw new UserError(401, 'Connect this account first.');
    return ref;
  };

  /** Finds a split, and makes sure that it belongs to an account of this user. */
  const requireSplit = (c: Context, ...statuses: Split['status'][]): Split => {
    const user = requireUser(c);
    const split = store.get(c.req.param('id') ?? '');
    if (!split || accounts.find(user, split.service)?.externalId !== split.externalId) {
      throw new UserError(404, 'The app cannot find this split.');
    }
    if (statuses.length > 0 && !statuses.includes(split.status)) {
      throw new UserError(409, 'This is not possible in the current step. Load the page again.');
    }
    return split;
  };

  const readBody = async <S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> => {
    const result = schema.safeParse(await c.req.json().catch(() => undefined));
    if (!result.success) throw new UserError(400, 'The request is not correct.');
    return result.data;
  };

  app.onError((error, c) => {
    if (error instanceof UserError) return c.json({ message: error.message }, error.status);
    if (error instanceof ReconnectError) return c.json({ message: error.message, reconnect: true }, 409);
    if (!(error instanceof ApiError)) console.error(error);
    return c.json({ message: explain(error) }, 502);
  });

  // A different web site must not start operations in the name of the user.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.header('origin') !== config.baseUrl) {
      throw new UserError(400, `Open the app at ${config.baseUrl}.`);
    }
    await next();
    c.header('Cache-Control', 'no-store');
  });

  // --- Login ---

  app.get('/auth/:service/start', (c) => {
    const service = serviceSchema.safeParse(c.req.param('service')).data;
    if (!service || !config.oauth[service]) return c.redirect('/?error=not_configured');
    let session = getCookie(c, COOKIE);
    if (!session || accounts.sessionUser(session) === undefined) session = startSession(c, null);
    return c.redirect(accounts.startLogin(service, session));
  });

  app.get('/auth/:service/callback', async (c) => {
    const service = serviceSchema.safeParse(c.req.param('service')).data;
    const session = getCookie(c, COOKIE);
    const { state, code, error } = c.req.query();
    const verifier = service && state && session && accounts.takeLogin(service, state, session);
    if (!service || !session || !verifier) return c.redirect('/?error=login_expired');
    if (error || !code) return c.redirect('/?error=login_cancelled');
    try {
      const user = await accounts.finishLogin(service, code, verifier, accounts.sessionUser(session) ?? null);
      // A new session ID after a login prevents the use of an old, known ID.
      accounts.deleteSession(session);
      startSession(c, user);
      return c.redirect('/');
    } catch (cause) {
      console.error(`Login with ${service}:`, cause);
      const reason = cause instanceof ApiError ? cause.reason : '';
      if (reason === 'no_channel' || reason === 'missing_permission') return c.redirect(`/?error=${reason}`);
      if (service === 'spotify' && cause instanceof ApiError && cause.status === 403) {
        return c.redirect('/?error=spotify_user_list');
      }
      return c.redirect('/?error=login_failed');
    }
  });

  app.post('/api/logout', (c) => {
    const session = getCookie(c, COOKIE);
    if (session) accounts.deleteSession(session);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({});
  });

  app.get('/api/me', (c) => {
    const user = accounts.sessionUser(getCookie(c, COOKIE));
    const me: MeView = {
      accounts: user ? accounts.list(user).map(({ service, name, image }) => ({ service, name, image })) : [],
      available: serviceSchema.options.filter((service) => config.oauth[service]),
      aiReady: Boolean(config.openRouterKey),
    };
    return c.json(me);
  });

  app.post('/api/accounts/:service/disconnect', async (c) => {
    const service = serviceSchema.safeParse(c.req.param('service')).data;
    if (!service) throw new UserError(404, 'There is no such service.');
    await accounts.disconnect(requireAccount(c, service));
    return c.json({});
  });

  // --- Playlists ---

  app.get('/api/playlists/:service', async (c) => {
    const service = serviceSchema.safeParse(c.req.param('service')).data;
    if (!service) throw new UserError(404, 'There is no such service.');
    const ref = requireAccount(c, service);
    return c.json(await accounts.withToken(ref, (token) => services[service].listPlaylists(token)));
  });

  // --- Splits ---

  app.get('/api/splits', (c) => {
    const items = accounts.list(requireUser(c)).flatMap((account) => store.list(account));
    return c.json(items.sort((a, b) => b.updatedAt - a.updatedAt));
  });

  app.post('/api/splits', async (c) => {
    const body = await readBody(c, z.object({ service: serviceSchema, playlistId: z.string().min(1).max(200) }));
    const ref = requireAccount(c, body.service);
    if (!config.openRouterKey) throw new UserError(400, 'OPENROUTER_API_KEY is missing in the server settings.');
    const playlists = await accounts.withToken(ref, (token) => services[body.service].listPlaylists(token));
    const playlist = playlists.find((p) => p.id === body.playlistId);
    if (!playlist) throw new UserError(404, 'The app cannot find this playlist in your account.');
    const split = store.create(ref, playlist);
    runner.start(split, 'research');
    return c.json({ id: split.id });
  });

  app.get('/api/splits/:id', (c) => c.json(toView(requireSplit(c))));

  app.post('/api/splits/:id/delete', (c) => {
    const split = requireSplit(c);
    if (split.status === 'writing') throw new UserError(409, 'Wait until the app completes the playlists.');
    store.delete(split.id);
    return c.json({});
  });

  /** The AI examines the basis that the user typed. */
  app.post('/api/splits/:id/check', async (c) => {
    const { text } = await readBody(c, z.object({ text: z.string().trim().min(2).max(500) }));
    const split = requireSplit(c, 'choosing');
    split.basisCheck = { text, verdict: 'no', message: '', groups: [] };
    runner.start(split, 'check');
    return c.json({});
  });

  /** The user selects a recommendation (its number) or the basis that the AI confirmed ("custom"). */
  app.post('/api/splits/:id/choose', async (c) => {
    const { option } = await readBody(c, z.object({ option: z.union([z.int().min(0), z.literal('custom')]) }));
    const split = requireSplit(c, 'choosing');
    const chosen = option === 'custom'
      ? split.basisCheck && split.basisCheck.verdict !== 'no' && { title: split.basisCheck.text, groups: split.basisCheck.groups }
      : split.recommendation?.options[option];
    if (!chosen) throw new UserError(400, 'This basis is not available.');
    split.plan = { title: chosen.title, groups: chosen.groups.map((g, i) => ({ ...g, id: `g${i + 1}` })) };
    for (const song of split.songs) song.assignment = song.draft = song.ask = undefined;
    runner.start(split, 'assign');
    return c.json({});
  });

  /** Goes back from the review to the selection of the basis. */
  app.post('/api/splits/:id/back', (c) => {
    const split = requireSplit(c, 'review');
    split.status = 'choosing';
    split.plan = undefined;
    split.undo = undefined;
    for (const song of split.songs) song.assignment = song.draft = song.ask = undefined;
    store.save(split);
    return c.json(toView(split));
  });

  const readChoices = async (c: Context) => {
    const body = await readBody(c, z.object({
      choices: z.array(z.object({ key: z.string(), groupId: z.string().nullable() })).max(10_000),
    }));
    const split = requireSplit(c, 'review');
    const groups = new Set(split.plan!.groups.map((g) => g.id));
    if (body.choices.some((choice) => choice.groupId !== null && !groups.has(choice.groupId))) {
      throw new UserError(400, 'There is no such sub-playlist.');
    }
    return { split, choices: new Map(body.choices.map((choice) => [choice.key, choice.groupId])) };
  };

  /** Saves the selections that the user did not accept yet. The new list replaces the old one. */
  app.post('/api/splits/:id/draft', async (c) => {
    const { split, choices } = await readChoices(c);
    for (const song of split.songs.filter(needsDecision)) {
      const groupId = choices.get(song.key);
      song.draft = groupId === undefined ? undefined : { groupId };
    }
    store.save(split);
    return c.json({});
  });

  /** The user decides about one or more songs. */
  app.post('/api/splits/:id/assign', async (c) => {
    const { split, choices } = await readChoices(c);
    const songs = split.songs.filter((song) => choices.has(song.key) && song.problem !== 'unavailable');
    split.undo = songs.map((song) => ({ key: song.key, assignment: song.assignment }));
    for (const song of songs) {
      // "Undo" must bring back the selection of the user, not the guess of the AI.
      if (needsDecision(song)) song.draft = { groupId: choices.get(song.key)! };
      song.assignment = { groupId: choices.get(song.key)!, confidence: 1, reason: 'You selected this.', by: 'user' };
    }
    store.save(split);
    return c.json(toView(split));
  });

  /** Cancels the last change of the user in the review. */
  app.post('/api/splits/:id/undo', (c) => {
    const split = requireSplit(c, 'review');
    const before = new Map(split.undo?.map((u) => [u.key, u.assignment]));
    for (const song of split.songs) if (before.has(song.key)) song.assignment = before.get(song.key);
    split.undo = undefined;
    store.save(split);
    return c.json(toView(split));
  });

  app.post('/api/splits/:id/rename', async (c) => {
    const body = await readBody(c, z.object({ groupId: z.string(), name: z.string().max(200) }));
    const split = requireSplit(c, 'review');
    const group = split.plan!.groups.find((g) => g.id === body.groupId);
    const name = cleanName(body.name);
    if (!group || !name) throw new UserError(400, 'Type a name for the sub-playlist.');
    if (split.plan!.groups.some((g) => g !== group && g.name.toLowerCase() === name.toLowerCase())) {
      throw new UserError(409, `There is already a sub-playlist with the name "${name}".`);
    }
    group.name = name;
    store.save(split);
    return c.json(toView(split));
  });

  app.post('/api/splits/:id/write', (c) => {
    const split = requireSplit(c, 'review');
    const open = split.songs.filter(needsDecision).length;
    if (open > 0) throw new UserError(409, `${open} songs still need your decision.`);
    if (!split.songs.some((s) => s.assignment?.groupId && s.problem !== 'unavailable')) {
      throw new UserError(409, 'All sub-playlists are empty.');
    }
    split.undo = undefined;
    runner.start(split, 'write');
    return c.json({});
  });

  /** Runs the step again after an error or a pause. */
  app.post('/api/splits/:id/retry', (c) => {
    const split = requireSplit(c, 'failed', 'paused');
    runner.start(split, split.step);
    return c.json({});
  });

  return { app, runner, store, accounts };
}
