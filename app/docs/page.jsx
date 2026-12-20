import { apiDocs } from '@/lib/tools-docs';
import './docs.css';
import { SiteNav } from '../site-nav.jsx';

export const metadata = { title: 'Velta API docs — The money layer for AI agents.', description: 'API docs for Velta, the money layer for AI agents. Free to use: Velta pays for every call. No top-ups, no payments, no fees.' };

const LABEL = { read_only: 'read-only · no account', live: 'Velta account · live free tier', disabled: 'off by default' };

export default function Docs() {
  const d = apiDocs();
  return (<>
    <SiteNav current="/docs" />
    <main className="wrap docs">
      <p className="eb">Velta API · {d.version}</p>
      <h1>Docs, <i>honestly labelled.</i></h1>
      <p className="lede">{d.summary}</p>
      <p className="mute">This page, <a href="/api/docs"><code>GET /api/docs</code></a> and the <a href="/openapi.json">OpenAPI 3.1 spec</a> come from the same source, so they cannot disagree. <b>The Velta account endpoints come first because that is the main product. Public login, Velta keys and free models are live;</b> Velta pays for every call, within daily limits: there are no top-ups or payments, and no money is accepted. Tools, MCP and plugins support the account. Disabled means off in server code.</p>

      <h2>Endpoints</h2>
      <div className="rows">
        {d.endpoints.map((e) => (
          <section className="card row" key={`${e.method} ${e.path}`}>
            <p className="sig"><b>{e.method}</b> <code>{e.path}</code> <span className={e.status === 'disabled' ? 'st off' : 'st on'}>{LABEL[e.status] || e.status}</span></p>
            <p className="mute">{e.description}</p>
          </section>
        ))}
      </div>

      <h2>Supporting read-only tools</h2>
      <p className="mute">Call one with <code>POST /api/tools/&lt;name&gt;</code>, or point an MCP client at <code>POST /api/mcp</code>. Same tools, same limits either way.</p>
      <div className="rows">
        {d.tools.map((t) => (
          <section className="card row" key={t.name}>
            <p className="sig"><code>{t.name}</code> <span className="st">{t.rate_limit_per_minute_per_ip}/min per IP</span></p>
            <p className="mute">{t.description}</p>
            <p className="args">
              {Object.entries(t.inputSchema.properties).map(([k, v]) => (
                <code key={k}>{k}{t.inputSchema.required.includes(k) ? '' : '?'}: {v.enum ? v.enum.join(' | ') : v.type}</code>
              ))}
            </p>
          </section>
        ))}
      </div>

      <h2>Chains</h2>
      <div className="scroll">
        <table className="tb2">
          <thead><tr><th>id</th><th>chain</th><th>chain id</th><th>native</th><th>reads</th></tr></thead>
          <tbody>
            {d.chains.map((c) => (
              <tr key={c.id}><td><code>{c.id}</code></td><td>{c.name}</td><td>{c.chain_id ?? '—'}</td><td>{c.native_symbol}</td><td className="mute">{c.reads.join(', ')}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Examples</h2>
      {d.examples.map((x) => (
        <section key={x.title}>
          <h3>{x.title}</h3>
          <pre>{x.request}{x.body ? `\n\n${JSON.stringify(x.body, null, 2)}` : ''}</pre>
        </section>
      ))}

      <h2>Off, and why</h2>
      <div className="rows">
        {d.disabled.map((x) => (
          <section className="card row" key={x.feature}>
            <p className="sig"><b>{x.feature}</b> <span className="st off">disabled</span></p>
            <p className="mute">{x.reason}</p>
          </section>
        ))}
      </div>

      <h2>Limits worth knowing</h2>
      <ul className="notes">{d.limits.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="mute foot"><a href="/">← Velta</a> · <a href="/app">Account status</a> · <a href="/status">Status</a> · <a href="/vault">Vault</a></p>
    </main>
  </>);
}
