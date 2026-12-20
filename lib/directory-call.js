// Runs one directory call for a signed-in account or a Velta key, writes the
// zero-cost receipt, and returns the third-party result labelled as
// untrusted. Shared by POST /api/directory/{slug}/call and the MCP tools.
import { directoryStore, httpErr, rid } from './core.js';
import { DIRECTORY_LIMITS, DIRECTORY_NOTE, callListing, directoryConfig, parseSlug, shapeListing } from './directory.js';

export function usableDirectoryKey(key) {
  if (!key) return;
  if (key.status === 'revoked' || key.revoked_at) throw httpErr(401, 'key_revoked', 'This key was revoked');
  if (key.status !== 'active') throw httpErr(401, 'key_paused', 'This key is paused');
  if (key.expires_at && new Date(key.expires_at) <= new Date()) throw httpErr(401, 'key_expired', 'This key has expired');
}

export async function runDirectoryCall({ slug, args, user, key = null }) {
  if (!directoryConfig(process.env).enabled) throw httpErr(503, 'directory_disabled', 'The Velta tool directory is switched off right now. See /status.');
  if (user.status && user.status !== 'active') throw httpErr(403, 'account_paused', 'This account is paused');
  usableDirectoryKey(key);
  const store = await directoryStore();
  const listing = await store.get(parseSlug(slug));
  if (!listing || listing.status !== 'active') throw httpErr(404, 'listing_unavailable', 'No active tool is listed under that slug');
  if (!(await store.allow(`dir:caller:${key ? key.id : user.id}`, DIRECTORY_LIMITS.callsPerMinutePerCaller))) {
    throw httpErr(429, 'rate_limited', `Up to ${DIRECTORY_LIMITS.callsPerMinutePerCaller} directory calls a minute per key or account`);
  }
  if (!(await store.allow(`dir:listing:${listing.id}`, DIRECTORY_LIMITS.callsPerMinutePerListing))) {
    throw httpErr(429, 'rate_limited', 'This tool is getting too many calls right now; try again in a minute');
  }
  const callId = 'dc_' + rid(16);
  const out = await callListing(listing, args, { callId });
  const receiptId = 'r_' + rid(18);
  await store.recordCall({ receiptId, listing, userId: user.id, agentId: key?.agent_id ?? null, keyId: key?.id ?? null, commitment: out.commitment });
  return {
    tool: shapeListing(listing),
    call_id: callId,
    upstream_status: out.upstream_status,
    ok: out.ok,
    format: out.format,
    result: out.result,
    ...(out.truncated ? { truncated: true } : {}),
    velta: { receipt_id: receiptId, cost_usd: 0, commitment: out.commitment, sealed: 'within the hour, with model receipts (GET /api/seals)' },
    note: DIRECTORY_NOTE,
  };
}
