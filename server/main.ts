import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.ts';
import { loadConfig, type Config } from './config.ts';
import { openDb, removeExpired } from './db.ts';

// Do not use --env-file for this. With it, --watch-path also watches the folder of .env,
// and each change in the database starts the server again.
if (existsSync('.env')) process.loadEnvFile();

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(`The server cannot start. ${(error as Error).message}`);
  process.exit(1);
}

const dev = process.argv.includes('--dev');
const base = new URL(config.baseUrl);
const port = Number(process.env['PORT'] || base.port || 3000);
const host = process.env['HOST'] || '127.0.0.1';

const db = openDb(config.dataDir);
const { app, runner } = createApp(config, db);

if (!dev) {
  if (!existsSync('dist/index.html')) {
    console.error('The web page is not built. Run "npm run build" first, or use "npm run dev".');
    process.exit(1);
  }
  app.use('*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

const api = getRequestListener(app.fetch);
const vite = dev
  ? await (await import('vite')).createServer({ server: { middlewareMode: true }, appType: 'spa' })
  : undefined;

const server = createServer((request, response) => {
  const url = request.url ?? '/';
  // Spotify accepts 127.0.0.1 but not localhost, and the login cookie works for one address only.
  if (base.hostname === '127.0.0.1' && request.headers.host?.startsWith('localhost') && request.method === 'GET') {
    response.writeHead(302, { Location: config.baseUrl + url }).end();
  } else if (!vite || /^\/(api|auth)\//.test(url)) {
    void api(request, response);
  } else {
    vite.middlewares(request, response);
  }
});

server.listen(port, host, () => {
  console.log(`Playsplit is ready at ${config.baseUrl}`);
  const missing = [
    !config.oauth.youtube && 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (YouTube)',
    !config.oauth.spotify && 'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET (Spotify)',
    !config.openRouterKey && 'OPENROUTER_API_KEY (AI)',
    !config.lastfmKey && 'LASTFM_API_KEY (second music database, recommended for Spotify)',
  ].filter(Boolean);
  for (const name of missing) console.log(`  Not configured: ${name}`);

  runner.resumeInterrupted();
  runner.resumePaused();
  setInterval(() => {
    runner.resumePaused();
    removeExpired(db);
  }, 5 * 60 * 1000).unref();
});
