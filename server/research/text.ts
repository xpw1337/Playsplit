// Text functions that compare song names from different databases.

/** Text in brackets that describes the video or the release, not the song. */
const NOISE =
  /\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv|m\/v|remaster(ed)?|explicit|clean|full song|with lyrics|color coded|topic)\b/i;

export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Removes "(Official Video)", "[HD]", "feat. X" and "- 2011 Remaster" from a title. */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(/[([{\u3010]([^)\]}\u3011]*)[)\]}\u3011]/g, (all, inner: string) =>
      NOISE.test(inner) || /^\s*(feat|ft|with|prod)\b/i.test(inner) ? ' ' : all)
    .replace(/\s[-\u2013\u2014]\s(\d{4}\s+)?(digital\s+)?remaster(ed)?(\s+(\d{4}|version))*\s*$/i, ' ')
    .replace(/\s+(official\s+(music\s+|lyrics?\s+)?(video|audio)|(music|lyrics?)\s+video|lyrics)\s*$/i, ' ')
    // Stop at the next separator: "Artist feat. X - Song" must keep the song.
    .replace(/\s(feat|ft)\.?\s.*?(?=\s[-\u2013\u2014|]\s|$)/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || title.trim();
}

function pairs(text: string): Map<string, number> {
  const compact = text.replace(/ /g, '');
  const result = new Map<string, number>();
  for (let i = 0; i < Math.max(1, compact.length - 1); i++) {
    const pair = compact.slice(i, i + 2);
    result.set(pair, (result.get(pair) ?? 0) + 1);
  }
  return result;
}

/** 0 = different, 1 = equal. Compares pairs of characters, so it works for all alphabets. */
export function similarity(a: string, b: string): number {
  const left = normalize(a);
  const right = normalize(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const p = pairs(left);
  const q = pairs(right);
  let same = 0;
  let total = 0;
  for (const [pair, count] of p) {
    same += Math.min(count, q.get(pair) ?? 0);
    total += count;
  }
  for (const count of q.values()) total += count;
  return (2 * same) / total;
}

/** Compares artist names. "Queen & David Bowie" must match "Queen". */
export function artistSimilarity(a: string, b: string): number {
  const split = (text: string) => [text, ...text.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b|\bwith\b)\s*/i)].filter(Boolean);
  let best = 0;
  for (const left of split(a)) for (const right of split(b)) best = Math.max(best, similarity(left, right));
  return best;
}

export interface SongGuess {
  title: string;
  artist: string;
}

/** Finds the possible artist and song name in the title of a YouTube video. */
export function guessSongs(videoTitle: string, channel: string): SongGuess[] {
  if (/ - Topic$/.test(channel)) {
    return [{ title: cleanTitle(videoTitle), artist: channel.replace(/ - Topic$/, '') }];
  }
  // Japanese videos frequently use: Artist\u300CTitle\u300D.
  const quoted = /^(.+?)\s*[\u300C\u300E](.+?)[\u300D\u300F]/.exec(videoTitle);
  if (quoted) return [{ artist: quoted[1]!.trim(), title: quoted[2]!.trim() }];
  const title = cleanTitle(videoTitle);
  const parts = title.split(/\s+[-\u2013\u2014|]\s+|\s*[:\uFF1A]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const [first, second] = parts as [string, string];
    return [{ artist: first, title: second }, { artist: second, title: first }];
  }
  const artist = channel
    .replace(/VEVO$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b(official|music|channel|records)\b/gi, '')
    .trim();
  return artist ? [{ title, artist }] : [];
}

/** The clean song name and artist of a YouTube video, for the web page. */
export function displayName(videoTitle: string, channel: string, open?: SongGuess): SongGuess {
  if (open) return { title: open.title, artist: open.artist };
  const guesses = guessSongs(videoTitle, channel);
  const owner = channel.replace(/ - Topic$|VEVO$/, '');
  // Remove the artist from the title only if the name of the channel confirms it.
  const confirmed = guesses.find((g) => artistSimilarity(g.artist, owner) > 0.7);
  return confirmed ? { title: confirmed.title, artist: confirmed.artist } : { title: cleanTitle(videoTitle), artist: owner };
}
