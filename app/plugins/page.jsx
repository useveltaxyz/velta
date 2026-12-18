import manifest from '@/public/plugins/manifest.json';
import './plugins.css';
import { SiteNav } from '../site-nav.jsx';

export const metadata = {
  title: 'Velta plugins — The money layer for AI agents.',
  description: 'SDK and agent plugins for Velta, the money layer for AI agents. Public free tier live. No fee, ever. Top-ups are not live yet.',
};

export default function Plugins() {
  return (<>
    <SiteNav current="/plugins" />
    <main className="wrap docs plugins">
      <p className="eb">Velta plugins · {manifest.version}</p>
      <h1>Install Velta, <i>honestly labelled.</i></h1>
      <p className="lede">{manifest.published}</p>
      <p className="mute">{manifest.auth} {manifest.not_live}</p>
      <p className="mute">Machine-readable copy of this page, with SHA-256 for every tarball: <a href="/plugins/manifest.json"><code>GET /plugins/manifest.json</code></a>.</p>

      <h2>MCP, no install at all</h2>
      <p className="mute">{manifest.mcp.tools} read-only tools at <code>{manifest.mcp.url}</code> — {manifest.mcp.transport}, auth: {manifest.mcp.auth}. Model catalog, route preview, public web fetch, and chain reads. Without a key: no model calls and no writes. With your Velta key as a bearer token: model calls and sub-agent management, inside your limits. No web-search MCP tool (REST search at POST /api/search is env-gated and off by default).</p>
      <pre>{`claude mcp add --transport http velta ${manifest.mcp.url}`}</pre>

      <h2>Tarballs</h2>
      <div className="rows">
        {manifest.packages.map((p) => (
          <section className="card row" key={p.id}>
            <p className="sig"><b>{p.name}</b> <span className="st on">{p.version}</span> <span className="st">{p.bytes.toLocaleString('en-US')} bytes</span></p>
            <p className="mute">{p.description}</p>
            <pre>{p.install}{p.install_plugin ? `\n\n# or as a plugin:\n${p.install_plugin}` : ''}</pre>
            <p className="mute"><b>Tested:</b> {p.tested}</p>
            <p className="mute sha">SHA-256 <code>{p.sha256}</code><br /><a href={`/plugins/${p.file}`}><code>/plugins/{p.file}</code></a></p>
          </section>
        ))}
      </div>

      <h2>What is not proven</h2>
      <ul className="notes">
        <li>A successful completion through these packages with a real Velta key. Live tests used read-only calls only. Your first real call is the proof.</li>
        <li>A full Virtuals GAME agent run — that needs your own GAME API key. The worker and functions were tested with the real GAME SDK.</li>
        <li>An ElizaOS model choosing these actions by itself in conversation. Registration, handler, callback and provider were tested in the real runtime.</li>
        <li>Any registry listing. These are not on npm, a marketplace or Anthropic&apos;s plugin directory yet; the source is on GitHub. Every tarball now carries an MIT LICENSE, but there is no plugin icon yet, and Anthropic&apos;s directory requires one. Publishing to npm also still needs the operator&apos;s own npm account login — the packages are publish-ready, not published.</li>
      </ul>
      <p className="mute foot"><a href="/">← Velta</a> · <a href="/docs">API docs</a> · <a href="/tools">Tools</a> · <a href="/vault">Vault</a></p>
    </main>
  </>);
}
