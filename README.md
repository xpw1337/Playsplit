# Playsplit

Playsplit splits one big YouTube playlist into smaller ones. An AI examines each song, suggests ways to split the playlist, and sorts the songs. You approve the result, and then the app creates the new playlists in your account. Your original playlist does not change.

![The start page: one mixed playlist becomes four playlists](docs/start.png)

## How it works

**1. Choose a playlist.** Log in with your account and click a playlist. The app looks up each song in free music databases (MusicBrainz and Last.fm). It searches the web only for the songs that are still not clear.

**2. Choose a split.** Use one of the suggestions, for example by mood, style or decade. You can also type your own idea, and the app tells you if it works for this playlist.

![Three suggested ways to split a playlist](docs/choose.png)

**3. Review.** Each song gets a confidence value. You decide only about the songs with the lowest confidence, 10 at most. For all songs, you can see why they are in a sub-playlist, and you can move them.

![The review page with the songs that need a decision](docs/review.png)

**4. Create.** The app creates private playlists and adds the songs.

![The result: four new playlists](docs/done.png)

The screenshots show example data.

## Run it

You need [Node.js](https://nodejs.org) 22.18 or later, a Google OAuth client and an [OpenRouter](https://openrouter.ai/keys) key. The [setup guide](docs/setup.md) explains how to get them.

```bash
git clone https://github.com/xpw1337/Playsplit.git
cd Playsplit
npm install
cp .env.example .env    # then add your keys
npm run dev
```

Open http://127.0.0.1:3000.

## Limits

- **YouTube** permits approximately 200 added songs each day, for all users of the app together. If the app reaches the limit, it saves the progress and continues the next day.
- **Spotify** support is in the code, but it is tested only with a simulated service. Spotify requires a Premium account from the app owner and permits five other users. Read the [notes about Spotify](docs/setup.md#spotify-optional) first.
- **Cost:** the AI and the web search use your OpenRouter credit.

## Code

TypeScript, with [Hono](https://hono.dev) and SQLite on the server and React in the browser.

| Folder | Content |
|---|---|
| `server/` | Login, song research, AI requests and the steps of a split |
| `web/` | The web page |
| `shared/` | Types and rules that both use |
| `test/` | Tests with simulated services (`npm test`) |

## Status

The project is complete and works with YouTube. There is no active development since December 2026.
