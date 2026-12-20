'use client';
import { useEffect, useState, useCallback } from 'react';
import { SiteNav } from '../site-nav.jsx';

const usd = (n) => { n = +n || 0; const a = Math.abs(n); return (n < 0 ? '-$' : '$') + (a === 0 ? '0.00' : a < 0.01 ? a.toFixed(5) : a < 0.1 ? a.toFixed(4) : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })); };
const when = (t) => { const s = (Date.now() - new Date(t)) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
const TABS = [['overview', 'Overview'], ['playground', 'Playground'], ['keys', 'API keys'], ['agents', 'Agents'], ['billing', 'Free tier'], ['records', 'Records']];
const LEVELS = ['New', 'Active', 'Steady', 'Established'];
const lvl = (a) => { const r = a.receipts, d = (Date.now() - new Date(a.created_at)) / 864e5; return r >= 500 && d >= 30 ? 3 : r >= 50 ? 2 : r >= 10 ? 1 : 0; };
const ERRS = { google_not_configured: 'Google sign-in is not configured yet.', not_configured: 'Velta setup is not complete yet. Sign-in is disabled.', state_mismatch: 'Sign-in expired, please try again.', token_failed: 'Google did not accept the sign-in. Try again.', signin_failed: 'Sign-in failed. Try again.', profile_failed: 'Google did not share a verified profile.', no_code: 'Sign-in was cancelled.' };

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error ? `${r.status} ${j.error.code}: ${j.error.message}` : `Request failed (${r.status})`);
  return j;
}

const Tile = ({ l, v, e, a }) => (<div className="card tile"><small>{l}</small><b className={a ? 'a' : ''}>{v}</b><em>{e}</em></div>);

export default function Console() {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState('overview');
  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');
  const say = (m) => { setToast(m); clearTimeout(say.t); say.t = setTimeout(() => setToast(''), 3000); };
  const load = useCallback(async () => { try { setD(await api('/api/me')); } catch (e) { setErr(e.message); setD({ user: null, config: {} }); } }, []);

  useEffect(() => {
    const h = () => { const t = location.hash.slice(1); if (TABS.some((x) => x[0] === t)) setTab(t); };
    h(); addEventListener('hashchange', h);
    const p = new URLSearchParams(location.search);
    if (p.get('error')) setErr(ERRS[p.get('error')] || 'Something went wrong.');
    load();
    return () => removeEventListener('hashchange', h);
  }, [load]);

  const go = (t) => { location.hash = t; setTab(t); };
  const act = async (fn, ok) => { setErr(''); try { const r = await fn(); if (ok) say(typeof ok === 'function' ? ok(r) : ok); await load(); return r; } catch (e) { setErr(e.message); } };

  return (<>
    <SiteNav current="/app" action={d?.user
      ? <button className="btn" style={{ minHeight: 38, padding: '0 16px', marginLeft: 6 }} onClick={async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/'; }}>Sign out</button>
      : d?.config?.signInReady
        ? <a href="/api/auth/google" className="btn p">Sign in</a>
        : <a href="/status" className="btn p">Live status</a>} />
    <main className="wrap cs">
      <div className="eb">Console</div><h1>Velta <i>console.</i></h1><p style={{ color: 'var(--mute)' }}>Live public free tier. Sign in with Google, create a Velta key, and call free and paid models: 10 free requests per account per UTC day. Velta pays for every call: there are no top-ups and no payments.</p>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
      {!d ? <div className="card gate"><div><b>Loading…</b></div><p>Connecting to your account.</p></div>
        : !d.user ? <SignIn cfg={d.config} />
        : <>
          <div className="card who-bar"><div className="u">{d.user.picture ? <img src={d.user.picture} alt="" width="38" height="38" style={{ borderRadius: '50%' }} referrerPolicy="no-referrer" /> : <div className="av">{(d.user.name || 'V')[0]}</div>}<div><b>{d.user.name || d.user.email}</b><small>{d.user.email}</small></div></div>
            <div className="bal-chip"><span>{usd(d.balance?.available_usd ?? d.user.balance)}</span><small>test credits · no cash value{d.balance?.reserved_usd ? ` · ${usd(d.balance.reserved_usd)} reserved` : ''}</small></div></div>
          <Setup cfg={d.config} />
          {d.user.status === 'paused' && <div className="err" role="alert" style={{ marginTop: 14 }}>Model calls are paused for this account by the operator. Your credits, keys and records are unchanged.</div>}
          {d.config?.killSwitch && <div className="err" role="alert" style={{ marginTop: 14 }}>The operator kill switch is on: model calls are disabled for everyone right now.</div>}
          <div className="app">
            <nav className="side" aria-label="Console sections">{TABS.map(([k, l]) => <a key={k} href={'#' + k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}<small>{k === 'keys' ? d.keys.length : k === 'agents' ? d.agents.length : ''}</small></a>)}</nav>
            <div className="pane">
              {tab === 'overview' && <Overview d={d} go={go} />}
              {tab === 'playground' && <Playground d={d} act={act} setErr={setErr} load={load} />}
              {tab === 'keys' && <Keys d={d} act={act} />}
              {tab === 'agents' && <Agents d={d} act={act} />}
              {tab === 'billing' && <FreeTier d={d} act={act} />}
              {tab === 'records' && <Records d={d} />}
            </div>
          </div>
        </>}
    </main>
    <div className={'toast' + (toast ? ' on' : '')} role="status">{toast}</div>
  </>);
}

const SETUP = [['database', 'Account database'], ['session', 'Session secret'], ['google', 'Google sign-in'],
  ['publicSignUp', 'Public sign-up'], ['appUrl', 'App URL'], ['operator', 'Operator account'], ['openrouter', 'Model access']];

function SignIn({ cfg }) {
  if (!cfg?.signInReady) {
    // Exact status, no decorative button: there is no account to sign in
    return (<div className="card box" style={{ marginTop: 16 }}><h3>Velta accounts are not set up yet</h3>
      <p style={{ color: 'var(--mute)', fontSize: 14.5 }}>No sign-in, no Velta balance and no custodial model calls exist yet. This is the live setup state, checked on the server:</p>
      <ul className="cfg">{SETUP.map(([k, l]) => <li key={k} className={cfg?.[k] ? 'ok' : ''}><b>{cfg?.[k] ? 'ready' : 'not configured'}</b>{l}</li>)}
        <li className={cfg?.killSwitch ? '' : 'ok'}><b>{cfg?.killSwitch ? 'on' : 'off'}</b>Operator kill switch</li></ul>
      <p style={{ color: 'var(--mute)', fontSize: 14.5 }}>Read-only tools and the model catalog work without an account.</p>
      <a className="btn p" href="/tools">See the tools</a></div>);
  }
  return (<div className="card gate"><div><b>Sign in to Velta</b>
    <a className="btn p" href="/api/auth/google">Continue with Google</a></div>
    <p>Anyone can sign in with a Google account, create a Velta key and call verified $0 free models: 10 free requests per account per UTC day, up to 5 live keys. Velta pays for every call: there are no purchases, top-ups or payments, and Velta takes no fee.</p></div>);
}

function Setup({ cfg }) {
  const all = [...SETUP, ['completionsEnabled', 'Model calls enabled']];
  const items = all.filter(([k]) => cfg && k in cfg);
  const missing = items.filter(([k]) => !cfg[k]);
  if (!missing.length) return null;
  return (<div className="card box" style={{ marginTop: 16 }}><h3>Setup</h3><p style={{ color: 'var(--mute)', fontSize: 14.5 }}>Part of Velta is still being configured by the site owner.</p>
    <ul className="cfg">{items.map(([k, l]) => <li key={k} className={cfg[k] ? 'ok' : ''}><b>{cfg[k] ? 'ready' : 'missing'}</b>{l}</li>)}</ul></div>);
}

function Activity({ rows }) {
  if (!rows.length) return <div className="empty">Nothing yet.</div>;
  return (<div className="scroll"><table className="tb2"><thead><tr><th>When</th><th>What</th><th className="n">Amount</th></tr></thead><tbody>
    {rows.map((l, i) => <tr key={i}><td>{when(l.created_at)}</td><td>{l.description}</td><td className="n" style={{ color: l.amount > 0 ? '#8ff0c3' : 'var(--acc2)' }}>{l.amount > 0 ? '+' : ''}{usd(l.amount)}</td></tr>)}</tbody></table></div>);
}

function Overview({ d, go }) {
  const days = [...Array(7)].map((_, i) => { const x = new Date(); x.setDate(x.getDate() - 6 + i); return x.toISOString().slice(0, 10); });
  const mx = Math.max(1e-9, ...days.map((k) => d.days[k] || 0)), today = days[6];
  return (<><h2>Overview</h2><p className="d">What your account and agents are doing.</p>
    <div className="tiles"><Tile l="Free requests today" v={`${d.user.freeToday ?? 0} / ${d.user.freeDailyLimit ?? 10}`} e="per account, resets 00:00 UTC" a /><Tile l="Spent today" v={usd(d.user.today ?? d.days[today] ?? 0)} e={d.config?.accountDailyCapUsd ? `of ${usd(d.config.accountDailyCapUsd)} account daily cap` : 'models'} /><Tile l="Balance (test credits)" v={usd(d.balance?.available_usd ?? d.user.balance)} e={d.balance?.reserved_usd ? `${usd(d.balance.reserved_usd)} reserved · no cash value` : 'no cash value · paid by Velta'} /><Tile l="API keys" v={d.keys.length} e={d.keys.filter((k) => k.status === 'active').length + ' active'} /></div>
    <div className="card box"><h3>Model spend, last 7 days</h3><div className="chart">{days.map((k) => <div key={k}><i style={{ height: Math.max(2, (d.days[k] || 0) / mx * 100) + '%' }} title={usd(d.days[k] || 0)} />{k.slice(8)}</div>)}</div></div>
    <div className="card box"><h3>Get set up</h3><ul className="chk">
      <li className={d.receipts.length ? 'ok' : ''}>Use your free tier<a href="#billing" onClick={() => go('billing')}>Free tier</a></li>
      <li className={d.keys.length ? 'ok' : ''}>Create an API key<a href="#keys" onClick={() => go('keys')}>Keys</a></li>
      <li className={d.agents.length ? 'ok' : ''}>Add an agent with a budget<a href="#agents" onClick={() => go('agents')}>Agents</a></li>
      <li className={d.receipts.length ? 'ok' : ''}>Make your first call<a href="#playground" onClick={() => go('playground')}>Playground</a></li></ul></div>
    <div className="card box"><h3>Recent activity</h3><Activity rows={d.ledger.slice(0, 8)} /></div></>);
}

function Playground({ d, setErr, load }) {
  const keys = d.keys.filter((k) => k.status === 'active');
  const [k, setK] = useState(keys[0]?.id || ''), [m, setM] = useState('velta/auto'), [p, setP] = useState(''), [busy, setBusy] = useState(false), [out, setOut] = useState(null), [stream, setStream] = useState(true);
  if (!keys.length) return (<><h2>Playground</h2><div className="card box empty">Create an API key first.<br /><br /><a className="btn p" href="#keys">Create a key</a></div></>);
  const run = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true); setOut(null);
    try {
      if (!stream) {
        const r = await api('/api/playground', 'POST', { key_id: k, model: m, prompt: p });
        setOut({ text: r.choices?.[0]?.message?.content || '(empty answer)', v: r.velta });
      } else {
        const r = await fetch('/api/playground', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key_id: k, model: m, prompt: p, stream: true }) });
        if (!r.ok || !r.body) { const j = await r.json().catch(() => ({})); throw new Error(j?.error ? `${r.status} ${j.error.code}: ${j.error.message}` : `Request failed (${r.status})`); }
        const reader = r.body.getReader(), dec = new TextDecoder();
        let buf = '', text = '', v = null;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split('\n'); buf = lines.pop();
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            try {
              const o = JSON.parse(raw);
              if (o.velta) v = o.velta;
              if (o.error) throw new Error(`${o.error.code}: ${o.error.message}`);
              text += o.choices?.[0]?.delta?.content || '';
            } catch (x) { if (x.message.includes(':')) throw x; }
          }
          setOut({ text: text || '…', v });
        }
        setOut({ text: text || '(empty answer)', v });
      }
    } catch (x) { setErr(x.message); } finally { setBusy(false); load(); }
  };
  const key = d.keys.find((x) => x.id === k), ag = d.agents.find((a) => a.id === key?.agent_id);
  return (<><h2>Playground</h2><p className="d">Send a real request through Velta, streaming token by token or in one response. Use velta/auto or a model id from /api/v1/models. {d.config?.freeModelsOnly ? 'Free tier: only verified $0 OpenRouter :free models; Velta takes no fee and nothing is deducted. Your quota is 10 free requests per account per UTC day, inside shared limits of 20 requests a minute and 50 a day across Velta. The provider receives your prompt and may log it under its own policy, so send nothing private. Free models can be slow or unavailable.' : `The answer comes from the model shown, and the cost is charged in credits to ${ag ? `agent ${ag.name}` : 'your account'}.`}</p>
    <div className="card box"><form className="f" onSubmit={run}>
      <label>API key<select value={k} onChange={(e) => setK(e.target.value)}>{keys.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.prefix}</option>)}</select></label>
      <label>Model<input list="mlist" value={m} onChange={(e) => setM(e.target.value)} /><datalist id="mlist">{['velta/auto', 'velta/auto:cheap', 'velta/auto:top'].map((x) => <option key={x} value={x} />)}</datalist></label>
      <textarea value={p} onChange={(e) => setP(e.target.value)} placeholder="Ask anything" aria-label="Prompt" required />
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}><input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} /> Stream the answer (settles exact cost at the end, fee $0)</label>
      <button className="btn p" disabled={busy}>{busy ? 'Running…' : 'Send request'}</button></form>
      {out && <><div className="hdrs">{[['model', out.v?.model], ['tier', out.v?.tier], ['cost', usd(out.v?.cost_usd)], ['fee', usd(out.v?.fee_usd ?? 0)], ['refunded hold', usd(out.v?.refunded_usd)], ['tokens', `${out.v?.tokens_in} in · ${out.v?.tokens_out} out`], ['route', out.v?.route], ['receipt', out.v?.receipt]].map(([a, b]) => <div key={a}>{a}<b>{String(b ?? '')}</b></div>)}</div>
        <div className="out">{out.text}</div></>}</div></>);
}

function Keys({ d, act }) {
  const [name, setName] = useState(''), [cap, setCap] = useState(''), [daily, setDaily] = useState(''), [days, setDays] = useState(''), [ag, setAg] = useState(''), [full, setFull] = useState(null), [base, setBase] = useState('');
  useEffect(() => setBase(location.origin + '/api/v1'), []);
  const create = async (e) => { e.preventDefault(); const r = await act(() => api('/api/keys', 'POST', { name, cap, daily_cap: daily, expires_days: days, agent_id: ag || null }), 'Key created'); if (r?.key) { setFull(r.key); setName(''); setCap(''); } };
  return (<><h2>API keys</h2><p className="d">Use a key with any OpenAI SDK: base URL <code>{base}</code>. Each vk_ key is shown only once.</p>
    <div className="card box"><h3>New key</h3><form className="f" onSubmit={create}>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Discord bot" required /></label>
      <label>Spending cap (credits, optional)<input type="number" min="0" step="0.01" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="No cap" /></label>
      <label>Daily cap (optional)<input type="number" min="0" step="0.01" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder="No daily cap" /></label>
      <label>Expires after (days, optional)<input type="number" min="1" max="365" step="1" value={days} onChange={(e) => setDays(e.target.value)} placeholder="Never" /></label>
      <label>Charge to<select value={ag} onChange={(e) => setAg(e.target.value)}><option value="">Account credits</option>{d.agents.map((a) => <option key={a.id} value={a.id}>Agent: {a.name}</option>)}</select></label>
      <button className="btn p">Create key</button></form>
      {full && <div className="reveal"><b>Copy your key now. It won't be shown again.</b><code>{full}</code><div className="btns"><button className="sbtn" onClick={(e) => navigator.clipboard?.writeText(full).then(() => (e.target.textContent = 'Copied'))}>Copy</button><button className="sbtn" onClick={() => setFull(null)}>Done</button></div></div>}</div>
    <div className="card box"><div className="scroll">{d.keys.length ? <table className="tb2"><thead><tr><th>Name</th><th>Key</th><th className="n">Spent</th><th className="n">Cap</th><th>Status</th><th></th></tr></thead><tbody>
      {d.keys.map((k) => <tr key={k.id}><td>{k.name}<br /><small style={{ color: 'var(--dim)' }}>{k.calls} calls · {k.agent_id ? 'agent ' + (d.agents.find((a) => a.id === k.agent_id)?.name || '(closed)') : 'account'}{k.daily_cap ? ` · today ${usd(k.today)} of ${usd(k.daily_cap)}` : ''}{k.expires_at ? ` · expires ${new Date(k.expires_at).toLocaleDateString()}` : ''}</small></td><td><code>{k.prefix}…</code></td><td className="n">{usd(k.spent)}</td><td className="n">{k.cap ? usd(k.cap) : '–'}</td><td><span className={'st ' + (k.status === 'active' ? 'on' : 'off')}>{k.status}</span></td>
        <td>{k.status === 'revoked' ? <small style={{ color: 'var(--dim)' }}>permanent</small> : <span className="mini"><button onClick={() => act(() => api('/api/keys', 'PATCH', { id: k.id, status: k.status === 'active' ? 'paused' : 'active' }), 'Key updated')}>{k.status === 'active' ? 'Pause' : 'Resume'}</button><button className="dg" onClick={() => confirm(`Revoke "${k.name}"? It stops working immediately and can never be reactivated.`) && act(() => api('/api/keys', 'DELETE', { id: k.id }), 'Key revoked')}>Revoke</button></span>}</td></tr>)}
    </tbody></table> : <div className="empty">No keys yet.</div>}</div></div></>);
}

function AgentLimits({ a, act, done }) {
  const [v, setV] = useState({ daily_cap: String(a.daily_cap || 0), per_pay: String(a.per_pay || 0), allowed_models: (a.allowed_models || []).join(', ') });
  const save = async (e) => { e.preventDefault(); const r = await act(() => api('/api/agents', 'PATCH', { id: a.id, action: 'limits', daily_cap: v.daily_cap, per_pay: v.per_pay, allowed_models: v.allowed_models.trim() ? v.allowed_models : null }), 'Limits saved'); if (r) done(); };
  return (<form className="f" onSubmit={save} style={{ marginTop: 12 }}>
    <label>Daily cap (0 = {a.parent_agent_id ? 'inherit parent' : 'none'})<input type="number" min="0" step="0.01" value={v.daily_cap} onChange={(e) => setV({ ...v, daily_cap: e.target.value })} /></label>
    <label>Max per call (0 = {a.parent_agent_id ? 'inherit parent' : 'none'})<input type="number" min="0" step="0.0001" value={v.per_pay} onChange={(e) => setV({ ...v, per_pay: e.target.value })} /></label>
    <label>Allowed models (empty = any)<input value={v.allowed_models} onChange={(e) => setV({ ...v, allowed_models: e.target.value })} placeholder="comma separated model ids" /></label>
    <button className="btn p">Save limits</button></form>);
}

function Agents({ d, act }) {
  const [f, setF] = useState({ name: '', daily_cap: '1', per_pay: '', allowed_models: '', parent_agent_id: '' });
  const [amt, setAmt] = useState({});
  const [edit, setEdit] = useState(null);
  const add = async (e) => { e.preventDefault(); const r = await act(() => api('/api/agents', 'POST', f), (r) => `Agent added as #${r.num}`); if (r) setF({ ...f, name: '' }); };
  return (<><h2>Agents</h2><p className="d">Each agent has its own budget and limits, allocated from your credits. Bind a key to an agent in API keys so its calls spend the agent's budget.</p>
    <div className="card box"><h3>New agent</h3><form className="f" onSubmit={add}>
      <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={32} placeholder="e.g. researcher-01" required /></label>
      <label>Parent agent<select value={f.parent_agent_id} onChange={(e) => setF({ ...f, parent_agent_id: e.target.value })}><option value="">None (top-level agent)</option>{d.agents.filter((a) => (a.depth || 1) < 3).map((a) => <option key={a.id} value={a.id}>Sub-agent of {a.name}</option>)}</select></label>
      <label>Daily cap (credits, 0 = {f.parent_agent_id ? 'inherit parent' : 'none'})<input type="number" min="0" step="0.01" value={f.daily_cap} onChange={(e) => setF({ ...f, daily_cap: e.target.value })} /></label>
      <label>Max per call (credits, 0 = {f.parent_agent_id ? 'inherit parent' : 'none'})<input type="number" min="0" step="0.0001" value={f.per_pay} onChange={(e) => setF({ ...f, per_pay: e.target.value })} placeholder="0" /></label>
      <label>Allowed models (comma separated, empty = any)<input value={f.allowed_models} onChange={(e) => setF({ ...f, allowed_models: e.target.value })} placeholder="e.g. z-ai/glm-5.3:free" /></label>
      <button className="btn p">Add agent</button></form>
      <p style={{ color: 'var(--mute)', fontSize: 13.5, marginTop: 10 }}>A sub-agent's budget comes out of its parent's budget, its spend counts against every parent's daily cap and the account daily cap, its per-call limit and model allowlist can only narrow its parent's, and pausing a parent pauses the whole subtree. Repeating the same step 20 times in 10 minutes trips the loop breaker. No agent can raise its own limits; an agent key can create and fund its own sub-agents over MCP.</p></div>
    {d.agents.length ? <div className="agents">{d.agents.map((a) => <div key={a.id} className="card ag">
      <div className="h"><div><b>{a.name}</b><div style={{ fontSize: 13, color: 'var(--mute)' }}>#{a.num} · {LEVELS[lvl(a)]} · {a.public ? 'public record' : 'private'}{a.parent_agent_id ? ` · sub-agent of ${d.agents.find((x) => x.id === a.parent_agent_id)?.name || '?'}` : ''}</div></div><span className={'st ' + (a.status === 'active' ? 'on' : 'off')}>{a.status}</span></div>
      <dl><div><dt>Budget</dt><dd>{usd(a.budget)}</dd></div><div><dt>Spent</dt><dd>{usd(a.spent)}</dd></div><div><dt>Receipts</dt><dd>{a.receipts}</dd></div></dl>
      <div style={{ fontSize: 12.5, color: 'var(--mute)', marginBottom: 6 }}>Per call {a.per_pay ? `≤ ${usd(a.per_pay)}` : 'no limit'} · Models {a.allowed_models?.length ? a.allowed_models.join(', ') : 'any callable'}</div>
      <div style={{ fontSize: 12.5, color: 'var(--mute)', display: 'flex', justifyContent: 'space-between' }}><span>Today {usd(a.today)}{a.daily_cap ? ` of ${usd(a.daily_cap)}` : ''}</span><span>credits, no cash value</span></div>
      <div className="meter"><s style={{ width: Math.min(100, a.daily_cap ? a.today / a.daily_cap * 100 : 0) + '%' }} /></div>
      <div className="f" style={{ gridTemplateColumns: '1fr auto auto', marginBottom: 10 }}><input type="number" min="0" step="0.01" placeholder="Amount" aria-label="Amount" value={amt[a.id] || ''} onChange={(e) => setAmt({ ...amt, [a.id]: e.target.value })} />
        <button className="sbtn" onClick={() => act(() => api('/api/agents', 'PATCH', { id: a.id, action: 'fund', amount: amt[a.id] }), 'Credits allocated')}>Allocate</button>
        <button className="sbtn" onClick={() => act(() => api('/api/agents', 'PATCH', { id: a.id, action: 'withdraw', amount: amt[a.id] }), 'Returned to your credits')}>Return</button></div>
      <span className="mini"><button onClick={() => act(() => api('/api/agents', 'PATCH', { id: a.id, action: 'status', status: a.status === 'active' ? 'paused' : 'active' }))}>{a.status === 'active' ? 'Pause' : 'Resume'}</button>
        <button onClick={() => act(() => api('/api/agents', 'PATCH', { id: a.id, action: 'public', public: !a.public }))}>{a.public ? 'Make private' : 'Make public'}</button>
        <button onClick={() => setEdit(edit === a.id ? null : a.id)}>{edit === a.id ? 'Hide limits' : 'Limits'}</button>
        <button className="dg" onClick={() => confirm(`Close ${a.name}? Its budget of ${usd(a.budget)} returns to ${a.parent_agent_id ? 'its parent agent' : 'your credits'} and its keys are revoked permanently. Sub-agents must be closed first.`) && act(() => api('/api/agents', 'DELETE', { id: a.id }), 'Agent closed')}>Close</button></span>
      {edit === a.id && <AgentLimits a={a} act={act} done={() => setEdit(null)} />}</div>)}</div>
      : <div className="card box empty">No agents yet.</div>}</>);
}

function FreeTier({ d, act }) {
  const [f, setF] = useState({ email: '', amount: '', reference: '' });
  const grant = async (e) => {
    e.preventDefault();
    const r = await act(() => api('/api/operator/test-credits', 'POST', { email: f.email.trim(), amount: +f.amount, reference: f.reference.trim() }), 'Credits granted');
    if (r) setF({ email: '', amount: '', reference: '' });
  };
  return (<><h2>Free tier</h2><p className="d">Velta is live and public: sign in with Google and call verified $0 free models with your Velta key. Velta pays for every call: there are no top-ups or payments, no money is accepted, and Velta takes no fee.</p>
    <div className="tiles"><Tile l="Free requests today" v={`${d.user.freeToday ?? 0} / ${d.user.freeDailyLimit ?? 10}`} e="resets 00:00 UTC" a /><Tile l="Balance (test credits)" v={usd(d.balance?.available_usd ?? d.user.balance)} e="available · no cash value" /><Tile l="Reserved" v={usd(d.balance?.reserved_usd ?? 0)} e="held by in-flight calls, remainder refunded" /><Tile l="Spent today" v={usd(d.balance?.spent_today_usd ?? d.user.today ?? 0)} e={d.balance?.account_daily_cap_usd ? `of ${usd(d.balance.account_daily_cap_usd)} daily cap · fee $0` : 'fee $0'} /></div>
    <div className="card box"><h3>No top-ups, by design</h3><p style={{ color: 'var(--mute)' }}>Velta is free to use: there is no deposit address, card checkout or money balance, and no money is accepted. The balance above is operator-issued test credits with no cash value: they cannot be bought, transferred or cashed out. When a call runs, Velta reserves the maximum cost, settles the exact upstream cost with no fee or markup, and refunds the rest of the hold. Paid models run from a daily pool Velta funds; see /status for the live limits.</p></div>
    <div className="card box"><h3>How the free tier works</h3><p style={{ color: 'var(--mute)' }}>Free calls use verified $0 models only, Velta takes no fee and nothing is deducted, even at a $0.00 credit balance. Each account gets 10 free requests per UTC day and up to 5 live keys, inside shared limits of 20 requests a minute and 50 a day across Velta. When your daily quota runs out, wait for 00:00 UTC. There are no top-ups, money balances, card, wallet or cross-account payments.</p></div>
    <Holder say={act} />
    {d.user.isOperator && <div className="card box"><h3>Operator: grant test credits (simulation only)</h3><p style={{ color: 'var(--mute)', marginBottom: 12 }}>Grant up to 25 test credits (no cash value) to an account that has signed in. A unique reference (8–120 letters, digits, dots, dashes or underscores) is required, so the same grant can never be credited twice.</p>
      <form className="f" onSubmit={grant}>
        <label>Email<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="tester@example.com" required /></label>
        <label>Amount (max 25)<input type="number" min="0.01" max="25" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></label>
        <label>Reference<input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="e.g. grant-dec-01" required /></label>
        <button className="btn p">Grant credits</button></form></div>}
    <div className="card box"><h3>Activity</h3><Activity rows={d.ledger} /></div></>);
}

// $VELTA holder tier. Linking only asks the wallet to sign a text message:
// no transaction, no gas, nothing moves. Velta only reads the balance.
const HOLDER_WHY = {
  no_wallet: 'No wallet linked yet.',
  below_minimum: 'The linked wallet holds less than the minimum, so the normal free limit applies.',
  holding_period: 'Balance is above the minimum. The higher limit starts once it has been held for the full holding period.',
  holder: 'Holder tier active.',
};
const short = (a) => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const toHex = (t) => '0x' + Array.from(new TextEncoder().encode(t), (b) => b.toString(16).padStart(2, '0')).join('');

function Holder({ say }) {
  const [h, setH] = useState(null), [busy, setBusy] = useState(''), [err, setErr] = useState('');
  const [pool, setPool] = useState(null);
  const refresh = useCallback(async () => {
    try { setH(await api('/api/holder')); } catch (e) { setH({ error: e.message }); }
    try { setPool(await api('/api/holder/pool')); } catch { setPool(null); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  if (!h) return null;
  const cfg = h.config || {};
  const claim = async () => {
    setErr('');
    try {
      setBusy('Checking your $VELTA balance…');
      const r = await api('/api/holder/pool', 'POST', {});
      setPool(r);
      await say(async () => true, `Claimed $${Number(r.you?.credited_usd || 0).toFixed(4)} in model credits`);
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  if (h.error || !cfg.enabled) {
    return (<div className="card box"><h3>$VELTA holder tier</h3><p style={{ color: 'var(--mute)' }}>Built and switched off. When it is on, you can link a wallet that holds $VELTA for a higher daily free limit. Linking only signs a text message: no transaction, no gas, and nothing leaves your wallet. The token is not a balance, not a credit and not a way to pay for calls. See <a href="/roadmap">/roadmap</a>.</p></div>);
  }
  const link = async () => {
    setErr('');
    const eth = typeof window !== 'undefined' ? window.ethereum : null;
    if (!eth?.request) { setErr('No browser wallet found. Open this page in a browser with a wallet extension, such as MetaMask or Rabby.'); return; }
    try {
      setBusy('Waiting for your wallet…');
      const [address] = await eth.request({ method: 'eth_requestAccounts' });
      if (!address) throw new Error('The wallet did not share an address.');
      const n = await api('/api/holder/nonce', 'POST', { address });
      setBusy('Sign the message in your wallet. It sends no transaction.');
      const signature = await eth.request({ method: 'personal_sign', params: [toHex(n.message), address] });
      setBusy('Checking your $VELTA balance…');
      await api('/api/holder/link', 'POST', { nonce: n.nonce, signature });
      await say(async () => true, 'Wallet linked');
      await refresh();
    } catch (e) {
      setErr(e?.code === 4001 ? 'Cancelled in the wallet. Nothing was linked.' : (e?.message || 'Linking failed.'));
    } finally { setBusy(''); }
  };
  const unlink = async () => {
    if (!confirm('Unlink this wallet? Your daily limit goes back to the normal free limit.')) return;
    setErr('');
    try { await api('/api/holder', 'DELETE'); await say(async () => true, 'Wallet unlinked'); await refresh(); } catch (e) { setErr(e.message); }
  };
  const x = h.holder || {};
  return (<div className="card box"><h3>$VELTA holder tier</h3>
    <p style={{ color: 'var(--mute)' }}>Hold at least {Number(cfg.min_tokens).toLocaleString('en-US')} $VELTA for {cfg.hold_hours} hours to raise your free limit from {cfg.free_daily_limit} to {cfg.holder_daily_limit} requests per UTC day. Linking only signs a text message: no transaction, no gas, nothing moves. Velta reads your balance on Robinhood Chain and rechecks it every few hours.</p>
    <div className="tiles" style={{ marginTop: 12 }}>
      <Tile l="Wallet" v={x.address ? short(x.address) : 'not linked'} e={x.checked_at ? 'checked ' + when(x.checked_at) : 'sign once to link'} />
      <Tile l="$VELTA held" v={x.balance_tokens != null ? Number(x.balance_tokens).toLocaleString('en-US') : '–'} e={`minimum ${Number(cfg.min_tokens).toLocaleString('en-US')}`} />
      <Tile l="Daily free limit" v={x.limit ?? cfg.free_daily_limit} e={x.active ? 'holder tier' : 'normal free limit'} a={!!x.active} />
    </div>
    <p style={{ color: 'var(--mute)', fontSize: 14 }}>{HOLDER_WHY[x.reason] || ''}{x.reason === 'holding_period' && x.eligible_at ? ` Starts ${new Date(x.eligible_at).toLocaleString()}.` : ''}</p>
    {cfg.reserve_usd_per_day > 0 && <p style={{ color: 'var(--mute)', fontSize: 14 }}>Holder reserve: when the general paid-model pool is used up for the day, an active holder keeps calling paid models from a ${cfg.reserve_usd_per_day} reserve Velta funds. No cash value.</p>}
    {pool?.enabled && <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--line, rgba(255,255,255,.08))' }}>
      <h4 style={{ margin: '0 0 6px' }}>Daily holder credits</h4>
      <p style={{ color: 'var(--mute)', fontSize: 14, margin: 0 }}>
        ${pool.pool_usd_per_day} of model credits a day, split equally between holders.
        {pool.today ? ` Today: ${pool.today.holders} holder${pool.today.holders === 1 ? '' : 's'}, $${pool.today.share_usd.toFixed(4)} each.` : ' Today\'s list is fixed at the first claim of the UTC day.'}
        {' '}Credits pay for model calls only: no cash value, no withdrawal, not a share of revenue.
      </p>
      {pool.you?.claimed
        ? <p role="status" style={{ marginTop: 8 }}>Claimed today. The next share opens at 00:00 UTC.</p>
        : <button className="btn p" style={{ marginTop: 10 }} disabled={!!busy || !pool.you?.holder} onClick={claim}>Claim today&apos;s credits</button>}
    </div>}
    {err && <div className="err" role="alert" style={{ marginTop: 10 }}>{err}</div>}
    {busy && <p role="status" style={{ marginTop: 10 }}>{busy}</p>}
    <div className="btns" style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
      {x.address
        ? <><button className="sbtn" disabled={!!busy} onClick={link}>Link a different wallet</button><button className="sbtn" disabled={!!busy} onClick={unlink}>Unlink</button></>
        : <button className="btn p" disabled={!!busy} onClick={link}>Connect wallet</button>}
    </div></div>);
}

function Records({ d }) {
  const [proof, setProof] = useState(null);
  const showProof = async (id) => {
    if (proof?.id === id) { setProof(null); return; }
    try { setProof({ id, data: await api('/api/seals?receipt=' + encodeURIComponent(id)) }); }
    catch (e) { setProof({ id, data: { error: e.message } }); }
  };
  return (<><h2>Records</h2><p className="d">Every completed model call writes a receipt. Receipts are sealed on Robinhood Chain once their UTC hour ends; a sealed receipt carries a Merkle proof you can check against the seal transaction. Public agents can be looked up by number on the home page.</p>
    <div className="card box"><h3>Agents</h3><div className="scroll">{d.agents.length ? <table className="tb2"><thead><tr><th>Agent</th><th>Level</th><th className="n">Receipts</th><th className="n">Spent</th></tr></thead><tbody>
      {d.agents.map((a) => <tr key={a.id}><td>{a.name}<br /><small style={{ color: 'var(--dim)' }}>#{a.num} · {a.public ? 'public' : 'private'}</small></td><td><span className="lv">{LEVELS.map((_, i) => <i key={i} className={i <= lvl(a) ? 'on' : ''} />)}</span><small style={{ color: 'var(--mute)' }}>{LEVELS[lvl(a)]}</small></td><td className="n">{a.receipts}</td><td className="n">{usd(a.spent)}</td></tr>)}</tbody></table> : <div className="empty">No agents yet.</div>}</div></div>
    <div className="card box"><h3>Latest receipts</h3><div className="scroll">{d.receipts.length ? <table className="tb2"><thead><tr><th>When</th><th>Model</th><th>Agent</th><th className="n">Tokens</th><th className="n">Cost</th><th>Seal</th></tr></thead><tbody>
      {d.receipts.map((r) => <tr key={r.id}><td>{when(r.created_at)}</td><td><code>{r.model}</code></td><td>{r.agent || 'account'}</td><td className="n">{r.tokens_in}/{r.tokens_out}</td><td className="n">{usd(r.cost)}</td><td>{r.seal_status ? <span className="mini"><span className={'st ' + (r.seal_status === 'confirmed' ? 'on' : 'off')}>sealed{r.seal_status === 'confirmed' ? ' ✓' : ' · ' + r.seal_status}</span><button onClick={() => showProof(r.id)}>{proof?.id === r.id ? 'Hide proof' : 'Proof'}</button></span> : <small style={{ color: 'var(--dim)' }}>pending</small>}</td></tr>)}</tbody></table>
 : <div className="empty">No receipts yet.</div>}</div>
      {proof && <><div className="out" style={{ marginTop: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12.5 }}>{JSON.stringify(proof.data, null, 2)}</div>{proof.data?.sealed ? <p className="d" style={{ marginTop: 8 }}><a href={'/verify?receipt=' + encodeURIComponent(proof.id)}>Verify this receipt against Robinhood Chain →</a></p> : null}</>}</div></>);
}
