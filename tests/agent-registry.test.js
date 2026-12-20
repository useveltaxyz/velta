import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  ERC8004, AGENT_REGISTRY, AGENT_URI, SELECTORS, agentConfig, registrationFile,
  registerCalldata, setAgentURICalldata, setMetadataCalldata,
} from '../lib/agent-registry.js';
import { buildStatement, statementCalldata, decodeStatement, sealDay, dayStart } from '../lib/statement-format.js';

// Real transactions to the Identity Registry on Robinhood Chain (Blockscout, 2026-12-20).
const REAL_REGISTER = '0xf2c298be0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000002868747470733a2f2f6167656e74732e746f6b796f66757475726f2e78797a2f6167656e742f706561000000000000000000000000000000000000000000000000';
const REAL_SET_URI = '0x0af28bd30000000000000000000000000000000000000000000000000000000000006a490000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000003d68747470733a2f2f6465736b2e736869707065646167656e74732e636f6d2f6167656e74732f32373230392f726567697374726174696f6e2e6a736f6e000000';

test('erc8004: calldata matches real Identity Registry transactions byte for byte', () => {
  assert.equal(SELECTORS.register, 'f2c298be');
  assert.equal(SELECTORS.setAgentURI, '0af28bd3');
  assert.equal(registerCalldata('https://agents.tokyofuturo.xyz/agent/pea'), REAL_REGISTER);
  assert.equal(setAgentURICalldata(27209, 'https://desk.shippedagents.com/agents/27209/registration.json'), REAL_SET_URI);
  assert.ok(registerCalldata().includes(Buffer.from(AGENT_URI).toString('hex')));
});

test('erc8004: setMetadata calldata has the standard ABI layout', () => {
  const d = setMetadataCalldata(7, 'k', Buffer.from('ab'));
  const w = (i) => d.slice(10 + i * 64, 10 + (i + 1) * 64);
  assert.equal(d.slice(2, 10), SELECTORS.setMetadata);
  assert.equal(BigInt('0x' + w(0)), 7n);
  assert.equal(BigInt('0x' + w(1)), 96n);    // offset of key
  assert.equal(BigInt('0x' + w(2)), 160n);   // offset of value: 96 + 64 (key len + 1 word)
  assert.equal(BigInt('0x' + w(3)), 1n);     // key length
  assert.equal(BigInt('0x' + w(5)), 2n);     // value length
});

test('erc8004: registration file follows registration-v1 and only claims a registration once set', () => {
  const off = registrationFile({});
  assert.equal(off.type, 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  assert.equal(off.name, 'Velta');
  assert.deepEqual(off.registrations, []);
  assert.deepEqual(off.supportedTrust, []);
  assert.ok(off.services.some((s) => s.name === 'MCP' && s.endpoint === 'https://www.usevelta.xyz/api/mcp'));
  assert.match(off.description, /no money is accepted/);
  assert.doesNotMatch(JSON.stringify(off), /guarantee|profit|yield|apy/i);
  assert.ok(existsSync(new URL('../public/velta-logo-512.png', import.meta.url)));

  const on = registrationFile({ VELTA_ERC8004_AGENT_ID: '1234' }, { sealAddress: '0xabc' });
  assert.deepEqual(on.registrations, [{ agentId: 1234, agentRegistry: `eip155:4663:${ERC8004.identity_registry}` }]);
  assert.equal(AGENT_REGISTRY, 'eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432');
  assert.equal(on.velta.daily_statements.anchor, '0xabc');
  assert.equal(agentConfig({ VELTA_ERC8004_AGENT_ID: '12x' }).registered, false);
  assert.equal(agentConfig({ VELTA_ERC8004_AGENT_ID: ' 42 ' }).agentId, '42');
});

test('statements: a day is the UTC day its seal hours ended in', () => {
  assert.equal(sealDay('2026-12-20T00:00:00Z').toISOString(), '2026-12-19T00:00:00.000Z');
  assert.equal(sealDay('2026-12-20T01:00:00Z').toISOString(), '2026-12-20T00:00:00.000Z');
  assert.equal(dayStart('2026-12-20T23:59:59Z').toISOString(), '2026-12-20T00:00:00.000Z');
});

test('statements: build, encode and decode round-trip with only totals on-chain', () => {
  const r = (n) => '0x' + String(n).repeat(64);
  const st = buildStatement([
    { period_end: '2026-12-19T10:00:00Z', root: r(2), receipts: 3 },
    { period_end: '2026-12-19T09:00:00Z', root: r(1), receipts: 1 },
  ], '42');
  assert.equal(st.seals, 2);
  assert.equal(st.receipts, 4);
  assert.equal(st.cost, 42n);
  assert.match(st.root, /^0x[0-9a-f]{64}$/);
  const single = buildStatement([{ period_end: '2026-12-19T09:00:00Z', root: r(1), receipts: 1 }], 0);
  assert.equal(single.root, r(1)); // one seal: the statement root is that seal's root

  const data = statementCalldata({ agentId: '1234', day: '2026-12-19T00:00:00Z', ...st });
  assert.equal(data.length, 2 + 73 * 2);
  assert.ok(data.startsWith('0x' + Buffer.from('VELTA-DAY-1').toString('hex')));
  assert.deepEqual(decodeStatement(data), {
    agentId: '1234', day: '2026-12-19T00:00:00.000Z', root: st.root, seals: 2, receipts: 4, cost_micro: '42',
  });
  assert.equal(decodeStatement('0x00'), null);
  assert.throws(() => buildStatement([], 0));
  assert.throws(() => buildStatement([{ period_end: 'x', root: '0x12', receipts: 1 }], 0));
});

test('statements: off unless both the seal wallet and the agent id are set; never writes to the registry', async () => {
  const src0 = readFileSync(new URL('../lib/statements.js', import.meta.url), 'utf8');
  assert.match(src0, /return \{ enabled: seal\.enabled && agent\.registered, seal, agent \}/);
  const src = readFileSync(new URL('../lib/statements.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /setMetadata|approve|setApprovalForAll|8004A169/);
});
