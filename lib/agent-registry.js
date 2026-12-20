// Velta's identity on ERC-8004 (Trustless Agents).
//
// The official ERC-8004 registries are deployed on Robinhood Chain (4663)
// at the same addresses as on other chains. Velta registers once in the
// Identity Registry (an ERC-721: the token id is Velta's agent number), and
// its agentURI points at the registration file served by this site at
// /.well-known/agent-registration.json. That file is built here.
//
// Nothing in this module signs or sends anything. The one-time register()
// transaction is sent by the operator from their own wallet; this module
// only builds its calldata so it can be checked before signing.
import { keccak256 } from './tools-keccak.js';

export const ERC8004 = Object.freeze({
  chain_id: 4663,
  chain_name: 'Robinhood Chain',
  identity_registry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  reputation_registry: '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63',
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
});

export const AGENT_REGISTRY = `eip155:${ERC8004.chain_id}:${ERC8004.identity_registry}`;
export const SITE = 'https://www.usevelta.xyz';
export const AGENT_URI = `${SITE}/.well-known/agent-registration.json`;

/** Velta's agent number, once the operator has registered and set it. */
export function agentConfig(env = process.env) {
  const raw = String(env?.VELTA_ERC8004_AGENT_ID ?? '').trim();
  if (!/^\d{1,20}$/.test(raw)) return { registered: false, agentId: null };
  return { registered: true, agentId: raw };
}

/** The ERC-8004 registration file (registration-v1) for Velta. */
export function registrationFile(env = process.env, { sealAddress = null } = {}) {
  const a = agentConfig(env);
  return {
    type: ERC8004.type,
    name: 'Velta',
    description: 'The money layer for AI agents. One Velta key for 450+ models, agent budgets and hard limits, '
      + 'and a receipt for every call. Receipt seals for completed hours are anchored on Robinhood Chain, with a daily statement once Velta is registered. '
      + 'Velta takes no fee and adds no markup. Paid models run from a daily pool Velta funds; top-ups and money '
      + 'balances are not live and no money is accepted.',
    image: `${SITE}/velta-logo-512.png`,
    services: [
      { name: 'web', endpoint: `${SITE}/` },
      { name: 'MCP', endpoint: `${SITE}/api/mcp`, version: '2025-06-18' },
      { name: 'OpenAPI', endpoint: `${SITE}/openapi.json`, version: '3.1.0' },
      { name: 'status', endpoint: `${SITE}/status` },
    ],
    x402Support: false,
    active: true,
    registrations: a.registered ? [{ agentId: Number(a.agentId), agentRegistry: AGENT_REGISTRY }] : [],
    supportedTrust: [],
    // Velta's own extension: where its on-chain records are and how to read them.
    velta: {
      receipt_seals: { endpoint: `${SITE}/api/seals`, anchor: sealAddress, chain_id: ERC8004.chain_id },
      daily_statements: { endpoint: `${SITE}/api/statements`, anchor: sealAddress, chain_id: ERC8004.chain_id },
      token: { symbol: 'VELTA', chain_id: ERC8004.chain_id, address: '0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504',
        note: 'Separate from the product: not a balance, not a credit and not a way to pay for calls.' },
    },
  };
}

// --- ABI encoding for the operator's one-time transactions -----------------

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const selector = (sig) => keccak256(Buffer.from(sig, 'utf8')).subarray(0, 4).toString('hex');
const dynBytes = (buf) => word(buf.length) + Buffer.concat([buf, Buffer.alloc((32 - (buf.length % 32)) % 32)]).toString('hex');

export const SELECTORS = Object.freeze({
  register: selector('register(string)'),
  setMetadata: selector('setMetadata(uint256,string,bytes)'),
  setAgentURI: selector('setAgentURI(uint256,string)'),
});

/** Calldata for IdentityRegistry.register(string agentURI). */
export function registerCalldata(uri = AGENT_URI) {
  return '0x' + SELECTORS.register + word(32) + dynBytes(Buffer.from(uri, 'utf8'));
}

/** Calldata for IdentityRegistry.setAgentURI(uint256, string). */
export function setAgentURICalldata(agentId, uri = AGENT_URI) {
  return '0x' + SELECTORS.setAgentURI + word(agentId) + word(64) + dynBytes(Buffer.from(uri, 'utf8'));
}

/** Calldata for IdentityRegistry.setMetadata(uint256, string, bytes). */
export function setMetadataCalldata(agentId, key, value) {
  const k = dynBytes(Buffer.from(key, 'utf8'));
  const v = dynBytes(Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8'));
  return '0x' + SELECTORS.setMetadata + word(agentId) + word(96) + word(96 + k.length / 2) + k + v;
}
