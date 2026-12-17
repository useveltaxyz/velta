'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CHECKS, STATE_LABEL, componentStates, runChecks } from './status-logic.js';

// The checks run in the visitor's own browser, against this same origin, so
// the page shows what actually answered them just now — not a server-side
// claim about itself, and not a history Velta does not keep.
export default function StatusClient() {
  const [results, setResults] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = useRef(0);

  const check = useCallback(async () => {
    const mine = ++run.current;
    setBusy(true);
    const out = await runChecks();
    if (run.current !== mine) return; // a newer run already owns the page
    setResults(out);
    setCheckedAt(new Date());
    setBusy(false);
  }, []);

  useEffect(() => { check(); }, [check]);

  const statusPayload = results?.find((r) => r.id === 'status')?.payload ?? null;
  const components = results ? componentStates(statusPayload) : null;

  return (
    <>
      <div className="bar">
        <button type="button" className="btn" onClick={check} disabled={busy}>
          {busy ? 'Checking…' : 'Run the checks again'}
        </button>
        <span className="meta" aria-live="polite">
          {checkedAt
            ? `checked from this browser at ${checkedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`
            : 'checking this origin from your browser…'}
        </span>
      </div>
      <p className="mute">
        Every check except the status API itself is rate-limited per IP, so running this page many
        times in a minute can turn a healthy endpoint into “unknown”. That is the honest answer for a
        refused check, not an outage.
      </p>

      <h2>Main product and components</h2>
      <p className="mute">
        The Velta account rows come first. These come from the booleans <code>GET /api/status</code> sent back, so “enabled” means the
        server says so — this page did not exercise any of them. “Not live” means the thing does not
        exist for you to use, however much code or planning sits behind it.
      </p>
      <div className="rows">
        {(components ?? [{ id: 'waiting', name: 'Waiting for the status API', state: 'checking', detail: 'Nothing is claimed until it answers.' }]).map((c) => (
          <section className="card row" key={c.id}>
            <p className="sig">
              <b>{c.name}</b>
              <span className={`pill ${c.state}`}>{STATE_LABEL[c.state]}</span>
            </p>
            <p className="mute">{c.detail}</p>
          </section>
        ))}
      </div>
      <h2>Interim and supporting endpoints, called just now</h2>
      <div className="rows">
        {(results ?? CHECKS.map((c) => ({ ...c, state: 'checking', detail: 'Waiting for the answer.' }))).map((r) => (
          <section className="card row" key={r.id}>
            <p className="sig">
              <b>{r.name}</b>
              <span className={`pill ${r.state}`}>{STATE_LABEL[r.state]}</span>
              <code>{r.endpoint}</code>
              {r.http ? <span className="meta">HTTP {r.http} · {r.ms} ms</span> : null}
            </p>
            <p className="mute">{r.detail}</p>
          </section>
        ))}
      </div>

    </>
  );
}
