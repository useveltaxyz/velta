'use client';
import { useCallback, useEffect, useState } from 'react';

// Everything on this page comes from /api/directory at load time. Signed-in
// visitors can also list tools, try a tool with their session, and report
// one. Tool answers are shown as text, never rendered as HTML.

async function call(url, { method = 'GET', body } = {}) {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = null;
  try { j = await r.json(); } catch { /* empty body */ }
  if (!r.ok) {
    const e = new Error(j?.error?.message || `HTTP ${r.status}`);
    e.code = j?.error?.code; e.status = r.status;
    throw e;
  }
  return j;
}

const EMPTY = { slug: '', name: '', description: '', endpoint: '', input_schema: '', homepage: '' };

export default function DirectoryClient() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [signedIn, setSignedIn] = useState(false);
  const [q, setQ] = useState('');

  const load = useCallback(async (query = '') => {
    try {
      const [d, me] = await Promise.all([
        call('/api/directory' + (query ? `?q=${encodeURIComponent(query)}` : '')),
        call('/api/me').catch(() => null),
      ]);
      setData(d); setErr(null); setSignedIn(!!me?.user);
    } catch (e) { setErr(e); setData(null); }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (err?.code === 'directory_disabled') {
    return <p className="note">The directory is switched off right now. Its state is on <a href="/status">/status</a>.</p>;
  }
  if (err) return <p className="note dir-err">The directory did not answer: {err.message}</p>;
  if (!data) return <p className="mute">Loading the directory…</p>;

  return (
    <>
      <form className="dir-search" onSubmit={(e) => { e.preventDefault(); load(q.trim()); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tools" maxLength={80} aria-label="Search tools" />
        <button type="submit" className="btn">Search</button>
      </form>
      <h2>Listed tools</h2>
      {data.tools.length === 0
        ? <p className="mute">{q ? 'No listed tool matches that search.' : 'No tools are listed yet. Be the first one below.'}</p>
        : <div className="rows">{data.tools.map((t) => <Tool key={t.slug} t={t} signedIn={signedIn} />)}</div>}
      <h2>List your tool</h2>
      {signedIn
        ? <Mine mine={data.mine || []} limits={data.limits} reload={() => load(q.trim())} />
        : <p className="mute"><a href="/app">Sign in</a> to list a tool. It is free and goes live immediately.</p>}
    </>
  );
}

function Tool({ t, signedIn }) {
  const [args, setArgs] = useState('{}');
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const tryIt = async () => {
    setBusy(true); setOut(null);
    try {
      let parsed;
      try { parsed = JSON.parse(args || '{}'); } catch { throw new Error('Arguments must be JSON'); }
      setOut(await call(`/api/directory/${t.slug}/call`, { method: 'POST', body: parsed }));
    } catch (e) { setOut({ error: e.message }); }
    setBusy(false);
  };
  const report = async () => {
    const reason = window.prompt(`What is wrong with ${t.name}?`);
    if (!reason) return;
    try {
      const r = await call(`/api/directory/${t.slug}/report`, { method: 'POST', body: { reason } });
      setMsg(r.already_reported ? 'You already reported this tool.' : 'Reported. Thank you.');
    } catch (e) { setMsg(e.message); }
  };

  return (
    <section className="card row dir-tool">
      <div className="sig"><b>{t.name}</b><code>{t.slug}</code><span className="meta">{t.endpoint_host}</span></div>
      <p className="mute">{t.description}</p>
      <p className="meta">{t.calls.toLocaleString('en-US')} calls{t.homepage ? <> · <a href={t.homepage} target="_blank" rel="noopener noreferrer nofollow">homepage</a></> : null}</p>
      {t.input_schema ? <details><summary>Input schema</summary><pre>{JSON.stringify(t.input_schema, null, 2)}</pre></details> : null}
      {signedIn ? (
        <details>
          <summary>Try it</summary>
          <textarea value={args} onChange={(e) => setArgs(e.target.value)} aria-label={`Arguments for ${t.slug}`} spellCheck={false} />
          <div className="dir-actions">
            <button type="button" className="btn" onClick={tryIt} disabled={busy}>{busy ? 'Calling…' : 'Call (free)'}</button>
            <button type="button" className="btn" onClick={report}>Report</button>
          </div>
          {msg ? <p className="meta">{msg}</p> : null}
          {out ? <pre className="dir-out">{JSON.stringify(out, null, 2)}</pre> : null}
        </details>
      ) : null}
    </section>
  );
}

function Mine({ mine, limits, reload }) {
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    const body = { slug: f.slug.trim(), name: f.name, description: f.description, endpoint: f.endpoint.trim() };
    if (f.input_schema.trim()) body.input_schema = f.input_schema;
    if (f.homepage.trim()) body.homepage = f.homepage.trim();
    try {
      await call('/api/directory', { method: 'POST', body });
      setF(EMPTY); setMsg('Listed. It is live now.'); reload();
    } catch (err) { setMsg(err.message); }
    setBusy(false);
  };
  const act = async (slug, method, body) => {
    if (method === 'DELETE' && !window.confirm(`Delete ${slug}? Its call count is lost.`)) return;
    try { await call(`/api/directory/${slug}`, { method, body }); reload(); } catch (err) { setMsg(err.message); }
  };

  return (
    <>
      {mine.length ? (
        <div className="rows">
          {mine.map((t) => (
            <section className="card row" key={t.slug}>
              <div className="sig"><b>{t.name}</b><code>{t.slug}</code><span className={`pill ${t.status === 'active' ? 'enabled' : 'not_live'}`}>{t.status}</span></div>
              <p className="meta">{t.endpoint} · {t.calls.toLocaleString('en-US')} calls</p>
              {t.status === 'hidden' ? <p className="mute">Hidden{t.hidden_reason ? ` (${t.hidden_reason})` : ''}. Only the operator can restore it.</p> : null}
              <div className="dir-actions">
                {t.status === 'active' ? <button type="button" className="btn" onClick={() => act(t.slug, 'PATCH', { status: 'paused' })}>Pause</button> : null}
                {t.status === 'paused' ? <button type="button" className="btn" onClick={() => act(t.slug, 'PATCH', { status: 'active' })}>Resume</button> : null}
                <button type="button" className="btn" onClick={() => act(t.slug, 'DELETE')}>Delete</button>
              </div>
            </section>
          ))}
        </div>
      ) : null}
      {mine.length < (limits?.maxListingsPerAccount ?? 5) ? (
        <form className="dir-form card row" onSubmit={submit}>
          <label>Slug (3-40 chars, lowercase, digits, hyphens)<input value={f.slug} onChange={set('slug')} required maxLength={40} pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" /></label>
          <label>Name<input value={f.name} onChange={set('name')} required maxLength={60} /></label>
          <label>What it does<textarea value={f.description} onChange={set('description')} required maxLength={500} /></label>
          <label>Endpoint (public https URL that accepts a JSON POST)<input value={f.endpoint} onChange={set('endpoint')} required maxLength={500} placeholder="https://api.example.com/my-tool" /></label>
          <label>Input schema, optional (JSON Schema with &quot;type&quot;: &quot;object&quot;)<textarea value={f.input_schema} onChange={set('input_schema')} spellCheck={false} /></label>
          <label>Homepage, optional<input value={f.homepage} onChange={set('homepage')} maxLength={300} placeholder="https://" /></label>
          <div className="dir-actions"><button type="submit" className="btn p" disabled={busy}>{busy ? 'Listing…' : 'List it (free)'}</button></div>
          {msg ? <p className="meta">{msg}</p> : null}
        </form>
      ) : <p className="mute">You have {mine.length} listings, the most one account can have. {msg}</p>}
    </>
  );
}
