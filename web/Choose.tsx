import { useEffect, useRef, useState } from 'react';
import { CONFIDENCE_LIMIT, MAX_DECISIONS, type GroupIdea, type SplitView } from '../shared/types.ts';
import type { PartProps } from './SplitPage.tsx';
import { groupStyle, nameOf, percent, plural, PROBLEM } from './ui.tsx';

const VERDICT = {
  clean: 'This playlist splits well',
  mixed: 'This playlist splits well, with a few exceptions',
  poor: 'This playlist does not split well',
};
const ANSWER = {
  yes: 'Your idea works',
  partly: 'Your idea works for some of the songs',
  no: 'Your idea does not work for this playlist',
};

export function Choose({ split, act, busy }: PartProps) {
  const r = split.recommendation;
  const checking = split.status === 'checking';
  return (
    <>
      {r && (
        <section>
          <h2>{VERDICT[r.verdict]}</h2>
          <p className="lead">{r.message}</p>
          <NotClear split={split} />
          <div className="options">
            {r.options.map((option, i) => (
              <div className="panel option" key={i}>
                <h3>{option.title}{i === 0 && r.options.length > 1 && <span className="tag">Best fit</span>}</h3>
                <p>{option.why}</p>
                <Groups groups={option.groups} />
                <button className={i === 0 ? 'button primary' : 'button'} disabled={busy || checking}
                  aria-label={`Use this split: ${option.title}`} onClick={() => void act('choose', { option: i })}>Use this split</button>
              </div>
            ))}
          </div>
        </section>
      )}
      <Idea split={split} act={act} busy={busy} checking={checking} />
    </>
  );
}

const Groups = ({ groups }: { groups: GroupIdea[] }) => (
  <dl className="groups">
    {groups.map((g, i) => (
      <div key={g.name} style={groupStyle(i)}>
        <dt>{g.name}</dt>
        <dd>{g.description}</dd>
      </div>
    ))}
  </dl>
);

/** The answer appears directly below the question, and the page does not move. */
function Idea({ split, act, busy, checking }: Omit<PartProps, 'error'> & { checking: boolean }) {
  const check = split.basisCheck;
  const [text, setText] = useState(check?.text ?? '');
  const answer = useRef<HTMLHeadingElement>(null);
  const wasChecking = useRef(false);
  useEffect(() => {
    if (wasChecking.current && !checking) answer.current?.focus();
    wasChecking.current = checking;
  }, [checking]);

  return (
    <section className="panel idea">
      <h2><label htmlFor="idea">Or type your own idea</label></h2>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy && !checking) void act('check', { text }); }}>
        <input id="idea" required minLength={2} maxLength={500} value={text} autoComplete="off"
          placeholder="For example: gym, study, party" onChange={(e) => setText(e.target.value)} />
        <button className="button" disabled={text.trim().length < 2} aria-disabled={busy || checking}>Check my idea</button>
      </form>
      <div role="status">
        {checking && <p className="thinking">Checking if "{check?.text}" works for these songs.</p>}
        {!checking && check?.message && (
          <div className="answer">
            <h3 ref={answer} tabIndex={-1}>{ANSWER[check.verdict]}</h3>
            <p>{check.message}</p>
            {check.verdict !== 'no' && (
              <>
                <button className="button" disabled={busy} onClick={() => void act('choose', { option: 'custom' })}>Use my split</button>
                <Groups groups={check.groups} />
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Says which items are not clear now. */
function NotClear({ split }: { split: SplitView }) {
  const unclear = split.songs.filter((s) =>
    s.problem !== 'unavailable' && (s.problem || !s.profile || s.profile.confidence < CONFIDENCE_LIMIT));
  const keys = new Set(unclear.map((s) => s.key));
  const gone = split.songs.filter((s) => s.problem === 'unavailable');
  const reasons = new Map(split.recommendation?.outliers.map((o) => [o.key, o.reason]));
  const odd = split.songs.filter((s) => reasons.has(s.key) && !keys.has(s.key) && s.problem !== 'unavailable');
  const parts = [
    unclear.length > MAX_DECISIONS
      ? `${unclear.length} items are not clear, and you will decide about ${MAX_DECISIONS} of them`
      : unclear.length && `${plural(unclear.length, 'item')} will need your decision`,
    odd.length && `${plural(odd.length, 'song')} possibly ${odd.length === 1 ? 'does' : 'do'} not fit`,
    gone.length && `${plural(gone.length, 'item')} ${gone.length === 1 ? 'is' : 'are'} not available`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <details className="note">
      <summary>{parts.join(', ')}</summary>
      <ul>
        {[...unclear, ...odd, ...gone].map((s) => (
          <li key={s.key}>
            <b>{nameOf(s)}</b>.{' '}
            {s.problem ? PROBLEM[s.problem] : reasons.get(s.key) ?? `The app is only ${percent(s.profile?.confidence ?? 0)} sure what this song is.`}
          </li>
        ))}
      </ul>
    </details>
  );
}
