import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isOptional, needsDecision, type ServiceName, type SplitView } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import { FakeWorld, SONGS, TEST_ENV } from './fakes.ts';

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

/** A browser that keeps its cookie, connected to the app. */
function setup(env: Record<string, string> = {}) {
  const world = new FakeWorld();
  globalThis.fetch = world.fetch as typeof fetch;
  const config = loadConfig({ ...TEST_ENV, ...env });
  const db = openDb(':memory:');
  const options = { musicBrainzIntervalMs: 0, writeWaitMs: 1 };
  const server = createApp(config, db, options);
  let cookie = '';

  const request = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await server.app.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, origin: config.baseUrl, 'content-type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return response;
  };
  const call = async (path: string, body?: unknown) => {
    const response = await request(path, body);
    const answer = await response.json();
    assert.equal(response.status, 200, JSON.stringify(answer));
    return answer as any;
  };
  const login = async (service: ServiceName) => {
    const start = await request(`/auth/${service}/start`);
    const target = new URL(start.headers.get('location')!);
    const back = await request(`/auth/${service}/callback?code=abc&state=${target.searchParams.get('state')}`);
    assert.equal(back.headers.get('location'), '/');
    return target;
  };
  const waitFor = async (id: string, ...statuses: SplitView['status'][]): Promise<SplitView> => {
    for (let i = 0; i < 500; i++) {
      const split = await call(`/api/splits/${id}`);
      if (statuses.includes(split.status)) return split;
      if (['failed', 'paused'].includes(split.status)) assert.fail(`${split.status}: ${split.message}`);
      await sleep(5);
    }
    return assert.fail(`The split did not get the status ${statuses}.`);
  };
  const start = async (service: ServiceName) => {
    const playlistId = service === 'youtube' ? 'PLsource' : 'SPsource';
    const { id } = await call('/api/splits', { service, playlistId });
    return waitFor(id, 'choosing');
  };
  /** Runs the flow until all songs have a sub-playlist. */
  const untilReady = async (service: ServiceName) => {
    const { id } = await start(service);
    await call(`/api/splits/${id}/choose`, { option: 0 });
    const review = await waitFor(id, 'review');
    const keys = review.songs.filter(needsDecision).map((s) => s.key);
    await call(`/api/splits/${id}/assign`, { choices: keys.map((key) => ({ key, groupId: null })) });
    return id;
  };
  return { world, db, config, options, server, request, call, login, waitFor, start, untilReady, cookie: () => cookie };
}

const byTitle = (split: SplitView, text: string) => split.songs.find((s) => s.title.includes(text))!;

test('YouTube: the full flow from the login to the new playlists', async () => {
  const t = setup();
  const target = await t.login('youtube');
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.deepEqual((await t.call('/api/me')).accounts, [{ service: 'youtube', name: 'Test Channel' }]);

  const playlists = await t.call('/api/playlists/youtube');
  assert.deepEqual(playlists.map((p: any) => [p.name, p.songCount]), [['Everything I like', 10]]);

  const split = await t.start('youtube');
  assert.equal(split.songs.length, 9);
  assert.equal(split.duplicates, 1);
  assert.equal(byTitle(split, 'Deleted').problem, 'unavailable');
  assert.equal(byTitle(split, 'tune a guitar').problem, 'not_music');
  assert.equal(split.recommendation!.options.length, 1, 'an option with one group is not usable');
  assert.deepEqual(split.recommendation!.outliers.map((o) => o.key), ['s7']);
  assert.ok(!('track' in split.songs[0]!), 'internal data must stay on the server');

  // Only the two songs below 80% get a web search. One of them becomes clear.
  assert.equal(t.world.searches.length, 2);
  assert.equal(byTitle(split, 'Garden Lights').profile!.confidence, 0.86);
  assert.ok(byTitle(split, 'Garden Lights').profile!.sources.some((s) => s.url === 'https://example.com/song'));

  await t.call(`/api/splits/${split.id}/choose`, { option: 0 });
  const review = await t.waitFor(split.id, 'review');
  const open = review.songs.filter(needsDecision);
  assert.deepEqual(open.map((s) => s.title), ['demo_final_2 (bedroom take)', 'How to tune a guitar in 5 minutes']);
  assert.equal(open[0]!.assignment!.confidence, 0.2, 'the decision cannot be more certain than the knowledge');

  // The app does not write before the user decides about all songs.
  assert.equal((await t.request(`/api/splits/${split.id}/write`, {})).status, 409);
  await t.call(`/api/splits/${split.id}/assign`, {
    choices: [{ key: open[0]!.key, groupId: 'g2' }, { key: open[1]!.key, groupId: null }],
  });
  await t.call(`/api/splits/${split.id}/rename`, { groupId: 'g3', name: '  Late <night> jazz ' });
  await t.call(`/api/splits/${split.id}/write`, {});
  const done = await t.waitFor(split.id, 'done');

  assert.deepEqual(t.world.youtube.slice(1).map((p) => [p.title, p.items]), [
    ['Rock', ['v1', 'v2', 'v6']],
    ['Electronic', ['v3', 'v4', 'v7']],
    ['Late night jazz', ['v5']],
  ]);
  const after = await t.call('/api/playlists/youtube');
  assert.deepEqual(after.map((p: any) => Boolean(p.made)), [false, true, true, true]);
  assert.ok(done.plan!.groups.every((g) => g.playlistUrl?.startsWith('https://www.youtube.com/playlist')));
});

test('Spotify: no Spotify text goes to the AI', async () => {
  const t = setup();
  await t.login('spotify');
  const split = await t.start('spotify');
  assert.equal(byTitle(split, 'Garden Lights').problem, 'no_match');

  await t.call(`/api/splits/${split.id}/check`, { text: 'guitar or other' });
  const checked = await t.waitFor(split.id, 'choosing');
  assert.equal(checked.basisCheck!.groups[0]!.name, 'Guitar b');
  await t.call(`/api/splits/${split.id}/choose`, { option: 'custom' });
  await t.waitFor(split.id, 'review');

  assert.ok(t.world.aiRequests.length >= 4);
  for (const request of t.world.aiRequests) {
    assert.doesNotMatch(request, /SPOTIFYTEXT|spotify:|Secret Spotify Name|Garden Lights|demo_final/);
  }
});

test('Spotify: one refused song does not stop the others', async () => {
  const t = setup();
  await t.login('spotify');
  const id = await t.untilReady('spotify');
  await t.call(`/api/splits/${id}/write`, {});
  const done = await t.waitFor(id, 'done');
  assert.equal(byTitle(done, 'Levels').writeError, 'Invalid track uri');
  assert.deepEqual(t.world.spotify.slice(1).map((p) => [p.title, p.items]), [
    ['Rock', ['spotify:track:v1', 'spotify:track:v2']],
    ['Electronic', ['spotify:track:v3']],
    ['Jazz', ['spotify:track:v5']],
  ]);
});

test('a basis that does not work gives a reason, and the user cannot select it', async () => {
  const t = setup();
  await t.login('youtube');
  const split = await t.start('youtube');
  await t.call(`/api/splits/${split.id}/check`, { text: 'by the weather' });
  const checked = await t.waitFor(split.id, 'choosing');
  assert.equal(checked.basisCheck!.verdict, 'no');
  assert.match(checked.basisCheck!.message, /weather/);
  assert.equal((await t.request(`/api/splits/${split.id}/choose`, { option: 'custom' })).status, 400);
});

test('the daily YouTube limit pauses the split, and the split continues later', async () => {
  const t = setup();
  await t.login('youtube');
  const id = await t.untilReady('youtube');
  t.world.writesLeft = 3;
  await t.call(`/api/splits/${id}/write`, {});
  const paused = await t.waitFor(id, 'paused');
  assert.match(paused.message!, /daily YouTube limit/);
  assert.ok(paused.resumeAt! > Date.now());

  t.server.runner.resumePaused(Date.now());
  assert.equal((await t.call(`/api/splits/${id}`)).status, 'paused', 'too early to continue');

  t.world.writesLeft = Infinity;
  t.server.runner.resumePaused(paused.resumeAt! + 1);
  await t.waitFor(id, 'done');
  assert.deepEqual(t.world.youtube.slice(1).map((p) => p.items), [['v1', 'v2', 'v6'], ['v3', 'v4'], ['v5']]);
});

test('a lost answer does not make a second playlist or a second song', async () => {
  const t = setup();
  await t.login('youtube');
  const id = await t.untilReady('youtube');
  const lose = (path: string) => (url: URL, method: string) =>
    method === 'POST' && url.pathname.endsWith(path) ? ('lose-answer' as const) : undefined;
  t.world.interrupts.push(lose('/playlists'), lose('/playlistItems'));
  await t.call(`/api/splits/${id}/write`, {});
  await t.waitFor(id, 'done');
  assert.deepEqual(t.world.youtube.slice(1).map((p) => p.items), [['v1', 'v2', 'v6'], ['v3', 'v4'], ['v5']]);
});

test('a server stop during the write step does not lose or repeat songs', async () => {
  const t = setup();
  await t.login('youtube');
  const id = await t.untilReady('youtube');
  t.world.writesLeft = 3;
  await t.call(`/api/splits/${id}/write`, {});
  await t.waitFor(id, 'paused');
  t.world.writesLeft = Infinity;

  // The database shows a running step, but the new server process does not run it yet.
  t.db.prepare("UPDATE splits SET status = 'writing' WHERE id = ?").run(id);
  const second = createApp(t.config, t.db, t.options);
  second.runner.resumeInterrupted();
  await t.waitFor(id, 'done');
  assert.deepEqual(t.world.youtube.slice(1).map((p) => p.items), [['v1', 'v2', 'v6'], ['v3', 'v4'], ['v5']]);
});

test('an old token gets a refresh, and a cancelled permission asks for a new login', async () => {
  const t = setup();
  await t.login('youtube');
  t.world.validToken = 'access-2';
  assert.equal((await t.call('/api/playlists/youtube')).length, 1);

  t.world.validToken = 'access-3';
  t.world.refreshWorks = false;
  const response = await t.request('/api/playlists/youtube');
  assert.equal(response.status, 409);
  assert.equal(((await response.json()) as any).reconnect, true);
});

test('login: a wrong state, a used state and a different browser do not work', async () => {
  const t = setup();
  const start = await t.request('/auth/youtube/start');
  const state = new URL(start.headers.get('location')!).searchParams.get('state');
  const callback = `/auth/youtube/callback?code=abc&state=${state}`;

  const other = await t.server.app.request(callback, { headers: { cookie: 'playsplit_session=other' } });
  assert.equal(other.headers.get('location'), '/?error=login_expired');
  const second = await t.request(callback);
  assert.equal(second.headers.get('location'), '/?error=login_expired', 'the first attempt used the state');
  assert.deepEqual((await t.call('/api/me')).accounts, []);
});

test('one user cannot see the split of a different user', async () => {
  const t = setup();
  await t.login('youtube');
  const split = await t.start('youtube');
  const anonymous = await t.server.app.request(`/api/splits/${split.id}`);
  assert.equal(anonymous.status, 401);

  await t.call('/api/logout', {});
  await t.login('spotify');
  assert.equal((await t.request(`/api/splits/${split.id}`)).status, 404);
  assert.deepEqual(await t.call('/api/splits'), []);
});

test('a request from a different web site does not work', async () => {
  const t = setup();
  await t.login('youtube');
  const response = await t.request('/api/logout', {}, { origin: 'https://evil.example' });
  assert.equal(response.status, 400);
  assert.equal((await t.call('/api/me')).accounts.length, 1);
});

test('the tokens in the database are encrypted, and "disconnect" deletes all data', async () => {
  const t = setup();
  await t.login('youtube');
  await t.start('youtube');
  const row = t.db.prepare('SELECT * FROM accounts').get()!;
  assert.ok(!JSON.stringify(row).includes('access-1') && !JSON.stringify(row).includes('refresh-1'));
  await t.call('/api/accounts/youtube/disconnect', {});
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM accounts').get()!['n'], 0);
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM splits').get()!['n'], 0);
});

test('a second split of the same playlist uses the saved research', async () => {
  const t = setup();
  await t.login('youtube');
  await t.start('youtube');
  const before = t.world.musicBrainzRequests;
  t.world.searches = [];
  await t.start('youtube');
  assert.equal(t.world.musicBrainzRequests, before);
  assert.equal(t.world.searches.length, 1, 'only the song that is still not clear');
});

test('missing OpenRouter credit gives a clear message, and the retry works', async () => {
  const t = setup();
  await t.login('youtube');
  t.world.interrupts.push((url) =>
    url.hostname === 'openrouter.ai' ? new Response('{"error":{"code":402,"message":"no credit"}}', { status: 402 }) : undefined);
  const { id } = await t.call('/api/splits', { service: 'youtube', playlistId: 'PLsource' });
  const failed = await t.waitFor(id, 'failed');
  assert.match(failed.message!, /no credit/);
  await t.call(`/api/splits/${id}/retry`, {});
  await t.waitFor(id, 'choosing');
});

test('a busy music database does not stop a YouTube split', async () => {
  const t = setup();
  await t.login('youtube');
  t.world.musicBrainzDown = true;
  const split = await t.start('youtube');
  assert.match(split.notice!, /music database did not answer for 7 of the songs/);
  assert.equal(byTitle(split, 'Bohemian').profile!.genres[0], 'rock');
});

test('a busy music database stops a Spotify split, and the retry completes it', async () => {
  const t = setup();
  await t.login('spotify');
  t.world.musicBrainzDown = true;
  const { id } = await t.call('/api/splits', { service: 'spotify', playlistId: 'SPsource' });
  const failed = await t.waitFor(id, 'failed');
  assert.match(failed.message!, /MusicBrainz does not answer/);
  assert.equal(t.world.aiRequests.length, 0);

  t.world.musicBrainzDown = false;
  await t.call(`/api/splits/${id}/retry`, {});
  const split = await t.waitFor(id, 'choosing');
  assert.equal(split.songs.filter((s) => s.profile).length, 5);
  assert.equal(split.notice, undefined);
});

test('review: undo, and a check for two equal names', async () => {
  const t = setup();
  await t.login('youtube');
  const { id } = await t.start('youtube');
  await t.call(`/api/splits/${id}/choose`, { option: 0 });
  const before = await t.waitFor(id, 'review');
  assert.equal(before.canUndo, false);

  const choices = before.songs.filter((s) => s.problem !== 'unavailable').map((s) => ({ key: s.key, groupId: 'g1' }));
  const moved: SplitView = await t.call(`/api/splits/${id}/assign`, { choices });
  assert.equal(moved.songs.filter((s) => s.assignment?.groupId === 'g1').length, 8);
  assert.equal(moved.canUndo, true);
  const undone: SplitView = await t.call(`/api/splits/${id}/undo`, {});
  assert.deepEqual(undone.songs.map((s) => s.assignment), before.songs.map((s) => s.assignment));
  assert.equal(undone.canUndo, false);

  const wrong = await t.request(`/api/splits/${id}/assign`, { choices: [{ key: 's1', groupId: 'g9' }] });
  assert.equal(wrong.status, 400);
  const twice = await t.request(`/api/splits/${id}/rename`, { groupId: 'g1', name: ' jazz ' });
  assert.equal(twice.status, 409);
  await t.call(`/api/splits/${id}/rename`, { groupId: 'g3', name: 'JAZZ' });
});

test('review: a selection stays after a reload, and after "Undo"', async () => {
  const t = setup();
  await t.login('youtube');
  const { id } = await t.start('youtube');
  await t.call(`/api/splits/${id}/choose`, { option: 0 });
  const review = await t.waitFor(id, 'review');
  const [demo, talk] = review.songs.filter(needsDecision);
  assert.equal(demo!.assignment!.groupId, 'g2', 'the guess of the AI');

  // The user leaves the song out, but does not accept yet.
  await t.call(`/api/splits/${id}/draft`, { choices: [{ key: demo!.key, groupId: null }] });
  const draftOf = (split: SplitView) => split.songs.find((s) => s.key === demo!.key)!.draft;
  const reloaded = await t.call(`/api/splits/${id}`);
  assert.deepEqual(draftOf(reloaded), { groupId: null });
  assert.equal(reloaded.songs.filter(needsDecision).length, 2);

  await t.call(`/api/splits/${id}/assign`, { choices: [demo!, talk!].map((s) => ({ key: s.key, groupId: null })) });
  const undone: SplitView = await t.call(`/api/splits/${id}/undo`, {});
  assert.equal(undone.songs.filter(needsDecision).length, 2);
  assert.deepEqual(draftOf(undone), { groupId: null }, 'not the guess of the AI');

  await t.call(`/api/splits/${id}/draft`, { choices: [] });
  assert.equal(draftOf(await t.call(`/api/splits/${id}`)), undefined);
});

test('review: the user decides about the 10 least certain songs, and the others are optional', async () => {
  const t = setup();
  // The confidence decreases from 0.69 to 0.3, so the first songs of the playlist are not the least certain.
  const takes = Array.from({ length: 14 }, (_, i) => ({
    id: `t${i}`, title: `Take number ${String.fromCharCode(65 + i)}`, artist: 'someone', genre: 'jazz', confidence: (69 - i * 3) / 100,
  }));
  t.world.songs = [...SONGS, ...takes];
  t.world.source = t.world.songs.map((s) => s.id);
  await t.login('youtube');
  const { id } = await t.start('youtube');
  await t.call(`/api/splits/${id}/choose`, { option: 0 });
  const review = await t.waitFor(id, 'review');

  const letters = (split: SplitView, rule: typeof isOptional) =>
    split.songs.filter(rule).map((s) => s.title.replace('Take number ', '')).join(' ');
  assert.equal(letters(review, needsDecision), 'demo_final_2 (bedroom take) F G H I J K L M N');
  assert.equal(letters(review, isOptional), 'A B C D E');
  // The app is sure that this is not music, so it leaves the item out and does not ask.
  const talk = byTitle(review, 'tune a guitar');
  assert.ok(!needsDecision(talk) && !isOptional(talk) && !talk.assignment);

  assert.equal((await t.request(`/api/splits/${id}/write`, {})).status, 409);
  const choices = review.songs.filter(needsDecision).map((s) => ({ key: s.key, groupId: null }));
  const accepted: SplitView = await t.call(`/api/splits/${id}/assign`, { choices });
  assert.equal(letters(accepted, needsDecision), '', 'no other song takes the place of an accepted song');
  assert.equal(letters(accepted, isOptional), 'A B C D E');

  const undone: SplitView = await t.call(`/api/splits/${id}/undo`, {});
  assert.equal(undone.songs.filter(needsDecision).length, 10);
  await t.call(`/api/splits/${id}/assign`, { choices });

  // The user changes one of the optional songs and ignores the others.
  const edited: SplitView = await t.call(`/api/splits/${id}/assign`, {
    choices: [{ key: byTitle(accepted, 'Take number A').key, groupId: 'g1' }],
  });
  assert.equal(letters(edited, isOptional), 'B C D E');
  await t.call(`/api/splits/${id}/write`, {});
  await t.waitFor(id, 'done');
  assert.deepEqual(t.world.youtube.slice(1).map((p) => p.items), [
    ['v1', 'v2', 'v6', 't0'], ['v3', 'v4'], ['v5', 't1', 't2', 't3', 't4'],
  ]);
});

test('the split list shows the basis and the sizes, and the song names are clean', async () => {
  const t = setup();
  await t.login('youtube');
  const id = await t.untilReady('youtube');
  const [item] = await t.call('/api/splits');
  assert.deepEqual([item.playlistId, item.basis, item.sizes], ['PLsource', 'By genre', [3, 2, 1]]);
  const { songs } = await t.call(`/api/splits/${id}`);
  assert.deepEqual([songs[0].title, songs[0].artist], ['Bohemian Rhapsody', 'Queen']);
  assert.deepEqual([songs[5].title, songs[5].artist], ['Garden Lights', 'Small Band']);
});

const LASTFM = { LASTFM_API_KEY: 'lastfm-key' };

test('Spotify: Last.fm supplies a song that is not in MusicBrainz', async () => {
  const t = setup(LASTFM);
  await t.login('spotify');
  const split = await t.start('spotify');
  const song = byTitle(split, 'Garden Lights');
  assert.equal(song.problem, undefined);
  assert.equal(song.profile!.confidence, 0.86, 'the web search also works with the name from Last.fm');
  assert.deepEqual(song.profile!.sources.map((s) => s.label), ['Last.fm', 'example.com']);
  assert.equal(byTitle(split, 'demo_final').problem, 'no_match', 'this song is in no database');

  const requests = t.world.aiRequests.join();
  assert.match(requests, /A song about rock\./);
  assert.doesNotMatch(requests, /Read more on|SPOTIFYTEXT|spotify:|Secret Spotify Name|demo_final/);
});

test('Spotify: Last.fm replaces a busy MusicBrainz', async () => {
  const t = setup(LASTFM);
  await t.login('spotify');
  t.world.musicBrainzDown = true;
  const split = await t.start('spotify');
  assert.equal(split.songs.filter((s) => s.profile).length, 6);
  assert.match(split.notice!, /did not answer for 1 of the songs/, 'only the song that is in no database');
});

test('a wrong Last.fm key gives a clear message', async () => {
  const t = setup(LASTFM);
  await t.login('youtube');
  t.world.lastfmKeyWorks = false;
  const { id } = await t.call('/api/splits', { service: 'youtube', playlistId: 'PLsource' });
  const failed = await t.waitFor(id, 'failed');
  assert.match(failed.message!, /Last\.fm refused the API key/);
});
