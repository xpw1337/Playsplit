import type { AccountView, ServiceName } from '../shared/types.ts';
import type { Config } from './config.ts';
import { randomId, sha256, TokenBox } from './crypto.ts';
import type { Db } from './db.ts';
import { ApiError, requestJson } from './http.ts';
import { spotify } from './services/spotify.ts';
import type { MusicService } from './services/types.ts';
import { youtube } from './services/youtube.ts';

export const services: Record<ServiceName, MusicService> = { youtube, spotify };

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_MS = 30 * DAY;

interface Provider {
  authorizeUrl: string;
  tokenUrl: string;
  /** The app stops the login if the user does not give all of these. */
  scopes: string[];
  extra: Record<string, string>;
}

const providers: Record<ServiceName, Provider> = {
  youtube: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/youtube'],
    // "offline" and "consent" are necessary to get a refresh token each time.
    extra: { access_type: 'offline', prompt: 'consent select_account' },
  },
  spotify: {
    authorizeUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    scopes: ['playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private'],
    extra: { show_dialog: 'true' },
  },
};

interface TokenAnswer {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

export interface AccountRef {
  service: ServiceName;
  externalId: string;
}

/** The saved login does not work. The user must connect the account again. */
export class ReconnectError extends Error {
  constructor(service: ServiceName) {
    super(`Your ${service === 'youtube' ? 'YouTube' : 'Spotify'} login is not valid now. Connect the account again.`);
    this.name = 'ReconnectError';
  }
}

export class Accounts {
  #config: Config;
  #db: Db;
  #box: TokenBox;
  #refreshes = new Map<string, Promise<string>>();

  constructor(config: Config, db: Db) {
    this.#config = config;
    this.#db = db;
    this.#box = new TokenBox(config.secret);
  }

  // --- Sessions ---

  createSession(userId: string | null): string {
    const id = randomId();
    this.#db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha256(id), userId, Date.now() + SESSION_MS);
    return id;
  }

  /** Returns undefined if there is no session, or null if the session has no user yet. */
  sessionUser(id: string | undefined): string | null | undefined {
    if (!id) return undefined;
    const row = this.#db
      .prepare('SELECT user_id FROM sessions WHERE id_hash = ? AND expires_at > ?')
      .get(sha256(id), Date.now());
    return row ? (row['user_id'] as string | null) : undefined;
  }

  deleteSession(id: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(id));
  }

  // --- Login ---

  #redirectUri(service: ServiceName): string {
    return `${this.#config.baseUrl}/auth/${service}/callback`;
  }

  startLogin(service: ServiceName, sessionId: string): string {
    const client = this.#config.oauth[service];
    if (!client) throw new Error(`${service} has no client ID.`);
    const provider = providers[service];
    const state = randomId();
    const verifier = randomId(48);
    this.#db
      .prepare('INSERT INTO oauth_states VALUES (?, ?, ?, ?, ?)')
      .run(state, sha256(sessionId), service, verifier, Date.now() + 10 * 60 * 1000);
    return `${provider.authorizeUrl}?${new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: this.#redirectUri(service),
      response_type: 'code',
      scope: provider.scopes.join(' '),
      state,
      code_challenge: sha256(verifier),
      code_challenge_method: 'S256',
      ...provider.extra,
    })}`;
  }

  /** Each login attempt works one time only, and only in the browser that started it. */
  takeLogin(service: ServiceName, state: string, sessionId: string): string | undefined {
    const row = this.#db
      .prepare('DELETE FROM oauth_states WHERE state = ? RETURNING session_hash, service, verifier, expires_at')
      .get(state);
    const valid = row && row['session_hash'] === sha256(sessionId) && row['service'] === service &&
      (row['expires_at'] as number) > Date.now();
    return valid ? (row['verifier'] as string) : undefined;
  }

  /** Completes the login and returns the ID of the user. */
  async finishLogin(service: ServiceName, code: string, verifier: string, currentUser: string | null): Promise<string> {
    const answer = await this.#requestToken(service, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.#redirectUri(service),
      code_verifier: verifier,
    });
    // Google lets the user clear a permission on the consent page.
    const granted = answer.scope?.split(' ');
    if (granted && !providers[service].scopes.every((scope) => granted.includes(scope))) {
      throw new ApiError(service, 403, 'missing_permission', 'The user did not give all permissions.');
    }
    const profile = await services[service].getProfile(answer.access_token);

    const known = this.#db
      .prepare('SELECT user_id FROM accounts WHERE service = ? AND external_id = ?')
      .get(service, profile.externalId);
    const userId = currentUser ?? (known?.['user_id'] as string | null | undefined) ?? randomId(16);

    // A user has a maximum of one account for each service. The new one replaces the old one.
    this.#db
      .prepare('UPDATE accounts SET user_id = NULL WHERE user_id = ? AND service = ? AND external_id <> ?')
      .run(userId, service, profile.externalId);
    this.#db
      .prepare(`
        INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (service, external_id) DO UPDATE SET
          user_id = excluded.user_id, name = excluded.name, image = excluded.image,
          access_token = excluded.access_token, token_expires_at = excluded.token_expires_at,
          refresh_token = COALESCE(excluded.refresh_token, refresh_token)
      `)
      .run(
        service, profile.externalId, userId, profile.name, profile.image ?? null,
        this.#box.seal(answer.access_token),
        answer.refresh_token ? this.#box.seal(answer.refresh_token) : null,
        Date.now() + (answer.expires_in ?? 3600) * 1000,
      );
    return userId;
  }

  // --- Accounts ---

  find(userId: string, service: ServiceName): AccountRef | undefined {
    const row = this.#db
      .prepare('SELECT external_id FROM accounts WHERE user_id = ? AND service = ?')
      .get(userId, service);
    return row && { service, externalId: row['external_id'] as string };
  }

  list(userId: string): (AccountView & AccountRef)[] {
    return this.#db
      .prepare('SELECT service, external_id, name, image FROM accounts WHERE user_id = ? ORDER BY service DESC')
      .all(userId)
      .map((row) => ({
        service: row['service'] as ServiceName,
        externalId: row['external_id'] as string,
        name: row['name'] as string,
        image: (row['image'] as string | null) ?? undefined,
      }));
  }

  /** Deletes the account, its tokens and its splits from this app. */
  async disconnect(ref: AccountRef): Promise<void> {
    const row = this.#row(ref);
    this.#db.prepare('DELETE FROM splits WHERE service = ? AND external_id = ?').run(ref.service, ref.externalId);
    this.#db.prepare('DELETE FROM accounts WHERE service = ? AND external_id = ?').run(ref.service, ref.externalId);
    // Google can also cancel the permission. Spotify has no such operation.
    const token = row?.['refresh_token'] && this.#box.open(row['refresh_token'] as string);
    if (ref.service === 'youtube' && token) {
      await requestJson('Google', 'https://oauth2.googleapis.com/revoke', {
        method: 'POST', form: { token }, retries: 1,
      }).catch(() => undefined);
    }
  }

  /** Runs `work` with a valid access token. Gets a new token if the service refuses the old one. */
  async withToken<T>(ref: AccountRef, work: (token: string) => Promise<T>): Promise<T> {
    const row = this.#row(ref);
    if (!row) throw new ReconnectError(ref.service);
    const saved = this.#box.open(row['access_token'] as string);
    const fresh = saved && (row['token_expires_at'] as number) > Date.now() + 60_000;
    const token = fresh ? saved : await this.#refresh(ref);
    try {
      return await work(token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      return await work(await this.#refresh(ref));
    }
  }

  #row(ref: AccountRef) {
    return this.#db
      .prepare('SELECT * FROM accounts WHERE service = ? AND external_id = ?')
      .get(ref.service, ref.externalId);
  }

  /** Two requests at the same time must use the same refresh, because Spotify can change the refresh token. */
  #refresh(ref: AccountRef): Promise<string> {
    const key = `${ref.service}:${ref.externalId}`;
    let running = this.#refreshes.get(key);
    if (!running) {
      running = this.#refreshNow(ref).finally(() => this.#refreshes.delete(key));
      this.#refreshes.set(key, running);
    }
    return running;
  }

  async #refreshNow(ref: AccountRef): Promise<string> {
    const sealed = this.#row(ref)?.['refresh_token'] as string | null | undefined;
    const refreshToken = sealed && this.#box.open(sealed);
    if (!refreshToken) throw new ReconnectError(ref.service);
    let answer: TokenAnswer;
    try {
      answer = await this.#requestToken(ref.service, { grant_type: 'refresh_token', refresh_token: refreshToken });
    } catch (error) {
      if (error instanceof ApiError && !error.temporary) throw new ReconnectError(ref.service);
      throw error;
    }
    this.#db
      .prepare(`
        UPDATE accounts SET access_token = ?, token_expires_at = ?, refresh_token = COALESCE(?, refresh_token)
        WHERE service = ? AND external_id = ?
      `)
      .run(
        this.#box.seal(answer.access_token),
        Date.now() + (answer.expires_in ?? 3600) * 1000,
        answer.refresh_token ? this.#box.seal(answer.refresh_token) : null,
        ref.service, ref.externalId,
      );
    return answer.access_token;
  }

  #requestToken(service: ServiceName, form: Record<string, string>): Promise<TokenAnswer> {
    const client = this.#config.oauth[service];
    if (!client) throw new ReconnectError(service);
    const basic = Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64');
    return requestJson<TokenAnswer>(service === 'youtube' ? 'Google' : 'Spotify', providers[service].tokenUrl, {
      method: 'POST',
      retries: 1,
      ...(service === 'spotify'
        ? { headers: { Authorization: `Basic ${basic}` }, form }
        : { form: { ...form, client_id: client.clientId, client_secret: client.clientSecret } }),
    });
  }
}
