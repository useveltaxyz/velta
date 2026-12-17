// Read-only chain tools over fixed public RPCs.
//
// Fixed on purpose: the caller never supplies an RPC URL, so this cannot be
// turned into an SSRF proxy. Methods are a closed list — balances, blocks,
// fees, transaction and signature lookup, token metadata, ENS reads and
// eth_call, plus DexScreener prices and Routescan's no-key Ethereum history.
// No signing, no broadcast, no
// eth_sendRawTransaction, no debug/trace, no archive range scans.
//
// Endpoints probed live 2026-12-17 (chain id + height): Robinhood 4663,
// Ethereum 1, Base 8453, Arbitrum 42161, BNB 56, Solana mainnet-beta.
// Public RPCs are rate-limited by their operators and may be briefly down;
// errors are reported as upstream failures, never invented data.
import { bad, enumArg, fetchJson, intArg, iso, strArg, strictObject, toolErr, upstreamErr, upstreamRateLimited } from './tools-common.js';
import { checksumAddress, ensNamehash } from './tools-keccak.js';

export const CHAINS = {
  robinhood: { kind: 'evm', chain_id: 4663, name: 'Robinhood Chain', symbol: 'ETH', decimals: 18, rpc: 'https://rpc.mainnet.chain.robinhood.com', dex: 'robinhood' },
  ethereum: { kind: 'evm', chain_id: 1, name: 'Ethereum', symbol: 'ETH', decimals: 18, rpc: 'https://ethereum-rpc.publicnode.com', dex: 'ethereum' },
  base: { kind: 'evm', chain_id: 8453, name: 'Base', symbol: 'ETH', decimals: 18, rpc: 'https://mainnet.base.org', dex: 'base' },
  arbitrum: { kind: 'evm', chain_id: 42161, name: 'Arbitrum One', symbol: 'ETH', decimals: 18, rpc: 'https://arb1.arbitrum.io/rpc', dex: 'arbitrum' },
  bnb: { kind: 'evm', chain_id: 56, name: 'BNB Smart Chain', symbol: 'BNB', decimals: 18, rpc: 'https://bsc-dataseed.binance.org', dex: 'bsc' },
  solana: { kind: 'solana', chain_id: null, name: 'Solana', symbol: 'SOL', decimals: 9, rpc: 'https://api.mainnet-beta.solana.com', dex: 'solana' },
};
export const CHAIN_IDS = Object.keys(CHAINS);
const EVM_IDS = CHAIN_IDS.filter((id) => CHAINS[id].kind === 'evm');

const chainArg = (v, ids = CHAIN_IDS) => enumArg(v, 'chain', ids, undefined) || (() => { throw bad(`chain is required, one of: ${ids.join(', ')}`); })();

export function evmAddress(value, name = 'address') {
  const v = strArg(value, name, { max: 42 });
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw bad(`${name} must be a 0x-prefixed 20-byte EVM address`);
  return v.toLowerCase();
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Bytes(s) {
  if (typeof s !== 'string' || !s.length) return null;
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const leading = s.length - s.replace(/^1+/, '').length;
  const hex = n === 0n ? '' : n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0');
  return leading + hex.length / 2;
}

export function solanaAddress(value, name = 'address') {
  const v = strArg(value, name, { max: 64 });
  if (base58Bytes(v) !== 32) throw bad(`${name} must be a base58 Solana address (32 bytes)`);
  return v;
}

export function formatUnits(value, decimals) {
  const n = BigInt(value);
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals) || '0';
  const frac = decimals ? digits.slice(digits.length - decimals).replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

const hexToBig = (h) => (typeof h === 'string' && /^0x[0-9a-fA-F]*$/.test(h) && h.length > 2 ? BigInt(h) : 0n);
const hexToNum = (h) => (h === null || h === undefined ? null : Number(hexToBig(h)));

async function rpc(chainId, method, params, deps = {}) {
  const chain = CHAINS[chainId];
  let r;
  try {
    r = await fetchJson(chain.rpc, {
      fetchFn: deps.fetchFn, timeoutMs: 9000, maxBytes: 2 * 1024 * 1024, method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch (e) {
    if (e.code === 'upstream_too_large') throw e;
    throw upstreamErr(`The ${chain.name} public RPC`);
  }
  if (r.status === 429) throw upstreamRateLimited(`The ${chain.name} public RPC`);
  if (!r.ok || !r.json || typeof r.json !== 'object') throw upstreamErr(`The ${chain.name} public RPC`);
  if (r.json.error) {
    const e = toolErr(502, 'rpc_error', `${chain.name} RPC rejected ${method}: ${String(r.json.error.message || 'error').slice(0, 240)}`);
    e.rpcError = r.json.error;
    throw e;
  }
  return r.json.result;
}

const base = (id) => ({ chain: id, chain_name: CHAINS[id].name, chain_id: CHAINS[id].chain_id, read_at: iso(), source: 'public RPC' });

export async function chainStatus(args = {}, deps = {}) {
  const a = strictObject(args, ['chain']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  if (chain.kind === 'solana') {
    const slot = await rpc(id, 'getSlot', [], deps);
    return { ...base(id), slot, native_symbol: chain.symbol };
  }
  const [chainIdHex, blockHex, gasHex] = await Promise.all([
    rpc(id, 'eth_chainId', [], deps), rpc(id, 'eth_blockNumber', [], deps),
    rpc(id, 'eth_gasPrice', [], deps).catch(() => null),
  ]);
  // Never label data with a chain the endpoint does not claim to be.
  if (hexToNum(chainIdHex) !== chain.chain_id) throw upstreamErr(`The ${chain.name} public RPC (unexpected chain id)`);
  return {
    ...base(id), block_number: hexToNum(blockHex), native_symbol: chain.symbol,
    gas_price_gwei: gasHex ? formatUnits(hexToBig(gasHex), 9) : null,
  };
}

// Minimal ABI helpers: the ERC-20 reads and ENS reads below, nothing else.
const SEL = {
  balanceOf: '0x70a08231', decimals: '0x313ce567', symbol: '0x95d89b41',
  name: '0x06fdde03', totalSupply: '0x18160ddd',
  ensResolver: '0x0178b8bf', ensAddr: '0x3b3b57de', ensName: '0x691f3431',
};

/** A read that may legitimately revert (optional ERC-20 fields). A provider
 * 429 is never swallowed: it stops the whole call. */
async function orNull(promise) {
  try { return await promise; } catch (e) {
    if (e.code === 'upstream_rate_limited') throw e;
    return null;
  }
}
export function decodeAbiString(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex)) return null;
  const buf = Buffer.from(hex.slice(2), 'hex');
  if (buf.length === 32) return buf.toString('utf8').replace(/\0+$/, '').trim() || null; // bytes32 symbols
  if (buf.length < 64) return null;
  const len = Number(BigInt(`0x${buf.subarray(32, 64).toString('hex')}`));
  if (!Number.isSafeInteger(len) || len < 0 || len > 128 || buf.length < 64 + len) return null;
  const s = buf.subarray(64, 64 + len).toString('utf8').trim();
  return /^[\x20-\x7e]+$/.test(s) ? s : null;
}

async function erc20Balance(id, owner, token, deps) {
  const call = (data) => rpc(id, 'eth_call', [{ to: token, data }, 'latest'], deps);
  let raw;
  try { raw = await call(SEL.balanceOf + owner.slice(2).padStart(64, '0')); }
  catch { throw toolErr(422, 'token_read_failed', 'balanceOf reverted or the token address is not an ERC-20 contract on this chain'); }
  const [decHex, symHex] = await Promise.all([call(SEL.decimals).catch(() => null), call(SEL.symbol).catch(() => null)]);
  const decimals = decHex && hexToBig(decHex) <= 36n ? Number(hexToBig(decHex)) : null;
  return {
    token, symbol: decodeAbiString(symHex), decimals,
    balance_raw: hexToBig(raw).toString(),
    balance: decimals === null ? null : formatUnits(hexToBig(raw), decimals),
    ...(decimals === null ? { note: 'decimals() did not answer, so only the raw balance is shown' } : {}),
  };
}

export async function chainBalance(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'address', 'token']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  if (chain.kind === 'solana') {
    const address = solanaAddress(a.address);
    const res = await rpc(id, 'getBalance', [address], deps);
    const out = { ...base(id), address, slot: res?.context?.slot ?? null, native: { symbol: 'SOL', lamports: String(res?.value ?? 0), balance: formatUnits(BigInt(res?.value ?? 0), 9) } };
    if (a.token !== undefined) {
      const mint = solanaAddress(a.token, 'token');
      const accounts = await rpc(id, 'getTokenAccountsByOwner', [address, { mint }, { encoding: 'jsonParsed' }], deps);
      const rows = (accounts?.value || []).slice(0, 10).map((x) => ({
        token_account: x.pubkey,
        balance_raw: x.account?.data?.parsed?.info?.tokenAmount?.amount ?? null,
        balance: x.account?.data?.parsed?.info?.tokenAmount?.uiAmountString ?? null,
        decimals: x.account?.data?.parsed?.info?.tokenAmount?.decimals ?? null,
      }));
      out.token = { mint, accounts: rows, note: rows.length ? undefined : 'No token account for this mint' };
    }
    return out;
  }
  const address = evmAddress(a.address);
  const [balHex, nonceHex, code] = await Promise.all([
    rpc(id, 'eth_getBalance', [address, 'latest'], deps),
    rpc(id, 'eth_getTransactionCount', [address, 'latest'], deps),
    rpc(id, 'eth_getCode', [address, 'latest'], deps).catch(() => null),
  ]);
  const out = {
    ...base(id), address,
    native: { symbol: chain.symbol, wei: hexToBig(balHex).toString(), balance: formatUnits(hexToBig(balHex), 18) },
    nonce: hexToNum(nonceHex),
    is_contract: typeof code === 'string' ? code.length > 2 : null,
  };
  if (a.token !== undefined) out.token = await erc20Balance(id, address, evmAddress(a.token, 'token'), deps);
  return out;
}

export async function chainTx(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'hash']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  if (chain.kind === 'solana') {
    const signature = strArg(a.hash, 'hash', { max: 128 });
    if (base58Bytes(signature) !== 64) throw bad('hash must be a base58 Solana signature (64 bytes)');
    const tx = await rpc(id, 'getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], deps);
    if (!tx) return { ...base(id), signature, found: false, note: 'Not found at confirmed commitment on this public RPC' };
    return {
      ...base(id), signature, found: true, slot: tx.slot,
      block_time: tx.blockTime ? iso(tx.blockTime * 1000) : null,
      success: !tx.meta?.err, error: tx.meta?.err ? JSON.stringify(tx.meta.err).slice(0, 300) : null,
      fee_lamports: tx.meta?.fee ?? null, fee_sol: tx.meta?.fee != null ? formatUnits(BigInt(tx.meta.fee), 9) : null,
      signatures: (tx.transaction?.signatures || []).slice(0, 5),
      account_keys: (tx.transaction?.message?.accountKeys || []).slice(0, 20).map((k) => (typeof k === 'string' ? k : k.pubkey)),
      instruction_count: tx.transaction?.message?.instructions?.length ?? null,
      log_messages: (tx.meta?.logMessages || []).slice(0, 20).map((l) => String(l).slice(0, 240)),
    };
  }
  const hash = strArg(a.hash, 'hash', { max: 66 });
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw bad('hash must be a 0x-prefixed 32-byte transaction hash');
  const [tx, receipt] = await Promise.all([
    rpc(id, 'eth_getTransactionByHash', [hash.toLowerCase()], deps),
    rpc(id, 'eth_getTransactionReceipt', [hash.toLowerCase()], deps),
  ]);
  if (!tx) return { ...base(id), hash: hash.toLowerCase(), found: false, note: 'Not found on this public RPC (unknown hash, or still propagating)' };
  const input = typeof tx.input === 'string' ? tx.input : '0x';
  return {
    ...base(id), hash: hash.toLowerCase(), found: true,
    status: receipt ? (hexToNum(receipt.status) === 1 ? 'success' : 'reverted') : 'pending',
    block_number: hexToNum(tx.blockNumber), from: tx.from, to: tx.to ?? null,
    contract_creation: !tx.to, contract_address: receipt?.contractAddress ?? null,
    value: { symbol: chain.symbol, wei: hexToBig(tx.value).toString(), amount: formatUnits(hexToBig(tx.value), 18) },
    nonce: hexToNum(tx.nonce), gas_limit: hexToNum(tx.gas),
    gas_used: receipt ? hexToNum(receipt.gasUsed) : null,
    effective_gas_price_gwei: receipt?.effectiveGasPrice ? formatUnits(hexToBig(receipt.effectiveGasPrice), 9) : null,
    input_selector: input.length >= 10 ? input.slice(0, 10) : null,
    input_bytes: Math.max(0, (input.length - 2) / 2),
    log_count: receipt?.logs?.length ?? null,
  };
}

/** eth_call at latest, no `from`, no value: a read, never a state change. */
export async function evmCall(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'to', 'data']);
  const id = chainArg(a.chain, EVM_IDS);
  const to = evmAddress(a.to, 'to');
  const data = strArg(a.data, 'data', { max: 8194 });
  if (!/^0x([0-9a-fA-F]{2})+$/.test(data) || data.length < 10) throw bad('data must be 0x-prefixed even-length hex calldata, at least a 4-byte selector');
  try {
    const result = await rpc(id, 'eth_call', [{ to, data: data.toLowerCase() }, 'latest'], deps);
    const hex = typeof result === 'string' ? result : '0x';
    const cap = 2 + 65536;
    return {
      ...base(id), to, selector: data.slice(0, 10).toLowerCase(), ok: true,
      result: hex.slice(0, cap), result_bytes: Math.max(0, (hex.length - 2) / 2),
      truncated: hex.length > cap,
      note: 'Raw ABI return data from eth_call at latest. Decode it against the contract ABI; nothing was signed or sent.',
    };
  } catch (e) {
    if (e.code === 'rpc_error') {
      return { ...base(id), to, selector: data.slice(0, 10).toLowerCase(), ok: false, reverted: true, error: e.message };
    }
    throw e;
  }
}

/**
 * DexScreener public API, probed live on all six chains 2026-12-17.
 * DEX prices are only as real as the pool behind them, so liquidity and the
 * pair are always returned next to the number.
 */
export async function tokenPrice(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'address']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  const address = chain.kind === 'solana' ? solanaAddress(a.address) : evmAddress(a.address);
  let r;
  try {
    r = await fetchJson(`https://api.dexscreener.com/tokens/v1/${chain.dex}/${address}`, { fetchFn: deps.fetchFn, timeoutMs: 9000, maxBytes: 1024 * 1024 });
  } catch { throw upstreamErr('DexScreener'); }
  if (r.status === 429) throw upstreamRateLimited('DexScreener');
  if (!r.ok) throw upstreamErr('DexScreener');
  const pairs = (Array.isArray(r.json) ? r.json : r.json?.pairs || [])
    .filter((p) => {
      const baseAddr = String(p?.baseToken?.address || '');
      return chain.kind === 'solana' ? baseAddr === address : baseAddr.toLowerCase() === address;
    })
    .sort((x, y) => (y.liquidity?.usd || 0) - (x.liquidity?.usd || 0));
  if (!pairs.length) return { ...base(id), source: 'DexScreener public API', address, found: false, note: 'No DexScreener pair with this token as the base token on this chain. That is not proof the token does not exist.' };
  const p = pairs[0];
  const liquidity = Number(p.liquidity?.usd) || 0;
  return {
    ...base(id), source: 'DexScreener public API', address, found: true,
    symbol: p.baseToken?.symbol ?? null, name: p.baseToken?.name ?? null,
    price_usd: p.priceUsd ?? null, price_native: p.priceNative ?? null,
    quote_symbol: p.quoteToken?.symbol ?? null,
    liquidity_usd: liquidity, volume_h24_usd: p.volume?.h24 ?? null,
    price_change_h24_pct: p.priceChange?.h24 ?? null,
    dex: p.dexId ?? null, pair_address: p.pairAddress ?? null, pair_url: p.url ?? null,
    pairs_seen: pairs.length,
    warning: liquidity < 10000 ? 'Thin liquidity: this price can be moved with very little money.' : 'DEX pool price, not an oracle or an exchange quote.',
  };
}

/**
 * Token metadata straight from the chain: ERC-20 name/symbol/decimals/supply
 * via eth_call, or the SPL mint account. Names are the contract's own claim —
 * anyone can deploy a token called USDC — so the note says exactly that.
 */
export async function tokenInfo(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'address']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  if (chain.kind === 'solana') {
    const mint = solanaAddress(a.address);
    const res = await rpc(id, 'getAccountInfo', [mint, { encoding: 'jsonParsed' }], deps);
    const value = res?.value;
    if (!value) return { ...base(id), mint, found: false, note: 'No account at this address on Solana mainnet-beta.' };
    const parsed = value.data?.parsed;
    if (parsed?.type !== 'mint') {
      return {
        ...base(id), mint, found: true, is_mint: false,
        program: value.data?.program ?? null, owner: value.owner ?? null,
        note: 'The account exists but is not an SPL mint, so there is no supply or decimals to report.',
      };
    }
    const info = parsed.info || {};
    const decimals = Number.isSafeInteger(info.decimals) ? info.decimals : null;
    // Classic SPL mints carry no name; Token-2022 mints may embed metadata.
    const meta = (Array.isArray(info.extensions) ? info.extensions : [])
      .find((x) => x?.extension === 'tokenMetadata')?.state || null;
    const supplyRaw = typeof info.supply === 'string' && /^\d+$/.test(info.supply) ? info.supply : null;
    return {
      ...base(id), mint, found: true, is_mint: true,
      program: value.data?.program ?? null,
      name: typeof meta?.name === 'string' ? meta.name.slice(0, 120) : null,
      symbol: typeof meta?.symbol === 'string' ? meta.symbol.slice(0, 32) : null,
      decimals, supply_raw: supplyRaw,
      supply: supplyRaw !== null && decimals !== null ? formatUnits(BigInt(supplyRaw), decimals) : null,
      mint_authority: info.mintAuthority ?? null,
      freeze_authority: info.freezeAuthority ?? null,
      initialized: info.isInitialized ?? null,
      note: 'Mint account as the chain reports it. A classic SPL mint has no on-chain name (that lives in separate metadata accounts, not read here), and any name is the issuer\'s own claim, not proof of identity. A live mint authority can mint more; a freeze authority can freeze accounts.',
    };
  }
  const address = evmAddress(a.address);
  const code = await rpc(id, 'eth_getCode', [address, 'latest'], deps);
  if (typeof code !== 'string' || code.length <= 2) {
    return { ...base(id), address, found: false, note: 'No contract code at this address on this chain (an externally owned account, or nothing).' };
  }
  const call = (data) => orNull(rpc(id, 'eth_call', [{ to: address, data }, 'latest'], deps));
  const [nameHex, symHex, decHex, supplyHex] = await Promise.all([
    call(SEL.name), call(SEL.symbol), call(SEL.decimals), call(SEL.totalSupply),
  ]);
  const decimals = decHex && hexToBig(decHex) <= 36n ? Number(hexToBig(decHex)) : null;
  const supplyRaw = typeof supplyHex === 'string' && supplyHex.length > 2 ? hexToBig(supplyHex) : null;
  return {
    ...base(id), address, found: true, is_contract: true,
    code_bytes: (code.length - 2) / 2,
    looks_like_erc20: decimals !== null && supplyRaw !== null,
    name: decodeAbiString(nameHex), symbol: decodeAbiString(symHex), decimals,
    total_supply_raw: supplyRaw?.toString() ?? null,
    total_supply: supplyRaw !== null && decimals !== null ? formatUnits(supplyRaw, decimals) : null,
    note: 'Read from the contract itself at latest. Name and symbol are the contract\'s own claim — anyone can deploy a token called USDC — so identity needs the address, not the name. This says nothing about liquidity, sellability or who can mint.',
  };
}

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);

/** Fee snapshot: EVM gas/priority/base fee, or Solana prioritization fees. */
export async function chainFees(args = {}, deps = {}) {
  const a = strictObject(args, ['chain']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  if (chain.kind === 'solana') {
    const rows = await rpc(id, 'getRecentPrioritizationFees', [], deps);
    const fees = (Array.isArray(rows) ? rows : [])
      .filter((r) => Number.isSafeInteger(r?.prioritizationFee) && r.prioritizationFee >= 0)
      .sort((x, y) => x.slot - y.slot);
    const sorted = fees.map((r) => r.prioritizationFee).sort((x, y) => x - y);
    return {
      ...base(id), native_symbol: 'SOL',
      slots_sampled: fees.length,
      latest_slot: fees.length ? fees[fees.length - 1].slot : null,
      prioritization_fee_micro_lamports_per_cu: {
        median: percentile(sorted, 0.5), p75: percentile(sorted, 0.75),
        p90: percentile(sorted, 0.9), max: sorted.length ? sorted[sorted.length - 1] : null,
      },
      note: 'Per-slot minimum prioritization fees from getRecentPrioritizationFees, in micro-lamports per compute unit. A median of 0 is normal when the network is quiet. The base fee per signature is not included, and this is a snapshot, not a quote.',
    };
  }
  const [gasHex, priorityHex, block] = await Promise.all([
    rpc(id, 'eth_gasPrice', [], deps),
    orNull(rpc(id, 'eth_maxPriorityFeePerGas', [], deps)),
    orNull(rpc(id, 'eth_getBlockByNumber', ['latest', false], deps)),
  ]);
  const gwei = (h) => (typeof h === 'string' && h.length > 2 ? formatUnits(hexToBig(h), 9) : null);
  return {
    ...base(id), native_symbol: chain.symbol,
    block_number: block ? hexToNum(block.number) : null,
    gas_price_gwei: gwei(gasHex),
    max_priority_fee_gwei: gwei(priorityHex),
    base_fee_gwei: gwei(block?.baseFeePerGas),
    note: 'One public-RPC snapshot, not a quote: fees move every block. Fields the endpoint does not answer are null, never estimated. L2 data-availability fees, where they apply, are not in these numbers.',
  };
}

/** One block by number (EVM) or slot (Solana), latest when omitted. */
export async function chainBlock(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'block']);
  const id = chainArg(a.chain);
  const chain = CHAINS[id];
  const wanted = intArg(a.block, 'block', { min: 0, max: 1000000000000, fallback: undefined });
  if (chain.kind === 'solana') {
    let slot = wanted;
    let searchedBack = 0;
    if (slot === undefined) slot = await rpc(id, 'getSlot', [{ commitment: 'confirmed' }], deps);
    let block = null;
    // An explicit slot is read once. For "latest", skipped slots are normal,
    // so step back at most three slots — sequential, and a 429 stops it.
    for (let i = 0; i < (wanted === undefined ? 4 : 1); i++) {
      block = await rpc(id, 'getBlock', [slot - i, {
        transactionDetails: 'signatures', rewards: false,
        maxSupportedTransactionVersion: 0, commitment: 'confirmed',
      }], deps);
      if (block) { searchedBack = i; slot -= i; break; }
    }
    if (!block) return { ...base(id), slot: wanted ?? slot, found: false, note: 'No confirmed block at that slot on this public RPC (skipped slot, too new, or pruned).' };
    const signatures = Array.isArray(block.signatures) ? block.signatures : [];
    return {
      ...base(id), slot, found: true,
      ...(searchedBack ? { note_latest: `Latest slot had no block; this is ${searchedBack} slot(s) back.` } : {}),
      block_height: block.blockHeight ?? null,
      block_time: block.blockTime ? iso(block.blockTime * 1000) : null,
      blockhash: block.blockhash ?? null, parent_slot: block.parentSlot ?? null,
      previous_blockhash: block.previousBlockhash ?? null,
      transaction_count: signatures.length,
      signatures_sample: signatures.slice(0, 10),
    };
  }
  const tag = wanted === undefined ? 'latest' : `0x${wanted.toString(16)}`;
  const block = await rpc(id, 'eth_getBlockByNumber', [tag, false], deps);
  if (!block) return { ...base(id), block: wanted ?? null, found: false, note: 'No block at that height on this public RPC (not produced yet, or pruned).' };
  const txs = Array.isArray(block.transactions) ? block.transactions : [];
  const timestamp = hexToNum(block.timestamp);
  return {
    ...base(id), found: true,
    block_number: hexToNum(block.number), hash: block.hash ?? null,
    parent_hash: block.parentHash ?? null,
    timestamp_unix: timestamp, timestamp: timestamp ? iso(timestamp * 1000) : null,
    miner: block.miner ?? null,
    transaction_count: txs.length,
    transaction_hashes_sample: txs.slice(0, 10).map((t) => (typeof t === 'string' ? t : t?.hash)).filter(Boolean),
    gas_used: hexToNum(block.gasUsed), gas_limit: hexToNum(block.gasLimit),
    base_fee_gwei: typeof block.baseFeePerGas === 'string' ? formatUnits(hexToBig(block.baseFeePerGas), 9) : null,
    size_bytes: hexToNum(block.size),
  };
}

/**
 * Recent address history, only where a keyless source actually exists:
 * Ethereum through Routescan's documented no-key free tier (probed live
 * 2026-12-17; Base, Arbitrum, BNB and Robinhood answered "no blockchains
 * found", and Blockscout now requires an API key on every tier), and Solana
 * through the RPC's own getSignaturesForAddress. The other chains are refused
 * by name rather than scanned block by block over a public RPC.
 */
export const HISTORY_CHAINS = ['ethereum', 'solana'];
export async function addressHistory(args = {}, deps = {}) {
  const a = strictObject(args, ['chain', 'address', 'limit']);
  const id = enumArg(a.chain, 'chain', CHAIN_IDS, undefined) || (() => { throw bad(`chain is required, one of: ${CHAIN_IDS.join(', ')}`); })();
  if (!HISTORY_CHAINS.includes(id)) {
    throw toolErr(422, 'history_unavailable', `Address history is not available for ${CHAINS[id].name} without an explorer API key (Blockscout requires one on every tier; Routescan indexes none of Robinhood, Base, Arbitrum or BNB). Available: ethereum, solana. Balance, transaction and block reads work on all six chains.`);
  }
  const limit = intArg(a.limit, 'limit', { min: 1, max: 25, fallback: 10 });
  if (id === 'solana') {
    const address = solanaAddress(a.address);
    const rows = await rpc(id, 'getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }], deps);
    return {
      ...base(id), address,
      transactions: (Array.isArray(rows) ? rows : []).map((r) => ({
        signature: r.signature, slot: r.slot ?? null,
        block_time: r.blockTime ? iso(r.blockTime * 1000) : null,
        success: !r.err, error: r.err ? JSON.stringify(r.err).slice(0, 240) : null,
        memo: typeof r.memo === 'string' ? r.memo.slice(0, 200) : null,
      })),
      note: 'Newest confirmed signatures touching this address, from the public RPC. Signatures only — read one with velta_chain_tx for parties and amounts. Memos are untrusted on-chain text.',
    };
  }
  const address = evmAddress(a.address);
  let r;
  try {
    r = await fetchJson(
      `https://api.routescan.io/v2/network/mainnet/evm/1/address/${address}/transactions?categories=evm_tx&sort=desc&limit=${limit}`,
      { fetchFn: deps.fetchFn, timeoutMs: 9000, maxBytes: 1024 * 1024 });
  } catch { throw upstreamErr('Routescan'); }
  if (r.status === 429) throw upstreamRateLimited('Routescan');
  if (!r.ok || !Array.isArray(r.json?.items)) throw upstreamErr('Routescan');
  return {
    ...base(id), source: 'Routescan free API (no key)', address,
    transactions: r.json.items.slice(0, limit).map((t) => {
      const from = typeof t.from === 'string' ? t.from.toLowerCase() : null;
      const to = typeof t.to === 'string' ? t.to.toLowerCase() : null;
      const wei = typeof t.value === 'string' && /^\d+$/.test(t.value) ? BigInt(t.value) : null;
      return {
        hash: t.id ?? null, timestamp: t.timestamp ?? null,
        block_number: t.blockNumber ?? null, from, to,
        direction: from === address && to === address ? 'self' : from === address ? 'out' : to === address ? 'in' : 'other',
        value_wei: wei?.toString() ?? null,
        value_eth: wei !== null ? formatUnits(wei, 18) : null,
        status: t.status === true ? 'success' : t.status === false ? 'failed' : null,
        gas_used: t.gasUsed ?? null,
      };
    }),
    note: 'Indexed by Routescan, newest first, plain EVM transactions only (token transfers and internal calls are not separate rows here). An indexer can lag the chain; confirm anything that matters with velta_chain_tx.',
  };
}

/* ---------------- ENS (v1 registry, Ethereum) ---------------- */

// Registry address from docs.ens.domains deployments (checked 2026-12-17).
// ENSv1 is the legacy registry: it backs names that have not migrated to
// ENSv2, so a migrated name can honestly come back unresolved here.
export const ENS_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
const ZERO = `0x${'0'.repeat(40)}`;

export function ensNameArg(value) {
  const raw = strArg(value, 'name', { max: 253 });
  const name = raw.toLowerCase();
  // ASCII .eth only. ENSIP-15 normalisation is a large Unicode table; hashing
  // an unnormalised name would silently resolve the wrong node, so refuse.
  if (!/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.eth$/.test(name)) {
    throw bad('name must be an ASCII .eth name like vitalik.eth (letters, digits, hyphens). Unicode names need ENSIP-15 normalisation, which this tool does not do, so it refuses rather than hash the wrong node.');
  }
  return name;
}

const wordAddress = (hex) => (typeof hex === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hex)
  ? `0x${hex.slice(-40).toLowerCase()}` : null);

async function ensForward(name, deps) {
  const node = ensNamehash(name);
  const call = (to, data) => rpc('ethereum', 'eth_call', [{ to, data }, 'latest'], deps);
  const resolver = wordAddress(await call(ENS_REGISTRY, SEL.ensResolver + node.slice(2)));
  if (!resolver || resolver === ZERO) return { node, resolver: null, address: null };
  let answer;
  try { answer = await call(resolver, SEL.ensAddr + node.slice(2)); } catch (e) {
    if (e.code !== 'rpc_error') throw e;
    // Includes CCIP-read (OffchainLookup) resolvers, which this tool does not follow.
    return { node, resolver, address: null, resolver_error: String(e.message).slice(0, 240) };
  }
  const address = wordAddress(answer);
  return { node, resolver, address: address && address !== ZERO ? address : null };
}

/** ENS forward (name to address) or reverse (address to verified name). */
export async function ensResolve(args = {}, deps = {}) {
  const a = strictObject(args, ['name', 'address']);
  if ((a.name === undefined) === (a.address === undefined)) throw bad('Give exactly one of name (vitalik.eth) or address (0x…)');
  const note = 'Read live from the ENSv1 registry on Ethereum. Names migrated to ENSv2, Unicode names and CCIP-read offchain resolvers can come back unresolved here; that is reported, not filled in.';
  if (a.name !== undefined) {
    const name = ensNameArg(a.name);
    const { node, resolver, address, resolver_error } = await ensForward(name, deps);
    return {
      ...base('ethereum'), name, namehash: node, resolver,
      address, address_checksummed: address ? checksumAddress(address) : null,
      resolved: Boolean(address),
      ...(resolver_error ? { resolver_error } : {}),
      note: address ? note : `Not resolved: ${resolver ? 'the resolver returned no address (or needs CCIP-read)' : 'no resolver is set for this name in the v1 registry'}. ${note}`,
    };
  }
  const address = evmAddress(a.address);
  const node = ensNamehash(`${address.slice(2)}.addr.reverse`);
  const call = (to, data) => rpc('ethereum', 'eth_call', [{ to, data }, 'latest'], deps);
  const resolver = wordAddress(await call(ENS_REGISTRY, SEL.ensResolver + node.slice(2)));
  if (!resolver || resolver === ZERO) {
    return { ...base('ethereum'), address, name: null, verified: false, note: `No reverse record is set for this address. ${note}` };
  }
  const name = decodeAbiString(await orNull(call(resolver, SEL.ensName + node.slice(2))));
  if (!name) return { ...base('ethereum'), address, resolver, name: null, verified: false, note: `The reverse resolver returned no name. ${note}` };
  // A reverse record is a claim by the address; only trust it if the name
  // resolves back to the same address.
  let verified = false;
  let check = 'the name is not an ASCII .eth name this tool can hash';
  try {
    const forward = await ensForward(ensNameArg(name), deps);
    verified = forward.address === address;
    check = verified ? 'the name resolves back to this address' : `the name resolves to ${forward.address || 'nothing'}, not this address`;
  } catch (e) { if (e.code === 'upstream_rate_limited') throw e; }
  return {
    ...base('ethereum'), address, resolver, name, verified,
    note: `Reverse record ${verified ? 'verified' : 'NOT verified'}: ${check}. ${note}`,
  };
}
