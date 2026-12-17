import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_EVENTS, VAULT_EVENTS_V1, VAULT_TOPIC0, DEPLOYED_VAULT_ADDRESS,
  aggregateVaultLogs, clearVaultSnapshotCache, decodeVaultLog, fetchVaultLogs, fetchVaultState,
  serializeVaultSummary, vaultAddressFromEnv, vaultRpcUrlFromEnv,
} from '../lib/vault-indexer.js';
import { keccak256Hex } from '../lib/tools-keccak.js';
import { GET as vaultGET } from '../app/api/vault/route.js';

// Synthetic VeltaVault logs, ABI-encoded here the way eth_getLogs would
// return them: indexed fields in topics, the rest as 32-byte data words.
const USER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const TO = '0x3333333333333333333333333333333333333333';
const CALL = `0x${'ab'.repeat(32)}`;
const KEY = `0x${'cd'.repeat(32)}`;
const MODEL = `0x${'ef'.repeat(32)}`;
const PROMPT = `0x${'12'.repeat(32)}`;
const tx = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const addrTopic = (a) => `0x${'0'.repeat(24)}${a.slice(2)}`;
const word = (v) => (typeof v === 'bigint' || typeof v === 'number'
  ? BigInt(v).toString(16).padStart(64, '0')
  : v.slice(2));
const data = (...words) => `0x${words.map(word).join('')}`;
const log = (type, topics, dataHex, blockNumber, logIndex, txHash) => ({
  address: DEPLOYED_VAULT_ADDRESS,
  topics: [VAULT_TOPIC0[type], ...topics],
  data: dataHex,
  blockNumber: `0x${blockNumber.toString(16)}`,
  logIndex: `0x${logIndex.toString(16)}`,
  transactionHash: txHash,
});

// 10 USDG in, pre-charge 3, settle at 2.5 (0.5 back), record the call,
// pre-charge 1 for a call that fails and refunds, withdraw 4.
// Balance: 10 - 3 + 0.5 - 1 + 1 - 4 = 3.5 USDG; spent 2.5; reserved 0.
const M = 1000000n; // 1 USDG in atomic units
const LOGS = [
  log('Deposit', [addrTopic(USER)], data(10n * M), 100, 0, tx(1)),
  log('PreCharged', [CALL, addrTopic(USER), KEY], data(3n * M), 101, 0, tx(2)),
  log('Settled', [CALL, addrTopic(USER)], data(3n * M, 2500000n, 500000n), 102, 1, tx(3)),
  log('CallRecorded', [CALL, addrTopic(USER)], data(MODEL, PROMPT, 2500000n, 1797500000n), 102, 2, tx(3)),
  log('PreCharged', [`0x${'34'.repeat(32)}`, addrTopic(USER), KEY], data(1n * M), 103, 0, tx(4)),
  log('Refunded', [`0x${'34'.repeat(32)}`, addrTopic(USER)], data(1n * M), 104, 0, tx(5)),
  log('Withdraw', [addrTopic(USER)], data(4n * M), 105, 0, tx(6)),
  log('Deposit', [addrTopic(OTHER)], data(7n * M), 100, 1, tx(7)),
];

test('topic0 is keccak256 of the canonical signature for every event', () => {
  for (const [name, sig] of Object.entries(VAULT_EVENTS)) {
    assert.equal(VAULT_TOPIC0[name], keccak256Hex(Buffer.from(sig, 'utf8')), name);
    assert.match(VAULT_TOPIC0[name], /^0x[0-9a-f]{64}$/);
  }
  // 7 v1 + 7 v2 events (exact VeltaVaultV2.sol), all distinct.
  assert.equal(Object.keys(VAULT_EVENTS_V1).length, 7);
  assert.equal(new Set(Object.values(VAULT_TOPIC0)).size, Object.keys(VAULT_EVENTS).length);
  assert.equal(VAULT_EVENTS.PreCharged, 'PreCharged(bytes32,address,bytes32,uint256)');
  assert.equal(VAULT_EVENTS.PreChargedWithExpiry, 'PreCharged(bytes32,address,bytes32,uint256,uint256)');
});

test('decode: every event type, BigInt amounts, indexed fields from topics', () => {
  const [dep, pre, settled, recorded, , refunded, withdrawn] = LOGS.map(decodeVaultLog);
  assert.deepEqual(
    { type: dep.type, user: dep.user, amount: dep.amount, blockNumber: dep.blockNumber, logIndex: dep.logIndex, txHash: dep.txHash },
    { type: 'Deposit', user: USER, amount: 10n * M, blockNumber: 100, logIndex: 0, txHash: tx(1) },
  );
  assert.equal(pre.callId, CALL);
  assert.equal(pre.keyId, KEY);
  assert.equal(pre.amount, 3n * M);
  assert.equal(pre.expiry, null); // v1 shape
  assert.equal(pre.vaultVersion, 1);
  assert.equal(settled.cost, 2500000n);
  assert.equal(settled.refunded, 500000n);
  assert.equal(recorded.modelHash, MODEL);
  assert.equal(recorded.promptHash, PROMPT);
  assert.equal(recorded.cost, 2500000n);
  assert.equal(refunded.amount, 1n * M);
  assert.equal(withdrawn.amount, 4n * M);
  // txHash alias and numeric block/logIndex are accepted too.
  const alt = decodeVaultLog({ ...LOGS[0], transactionHash: undefined, txHash: tx(9), blockNumber: 100, logIndex: 0 });
  assert.equal(alt.txHash, tx(9));
});

test('decode fails closed: unknown, malformed and removed logs are null', () => {
  assert.equal(decodeVaultLog(null), null);
  assert.equal(decodeVaultLog({ ...LOGS[0], removed: true }), null);
  assert.equal(decodeVaultLog({ ...LOGS[0], topics: [`0x${'00'.repeat(32)}`, addrTopic(USER)] }), null);
  assert.equal(decodeVaultLog({ ...LOGS[0], data: '0x1234' }), null); // short word
  assert.equal(decodeVaultLog({ ...LOGS[0], data: data(1n, 2n) }), null); // extra word
  assert.equal(decodeVaultLog({ ...LOGS[0], topics: [VAULT_TOPIC0.Deposit] }), null); // missing user
  assert.equal(decodeVaultLog({ ...LOGS[0], topics: [VAULT_TOPIC0.Deposit, `0x${'ff'.repeat(32)}`] }), null); // dirty address topic
  assert.equal(decodeVaultLog({ ...LOGS[0], transactionHash: '0xzz' }), null);
  // M1: identical topics from any other contract (or no address) never count.
  assert.equal(decodeVaultLog({ ...LOGS[0], address: OTHER }), null);
  assert.equal(decodeVaultLog({ ...LOGS[0], address: undefined }), null);
  assert.equal(decodeVaultLog({ ...LOGS[0], address: DEPLOYED_VAULT_ADDRESS.toUpperCase().replace('0X', '0x') }).amount, 10n * M);
});

test('aggregate: withdrawWithSig emits Withdraw too — counted once (H2)', () => {
  // One signed withdrawal tx: Withdraw (logIndex 0) + WithdrawWithSig
  // (logIndex 1), same amount. Balance must drop by 4, not 8.
  const logs = [
    log('Deposit', [addrTopic(USER)], data(10n * M), 100, 0, tx(1)),
    log('Withdraw', [addrTopic(USER)], data(4n * M), 101, 0, tx(2)),
    log('WithdrawWithSig', [addrTopic(USER), addrTopic(TO)], data(4n * M, 0n), 101, 1, tx(2)),
  ];
  const s = aggregateVaultLogs(logs, { address: USER });
  assert.equal(s.totals.withdrawn, 4n * M);
  assert.equal(s.balance, 6n * M);
  assert.equal(s.history.length, 3); // both events stay in history
});

test('aggregate: balance, spend, reserved and totals for one user', () => {
  const s = aggregateVaultLogs(LOGS, { address: USER });
  assert.equal(s.balance, 3500000n);
  assert.equal(s.spent, 2500000n);
  assert.equal(s.reserved, 0n);
  assert.equal(s.totals.deposited, 10n * M);
  assert.equal(s.totals.withdrawn, 4n * M);
  assert.equal(s.totals.preCharged, 4n * M);
  assert.equal(s.totals.settledRefunded, 500000n);
  assert.equal(s.totals.refunded, 1n * M);
  assert.equal(s.totals.recordedCost, 2500000n); // recorded, not double-counted in spent
  assert.equal(s.history.length, 7);
  assert.equal(s.ignored, 0);
  // Case-insensitive address, and an unseen user is honestly zeroed.
  assert.equal(aggregateVaultLogs(LOGS, { address: USER.toUpperCase().replace('0X', '0x') }).balance, 3500000n);
  const none = aggregateVaultLogs(LOGS, { address: TO });
  assert.equal(none.balance, 0n);
  assert.deepEqual(none.history, []);
  assert.throws(() => aggregateVaultLogs(LOGS, { address: '0x123' }), /address/);
});

test('aggregate: reserved holds an unsettled pre-charge; all-users mode', () => {
  const open = aggregateVaultLogs(LOGS.slice(0, 2), { address: USER });
  assert.equal(open.balance, 7n * M);
  assert.equal(open.reserved, 3n * M);
  assert.equal(open.spent, 0n);
  const all = aggregateVaultLogs(LOGS);
  assert.equal(all.users.get(USER).balance, 3500000n);
  assert.equal(all.users.get(OTHER).balance, 7n * M);
  assert.equal(all.eventCount, 8);
});

test('aggregate: dedupe by txHash+logIndex and sort by block then logIndex', () => {
  const shuffled = [...LOGS].reverse();
  const withDupes = [...shuffled, LOGS[0], LOGS[2], { ...LOGS[1], removed: true }];
  const s = aggregateVaultLogs(withDupes, { address: USER });
  assert.equal(s.balance, 3500000n); // duplicates did not double-count
  assert.equal(s.ignored, 3); // two dupes + the removed copy
  assert.deepEqual(
    s.history.map((e) => [e.blockNumber, e.logIndex]),
    [[100, 0], [101, 0], [102, 1], [102, 2], [103, 0], [104, 0], [105, 0]],
  );
  assert.deepEqual(aggregateVaultLogs(null, { address: USER }).history, []);
});

test('serialize: BigInt amounts become decimal strings', () => {
  const s = serializeVaultSummary(aggregateVaultLogs(LOGS, { address: USER }));
  assert.equal(s.balance, '3500000');
  assert.equal(s.spent, '2500000');
  assert.equal(s.totals.deposited, '10000000');
  assert.equal(s.history[2].cost, '2500000');
  assert.equal(JSON.parse(JSON.stringify(s)).history.length, 7);
});

test('fetchLogs defaults to the pinned deployed vault; bad env fails closed (M2)', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    seen.push(body);
    assert.ok(opts.signal, 'RPC fetch carries a timeout signal');
    if (body.method === 'eth_blockNumber') {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x85e4000' }) };
    }
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: [] }) };
  };
  for (const env of [{}, { VELTA_VAULT_ADDRESS: '' }, { VELTA_VAULT_ADDRESS: '0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248' }]) {
    const out = await fetchVaultLogs({ env, fetchImpl });
    assert.equal(out.enabled, true);
    assert.equal(out.address, DEPLOYED_VAULT_ADDRESS);
    assert.equal(vaultAddressFromEnv(env), out.address);
  }
  const getLogs = seen.filter((b) => b.method === 'eth_getLogs');
  assert.equal(getLogs[0].params[0].address, DEPLOYED_VAULT_ADDRESS);
  assert.equal(getLogs[0].params[0].fromBlock, '0x85e2a4c'); // deploy block
  // Set-but-wrong/invalid address: fail closed, never fall back, no request.
  let called = false;
  for (const bad of ['not-an-address', OTHER, '0x0000000000000000000000000000000000000000']) {
    await assert.rejects(
      fetchVaultLogs({ env: { VELTA_VAULT_ADDRESS: bad }, fetchImpl: async () => { called = true; } }),
      /configuration is invalid/,
    );
    assert.throws(() => vaultAddressFromEnv({ VELTA_VAULT_ADDRESS: bad }), /configuration is invalid/);
  }
  assert.equal(called, false);
  // RPC URL: https only, http loopback only, no credentials.
  assert.equal(vaultRpcUrlFromEnv({}), 'https://rpc.mainnet.chain.robinhood.com');
  assert.equal(vaultRpcUrlFromEnv({ VELTA_VAULT_RPC_URL: 'http://localhost:8545' }), 'http://localhost:8545');
  assert.equal(vaultRpcUrlFromEnv({ VELTA_VAULT_RPC_URL: 'http://127.0.0.1:8545' }), 'http://127.0.0.1:8545');
  for (const bad of ['http://rpc.example.com', 'ftp://rpc.example.com', 'https://user:pass@rpc.example.com', 'not a url']) {
    assert.throws(() => vaultRpcUrlFromEnv({ VELTA_VAULT_RPC_URL: bad }), /configuration is invalid/, bad);
  }
});

test('fetchLogs chunks getLogs and fails closed past limits (H1)', async () => {
  const filters = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    filters.push(body.params[0]);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: LOGS }) };
  };
  const out = await fetchVaultLogs({
    env: { VELTA_VAULT_FROM_BLOCK: '100' }, fetchImpl, toBlock: 250000, chunkBlocks: 100000,
  });
  assert.equal(out.chunkCount, 3);
  assert.deepEqual(filters.map((f) => [f.fromBlock, f.toBlock]), [
    ['0x64', '0x18703'], ['0x18704', '0x30da3'], ['0x30da4', '0x3d090'],
  ]);
  assert.deepEqual(filters[0].topics, [Object.values(VAULT_TOPIC0)]);
  // Too many chunks or too many logs: generic error, never partial history.
  await assert.rejects(
    fetchVaultLogs({ env: {}, fetchImpl, fromBlock: 0, toBlock: 10_000_000, chunkBlocks: 1000, maxChunks: 5 }),
    /exceeds indexer limits/,
  );
  await assert.rejects(
    fetchVaultLogs({ env: {}, fetchImpl, fromBlock: 100, toBlock: 200, maxLogs: 2 }),
    /exceeds indexer limits/,
  );
  // RPC failure is a generic error; provider text never leaks.
  await assert.rejects(
    fetchVaultLogs({
      env: {},
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ error: { message: 'range too large secret-rpc-detail' } }) }),
      fromBlock: 100, toBlock: 200,
    }),
    (e) => /vault RPC request failed/.test(e.message) && !e.message.includes('secret'),
  );
  // Byte cap on the response body.
  await assert.rejects(
    fetchVaultLogs({
      env: {}, fromBlock: 100, toBlock: 200, maxBytes: 16,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'x'.repeat(100) }),
    }),
    /response too large/,
  );
});

test('API route: operator test flow note, flags false, history capped, errors generic', async () => {
  const savedFetch = globalThis.fetch;
  const word = (hex) => `0x${hex.padStart(64, '0')}`;
  const stateResults = [
    word('f128e7c11ac38a718b5f404803ae0f937824bc4d'),
    word('e781ce8577fcce85092c8f324fc071e0d169fcb6'),
    word('5fc5360d0400a0fd4f2af552add042d716f1d168'),
    word('0'), word('0'), word('0'), word('0'), word('0'), word('0'), word('1e8480'),
  ];
  // 150 deposits of 1 USDG for USER: totals cover all, history latest 100.
  const manyLogs = Array.from({ length: 150 }, (_, i) => log('Deposit', [addrTopic(USER)], data(M), 1000 + i, 0, tx(1000 + i)));
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (Array.isArray(body)) {
      return { ok: true, status: 200, json: async () => body.map((r, i) => ({ jsonrpc: '2.0', id: r.id, result: stateResults[i] })) };
    }
    if (body.method === 'eth_blockNumber') {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x85e4000' }) };
    }
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: manyLogs }) };
  };
  try {
    clearVaultSnapshotCache();
    const res = await vaultGET(new Request(`http://localhost/api/vault?address=${USER}`, {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deployed, true);
    assert.equal(body.enabled, true);
    assert.equal(body.live, false);
    assert.equal(body.topUpOpen, false);
    assert.equal(body.depositsOpen, false);
    assert.equal(body.billingEnabled, false);
    assert.equal(body.x402Enabled, false);
    assert.equal(body.fee, 0);
    assert.equal(body.chainId, 4663);
    assert.equal(body.asset, 'USDG');
    assert.equal(body.vaultAddress, DEPLOYED_VAULT_ADDRESS);
    assert.equal(body.state.operatorBalance, '0');
    // v2 pinned vault: dailyCapPerUser() answers 2 USDG, scope user.
    assert.equal(body.state.dailyCapPerUser, '2000000');
    assert.equal(body.state.dailyCapScope, 'user');
    assert.equal(body.balance, '150000000');
    assert.equal(body.history.length, 100);
    assert.equal(body.historyTotal, 150);
    assert.equal(body.historyTruncated, true);
    assert.equal(body.history[0].blockNumber, 1050); // latest 100 only
    assert.match(body.note, /The Velta vault has been tested end to end on-chain by the operator/);
    assert.match(body.note, /Public top-up remains closed pending external audit/);
    assert.match(body.note, /no money is being accepted and Velta takes no fee/);

    // Second hit inside the 30s cache window makes no new RPC fetch.
    let fetches = 0;
    const cachedFetch = globalThis.fetch;
    globalThis.fetch = async (...a) => { fetches++; return cachedFetch(...a); };
    const bare = await (await vaultGET(new Request('http://localhost/api/vault', {
      headers: { 'x-forwarded-for': '203.0.113.11' },
    }))).json();
    assert.equal(bare.deployed, true);
    assert.equal(fetches, 0);
    globalThis.fetch = cachedFetch;

    for (const bad of ['0x123', 'hello', `0x${'g'.repeat(40)}`, '']) {
      const r = await vaultGET(new Request(`http://localhost/api/vault?address=${encodeURIComponent(bad)}`, {
        headers: { 'x-forwarded-for': '203.0.113.12' },
      }));
      assert.equal(r.status, 400, bad);
    }

    // RPC failure: 502 with a generic message, provider detail not leaked.
    clearVaultSnapshotCache();
    globalThis.fetch = async () => { throw new Error('dial https://secret-rpc.example/key failed'); };
    const errRes = await vaultGET(new Request('http://localhost/api/vault', {
      headers: { 'x-forwarded-for': '203.0.113.13' },
    }));
    assert.equal(errRes.status, 502);
    const errBody = await errRes.json();
    assert.equal(errBody.error, 'vault_rpc_error');
    assert.ok(!JSON.stringify(errBody).includes('secret'));
    assert.equal(errBody.billingEnabled, false);
    assert.equal(errBody.x402Enabled, false);
  } finally {
    clearVaultSnapshotCache();
    globalThis.fetch = savedFetch;
  }
});

test('v2 events decode if present; both PreCharged shapes; reclaimed restores balance/reserved', () => {
  const expiry = 1797503600n;
  const v2Logs = [
    log('Deposit', [addrTopic(USER)], data(10n * M), 200, 0, tx(201)),
    log('AllowanceSet', [addrTopic(USER)], data(2n * M, expiry), 200, 1, tx(201)),
    // v2 PreCharged: amount + expiresAt data words.
    log('PreChargedWithExpiry', [CALL, addrTopic(USER), KEY], data(3n * M, expiry), 201, 0, tx(202)),
    log('HoldReclaimed', [CALL, addrTopic(USER), addrTopic(TO)], data(3n * M), 202, 0, tx(203)),
    log('NonceCancelled', [addrTopic(USER)], data(4n, 5n), 203, 0, tx(204)),
    log('AllowanceRevoked', [addrTopic(USER)], data(2n * M, expiry), 204, 0, tx(205)),
  ];
  const [dep, allow, pre, reclaimed, nonce, revoked] = v2Logs.map((l) => decodeVaultLog(l));
  assert.equal(dep.type, 'Deposit');
  assert.deepEqual([allow.type, allow.amount, allow.expiry, allow.vaultVersion], ['AllowanceSet', 2n * M, expiry, 2]);
  assert.deepEqual([pre.type, pre.amount, pre.expiresAt, pre.vaultVersion], ['PreCharged', 3n * M, expiry, 2]);
  assert.deepEqual([reclaimed.type, reclaimed.callId, reclaimed.reclaimer, reclaimed.amount],
    ['HoldReclaimed', CALL, TO, 3n * M]);
  assert.deepEqual([nonce.type, nonce.oldNonce, nonce.newNonce], ['NonceCancelled', 4n, 5n]);
  assert.deepEqual([revoked.type, revoked.previousAmount, revoked.previousExpiry],
    ['AllowanceRevoked', 2n * M, expiry]);

  // Owner/control events: OperatorRevoked (oldOperator indexed),
  // DailyCapPerUserSet (no user bucket, still decodes).
  const opRevoked = decodeVaultLog(log('OperatorRevoked', [addrTopic(TO)], '0x', 205, 0, tx(206)));
  assert.deepEqual([opRevoked.type, opRevoked.oldOperator], ['OperatorRevoked', TO]);
  const capSet = decodeVaultLog(log('DailyCapPerUserSet', [], data(10n * M, 2n * M), 205, 1, tx(206)));
  assert.deepEqual([capSet.type, capSet.user, capSet.oldCap, capSet.newCap],
    ['DailyCapPerUserSet', null, 10n * M, 2n * M]);

  // Malformed v2 shapes fail closed (wrong word counts).
  assert.equal(decodeVaultLog(log('PreChargedWithExpiry', [CALL, addrTopic(USER), KEY], data(3n * M), 201, 0, tx(202))), null);
  assert.equal(decodeVaultLog(log('AllowanceSet', [addrTopic(USER)], data(1n), 200, 1, tx(201))), null);
  assert.equal(decodeVaultLog(log('HoldReclaimed', [CALL, addrTopic(USER)], data(1n), 202, 0, tx(203))), null);
  assert.equal(decodeVaultLog(log('NonceCancelled', [addrTopic(USER)], data(1n), 203, 0, tx(204))), null);

  const s = aggregateVaultLogs([...v2Logs, log('DailyCapPerUserSet', [], data(10n * M, 2n * M), 205, 1, tx(206))],
    { address: USER });
  assert.equal(s.balance, 10n * M); // 10 - 3 held + 3 reclaimed
  assert.equal(s.reserved, 0n);
  assert.equal(s.totals.reclaimed, 3n * M);
  assert.equal(s.history.length, 6); // control events kept; cap-set has no user bucket
  const ser = serializeVaultSummary(s);
  assert.equal(ser.totals.reclaimed, '3000000');
  assert.equal(ser.history[2].expiresAt, expiry.toString());

  // Explicit v2 address opt-in only: same logs from another contract are
  // ignored by default, decoded when that address is passed explicitly.
  const v2Addr = '0x4444444444444444444444444444444444444444';
  const foreign = v2Logs.map((l) => ({ ...l, address: v2Addr }));
  assert.equal(aggregateVaultLogs(foreign, { address: USER }).history.length, 0);
  assert.equal(aggregateVaultLogs(foreign, { address: USER, vaultAddress: v2Addr }).balance, 10n * M);
});

test('fetchVaultState cap fallback: v2 per-user answers, v1 per-key fallback, both missing fails', async () => {
  const word = (hex) => `0x${hex.padStart(64, '0')}`;
  const base = [
    word('f128e7c11ac38a718b5f404803ae0f937824bc4d'),
    word('e781ce8577fcce85092c8f324fc071e0d169fcb6'),
    word('5fc5360d0400a0fd4f2af552add042d716f1d168'),
    word('0'), word('0'), word('0'), word('0'),
  ];
  const mkFetch = (capKey, kill, capUser) => async (url, opts) => {
    const body = JSON.parse(opts.body);
    const results = [...base, capKey, kill, capUser];
    return {
      ok: true, status: 200,
      json: async () => body.map((r, i) => (results[i] === null
        ? { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: 'execution reverted' } }
        : { jsonrpc: '2.0', id: r.id, result: results[i] })),
    };
  };
  // v2: dailyCapPerKey reverts, dailyCapPerUser = 2 USDG.
  let { state } = await fetchVaultState({ env: {}, fetchImpl: mkFetch(null, word('1'), word('1e8480')) });
  assert.equal(state.dailyCapPerUser, '2000000');
  assert.equal(state.dailyCapPerKey, '2000000'); // compat mirror
  assert.equal(state.dailyCapScope, 'user');
  assert.equal(state.killSwitch, true);
  // v1: dailyCapPerUser reverts, falls back to per-key, scope says key.
  ({ state } = await fetchVaultState({ env: {}, fetchImpl: mkFetch(word('989680'), word('0'), null) }));
  assert.equal(state.dailyCapPerUser, '10000000');
  assert.equal(state.dailyCapPerKey, '10000000');
  assert.equal(state.dailyCapScope, 'key');
  // Valid zero per-user cap is an answer, not a fallback trigger.
  ({ state } = await fetchVaultState({ env: {}, fetchImpl: mkFetch(word('989680'), word('0'), word('0')) }));
  assert.equal(state.dailyCapPerUser, '0');
  assert.equal(state.dailyCapScope, 'user');
  // Neither getter answers: fail closed.
  await assert.rejects(
    fetchVaultState({ env: {}, fetchImpl: mkFetch(null, word('0'), null) }),
    /vault RPC request failed/,
  );
});
