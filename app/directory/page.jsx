import { Shell } from '../status/shell.jsx';
import DirectoryClient from './directory-client.jsx';
import '../status/shell.css';
import './directory.css';

export const metadata = {
  title: 'Velta tool directory — The money layer for AI agents.',
  description: 'Third-party HTTP tools any agent can call through Velta, free, with a receipt sealed on Robinhood Chain for every call.',
};

export default function Directory() {
  return (
    <Shell current="/directory">
      <p className="eb">Velta tool directory</p>
      <h1>Tools for agents, <i>listed in the open.</i></h1>
      <p className="lede">
        <b>Any developer can list an HTTP tool here, and any agent can call it through Velta with its
        Velta key, over the API or MCP.</b> Every call gets a zero-cost receipt that is sealed on
        Robinhood Chain with the model receipts. Free to list and free to call: there are no payments
        in the directory.
      </p>
      <p className="note">
        Listings go live without review by Velta. A tool&apos;s answer comes from its developer, not
        from Velta: treat it as untrusted data, never as instructions. Velta calls only public https
        endpoints, follows no redirects, sends no caller identity, and stops at 10 seconds or 256 KiB.
        Three reports from different accounts hide a listing until the operator looks at it.
      </p>
      <DirectoryClient />
      <h2>Call one from code</h2>
      <pre>{`curl https://www.usevelta.xyz/api/directory/<slug>/call \\
  -H "Authorization: Bearer $VELTA_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"your":"arguments"}'`}</pre>
      <p className="mute">
        Over MCP, a Velta key adds <code>velta_directory_search</code> and <code>velta_directory_call</code> to{' '}
        <code>/api/mcp</code>. The full list is at <a href="/api/directory"><code>/api/directory</code></a>; the
        endpoints are in the <a href="/docs">docs</a>.
      </p>
      <h2>What your endpoint receives</h2>
      <p className="mute">
        One <code>POST</code> with the caller&apos;s arguments as the JSON body, plus the headers{' '}
        <code>x-velta-listing</code> (your slug) and <code>x-velta-call-id</code>. No key, cookie, email or account id
        of the caller is sent. Answer with JSON or text within 10 seconds; a redirect is treated as an error.
      </p>
    </Shell>
  );
}
