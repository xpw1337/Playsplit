# Playsplit

Playsplit splits one large YouTube or Spotify playlist into smaller playlists. An AI examines each song, recommends how to split the playlist, and puts each song in a sub-playlist. You approve the result. Then the app creates the new playlists in your account.

## What it does

1. **Log in** with YouTube, Spotify or both (OAuth). You do not paste tokens.
2. **Select a playlist** from the list of your playlists.
3. **The app examines each song.** It looks in free music databases first. It searches the web only for the songs that are not clear. Each song gets a confidence value.
4. **Select how to split.** Use one of the recommendations, or type your own idea. The AI tells you if your idea works for this playlist. It also tells you which items do not fit, for example a podcast or a deleted video.
5. **Review.** You decide about the songs with the lowest confidence, 10 at most. The best guess is already selected, so you change only what is wrong. The app shows the other songs below 80% in a list. You can edit them or ignore them. If the app has no guess for a song in this list, it leaves the song out. For each song you can see why it is in a sub-playlist, move it, and undo the last change.
6. **Create.** The app creates private playlists and adds the songs. It does not change the original playlist.

## Set up

You need Node.js 22.18 or later.

```bash
git clone https://github.com/xpw1337/Playsplit.git
cd Playsplit
npm install
cp .env.example .env
```

Then put your values in `.env`. You can start with only one of the two music services.

### 1. APP_SECRET

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 2. YouTube

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. Select **External**, and keep the status **Testing**.
3. Add the scope `https://www.googleapis.com/auth/youtube`.
4. Add the Google account of each user to **Test users**.
5. Create an **OAuth client ID** with the type **Web application** and this redirect URI:
   `http://127.0.0.1:3000/auth/youtube/callback`
6. Copy the client ID and the secret to `.env`.

In the status **Testing**, Google stops each login after 7 days. The app then asks you to connect the account again.

### 3. Spotify

1. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), create an app and select **Web API**. The app owner must have Spotify Premium.
2. Add this redirect URI: `http://127.0.0.1:3000/auth/spotify/callback`. Spotify does not accept `localhost`.
3. Add each user in **User Management**. The limit is the owner and five other users.
4. Copy the client ID and the secret to `.env`.

### 4. OpenRouter

Make a key at [openrouter.ai/keys](https://openrouter.ai/keys) and add some credit. The app uses OpenRouter for the AI model and for the web search.

### 5. Last.fm (recommended for Spotify)

Make a free key at [last.fm/api/account/create](https://www.last.fm/api/account/create). Last.fm is the second music database. The app uses it if MusicBrainz is busy or does not have a song. It also adds tags and a short text about the song. Without this key, the app knows nothing about more of your Spotify songs.

### 6. Optional values

- `MUSICBRAINZ_CONTACT`: MusicBrainz asks each app for a contact address. Set this value if you use the app frequently.

`.env.example` shows all values.

## Run

```bash
npm run dev      # development, with automatic reload
```

```bash
npm run build    # production
npm start
```

Open http://127.0.0.1:3000.

| Command | Function |
|---|---|
| `npm run dev` | Starts the app for development |
| `npm run build` | Examines the types and builds the web page |
| `npm start` | Starts the built app |
| `npm test` | Runs the tests with simulated services |

To use a different address, change `BASE_URL` and the two redirect URIs. If you put the app on a server, use HTTPS. The server listens on `127.0.0.1`; set `HOST` and `PORT` to change this.

## Limits

- **YouTube:** the default limit is 10,000 units each day for all users together. Each new playlist and each added song costs 50 units, thus approximately 200 songs each day. If the app reaches the limit, it saves the progress and continues after the reset. The server must run at that time.
- **MusicBrainz:** one request each second, so the first split of a playlist with 100 songs takes some minutes. MusicBrainz is frequently busy. The app then uses Last.fm. Without a Last.fm key, a Spotify split can take much longer, and a YouTube split continues with the video data only. The app keeps the results for 30 days.
- **Web search:** a maximum of 150 songs in each split (`WEB_SEARCH_LIMIT`).
- **Users:** any person who can open the app and log in uses your OpenRouter credit. The Google test user list and the Spotify user list control who can log in.

## Spotify and AI

The [Spotify Developer Policy](https://developer.spotify.com/policy) does not permit Spotify content in an AI model. Playsplit thus finds each Spotify song in MusicBrainz or Last.fm, and sends only the data from these databases to the AI. For a song that is in neither database, the app has no guess. You decide about 10 of these songs at most, and the app leaves the others out. [`server/research/evidence.ts`](server/research/evidence.ts) applies this rule, and a test examines it.

This decreases the policy risk, but Spotify did not confirm that it is sufficient. The policy has other rules too. For example, it asks for a privacy policy for your users, and it limits products that combine Spotify with content from a different service. Read the policy before you give the app to other persons.

## Data

The app keeps its data in `data/playsplit.db` on your server. The login tokens are encrypted with `APP_SECRET`. **Disconnect** deletes the login and the splits of that account from the app.

## Code

| Folder | Content |
|---|---|
| `server/accounts.ts` | Login, sessions and tokens |
| `server/services/` | YouTube and Spotify |
| `server/research/` | Song research and confidence values |
| `server/ai/` | OpenRouter and the AI instructions |
| `server/splits/` | The steps of a split: recommend, assign, write |
| `web/` | The web page (React) |
| `test/` | Tests and simulated services |

## Design rules

- A strong color always means a sub-playlist. Yellow always means "your turn": the next step, or a song that needs a decision.
- All functions work with the keyboard. Press `/` to go to the search field.
- The page supports phones, and light and dark mode.

## License

ISC
