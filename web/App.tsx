import { useEffect, useState } from 'react';
import type { MeView, ServiceName } from '../shared/types.ts';
import { post, useAction, useLoad } from './api.ts';
import { Home } from './Home.tsx';
import { Run } from './Shelf.tsx';
import { SplitPage } from './SplitPage.tsx';
import { groupStyle, Logo, SERVICE, ServiceIcon } from './ui.tsx';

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

  if (me.error) return <main className="page"><p className="note bad" role="alert">{me.error.message}</p></main>;
  if (!me.data) return null;
  const loggedIn = me.data.accounts.length > 0;

  return (
    <>
      <header className="topbar">
        <Logo />
        {loggedIn && <Accounts me={me.data} reload={me.reload} />}
      </header>
      <main className="page">
        {loginError.text && (
          <p className="note bad" role="alert">
            {loginError.text} <button className="link" onClick={loginError.clear}>Close</button>
          </p>
        )}
        {loggedIn && !me.data.aiReady && (
          <p className="note">The server has no OPENROUTER_API_KEY. You can see your playlists, but you cannot split them.</p>
        )}
        {!loggedIn ? <Login me={me.data} />
          : splitId ? <SplitPage key={splitId} id={splitId} />
          : <Home key={me.data.accounts.map((a) => a.service).join()} me={me.data} />}
      </main>
    </>
  );
}

const ALL: ServiceName[] = ['youtube', 'spotify'];
const EXAMPLE = [['High energy', 20], ['Feel good', 12], ['Late night', 14], ['Slow and sad', 8]] as const;
/** The order of the example songs before the split. The numbers are the sub-playlists. */
const MIXED = '320023010220002332011301200131102220311000232102002101'.split('').map(Number);

function Login({ me }: { me: MeView }) {
  return (
    <section className="login">
      <div>
        <h1>Split one big playlist into smaller ones</h1>
        <p className="lead">
          Playsplit checks each song, suggests how to split the playlist, and creates the new playlists in your account.
          You approve everything first. Your original playlist does not change.
        </p>
        <div className="logins">
          {ALL.map((service) =>
            me.available.includes(service) ? (
              <a key={service} className="button" href={`/auth/${service}/start`}>
                <ServiceIcon service={service} />Log in with {SERVICE[service]}
              </a>
            ) : (
              <p key={service} className="muted">{SERVICE[service]} is not available. The server settings have no client ID for it.</p>
            ))}
        </div>
        <p className="muted">You can connect the other service later.</p>
      </div>
      <figure className="example">
        <figcaption>For example, <b>Everything I like</b> with 54 songs</figcaption>
        <div className="shelf" aria-hidden="true">
          <span className="run mixed">{MIXED.map((group, i) => <i key={i} style={groupStyle(group)} />)}</span>
        </div>
        <figcaption>becomes four playlists</figcaption>
        <div className="shelf" aria-hidden="true">{EXAMPLE.map(([name, count], i) => <Run key={name} count={count} group={i} />)}</div>
        <ul className="legend">
          {EXAMPLE.map(([name, count], i) => (
            <li key={name} style={groupStyle(i)}><i className="dot" />{name} <b>{count}</b></li>
          ))}
        </ul>
      </figure>
    </section>
  );
}

function Accounts({ me, reload }: { me: MeView; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const leave = (path: string) => void run(async () => {
    await post(path);
    await reload();
    location.hash = '';
  });
  const disconnect = (service: ServiceName) => {
    const name = SERVICE[service];
    if (confirm(`Disconnect ${name}? This deletes your ${name} login and your ${name} splits from Playsplit. The playlists in your ${name} account stay.`)) {
      leave(`/api/accounts/${service}/disconnect`);
    }
  };
  const missing = me.available.filter((s) => !me.accounts.some((a) => a.service === s));
  return (
    <nav aria-label="Accounts">
      {missing.map((service) => (
        <a key={service} className="connect" href={`/auth/${service}/start`}><ServiceIcon service={service} />Connect {SERVICE[service]}</a>
      ))}
      {/* The browser closes a popover with the Esc key or with a click outside. */}
      <button className="button small" popoverTarget="accounts">Accounts</button>
      <div id="accounts" popover="auto">
        <ul>
          {me.accounts.map((a) => (
            <li key={a.service}>
              <ServiceIcon service={a.service} />
              <span className="grow">{SERVICE[a.service]}: {a.name}</span>
              <button className="link" disabled={busy} onClick={() => disconnect(a.service)}>Disconnect</button>
            </li>
          ))}
        </ul>
        {error && <p className="note bad" role="alert">{error.message}</p>}
        <button className="button small" disabled={busy} onClick={() => leave('/api/logout')}>Log out</button>
      </div>
    </nav>
  );
}
