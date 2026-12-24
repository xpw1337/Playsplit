import { useEffect, useRef } from 'react';
import { FIND_LABEL, type SplitStatus, type SplitView } from '../shared/types.ts';
import { post, useAction, useLoad } from './api.ts';
import { Choose } from './Choose.tsx';
import { Done } from './Done.tsx';
import { Review } from './Review.tsx';
import { Covers, Shelf } from './Shelf.tsx';
import { Cover, describeItems, SERVICE } from './ui.tsx';

const RUNNING: SplitStatus[] = ['researching', 'checking', 'assigning', 'writing'];
const STEPS = ['Check the songs', 'Choose a split', 'Review', 'Create'];

function stepOf(split: SplitView): number {
  if (split.status === 'done') return 4;
  if (split.status === 'writing' || split.plan?.groups.some((g) => g.playlistId)) return 3;
  if (split.plan) return 2;
  return split.recommendation ? 1 : 0;
}

/** Sends an operation to the server. Returns true if it worked. */
export type Act = (path: string, body?: unknown) => Promise<boolean>;

export interface PartProps {
  split: SplitView;
  act: Act;
  busy: boolean;
  error: string | undefined;
}

export function SplitPage({ id }: { id: string }) {
  const { data: split, error: loadError, reload, setData } = useLoad<SplitView>(
    `/api/splits/${id}`, (s) => RUNNING.includes(s.status) || s.status === 'paused',
  );
  const action = useAction();
  const heading = useRef<HTMLHeadingElement>(null);

  // After a change of the step, the keyboard continues at the top of the new step.
  const part = split && (split.status === 'checking' ? 'choosing' : split.status);
  const last = useRef<string>(undefined);
  useEffect(() => {
    if (last.current && part && last.current !== part) {
      heading.current?.focus({ preventScroll: true });
      scrollTo(0, 0);
    }
    last.current = part;
  }, [part]);

  const progress = split?.progress;
  const title = split && (progress?.total ? `${progress.done} of ${progress.total}, ${split.playlistName}` : split.playlistName);
  useEffect(() => {
    if (title) document.title = `${title} | Playsplit`;
    return () => { document.title = 'Playsplit'; };
  }, [title]);

  if (!split) {
    return loadError
      ? <p className="note bad" role="alert">{loadError.message} <a href="#/">Go to your playlists</a></p>
      : <p className="muted" role="status">Loading the split.</p>;
  }

  /** Some operations return the new split, the others start a step. */
  const act: Act = (path, body) => action.run(async () => {
    const answer = await post<Partial<SplitView>>(`/api/splits/${id}/${path}`, body);
    if (answer.id) setData(answer as SplitView);
    else await reload();
  });
  const props: PartProps = { split, act, busy: action.busy, error: (action.error ?? loadError)?.message };
  const back = () => {
    if (confirm('Choose a different split? This deletes the decisions that you made in this review.')) void act('back');
  };

  if (split.status === 'done') return <Done split={split} heading={heading} />;
  const step = stepOf(split);
  return (
    <article>
      <a className="backlink" href="#/">Your playlists</a>
      <div className="title">
        <Cover src={split.playlistImage} />
        <div className="grow">
          <h1 ref={heading} tabIndex={-1}>{split.playlistName}</h1>
          <p className="muted">
            {split.songs.length > 0 && <>{describeItems(split)}. </>}
            <a href={split.playlistUrl} target="_blank" rel="noreferrer">Open in {SERVICE[split.service]}</a>
          </p>
          <p className="muted basis">
            Split: {split.plan ? <b>{split.plan.title}</b> : 'not chosen yet'}.{' '}
            {split.status === 'review' && <button className="link" disabled={action.busy} onClick={back}>Choose a different split</button>}
          </p>
        </div>
      </div>
      <p className="step-now">Step {step + 1} of 4: <b>{STEPS[step]}</b></p>
      <ol className="steps">
        {STEPS.map((name, i) => (
          <li key={name} className={i < step ? 'past' : ''} aria-current={i === step ? 'step' : undefined}>{i < step ? '\u2713' : `${i + 1}.`} {name}</li>
        ))}
      </ol>
      {split.status === 'researching' && <Covers split={split} {...(progress?.label === FIND_LABEL && { revealed: progress.done })} />}
      {split.status === 'assigning' && <Covers split={split} />}
      {split.plan && split.songs.some((s) => s.assignment) && split.status !== 'assigning' && <Shelf split={split} />}
      {split.status !== 'review' && props.error && <p className="note bad" role="alert">{props.error}</p>}
      {split.notice && <p className="note">{split.notice}</p>}

      {(split.status === 'choosing' || split.status === 'checking') && <Choose {...props} />}
      {split.status === 'review' && <Review {...props} />}
      {RUNNING.includes(split.status) && split.status !== 'checking' && <Working split={split} />}
      {(split.status === 'paused' || split.status === 'failed') && <Stopped {...props} />}
    </article>
  );
}

function Working({ split }: { split: SplitView }) {
  const p = split.progress;
  const names: Partial<Record<SplitStatus, string>> = { assigning: 'Sorting the songs', writing: 'Creating the playlists' };
  return (
    <section className="working" role="status">
      <h2>{p?.label ?? names[split.status] ?? 'Starting'}</h2>
      {p && p.total > 0 && <p className="count">{p.done} of {p.total}</p>}
      <p className="muted">
        {split.status === 'researching' ? 'This can take a few minutes. ' : 'This takes a short time. '}
        You can close this page and come back later.
      </p>
    </section>
  );
}

function Stopped({ split, act, busy }: PartProps) {
  const resume = split.resumeAt && new Date(split.resumeAt).toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' });
  return (
    <section className="panel">
      <h2>{split.status === 'paused' ? 'The app is waiting' : 'The app stopped'}</h2>
      <p>{split.message}</p>
      {resume && <p>The app continues on {resume}. The server must run at that time.</p>}
      <div className="actions">
        {split.reconnect && <a className="button primary" href={`/auth/${split.service}/start`}>Connect {SERVICE[split.service]}</a>}
        <button className={split.reconnect ? 'button' : 'button primary'} disabled={busy} onClick={() => void act('retry')}>
          {split.status === 'paused' ? 'Try now' : 'Try again'}
        </button>
      </div>
    </section>
  );
}
