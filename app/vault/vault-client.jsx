'use client';

import { useEffect, useState } from 'react';

// Read-only dashboard for the deployed vault. Public deposits stay closed
// pending audit; it renders exactly what /api/vault returns.

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

// Atomic USDG (6 decimals) decimal string -> human string, BigInt-exact.
function fmtUsdg(atomic) {
  try {
    const v = BigInt(atomic ?? '0');
    const sign = v < 0n ? '-' : '';
    const abs = v < 0n ? -v : v;
    const whole = abs / 1000000n;
    const frac = String(abs % 1000000n).padStart(6, '0').replace(/0+$/, '');
    return `${sign}${whole}${frac ? `.${frac}` : ''}`;
  } catch {
    return '—';
  }
}

const short = (h) => (typeof h === 'string' && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || '—');

function eventAmount(e) {
  if (e.type === 'Settled') return `cost ${fmtUsdg(e.cost)} · refunded ${fmtUsdg(e.refunded)}`;
  if (e.type === 'CallRecorded') return `cost ${fmtUsdg(e.cost)}`;
  if (e.type === 'NonceCancelled') return `nonce ${e.oldNonce ?? '—'} → ${e.newNonce ?? e.nonce ?? '—'}`;
  if (e.type === 'OperatorRevoked') return 'operator revoked';
  if (e.type === 'AllowanceSet') return `${fmtUsdg(e.amount)} · expires ${e.expiry ?? '—'}`;
  if (e.type === 'DailyCapPerUserSet') return `cap ${fmtUsdg(e.newCap)}`;
  if (e.type === 'PreCharged' && (e.expiresAt || e.expiry)) return `${fmtUsdg(e.amount)} · expires ${e.expiresAt || e.expiry}`;
  return fmtUsdg(e.amount);
}

export default function VaultClient() {
  const [input, setInput] = useState('');
  const [state, setState] = useState({ phase: 'idle', data: null, error: null });
  const [addr, setAddr] = useState('');

  async function load(address) {
    setState({ phase: 'loading', data: null, error: null });
    setAddr(address);
    try {
      const res = await fetch(`/api/vault?address=${encodeURIComponent(address)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setState({ phase: 'error', data: null, error: data?.message || `Lookup failed (HTTP ${res.status}).` });
        return;
      }
      setState({ phase: 'done', data, error: null });
    } catch {
      setState({ phase: 'error', data: null, error: 'Lookup failed: the API did not answer.' });
    }
  }

  // Initial read with no address: the API reports the disabled state and
  // empty figures, so the shell shows the honest not-live numbers up front.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/vault')
      .then((r) => r.json())
      .then((data) => { if (!cancelled) setState({ phase: 'done', data, error: null }); })
      .catch(() => { if (!cancelled) setState({ phase: 'error', data: null, error: 'The vault API did not answer.' }); });
    return () => { cancelled = true; };
  }, []);

  const { phase, data, error } = state;
  const valid = ADDRESS_RE.test(input.trim());
  // A figure only means something for a looked-up address. Before that, or
  // while reading, say so in words instead of a bare dash or a zero.
  const figure = (v) => {
    if (phase === 'loading' || (phase === 'idle' && !data)) return <b className="vault-wait">Reading…</b>;
    if (!data) return <b className="vault-wait">Unavailable</b>;
    if (!addr) return <b className="vault-wait">Enter an address</b>;
    return <b>{`${fmtUsdg(v)} USDG`}</b>;
  };

  return (
    <section className="vault" aria-label="Vault balance, spend and history">
      <div className="bar">
        <span className={`pill ${data?.enabled ? 'enabled' : 'not_live'}`}>
          {data?.deployed ? 'Vault deployed · deposits closed' : 'Vault'}
        </span>
        <span className="meta">USDG · Robinhood Chain 4663 · Velta fee 0</span>
      </div>

      <form
        className="vault-lookup"
        onSubmit={(ev) => { ev.preventDefault(); if (valid) load(input.trim()); }}
      >
        <label htmlFor="vault-address">Wallet address to look up</label>
        <div className="vault-lookup-row">
          <input
            id="vault-address"
            value={input}
            onChange={(ev) => setInput(ev.target.value)}
            placeholder="0x…"
            autoComplete="off"
            spellCheck="false"
            inputMode="text"
          />
          <button type="submit" disabled={!valid || phase === 'loading'}>
            {phase === 'loading' ? 'Reading…' : 'Read history'}
          </button>
        </div>
        {input.trim() && !valid && (
          <p className="vault-hint">That is not a 0x-prefixed 20-byte address yet.</p>
        )}
      </form>

      {error && <p className="note">{error}</p>}

      <div className="vault-cards">
        <div className="row card">
          <span className="meta">Balance</span>
          {figure(data?.balance)}
          <span className="meta">Deposited minus withdrawn, pre-charged and settled</span>
        </div>
        <div className="row card">
          <span className="meta">Spent</span>
          {figure(data?.spent)}
          <span className="meta">Sum of settled call costs, no Velta fee added</span>
        </div>
        <div className="row card">
          <span className="meta">Reserved</span>
          {figure(data?.reserved)}
          <span className="meta">Pre-charged for calls not yet settled or refunded</span>
        </div>
      </div>

      <h2>History</h2>
      {data?.state && (
        <p className="mute">
          Vault {short(data.vaultAddress)} · reserves {fmtUsdg(data.state.reserves)} USDG ·
          total balances {fmtUsdg(data.state.totalBalances)} USDG · held {fmtUsdg(data.state.totalHeld)} USDG ·
          cap {fmtUsdg(data.state.dailyCapPerUser ?? data.state.dailyCapPerKey)} USDG/day per {data.state.dailyCapScope === 'user' ? 'user' : 'key'} · kill switch {data.state.killSwitch ? 'on' : 'off'} ·
          owner {short(data.state.owner)} · operator {short(data.state.operator)}
        </p>
      )}
      {addr && data?.deployed && data.history.length === 0 && (
        <p className="mute">No vault events for this address yet.</p>
      )}
      {data?.history?.length > 0 && (
        <div className="rows">
          {data.history.map((e) => (
            <div className="row" key={`${e.txHash}:${e.logIndex}`}>
              <div className="sig">
                <b>{e.type}</b>
                <span>{eventAmount(e)} USDG</span>
              </div>
              <p className="meta">
                block {e.blockNumber} · tx {short(e.txHash)}
                {e.callId ? ` · call ${short(e.callId)}` : ''}
                {e.to ? ` · to ${short(e.to)}` : ''}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
