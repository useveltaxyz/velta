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
  const [seals, setSeals] = useState(null);
  const run = useRef(0);

  const check = useCallback(async () => {
    const mine = ++run.current;
    setBusy(true);
    const [out, sealData] = await Promise.all([
      runChecks(),
      fetch('/api/seals').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (run.current !== mine) return; // a newer run already owns the page
    setResults(out);
    setSeals(sealData);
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
      <h2>On-chain seals</h2>
      <p className="mute">
        Every hour, the receipts from completed UTC hours are hashed into a Merkle tree and the
        root is written to Robinhood Chain in one zero-value transaction. Only the root goes
        on-chain: no user, key, agent, prompt or answer. Each row below is one seal, exactly as
        <code> GET /api/seals</code> returned it just now.
      </p>
      <div className="rows">
        {seals === null ? (
          <section className="card row"><p className="sig"><b>Waiting for the seals API</b><span className="pill checking">checking</span></p>
          <p className="mute">Nothing is claimed until it answers.</p></section>
        ) : !seals.seals?.length ? (
          <section className="card row"><p className="sig"><b>No seals yet</b><span className="pill not_live">{seals.enabled ? 'enabled' : 'not enabled'}</span></p>
          <p className="mute">The first seal is written after the first completed UTC hour with receipts.</p></section>
        ) : seals.seals.map((s) => (
          <section className="card row" key={s.id}>
            <p className="sig">
              <b>Period ending {String(s.period_end).replace('T', ' ').slice(0, 16)} UTC</b>
              <span className={`pill ${s.status === 'confirmed' ? 'responding' : s.status === 'sent' ? 'degraded' : 'unknown'}`}>{s.status}</span>
              <span className="meta">{s.receipts} receipt{s.receipts === 1 ? '' : 's'}{s.block_number ? ` · block ${s.block_number}` : ''}</span>
            </p>
            <p className="mute">Merkle root <code>{s.root}</code></p>
            {s.tx_hash ? <p className="mute">Transaction <code>{s.tx_hash}</code> on Robinhood Chain (4663). The calldata is the tag VELTA-SEAL-1, then this root, the receipt count and the period end.</p> : null}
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
