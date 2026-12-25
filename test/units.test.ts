import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadAnswerError, inBatches } from '../server/ai/openrouter.ts';
import { loadConfig } from '../server/config.ts';
import { Cache, openDb } from '../server/db.ts';
import { forEachLimit } from '../server/http.ts';
import { cleanAbout } from '../server/research/lastfm.ts';
import { OpenMusic, pickBest } from '../server/research/openMusic.ts';
import { toFraction } from '../server/research/research.ts';
import { artistSimilarity, cleanTitle, displayName, guessSongs, similarity } from '../server/research/text.ts';
import { parseDuration } from '../server/services/youtube.ts';
import { cleanGroups, selectDecisions } from '../server/splits/curate.ts';
import type { StoredSong } from '../server/splits/store.ts';
import { nextQuotaReset } from '../server/splits/write.ts';

test('selectDecisions prefers the songs that the app knows nothing about', () => {
  const song = (key: string, extra: Partial<StoredSong>) => ({ key, title: key, artist: '', url: '', track: {}, ...extra }) as StoredSong;
  const guess = (confidence: number, groupId: string | null = 'g1') => ({ assignment: { groupId, confidence, reason: '', by: 'ai' as const } });
  const songs = [
    song('sure', guess(0.9)),
    song('no group fits', guess(0.95, null)),
    ...Array.from({ length: 9 }, (_, i) => song(`low ${i}`, guess(0.5))),
    song('unknown', { problem: 'no_match' }),
    song('deleted', { problem: 'unavailable' }),
    song('podcast', { problem: 'not_music' }),
  ];
  selectDecisions(songs);
  const asked = songs.filter((s) => s.ask).map((s) => s.key);
  assert.equal(asked.length, 10);
  assert.ok(asked.includes('unknown'));
  assert.ok(!asked.includes('podcast'), 'the music service is sure that this is not a song');
  assert.ok(!asked.includes('no group fits') && !asked.includes('sure') && !asked.includes('deleted'));
});

test('cleanTitle removes the text that is not part of the song name', () => {
  const cases = {
    'Queen - Bohemian Rhapsody (Official Video Remastered)': 'Queen - Bohemian Rhapsody',
    'Bohemian Rhapsody - Remastered 2011': 'Bohemian Rhapsody',
    'Here Comes The Sun - 2019 Mix': 'Here Comes The Sun - 2019 Mix',
    'Come Together - 2019 Remaster': 'Come Together',
    'Adele - Hello lyrics': 'Adele - Hello',
    'Artist feat. Jay-Z - Real Song [HD]': 'Artist - Real Song',
    'Umbrella (feat. JAY-Z)': 'Umbrella',
    '(I Can\'t Get No) Satisfaction': '(I Can\'t Get No) Satisfaction',
    'India Arie - Video': 'India Arie - Video',
    'Tum Hi Ho Official Music Video': 'Tum Hi Ho',
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(cleanTitle(input), expected);
});

test('guessSongs finds the artist and the title of a video', () => {
  assert.deepEqual(guessSongs('So What', 'Miles Davis - Topic'), [{ title: 'So What', artist: 'Miles Davis' }]);
  assert.deepEqual(guessSongs('Adele - Hello (Official Video)', 'AdeleVEVO')[0], { artist: 'Adele', title: 'Hello' });
  assert.deepEqual(guessSongs('Hello', 'TaylorSwiftVEVO'), [{ title: 'Hello', artist: 'Taylor Swift' }]);
  assert.deepEqual(guessSongs('YOASOBI「夜に駆ける」 Official Music Video', 'Ayase'), [{ artist: 'YOASOBI', title: '夜に駆ける' }]);
});

test('displayName removes the artist only if the channel confirms it', () => {
  assert.deepEqual(displayName('a-ha - Take On Me (Official Video) [4K]', 'a-ha'), { title: 'Take On Me', artist: 'a-ha' });
  assert.deepEqual(displayName('Tum Hi Ho - Aashiqui 2', 'T-Series'), { title: 'Tum Hi Ho - Aashiqui 2', artist: 'T-Series' });
  assert.deepEqual(displayName('How to tune a guitar', 'Guitar School'), { title: 'How to tune a guitar', artist: 'Guitar School' });
});

test('similarity works for accents and for other alphabets', () => {
  assert.equal(similarity('Beyoncé', 'beyonce'), 1);
  assert.equal(similarity('夜に駆ける', '夜に駆ける'), 1);
  assert.ok(similarity('Hello', 'Goodbye') < 0.3);
  assert.equal(similarity('!!!', 'abc'), 0);
  assert.equal(artistSimilarity('Queen & David Bowie', 'Queen'), 1);
});

test('pickBest refuses a song of a different artist and prefers the correct duration', () => {
  const entry = (id: string, artist: string, length: number) => ({ id, title: 'Hello', length, 'artist-credit': [{ name: artist }] });
  const query = { title: 'Hello', artist: 'Adele', durationMs: 295_000 };
  assert.equal(pickBest([entry('a', 'Lionel Richie', 295_000)], query, 0.75), null);
  assert.equal(pickBest([entry('live', 'Adele', 400_000), entry('album', 'Adele', 295_000)], query, 0.75)?.recording.id, 'album');
});

test('pickBest takes the year and the tags from all versions of the song', () => {
  const entry = (id: string, title: string, date: string, tags: string[], length: number) => ({
    id, title, length, 'first-release-date': date, 'artist-credit': [{ name: 'Queen' }], tags: tags.map((name) => ({ name, count: 1 })),
  });
  const match = pickBest([
    entry('remaster', 'Bohemian Rhapsody', '2011', [], 354_000),
    entry('first', 'Bohemian Rhapsody', '1975-10-31', ['rock', 'progressive rock'], 355_000),
    entry('live', 'Bohemian Rhapsody', '', ['rock'], 330_000),
    entry('other', 'Bohemian Rapture Blues', '1960', ['blues'], 354_000),
  ], { title: 'Bohemian Rhapsody', artist: 'Queen', durationMs: 354_000 }, 0.75);
  assert.equal(match?.recording.id, 'remaster');
  assert.equal(match?.year, '1975');
  assert.deepEqual(match?.tags, ['rock', 'progressive rock']);
});

test('inBatches makes a bad group smaller and finds the item that fails', async () => {
  const good: number[] = [];
  const failed = await inBatches([1, 2, 3, 4, 5, 6, 7], 4, async (batch) => {
    if (batch.includes(6)) throw new BadAnswerError();
    good.push(...batch);
  });
  assert.deepEqual(failed, [6]);
  assert.deepEqual(good.sort(), [1, 2, 3, 4, 5, 7]);
  await assert.rejects(inBatches([1], 1, async () => { throw new Error('other'); }), /other/);
});

test('cleanGroups removes empty and repeated names', () => {
  const names = cleanGroups([' Rock ', 'rock', '<>', 'Jazz'].map((name) => ({ name, description: '' }))).map((g) => g.name);
  assert.deepEqual(names, ['Rock', 'Jazz']);
});

test('toFraction accepts 0.85 and 85', () => {
  assert.deepEqual([0.85, 85, 1, -1, NaN, 500].map(toFraction), [0.85, 0.85, 1, 0, 0, 1]);
});

test('parseDuration', () => {
  assert.equal(parseDuration('PT3M30S'), 210_000);
  assert.equal(parseDuration('PT1H'), 3_600_000);
  assert.equal(parseDuration('P0D'), undefined);
});

test('nextQuotaReset is 5 minutes after midnight in California', () => {
  const winter = Date.UTC(2026, 11, 24, 20, 0, 0);
  assert.equal(new Date(nextQuotaReset(winter)).toISOString(), '2026-12-25T08:05:00.000Z');
  const summer = Date.UTC(2026, 6, 1, 6, 0, 0);
  assert.equal(new Date(nextQuotaReset(summer)).toISOString(), '2026-07-01T07:05:00.000Z');
});

test('loadConfig refuses a missing secret', () => {
  assert.throws(() => loadConfig({}), /APP_SECRET/);
});

test('cleanAbout removes the HTML and the link of Last.fm', () => {
  assert.equal(cleanAbout('A <b>sad</b>\n song. <a href="https://www.last.fm/x">Read more on Last.fm</a>.'), 'A sad song.');
  assert.equal(cleanAbout(' <a href="https://www.last.fm/x">Read more on Last.fm</a>'), undefined);
});

test('Last.fm: the entry with more listeners shows which name is the artist', async (t) => {
  const listeners: Record<string, string> = { 'Hello|Adele': '900000', 'Adele|Hello': '40' };
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'musicbrainz.org') return Response.json({ recordings: [] });
    const [track, artist] = [url.searchParams.get('track')!, url.searchParams.get('artist')!];
    return Response.json(url.searchParams.get('method') === 'artist.getTopTags'
      ? { toptags: { tag: { name: 'Soul', count: 90 } } }
      : { track: { name: track, artist: { name: artist }, listeners: listeners[`${track}|${artist}`], toptags: '' } });
  });
  const config = loadConfig({ APP_SECRET: 'x'.repeat(40), LASTFM_API_KEY: 'k' });
  const music = new OpenMusic(config, new Cache(openDb(':memory:')), 0);
  const song = await music.find([{ artist: 'Hello', title: 'Adele' }, { artist: 'Adele', title: 'Hello' }], 4);
  assert.deepEqual([song?.artist, song?.title, song?.artistTags], ['Adele', 'Hello', ['soul']]);
});

test('after an error, no old work continues', async () => {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 10));
  for (const run of [
    (work: (n: number) => Promise<void>) => forEachLimit([1, 2, 3, 4, 5, 6], 3, work),
    (work: (n: number) => Promise<void>) => inBatches([1, 2, 3, 4, 5, 6], 1, ([n]) => work(n!)),
  ]) {
    const started: number[] = [];
    let running = 0;
    await assert.rejects(run(async (n) => {
      started.push(n);
      if (n === 1) throw new Error('stop');
      running++;
      await wait();
      running--;
    }), /stop/);
    assert.equal(running, 0, 'the function waits for the work in progress');
    await wait();
    assert.deepEqual(started, [1, 2, 3], 'no new work starts');
  }
});

test('MusicBrainz gets the "+" of a song name, and the correct separator for the artist data', async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    requests.push(input);
    return Response.json(input.includes('/artist/') ? { genres: [], tags: [] } : {
      recordings: [{ id: 'r', title: 'Pink + White', 'artist-credit': [{ name: 'Frank Ocean', artist: { id: 'a', name: 'Frank Ocean' } }] }],
    });
  });
  const music = new OpenMusic(loadConfig({ APP_SECRET: 'x'.repeat(40) }), new Cache(openDb(':memory:')), 0);
  assert.equal((await music.find([{ title: 'Pink + White', artist: 'Frank Ocean' }], 1))?.title, 'Pink + White');
  assert.match(new URL(requests[0]!).searchParams.get('query')!, /"Pink \+ White"/);
  assert.match(requests[1]!, /inc=genres\+tags/);
});
