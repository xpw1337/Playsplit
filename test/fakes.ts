// Simulated Google, Spotify, MusicBrainz and OpenRouter servers.
// The tests replace the global fetch function with FakeWorld.fetch.

interface FakeSong {
  id: string;
  title: string;
  artist: string;
  /** The entry in MusicBrainz. */
  open?: { mbid: string; title: string; artist: string };
  /** The entry in Last.fm, if MusicBrainz does not have the song. */
  lastfm?: { title: string; artist: string };
  genre: string;
  confidence: number;
  /** The confidence after a web search. */
  searched?: number;
  kind?: 'deleted' | 'talk' | 'local';
}

export const SONGS: FakeSong[] = [
  { id: 'v1', title: 'Queen - Bohemian Rhapsody (Official Video)', artist: 'Queen Official', open: { mbid: 'mb1', title: 'Bohemian Rhapsody', artist: 'Queen' }, genre: 'rock', confidence: 0.98 },
  { id: 'v2', title: 'Nirvana - Smells Like Teen Spirit', artist: 'NirvanaVEVO', open: { mbid: 'mb2', title: 'Smells Like Teen Spirit', artist: 'Nirvana' }, genre: 'rock', confidence: 0.97 },
  { id: 'v3', title: 'Daft Punk - One More Time', artist: 'Daft Punk', open: { mbid: 'mb3', title: 'One More Time', artist: 'Daft Punk' }, genre: 'electronic', confidence: 0.96 },
  { id: 'v4', title: 'Avicii - Levels', artist: 'AviciiOfficialVEVO', open: { mbid: 'mb4', title: 'Levels', artist: 'Avicii' }, genre: 'electronic', confidence: 0.95 },
  { id: 'v5', title: 'Miles Davis - So What', artist: 'Miles Davis - Topic', open: { mbid: 'mb5', title: 'So What', artist: 'Miles Davis' }, genre: 'jazz', confidence: 0.94 },
  { id: 'v6', title: 'Small Band - Garden Lights', artist: 'Small Band', lastfm: { title: 'Garden Lights', artist: 'Small Band' }, genre: 'rock', confidence: 0.4, searched: 0.86 },
  { id: 'v7', title: 'demo_final_2 (bedroom take)', artist: 'someone', genre: 'electronic', confidence: 0.2 },
  { id: 'v8', title: 'How to tune a guitar in 5 minutes', artist: 'Guitar School', genre: 'talk', confidence: 0.99, kind: 'talk' },
  { id: 'v9', title: 'Deleted video', artist: '', genre: '', confidence: 0, kind: 'deleted' },
];

const BASE = 'http://127.0.0.1:3000';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const googleError = (status: number, reason: string) =>
  json({ error: { code: status, message: `Simulated ${reason}`, errors: [{ reason }] } }, status);

interface FakePlaylist {
  id: string;
  title: string;
  description: string;
  items: string[];
}

export class FakeWorld {
  songs = SONGS;
  /** The songs of the source playlist. v1 is in the list two times. */
  source = [...SONGS.map((s) => s.id), 'v1'];
  youtube: FakePlaylist[] = [{ id: 'PLsource', title: 'Everything I like', description: '', items: [] }];
  spotify: FakePlaylist[] = [{ id: 'SPsource', title: 'Secret Spotify Name', description: '', items: [] }];
  /** All requests to the AI, as text. */
  aiRequests: string[] = [];
  searches: string[] = [];
  musicBrainzRequests = 0;
  musicBrainzDown = false;
  lastfmRequests: string[] = [];
  lastfmKeyWorks = true;
  /** Each function can answer the next request in place of the simulated server. */
  interrupts: ((url: URL, method: string) => Response | 'lose-answer' | undefined)[] = [];
  /** How many YouTube write operations are possible before the daily limit. */
  writesLeft = Infinity;
  validToken = 'access-1';
  refreshWorks = true;

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    for (const [index, interrupt] of this.interrupts.entries()) {
      const answer = interrupt(url, method);
      if (!answer) continue;
      this.interrupts.splice(index, 1);
      if (answer !== 'lose-answer') return answer;
      // The server does the work, but the connection fails before the answer arrives.
      await this.#route(url, method, init);
      throw new TypeError('fetch failed');
    }
    return this.#route(url, method, init);
  };

  async #route(url: URL, method: string, init: RequestInit): Promise<Response> {
    const auth = new Headers(init.headers).get('authorization') ?? '';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    switch (url.hostname) {
      case 'oauth2.googleapis.com':
      case 'accounts.spotify.com':
        return this.#token(url, body as URLSearchParams);
      case 'www.googleapis.com':
        return auth === `Bearer ${this.validToken}` ? this.#youtube(url, method, body) : googleError(401, 'authError');
      case 'api.spotify.com':
        return auth === `Bearer ${this.validToken}`
          ? this.#spotify(url, method, body)
          : json({ error: { status: 401, message: 'The access token expired' } }, 401);
      case 'musicbrainz.org':
        this.musicBrainzRequests++;
        if (this.musicBrainzDown) return json({ error: 'The web server is currently busy.' }, 503);
        return this.#musicBrainz(url);
      case 'ws.audioscrobbler.com':
        this.lastfmRequests.push(url.searchParams.get('method')!);
        return this.#lastfm(url);
      case 'openrouter.ai':
        return this.#ai(body);
      default:
        throw new Error(`The test has no simulated server for ${url.hostname}.`);
    }
  }

  #token(url: URL, form: URLSearchParams): Response {
    if (url.pathname === '/revoke') return json({});
    if (form.get('grant_type') === 'refresh_token' && !this.refreshWorks) return json({ error: 'invalid_grant' }, 400);
    if (form.get('grant_type') === 'authorization_code' && !form.get('code_verifier')) return json({ error: 'invalid_request' }, 400);
    return json({
      access_token: this.validToken,
      refresh_token: 'refresh-1',
      expires_in: 3600,
      scope: url.hostname.includes('google')
        ? 'https://www.googleapis.com/auth/youtube'
        : 'playlist-read-private playlist-read-collaborative playlist-modify-private',
    });
  }

  #youtube(url: URL, method: string, body: any): Response {
    const path = url.pathname.replace('/youtube/v3/', '');
    if (method === 'POST' && this.writesLeft-- <= 0) return googleError(403, 'quotaExceeded');
    if (path === 'channels') return json({ items: [{ id: 'UC1', snippet: { title: 'Test Channel' } }] });
    if (path === 'playlists' && method === 'GET') {
      return json({
        items: this.youtube.map((p) => ({
          id: p.id,
          snippet: { title: p.title, description: p.description },
          contentDetails: { itemCount: p.id === 'PLsource' ? this.source.length : p.items.length },
        })),
      });
    }
    if (path === 'playlists') {
      const playlist = { id: `PL${this.youtube.length}`, title: body.snippet.title, description: body.snippet.description, items: [] };
      this.youtube.push(playlist);
      return json({ id: playlist.id });
    }
    if (path === 'playlistItems' && method === 'GET') {
      const id = url.searchParams.get('playlistId');
      const items = id === 'PLsource' ? this.source : this.youtube.find((p) => p.id === id)!.items;
      // Two items on each page, to test the page logic.
      const start = Number(url.searchParams.get('pageToken') ?? 0);
      return json({
        items: items.slice(start, start + 2).map((videoId) => {
          const song = this.songs.find((s) => s.id === videoId)!;
          return { snippet: { title: song.title, videoOwnerChannelTitle: song.artist || undefined, resourceId: { videoId } } };
        }),
        ...(start + 2 < items.length && { nextPageToken: String(start + 2) }),
      });
    }
    if (path === 'playlistItems') {
      this.youtube.find((p) => p.id === body.snippet.playlistId)!.items.push(body.snippet.resourceId.videoId);
      return json({ id: 'item' });
    }
    if (path === 'videos') {
      const ids = url.searchParams.get('id')!.split(',');
      return json({
        items: this.songs.filter((s) => ids.includes(s.id) && s.kind !== 'deleted').map((s) => ({
          id: s.id,
          snippet: { description: `About ${s.title}`, tags: [s.genre], categoryId: s.kind === 'talk' ? '26' : '10' },
          contentDetails: { duration: 'PT3M30S' },
          topicDetails: { topicCategories: [`https://en.wikipedia.org/wiki/${s.kind === 'talk' ? 'Hobby' : 'Rock_music'}`] },
        })),
      });
    }
    throw new Error(`Unexpected YouTube request: ${method} ${path}`);
  }

  #spotify(url: URL, method: string, body: any): Response {
    const path = url.pathname.replace('/v1', '');
    if (path === '/me') return json({ id: 'sp-user', display_name: 'Test Listener' });
    if (path === '/me/playlists' && method === 'GET') {
      return json({
        items: [null, ...this.spotify.map((p) => ({ id: p.id, name: p.title, description: p.description, items: { total: p.id === 'SPsource' ? this.songs.length - 1 : p.items.length } }))],
        next: null,
      });
    }
    if (path === '/me/playlists') {
      if (body.public !== false) throw new Error('The playlist must be private.');
      const playlist = { id: `SP${this.spotify.length}`, title: body.name, description: body.description, items: [] };
      this.spotify.push(playlist);
      return json({ id: playlist.id, external_urls: { spotify: `https://open.spotify.com/playlist/${playlist.id}` } }, 201);
    }
    const id = /^\/playlists\/([^/]+)\/items$/.exec(path)?.[1];
    const playlist = this.spotify.find((p) => p.id === id)!;
    if (method === 'GET') {
      const uris = id === 'SPsource' ? this.songs.filter((s) => s.kind !== 'deleted').map((s) => `spotify:track:${s.id}`) : playlist.items;
      return json({
        items: uris.map((uri) => {
          const song = this.songs.find((s) => uri.endsWith(`:${s.id}`))!;
          return {
            is_local: song.kind === 'local',
            item: {
              type: song.kind === 'talk' ? 'episode' : 'track',
              uri,
              name: `${(song.open ?? song.lastfm)?.title ?? song.title} (SPOTIFYTEXT Remastered)`,
              artists: [{ name: song.open?.artist ?? song.artist }],
              show: { name: 'A show' },
            },
          };
        }),
        next: null,
      });
    }
    if (body.uris.length > 100) return json({ error: { status: 400, message: 'Too many ids requested' } }, 400);
    if (body.uris.some((u: string) => u.endsWith(':v4'))) {
      return json({ error: { status: 400, message: 'Invalid track uri' } }, 400);
    }
    playlist.items.push(...body.uris);
    return json({ snapshot_id: 'x' }, 201);
  }

  #musicBrainz(url: URL): Response {
    if (url.pathname.includes('/artist/')) {
      return json({ country: 'GB', genres: [{ name: 'artist genre', count: 5 }], tags: [] });
    }
    const query = url.searchParams.get('query')!.toLowerCase();
    return json({
      recordings: this.songs.filter((s) => s.open && query.includes(s.open.title.toLowerCase())).map((s) => ({
        id: s.open!.mbid,
        title: s.open!.title,
        length: 210_000,
        'artist-credit': [{ name: s.open!.artist, artist: { id: `a-${s.open!.mbid}`, name: s.open!.artist } }],
        'first-release-date': '1990-01-01',
        tags: [{ name: s.genre, count: 3 }],
      })),
    });
  }

  #lastfm(url: URL): Response {
    if (!this.lastfmKeyWorks) return json({ message: 'Invalid API key', error: 10 }, 403);
    if (url.searchParams.get('method') === 'artist.getTopTags') {
      return json({ toptags: { tag: [{ name: 'Artist Tag', count: 100 }, { name: 'rare', count: 1 }] } });
    }
    const song = this.songs.find((s) => {
      const entry = s.open ?? s.lastfm;
      return entry?.title === url.searchParams.get('track') && entry.artist === url.searchParams.get('artist');
    });
    // Last.fm sends this error with the HTTP status 200.
    if (!song) return json({ error: 6, message: 'Track not found' });
    const entry = (song.open ?? song.lastfm)!;
    return json({
      track: {
        name: entry.title, artist: { name: entry.artist }, url: 'https://www.last.fm/music/x', listeners: '1000',
        toptags: { tag: [{ name: song.genre }] },
        wiki: { summary: `A song about ${song.genre}. <a href="https://www.last.fm/x">Read more on Last.fm</a>` },
      },
    });
  }

  #ai(body: any): Response {
    const text = JSON.stringify(body);
    this.aiRequests.push(text);
    const answer = (content: unknown, extra = {}) =>
      json({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content), ...extra } }] });

    if (body.tools) {
      const question: string = body.messages[0].content;
      this.searches.push(question);
      const song = this.songs.find((s) => [s.title, s.open?.title, s.lastfm?.title].some((title) => title && question.includes(title)));
      return song?.searched
        ? answer(`A ${song.genre} song.`, { annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/song' } }] })
        : answer('NOT FOUND');
    }

    const data = JSON.parse(body.messages[1].content);
    const find = (item: any) => {
      const name = JSON.stringify(item);
      return this.songs.find((s) => (s.open && name.includes(s.open.title)) || name.includes(s.title)) ??
        this.songs.find((s) => name.includes(s.title.split(' - ').at(-1)!))!;
    };
    switch (body.response_format.json_schema.name) {
      case 'song_profiles':
        return answer({
          songs: data.songs.map((item: any) => {
            const song = find(item);
            return {
              key: item.key, is_music: song.kind !== 'talk', genres: [song.genre], moods: ['bright'], themes: ['life'],
              energy: 'medium', language: 'English', era: '1990s', summary: `A ${song.genre} song.`,
              confidence: item.web_notes ? song.searched : song.confidence,
            };
          }),
        });
      case 'recommendation':
        return answer({
          verdict: 'clean',
          message: 'This playlist has three clear genres.',
          options: [
            { title: 'By genre', why: 'The genres are clearly different.', groups: ['Rock', 'Electronic', 'Jazz'].map((name) => ({ name, description: `${name} songs` })) },
            { title: 'Not usable', why: 'One group only.', groups: [{ name: 'All', description: '' }] },
          ],
          outliers: [{ key: 's7', reason: 'It is a home recording.' }, { key: 'unknown', reason: 'x' }],
        });
      case 'basis_check':
        return data.basis.includes('weather')
          ? answer({ verdict: 'no', message: 'The songs have no data about the weather.', groups: [] })
          : answer({ verdict: 'yes', message: 'This works.', groups: [{ name: 'Guitar <b>', description: 'Rock songs' }, { name: 'Other', description: 'All other songs' }] });
      case 'assignments':
        return answer({
          songs: data.songs.map((item: any) => {
            const genre = item.genres[0];
            const group = data.groups.find((g: any) => g.description.toLowerCase().includes(genre)) ?? data.groups.at(-1);
            return { key: item.key, group: group.id, confidence: 0.95, reason: `It is ${genre}.` };
          }),
        });
      default:
        throw new Error('Unexpected AI request.');
    }
  }
}

export const TEST_ENV = {
  BASE_URL: BASE,
  APP_SECRET: 'a-test-secret-with-more-than-32-characters',
  DATA_DIR: ':memory:',
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  SPOTIFY_CLIENT_ID: 'spotify-id',
  SPOTIFY_CLIENT_SECRET: 'spotify-secret',
  OPENROUTER_API_KEY: 'openrouter-key',
};
