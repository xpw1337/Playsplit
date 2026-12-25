# Setup guide

Copy `.env.example` to `.env` and add these values. `.env.example` shows all values, also the optional ones.

## App secret

`APP_SECRET` protects the login tokens in the database. Make one with this command:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## YouTube

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. Select **External**, and keep the status **Testing**.
3. Add the scope `https://www.googleapis.com/auth/youtube`.
4. Add the Google account of each user to **Test users**.
5. Create an **OAuth client ID** with the type **Web application** and this redirect URI:
   `http://127.0.0.1:3000/auth/youtube/callback`
6. Copy the client ID and the secret to `.env`.

In the status **Testing**, Google stops each login after 7 days. The app then asks you to connect the account again.

## OpenRouter

Make a key at [openrouter.ai/keys](https://openrouter.ai/keys) and add some credit. The app uses OpenRouter for the AI model and for the web search. Each person who can log in uses your credit.

## Last.fm (recommended)

Make a free key at [last.fm/api/account/create](https://www.last.fm/api/account/create). The app uses Last.fm if MusicBrainz is busy or does not have a song. Without this key, the app knows less about some songs, and it stops asking MusicBrainz after some failures in sequence.

## Spotify (optional)

Good to know about Spotify:

- The app owner must have Spotify Premium. The [limit](https://developer.spotify.com/documentation/web-api/concepts/user-management) is the owner and five other users.
- The [Spotify Developer Policy](https://developer.spotify.com/policy) does not permit Spotify content in an AI model. Playsplit thus finds each Spotify song in MusicBrainz or Last.fm, and sends only the data from these databases to the AI. [`server/research/evidence.ts`](../server/research/evidence.ts) applies this rule, and a test examines it. If a song is in neither database, the app has no guess for it.
- This decreases the policy risk, but Spotify did not confirm that it is sufficient. The policy also does not permit the analysis of Spotify content, and it limits products that use content from a different service.
- The automatic tests use a simulated Spotify service, so start with a small playlist.

To connect Spotify:

1. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), create an app and select **Web API**.
2. Add this redirect URI: `http://127.0.0.1:3000/auth/spotify/callback`. Spotify does not accept `localhost`.
3. Add each user in **User Management**.
4. Copy the client ID and the secret to `.env`.

## Commands

| Command | Function |
|---|---|
| `npm run dev` | Starts the app for development, with automatic reload |
| `npm run build` | Examines the types and builds the web page |
| `npm start` | Starts the built app |
| `npm test` | Runs the tests with simulated services |

To use a different address, change `BASE_URL` and the redirect URIs. If you put the app on a server, use HTTPS. The server listens on `127.0.0.1`; set `HOST` and `PORT` to change this.

## Limits

- **YouTube:** the default limit is 10,000 units each day for all users together. Each new playlist and each added song costs 50 units. The app continues after the limit resets, but the server must run at that time.
- **MusicBrainz:** one request each second, so the first split of a playlist with 100 songs takes some minutes. The app keeps the results for 30 days.
- **Web search:** a maximum of 150 songs in each split (`WEB_SEARCH_LIMIT`).

## Data

The app keeps its data in `data/playsplit.db` on your server. The login tokens are encrypted with `APP_SECRET`. **Disconnect** deletes the login and the splits of that account from the app.
