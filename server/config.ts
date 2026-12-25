import type { ServiceName } from '../shared/types.ts';

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface Config {
  baseUrl: string;
  secret: string;
  dataDir: string;
  oauth: Partial<Record<ServiceName, OAuthClient>>;
  openRouterKey?: string | undefined;
  model: string;
  searchEngine: string;
  webSearchLimit: number;
  musicBrainzContact?: string | undefined;
  lastfmKey?: string | undefined;
}

type Env = Record<string, string | undefined>;

function client(id?: string, secret?: string): OAuthClient | undefined {
  return id && secret ? { clientId: id, clientSecret: secret } : undefined;
}

export function loadConfig(raw: Env): Config {
  const env = (name: string) => raw[name]?.trim() || undefined;

  const secret = env('APP_SECRET');
  if (!secret || secret.length < 32) {
    throw new Error('APP_SECRET is missing or shorter than 32 characters. Refer to .env.example.');
  }
  const limit = Number(env('WEB_SEARCH_LIMIT') ?? 150);
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error('WEB_SEARCH_LIMIT must be a whole number, 0 or more.');
  }
  const youtube = client(env('GOOGLE_CLIENT_ID'), env('GOOGLE_CLIENT_SECRET'));
  const spotify = client(env('SPOTIFY_CLIENT_ID'), env('SPOTIFY_CLIENT_SECRET'));

  return {
    baseUrl: new URL(env('BASE_URL') ?? 'http://127.0.0.1:3000').origin,
    secret,
    dataDir: env('DATA_DIR') ?? './data',
    oauth: { ...(youtube && { youtube }), ...(spotify && { spotify }) },
    openRouterKey: env('OPENROUTER_API_KEY'),
    model: env('OPENROUTER_MODEL') ?? 'deepseek/deepseek-v4.1-flash-1214',
    searchEngine: env('OPENROUTER_SEARCH_ENGINE') ?? 'parallel',
    webSearchLimit: limit,
    musicBrainzContact: env('MUSICBRAINZ_CONTACT'),
    lastfmKey: env('LASTFM_API_KEY'),
  };
}
