'use client';
import { useEffect, useState } from 'react';
import { SEAL_EXPLORER, SEAL_WALLET, leafString, readSealTx, verifyBundle } from '../../lib/verify-core.js';

// Everything below runs in the visitor's browser. Velta's server is asked
// for one thing only, and only when the visitor is signed in and types a
// receipt id: the proof bundle for their own receipt. The check itself uses
// the bundle plus the seal transaction read straight from a public Robinhood
// Chain RPC.

export default function VerifyClient() {
  const [id, setId] = useState('');
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('receipt');
    if (q) { setId(q); fetchProof(q); }
  }, []);

  async function fetchProof(rid) {
    setMsg(null); setResult(null);
    try {
      const r = await fetch('/api/seals?receipt=' + encodeURIComponent(rid.trim()));
      const j = await r.json().catch(() => null);
      if (r.status === 401) { setMsg('Sign in at /app to load a proof for your own receipt, or paste a proof someone shared with you below.'); return; }
      if (!r.ok) { setMsg(j?.error?.message || `HTTP ${r.status}`); return; }
      if (j.sealed === false) { setMsg(j.note || 'This receipt is not sealed yet.'); return; }
      setText(JSON.stringify(j, null, 2));
      await run(j);
    } catch (e) { setMsg(e.message); }
  }

  async function run(bundle) {
    setBusy(true); setMsg(null);
    let chain = {};
    let readError = null;
    try { chain = await readSealTx(bundle.seal.tx_hash); }
    catch (e) { readError = e.message; }
    const out = verifyBundle(bundle, chain);
    setResult({ ...out, bundle, readError });
    setBusy(false);
  }

  async function verifyPasted() {
    let bundle;
    try { bundle = JSON.parse(text); } catch { setMsg('That is not valid JSON. Paste the whole proof as you received it.'); return; }
    await run(bundle);
  }

  function download() {
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `velta-proof-${result?.bundle?.receipt?.id || 'receipt'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <h2>1. Your receipt</h2>
      <form className="vf-row" onSubmit={(e) => { e.preventDefault(); if (id.trim()) fetchProof(id); }}>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="r_… receipt id" maxLength={64} aria-label="Receipt id" />
        <button type="submit" className="btn">Load proof</button>
      </form>
      <p className="mute">Loading a proof needs you to be signed in, and works for your own receipts only. Anyone else can check a proof you share with them.</p>

      <h2>2. Or paste a proof</h2>
      <textarea className="vf-text" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
        placeholder='{"receipt": {...}, "leaf": "0x…", "proof": [...], "root": "0x…", "seal": {"tx_hash": "0x…"}}' aria-label="Proof JSON" />
      <div className="vf-actions">
        <button type="button" className="btn p" onClick={verifyPasted} disabled={busy || !text.trim()}>{busy ? 'Checking…' : 'Verify'}</button>
        {result?.bundle ? <button type="button" className="btn" onClick={download}>Download proof</button> : null}
      </div>
      {msg ? <p className="note">{msg}</p> : null}

      {result ? (
        <section className={`card vf-result ${result.ok ? 'vf-ok' : 'vf-bad'}`} aria-live="polite">
          <h3>{result.ok ? '✓ Verified against Robinhood Chain' : '✗ Not verified'}</h3>
          <ol className="vf-steps">
            {result.steps.map((s) => (
              <li key={s.id} className={s.ok ? 'ok' : 'bad'}>
                <b>{s.ok ? '✓' : '✗'} {s.label}</b>
                <code>{s.detail}</code>
              </li>
            ))}
          </ol>
          {result.readError ? <p className="note">The chain could not be read from your browser ({result.readError}). Open the transaction on the explorer and compare its input data with the root above.</p> : null}
          {result.bundle?.seal?.tx_hash ? (
            <p className="meta"><a href={`${SEAL_EXPLORER}/tx/${result.bundle.seal.tx_hash}`} target="_blank" rel="noopener noreferrer">Open the seal transaction on Blockscout</a></p>
          ) : null}
          {result.bundle?.receipt ? <p className="meta">Leaf string: <code>{leafString(result.bundle.receipt)}</code></p> : null}
        </section>
      ) : null}
      <p className="mute">Published seal wallet: <code>{SEAL_WALLET}</code></p>
    </>
  );
}
