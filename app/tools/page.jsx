'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './tools.css';

// Live, read-only chain tools and MCP test panel. Every value on this page
// comes from Velta's public tool APIs at click time. There is no wallet
// connection, signing, key, account, or transaction path here.

const CHAINS = [
  ['robinhood', 'Robinhood Chain · 4663'],
  ['ethereum', 'Ethereum · 1'],
  ['base', 'Base · 8453'],
  ['arbitrum', 'Arbitrum One · 42161'],
  ['bnb', 'BNB Smart Chain · 56'],
  ['solana', 'Solana'],
];

// One runnable example per tool for the tester below. These are inputs, not
// results: every answer comes from the live API when the button is pressed.
const EXAMPLES = {
  velta_models_catalog: { sort: 'prompt_price', limit: 5 },
  velta_route_preview: { prompt: 'Fix this race condition in my TypeScript queue', mode: 'auto', max_tokens: 512 },
  velta_web_fetch: { url: 'https://example.com/', max_chars: 2000 },
  velta_chain_status: { chain: 'robinhood' },
  velta_chain_balance: { chain: 'robinhood', address: '0x0000000000000000000000000000000000000000' },
  velta_chain_tx: { chain: 'ethereum', hash: `0x${'0'.repeat(64)}` },
  velta_evm_call: { chain: 'ethereum', to: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', data: '0x18160ddd' },
  velta_token_price: { chain: 'ethereum', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
  velta_model_compare: { ids: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5'], input_tokens: 10000, output_tokens: 2000 },
  velta_models_cheapest: { input_tokens: 50000, output_tokens: 5000, limit: 5 },
  velta_route_preview_batch: { prompts: ['Say hello', 'Analyze this code and prove there is no race condition: ```js function f(){}```'] },
  velta_site_discovery: { url: 'https://example.com/' },
  velta_dns_lookup: { hostname: 'example.com', type: 'A' },
  velta_chain_fees: { chain: 'robinhood' },
  velta_chain_block: { chain: 'robinhood' },
  velta_address_history: { chain: 'ethereum', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', limit: 5 },
  velta_token_info: { chain: 'ethereum', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
  velta_ens_resolve: { name: 'vitalik.eth' },
  velta_hash: { text: 'transfer(address,uint256)' },
  velta_unit_convert: { amount: '1.5', from: 'ether', to: 'wei' },
  velta_time: { timezone: 'Europe/London' },
  velta_fx_convert: { amount: 100, from: 'USD', to: 'IDR' },
  velta_hey_builder: { address: '0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504' },
  velta_erc8004_agent: { agent_id: '27215' },
};

const Logo = () => (<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="vg" x1="0" y1="0" x2="32" y2="32"><stop offset="0" stopColor="#ecd3a8" /><stop offset=".55" stopColor="#d4af7a" /><stop offset="1" stopColor="#a78bfa" /></linearGradient></defs><path d="M6 27V15.5C6 9.6 10.5 5 16 5s10 4.6 10 10.5V27" fill="none" stroke="url(#vg)" strokeWidth="2.4" strokeLinecap="round" /><path d="M11 12.5 16 22l5-9.5" fill="none" stroke="url(#vg)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /><circle cx="16" cy="26.5" r="1.6" fill="#d4af7a" /></svg>);

async function requestJson(url, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const retry = r.headers.get('retry-after');
      throw new Error(`${j?.error?.message || `Request failed (${r.status}).`}${retry ? ` Try again in ${retry}s.` : ''}`);
    }
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The request timed out. The public upstream may be busy; try once more.');
    throw e;
  } finally { clearTimeout(timer); }
}

const pretty = (v) => JSON.stringify(v, null, 2);
const fmt = (n) => Number.isFinite(n) ? n.toLocaleString('en-US') : '—';

function Result({ value, error, empty }) {
  if (error) return <p className="tools-error" role="alert">{error}</p>;
  if (!value) return <p className="tools-empty">{empty}</p>;
  return <pre className="tools-result" tabIndex="0">{pretty(value)}</pre>;
}

// HEY's Partner Card, shown in HEY's own words. Rules of use: always link
// project_link, never print a null count as zero, no score or safe/unsafe
// reading, and no project tied to a mismatched token.
function HeyCard({ value }) {
  if (!value) return null;
  if (value.found === false) {
    return <div className="hey-card"><p className="tools-note">{value.note}</p></div>;
  }
  const ship = value.latest_meaningful_ship;
  return (
    <div className="hey-card">
      <div className="hey-head">
        <div>
          <small>HEY Research Lab</small>
          <b>{value.activity_applies_to_token === false ? 'No project attributed' : (value.hey_project_name || '—')}</b>
        </div>
        {value.verified_builder && <span className="st on">Verified Builder</span>}
      </div>
      <div className="tiles tools-tiles">
        <div className="card tile"><small>Token check</small><b className="hey-label">{value.token_verification_label || '—'}</b><em>{value.token_verification || ''}</em></div>
        {value.activity_applies_to_token !== false && <>
          <div className="card tile"><small>Status</small><b className="hey-label">{value.hey_status_label || '—'}</b><em>{value.hey_status_help || ''}</em></div>
          <div className="card tile"><small>Meaningful ships, 30 days</small><b>{typeof value.meaningful_ships_30d === 'number' ? value.meaningful_ships_30d : 'Not measured'}</b><em>{value.as_of ? `As of ${value.as_of.slice(0, 10)}` : ''}</em></div>
        </>}
      </div>
      {ship && value.activity_applies_to_token !== false && (
        <p className="tools-note hey-ship">Latest ship: {ship.evidence_link || ship.url
          ? <a href={ship.evidence_link || ship.url} target="_blank" rel="noopener noreferrer">{ship.title}</a>
          : ship.title}</p>
      )}
      <p className="tools-note">{value.note}</p>
      {value.project_link && <a className="btn" href={value.project_link} target="_blank" rel="noopener noreferrer">View on HEY Research Lab ↗</a>}
    </div>
  );
}

function Panel({ title, children, note }) {
  return <section className="card box tools-panel"><h3>{title}</h3>{note && <p className="tools-note">{note}</p>}{children}</section>;
}

export default function Tools() {
  const [chain, setChain] = useState('robinhood');
  const [status, setStatus] = useState(null);
  const [busyKeys, setBusyKeys] = useState({});
  const setBusy = (key, on=true) => setBusyKeys((x) => ({ ...x, [key]: on }));
  const [results, setResults] = useState({});
  const [errors, setErrors] = useState({});
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [hash, setHash] = useState('');
  const [contract, setContract] = useState('');
  const [calldata, setCalldata] = useState('0x18160ddd');
  const [priceAddress, setPriceAddress] = useState('');
  const [url, setUrl] = useState('https://example.com/');
  const [infoAddress, setInfoAddress] = useState('');
  const [blockNum, setBlockNum] = useState('');
  const [historyAddress, setHistoryAddress] = useState('');
  const [ensInput, setEnsInput] = useState('vitalik.eth');
  const [heyAddress, setHeyAddress] = useState('0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504');
  const [tryName, setTryName] = useState('velta_models_cheapest');
  const [tryArgs, setTryArgs] = useState(() => pretty(EXAMPLES.velta_models_cheapest));
  const [mcpTools, setMcpTools] = useState([]);
  const [mcpResult, setMcpResult] = useState(null);
  const [copied, setCopied] = useState('');
  const rpcId = useRef(0);
  const [origin, setOrigin] = useState('https://www.usevelta.xyz');
  const endpoint = `${origin}/api/mcp`;

  const setError = (key, e) => setErrors((x) => ({ ...x, [key]: e?.message || 'Request failed.' }));
  const runTool = useCallback(async (key, name, args) => {
    setBusy(key); setErrors((x) => ({ ...x, [key]: '' }));
    try {
      const j = await requestJson(`/api/tools/${name}`, args);
      setResults((x) => ({ ...x, [key]: j.result }));
      return j.result;
    } catch (e) { setError(key, e); return null; }
    finally { setBusy(key, false); }
  }, []);

  const loadStatus = useCallback(async (id) => {
    setStatus(null);
    const result = await runTool('status', 'velta_chain_status', { chain: id });
    if (result) setStatus(result);
  }, [runTool]);

  const rpc = useCallback(async (method, params = {}) => {
    const j = await requestJson('/api/mcp', { jsonrpc: '2.0', id: ++rpcId.current, method, params });
    if (j.error) throw new Error(`MCP ${j.error.code}: ${j.error.message}`);
    if (j.result?.isError) throw new Error(j.result.content?.[0]?.text || 'MCP tool failed.');
    return j.result;
  }, []);

  const loadMcpTools = useCallback(async () => {
    setBusy('mcp-list'); setErrors((x) => ({ ...x, mcp: '' }));
    try {
      const result = await rpc('tools/list');
      setMcpTools(Array.isArray(result.tools) ? result.tools : []);
      setMcpResult({ method: 'tools/list', tools: result.tools?.map((t) => t.name) || [] });
    } catch (e) { setError('mcp', e); }
    finally { setBusy('mcp-list', false); }
  }, [rpc]);

  useEffect(() => { setOrigin(window.location.origin); }, []);
  useEffect(() => { loadStatus(chain); }, [chain, loadStatus]);
  useEffect(() => { loadMcpTools(); }, [loadMcpTools]);

  async function testMcp(kind) {
    setBusy(kind); setErrors((x) => ({ ...x, mcp: '' }));
    try {
      if (kind === 'mcp-initialize') {
        setMcpResult(await rpc('initialize', {
          protocolVersion: '2025-03-26', capabilities: {},
          clientInfo: { name: 'velta-tools-page', version: '1.0.0' },
        }));
      } else {
        const result = await rpc('tools/call', { name: 'velta_chain_status', arguments: { chain } });
        setMcpResult(result.structuredContent || result);
        if (result.structuredContent) setStatus(result.structuredContent);
      }
    } catch (e) { setError('mcp', e); }
    finally { setBusy(kind, false); }
  }

  const configs = useMemo(() => ({
    claude: `claude mcp add --transport http velta ${endpoint}`,
    cursor: pretty({ mcpServers: { velta: { url: endpoint } } }),
  }), [endpoint]);

  async function copy(name, text) {
    try { await navigator.clipboard.writeText(text); setCopied(name); }
    catch { setCopied(''); setErrors((x) => ({ ...x, mcp: 'Clipboard access was blocked. Select the snippet and copy it manually.' })); }
  }

  function runTry() {
    let args;
    try { args = JSON.parse(tryArgs); } catch { setErrors((x) => ({ ...x, try: 'Arguments must be valid JSON.' })); return; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) { setErrors((x) => ({ ...x, try: 'Arguments must be a JSON object.' })); return; }
    runTool('try', tryName, args);
  }

  const isSolana = chain === 'solana';
  const addressHint = isSolana ? 'Base58 Solana address' : '0x… EVM address';

  return <>
    <nav className="top"><div className="wrap in">
      <a className="logo" href="/" aria-label="Velta home"><Logo />Velta</a>
      <div className="nl">
        <a href="/app">Account</a><a href="/tools" aria-current="page">Tools</a><a className="h" href="/docs">Docs</a><a className="h" href="/vault">Vault</a>
        <a className="btn p" href="/app">Account status</a>
      </div>
    </div></nav>

    <main className="wrap cs">
      <div className="eb">Supporting tools · Velta free tier is live for free models</div>
      <h1>Read the chain. <i>Sign nothing.</i></h1>
      <p className="tools-intro">Six chains, public RPC data, model catalog and route tools, web fetch, discovery and DNS, and exact utilities — {Object.keys(EXAMPLES).length} read-only tools over REST and MCP. No account, wallet connection, API key, signing, swap, transaction, or web search. Public upstreams can be slow or unavailable; errors are shown as errors, never replaced with sample data.</p>

      <section className="card box tools-status">
        <div className="tools-status-head">
          <div><h3>Chain status</h3><p className="tools-note">Fetched live when you choose a chain or refresh.</p></div>
          <span className={`st ${status ? 'on' : 'off'}`}>{status ? 'Live response' : busyKeys['status'] ? 'Reading…' : 'Unavailable'}</span>
        </div>
        <div className="tools-chainrow">
          <label>Chain
            <select value={chain} onChange={(e) => setChain(e.target.value)}>
              {CHAINS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <button className="btn p" disabled={busyKeys['status']} onClick={() => loadStatus(chain)}>{busyKeys['status'] ? 'Reading…' : 'Refresh status'}</button>
        </div>
        {status && <div className="tiles tools-tiles">
          <div className="card tile"><small>{status.slot !== undefined ? 'Slot' : 'Block'}</small><b>{fmt(status.slot ?? status.block_number)}</b><em>{status.chain_name}</em></div>
          <div className="card tile"><small>Native asset</small><b>{status.native_symbol || '—'}</b><em>{status.chain_id ? `Chain ID ${status.chain_id}` : 'Mainnet-beta'}</em></div>
          <div className="card tile"><small>Gas price</small><b>{status.gas_price_gwei ? `${status.gas_price_gwei} gwei` : '—'}</b><em>Public RPC</em></div>
          <div className="card tile"><small>Read at</small><b className="tools-time">{status.read_at ? new Date(status.read_at).toLocaleTimeString() : '—'}</b><em>{status.read_at || ''}</em></div>
        </div>}
        <Result value={status} error={errors.status} empty="Reading the selected chain…" />
      </section>

      <div className="tools-grid">
        <Panel title="Address balance" note="Native balance, plus one ERC-20 or SPL token if you add its address or mint.">
          <div className="tools-form">
            <label>Address<input value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={addressHint} autoCapitalize="none" spellCheck="false" /></label>
            <label>Token address or mint <span>(optional)</span><input value={token} onChange={(e) => setToken(e.target.value.trim())} placeholder={addressHint} autoCapitalize="none" spellCheck="false" /></label>
            <button className="btn p" disabled={!address || busyKeys['balance']} onClick={() => runTool('balance', 'velta_chain_balance', { chain, address, ...(token ? { token } : {}) })}>{busyKeys['balance'] ? 'Reading…' : 'Check balance'}</button>
          </div>
          <Result value={results.balance} error={errors.balance} empty="Enter a public address. Never enter a private key or seed phrase." />
        </Panel>

        <Panel title="Transaction lookup" note={isSolana ? 'Paste a Solana signature.' : 'Paste a 32-byte EVM transaction hash.'}>
          <div className="tools-form">
            <label>{isSolana ? 'Signature' : 'Transaction hash'}<input value={hash} onChange={(e) => setHash(e.target.value.trim())} placeholder={isSolana ? 'Base58 signature' : '0x…'} autoCapitalize="none" spellCheck="false" /></label>
            <button className="btn p" disabled={!hash || busyKeys['tx']} onClick={() => runTool('tx', 'velta_chain_tx', { chain, hash })}>{busyKeys['tx'] ? 'Reading…' : 'Look up transaction'}</button>
          </div>
          <Result value={results.tx} error={errors.tx} empty="Status, parties, value, gas or fee, and a log summary will appear here." />
        </Panel>

        <Panel title="EVM contract read" note="Raw eth_call at latest, with no sender and no value. The default selector is totalSupply(). Decode the return data against the contract ABI.">
          {isSolana ? <p className="tools-empty">Contract reads are EVM-only. Choose Robinhood Chain, Ethereum, Base, Arbitrum, or BNB above.</p> : <>
            <div className="tools-form">
              <label>Contract address<input value={contract} onChange={(e) => setContract(e.target.value.trim())} placeholder="0x…" autoCapitalize="none" spellCheck="false" /></label>
              <label>Calldata<input value={calldata} onChange={(e) => setCalldata(e.target.value.trim())} placeholder="0x18160ddd" autoCapitalize="none" spellCheck="false" /></label>
              <div className="tools-selectors">
                <button type="button" onClick={() => setCalldata('0x18160ddd')}>totalSupply()</button>
                <button type="button" onClick={() => setCalldata('0x313ce567')}>decimals()</button>
                <button type="button" onClick={() => setCalldata('0x95d89b41')}>symbol()</button>
              </div>
              <button className="btn p" disabled={!contract || !calldata || busyKeys['call']} onClick={() => runTool('call', 'velta_evm_call', { chain, to: contract, data: calldata })}>{busyKeys['call'] ? 'Reading…' : 'Run eth_call'}</button>
            </div>
            <Result value={results.call} error={errors.call} empty="Nothing is signed or sent. Reverts are returned as reverts." />
          </>}
        </Panel>

        <Panel title="DEX token price" note="Best-liquidity DexScreener pair, always shown with liquidity. A thin pool is not a market price.">
          <div className="tools-form">
            <label>Token address or mint<input value={priceAddress} onChange={(e) => setPriceAddress(e.target.value.trim())} placeholder={addressHint} autoCapitalize="none" spellCheck="false" /></label>
            <button className="btn p" disabled={!priceAddress || busyKeys['price']} onClick={() => runTool('price', 'velta_token_price', { chain, address: priceAddress })}>{busyKeys['price'] ? 'Reading…' : 'Check DEX price'}</button>
          </div>
          <Result value={results.price} error={errors.price} empty="Price, pool, liquidity, volume, and the thin-liquidity warning will appear here." />
        </Panel>
      </div>

      <div className="tools-grid">
        <Panel title="Fees and blocks" note="One fee snapshot, or one block by number or slot (blank means latest). Fees move every block; this is not a quote.">
          <div className="tools-form">
            <label>{isSolana ? 'Slot' : 'Block number'} <span>(optional)</span><input value={blockNum} onChange={(e) => setBlockNum(e.target.value.trim())} placeholder="Latest" inputMode="numeric" spellCheck="false" /></label>
            <div className="btns">
              <button className="btn p" disabled={busyKeys['feesblock']} onClick={() => runTool('feesblock', 'velta_chain_fees', { chain })}>Check fees</button>
              <button className="btn" disabled={busyKeys['feesblock'] || (blockNum !== '' && !/^\d+$/.test(blockNum))} onClick={() => runTool('feesblock', 'velta_chain_block', { chain, ...(blockNum ? { block: Number(blockNum) } : {}) })}>Read block</button>
            </div>
          </div>
          <Result value={results.feesblock} error={errors.feesblock} empty="Gas, priority and base fee on EVM, prioritization percentiles on Solana, or the block itself." />
        </Panel>

        <Panel title="Token info" note="ERC-20 metadata from the contract itself, or an SPL mint account. A name is the issuer's own claim — anyone can deploy a token called USDC.">
          <div className="tools-form">
            <label>Token address or mint<input value={infoAddress} onChange={(e) => setInfoAddress(e.target.value.trim())} placeholder={addressHint} autoCapitalize="none" spellCheck="false" /></label>
            <button className="btn p" disabled={!infoAddress || busyKeys['info']} onClick={() => runTool('info', 'velta_token_info', { chain, address: infoAddress })}>{busyKeys['info'] ? 'Reading…' : 'Read token'}</button>
          </div>
          <Result value={results.info} error={errors.info} empty="Name, symbol, decimals and supply, plus mint and freeze authority on Solana." />
        </Panel>

        <Panel title="Address history" note="Only where a keyless source exists: Ethereum through Routescan's no-key free tier, Solana through the RPC itself.">
          {chain !== 'ethereum' && chain !== 'solana'
            ? <p className="tools-empty">No keyless history source for this chain — Blockscout requires an API key on every tier. Choose Ethereum or Solana above; balances, transactions and blocks work on all six.</p>
            : <>
              <div className="tools-form">
                <label>Address<input value={historyAddress} onChange={(e) => setHistoryAddress(e.target.value.trim())} placeholder={addressHint} autoCapitalize="none" spellCheck="false" /></label>
                <button className="btn p" disabled={!historyAddress || busyKeys['history']} onClick={() => runTool('history', 'velta_address_history', { chain, address: historyAddress, limit: 10 })}>{busyKeys['history'] ? 'Reading…' : 'Recent transactions'}</button>
              </div>
              <Result value={results.history} error={errors.history} empty="Newest transactions first. An indexer can lag the chain; confirm what matters with the transaction lookup." />
            </>}
        </Panel>

        <Panel title="ENS resolve" note="ASCII .eth name to address, or an 0x address to its reverse name, verified forward. Read live from the ENSv1 registry on Ethereum.">
          <div className="tools-form">
            <label>Name or address<input value={ensInput} onChange={(e) => setEnsInput(e.target.value.trim())} placeholder="vitalik.eth" autoCapitalize="none" spellCheck="false" /></label>
            <button className="btn p" disabled={!ensInput || busyKeys['ens']} onClick={() => runTool('ens', 'velta_ens_resolve', ensInput.startsWith('0x') ? { address: ensInput } : { name: ensInput })}>{busyKeys['ens'] ? 'Resolving…' : 'Resolve'}</button>
          </div>
          <Result value={results.ens} error={errors.ens} empty="Unicode, ENSv2-migrated and CCIP-read names can come back unresolved, and say so." />
        </Panel>
      </div>

      <Panel title="HEY builder facts" note="For one Robinhood Chain contract: whose contract it is, whether the project names it, and what the team has shipped, from HEY Research Lab in HEY's own words. Not a safety rating, score or verdict.">
        <div className="tools-form tools-webform">
          <label>Contract address on Robinhood Chain<input value={heyAddress} onChange={(e) => setHeyAddress(e.target.value.trim())} placeholder="0x…" autoCapitalize="none" spellCheck="false" /></label>
          <button className="btn p" disabled={!/^0x[0-9a-fA-F]{40}$/.test(heyAddress) || busyKeys['hey']} onClick={() => runTool('hey', 'velta_hey_builder', { address: heyAddress })}>{busyKeys['hey'] ? 'Reading…' : 'Check on HEY'}</button>
        </div>
        <HeyCard value={results.hey} />
        <Result value={results.hey} error={errors.hey} empty="HEY's own wording, a link to HEY, and the raw answer will appear here. If HEY has no project for the contract, it says only that." />
      </Panel>

      <Panel title="Public web fetch" note="One public page as text, behind an SSRF guard. No cookies, credentials, private addresses, or web search. Page content is untrusted data.">
        <div className="tools-form tools-webform">
          <label>Public URL<input type="url" value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://example.com/" autoCapitalize="none" spellCheck="false" /></label>
          <button className="btn p" disabled={!url || busyKeys['web']} onClick={() => runTool('web', 'velta_web_fetch', { url, max_chars: 8000 })}>{busyKeys['web'] ? 'Fetching…' : 'Fetch page'}</button>
        </div>
        <Result value={results.web} error={errors.web} empty="The final URL, status, title, and extracted text will appear here." />
      </Panel>

      <Panel title="Try any tool" note="Every tool, with a runnable example: model compare, cheapest for a workload, batch route preview, robots and sitemap discovery, DNS, hash, unit and time conversion, daily fiat rates, and all the chain reads above. Edit the JSON and run it against the live API.">
        <div className="tools-form">
          <label>Tool
            <select value={tryName} onChange={(e) => { setTryName(e.target.value); setTryArgs(pretty(EXAMPLES[e.target.value])); }}>
              {Object.keys(EXAMPLES).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>Arguments (JSON)<textarea value={tryArgs} onChange={(e) => setTryArgs(e.target.value)} rows="6" spellCheck="false" autoCapitalize="none" /></label>
          <button className="btn p" disabled={busyKeys['try']} onClick={runTry}>{busyKeys['try'] ? 'Running…' : `Run ${tryName}`}</button>
        </div>
        <Result value={results.try} error={errors.try} empty="The live JSON response will appear here, errors included. Nothing is sampled or filled in." />
      </Panel>

      <section className="card box tools-mcp" id="mcp">
        <div className="tools-status-head">
          <div><h3>MCP server</h3><p className="tools-note">Stateless JSON-RPC 2.0 over HTTP. {mcpTools.length || Object.keys(EXAMPLES).length} read-only tools, no account or key. Send your <a href="/app">Velta key</a> as a bearer token and the same server also calls models and manages your agent's sub-agents, inside every limit.</p></div>
          <span className={`st ${mcpTools.length ? 'on' : 'off'}`}>{mcpTools.length ? `${mcpTools.length} tools live` : 'Checking…'}</span>
        </div>
        <div className="addr"><span>{endpoint}</span><button className="sbtn" onClick={() => copy('endpoint', endpoint)}>{copied === 'endpoint' ? 'Copied' : 'Copy'}</button></div>
        <div className="btns tools-actions">
          <button className="btn p" disabled={Object.values(busyKeys).some(Boolean)} onClick={() => testMcp('mcp-initialize')}>{busyKeys['mcp-initialize'] ? 'Testing…' : 'Test initialize'}</button>
          <button className="btn" disabled={Object.values(busyKeys).some(Boolean)} onClick={loadMcpTools}>{busyKeys['mcp-list'] ? 'Loading…' : 'Reload tools/list'}</button>
          <button className="btn" disabled={Object.values(busyKeys).some(Boolean)} onClick={() => testMcp('mcp-call')}>{busyKeys['mcp-call'] ? 'Calling…' : `Test tools/call · ${chain}`}</button>
        </div>
        {mcpTools.length > 0 && <div className="tools-list">
          {mcpTools.map((t) => <article key={t.name}><code>{t.name}</code><b>{t.title || t.name}</b><p>{t.description}</p></article>)}
        </div>}
        <Result value={mcpResult} error={errors.mcp} empty="The server response will appear here." />

        <div className="tools-grid tools-configs">
          <div>
            <div className="tools-codehead"><b>Claude Code</b><button className="sbtn" onClick={() => copy('claude', configs.claude)}>{copied === 'claude' ? 'Copied' : 'Copy'}</button></div>
            <pre className="tools-result">{configs.claude}</pre>
          </div>
          <div>
            <div className="tools-codehead"><b>Cursor · mcp.json</b><button className="sbtn" onClick={() => copy('cursor', configs.cursor)}>{copied === 'cursor' ? 'Copied' : 'Copy'}</button></div>
            <pre className="tools-result">{configs.cursor}</pre>
          </div>
        </div>
        <p className="tools-note">Rate limits are per IP and per tool. MCP never asks for an OpenRouter key or a wallet, and nothing over MCP signs a transaction or moves money off Velta. Full schemas are in <a href="/docs">the docs</a>.</p>
      </section>
    </main>
  </>;
}
