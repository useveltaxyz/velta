import test from 'node:test';
import assert from 'node:assert/strict';
import { erc8004Agent, shapeCard, parseDataUri } from '../lib/tools-erc8004.js';
import { toolByName } from '../lib/tools.js';

const pad = (hex) => hex.replace(/^0x/, '').padStart(64, '0');
const abiString = (s) => {
  const b = Buffer.from(s, 'utf8');
  return '0x' + pad('20') + pad(b.length.toString(16)) + b.toString('hex').padEnd(Math.ceil(b.length / 32) * 64, '0');
};
const OWNER = '0xf128e7c11ac38a718b5f404803ae0f937824bc4d';
const URI = 'https://www.usevelta.xyz/.well-known/agent-registration.json';
const CARD = {
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: 'Velta', description: 'x', active: true,
  services: [{ name: 'MCP', endpoint: 'https://www.usevelta.xyz/api/mcp', version: '2025-06-18' }],
  registrations: [{ agentId: 27215, agentRegistry: 'eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' }],
};

function fakeCall(map) {
  const seen = [];
  return {
    seen,
    ethCall: async (data) => {
      seen.push(data);
      const sel = data.slice(0, 10);
      const r = map[sel];
      return r === undefined ? { ok: false, reverted: true } : { ok: true, result: r };
    },
  };
}

test('erc8004 tool: registered, read-only, bounded', () => {
  const t = toolByName('velta_erc8004_agent');
  assert.ok(t);
  assert.deepEqual(t.inputSchema.required, ['agent_id']);
  assert.equal(t.inputSchema.additionalProperties, false);
});

test('erc8004 tool: reads owner, wallet and uri, fetches the card and checks it lists this agent', async () => {
  const f = fakeCall({ '0x6352211e': '0x' + pad(OWNER), '0xc87b56dd': abiString(URI), '0x00339509': '0x' + pad('0') });
  let fetched = null;
  const out = await erc8004Agent({ agent_id: '27215' }, {
    ethCall: f.ethCall,
    webFetch: async ({ url }) => { fetched = url; return { status: 200, text: JSON.stringify(CARD) }; },
  });
  assert.equal(out.found, true);
  assert.equal(out.owner, OWNER);
  assert.equal(out.agent_wallet, null);
  assert.equal(out.agent_uri, URI);
  assert.equal(fetched, URI);
  assert.equal(out.card.type_ok, true);
  assert.equal(out.card.name, 'Velta');
  assert.equal(out.card.registered_here, true);
  assert.match(out.note, /claims, not facts/);
  assert.equal(f.seen[0], '0x6352211e' + pad((27215).toString(16)));
});

test('erc8004 tool: unknown agent, bad id, data: URI and a card for another agent', async () => {
  const none = await erc8004Agent({ agent_id: 1 }, { ethCall: fakeCall({}).ethCall });
  assert.equal(none.found, false);
  await assert.rejects(erc8004Agent({ agent_id: 'abc' }, {}), (e) => e.code === 'invalid_request');
  await assert.rejects(erc8004Agent({ agent_id: '1', extra: 1 }, {}));

  const dataUri = 'data:application/json,' + encodeURIComponent(JSON.stringify({ ...CARD, registrations: [] }));
  const f = fakeCall({ '0x6352211e': '0x' + pad(OWNER), '0xc87b56dd': abiString(dataUri), '0x00339509': '0x' + pad(OWNER) });
  const out = await erc8004Agent({ agent_id: '27215' }, { ethCall: f.ethCall, webFetch: async () => { throw new Error('no fetch for data:'); } });
  assert.equal(out.card.registered_here, false);
  assert.equal(out.agent_wallet, OWNER);

  assert.deepEqual(parseDataUri('data:application/json;base64,' + Buffer.from('{"a":1}').toString('base64')), { a: 1 });
  assert.equal(parseDataUri('data:text/plain,hi'), null);
  assert.equal(shapeCard(null, 1), null);
  const other = shapeCard({ ...CARD, registrations: [{ agentId: 27215, agentRegistry: 'eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' }] }, 27215);
  assert.equal(other.registered_here, false, 'same number on another chain is not this agent');
});
