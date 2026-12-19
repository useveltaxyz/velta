# Velta for Claude Code

Read-only MCP tools from Velta: model catalog, route preview, public web
fetch, and chain reads on Robinhood Chain, Ethereum, Base, Arbitrum, BNB and
Solana. No account, no key, no writes, no model calls. Web search is not
available. Velta keys (Google login) for free models, and paid models from a
Velta-funded daily pool, are live on the site; top-ups, money balance and payments are not live, no money is
accepted, and Velta charges no fee and adds no markup — not now, not later.

## Fastest: add the MCP server directly

```sh
claude mcp add --transport http velta https://www.usevelta.xyz/api/mcp
```

## Or as a plugin

```sh
curl -LO https://www.usevelta.xyz/plugins/velta-claude-plugin-0.3.2.tar.gz
tar -xzf velta-claude-plugin-0.3.2.tar.gz
claude --plugin-dir ./velta
```

Then check `/mcp` — the server appears as `plugin:velta:velta`. This plugin
is not in Anthropic's plugin directory or any marketplace; it is a tarball on
Velta's own site (https://www.usevelta.xyz/plugins). `cursor.mcp.json` in the same folder is the
equivalent config for Cursor (`~/.cursor/mcp.json`).

Tested 2026-12-17 with Claude Code 2.1.350: `claude plugin validate` passed,
and `claude --plugin-dir ... mcp list` reported
`plugin:velta:velta: https://www.usevelta.xyz/api/mcp (HTTP) - Connected`. The official MCP SDK
client (`@modelcontextprotocol/sdk` 1.32.2, streamable HTTP) also listed the tools live at test time and called `velta_route_preview` live. An MIT LICENSE is now included in
the tarball. Directory submission would additionally need an icon and a
declared, finished privacy policy URL — there is no icon yet and Velta's
privacy page is still a draft, which is why this is a direct download.

## License

MIT — see `LICENSE`. Read-only MCP only: no account, no key, no model
calls, no writes, nothing that signs or moves funds. Velta charges no fee
and adds no markup, ever; the public free tier lives on the site, not in
this plugin, and top-ups / money balance are not live.
