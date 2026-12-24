import { useEffect, useState } from 'react';
import type { MeView, ServiceName } from '../shared/types.ts';
import { post, SERVICE, useAction, useLoad } from './api.ts';
import { Home } from './Home.tsx';
import { SplitPage } from './SplitPage.tsx';

const LOGIN_ERRORS: Record<string, string> = {
  not_configured: 'This service has no client ID and secret in the server settings. Refer to the README file.',
  login_expired: 'The login took too long, or it started in a different browser. Try again.',
  login_cancelled: 'You stopped the login. The app did not connect the account.',
  login_failed: 'The login did not work. The server log has the details. Try again.',
  no_channel: 'This Google account has no YouTube channel, so it has no playlists. Select a different account.',
  missing_permission: 'The app needs all the permissions on the login page. Try again and select all of them.',
  spotify_user_list: 'Spotify did not accept this user. In the Spotify dashboard, open your app and add the user in "User Management". The app owner must have Spotify Premium.',
};

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => {
      setHash(location.hash);
      scrollTo(0, 0);
    };
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return hash;
}

/** Reads the error of the login from the address one time, then removes it from the address. */
function useLoginError() {
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('error'));
  useEffect(() => {
    if (code) history.replaceState(null, '', location.pathname + location.hash);
  }, [code]);
  return { text: code ? LOGIN_ERRORS[code] ?? LOGIN_ERRORS['login_failed'] : undefined, clear: () => setCode(null) };
}

export function App() {
  const me = useLoad<MeView>('/api/me');
  const hash = useHash();
  const loginError = useLoginError();
  const splitId = /^#\/split\/([\w-]+)$/.exec(hash)?.[1];

  if (me.error) return <main className="page narrow"><p className="note bad" role="alert">{me.error.message}</p></main>;
  if (!me.data) return null;
  const loggedIn = me.data.accounts.length > 0;

  return (
    <>
      {loggedIn && <TopBar me={me.data} reload={me.reload} />}
      <main className={loggedIn ? 'page' : 'page narrow'}>
        {loginError.text && (
          <p className="note bad" role="alert">
            {loginError.text} <button className="link" onClick={loginError.clear}>Close</button>
          </p>
        )}
        {loggedIn && !me.data.aiReady && (
          <p className="note warn">The server has no OPENROUTER_API_KEY. You can see your playlists, but you cannot split them.</p>
        )}
        {!loggedIn ? <Login me={me.data} /> : splitId ? <SplitPage key={splitId} id={splitId} /> : <Home key={me.data.accounts.map((a) => a.service).join()} me={me.data} />}
      </main>
    </>
  );
}

const ALL: ServiceName[] = ['youtube', 'spotify'];

function Login({ me }: { me: MeView }) {
  return (
    <section className="login">
      <div className="strip big" aria-hidden="true">
        {Array.from({ length: 42 }, (_, i) => (
          <span key={i} className="bar" style={{ background: `var(--group-${Math.floor(i / 14) + 1})`, marginLeft: i > 0 && i % 14 === 0 ? 22 : undefined }} />
        ))}
      </div>
      <h1>One large playlist becomes several good ones.</h1>
      <p className="lead">
        Playsplit examines each song, recommends how to split the playlist, and creates the new playlists in your account.
        It does not change your original playlist.
      </p>
      <div className="stack">
        {ALL.map((service) =>
          me.available.includes(service) ? (
            <a key={service} className="button" href={`/auth/${service}/start`}>Log in with {SERVICE[service]}</a>
          ) : (
            <p key={service} className="muted">
              {SERVICE[service]} is not available. The server settings have no client ID for it.
            </p>
          ))}
      </div>
    </section>
  );
}

function TopBar({ me, reload }: { me: MeView; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const disconnect = (service: ServiceName) => {
    const name = SERVICE[service];
    if (!confirm(`Disconnect ${name}? This deletes your ${name} login and your ${name} splits from Playsplit. The playlists in your ${name} account stay.`)) return;
    void run(async () => {
      await post(`/api/accounts/${service}/disconnect`);
      await reload();
      location.hash = '';
    });
  };
  return (
    <header className="topbar">
      <a className="logo" href="#/">
        <span aria-hidden="true"><i /><i /><i /></span>Playsplit
      </a>
      <nav aria-label="Accounts">
        {me.accounts.map((a) => (
          <span key={a.service} className="account">
            <b>{SERVICE[a.service]}</b> {a.name}
            <button className="link" disabled={busy} onClick={() => disconnect(a.service)}>Disconnect</button>
          </span>
        ))}
        {me.available.filter((s) => !me.accounts.some((a) => a.service === s)).map((service) => (
          <a key={service} className="button small quiet" href={`/auth/${service}/start`}>Connect {SERVICE[service]}</a>
        ))}
        <button className="button small quiet" disabled={busy} onClick={() => void run(async () => {
          await post('/api/logout');
          await reload();
          location.hash = '';
        })}>Log out</button>
      </nav>
      {error && <p className="note bad" role="alert">{error.message}</p>}
    </header>
  );
}
