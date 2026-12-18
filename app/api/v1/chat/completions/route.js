import { after } from 'next/server';
import { keyFromAuth, complete, fail, readJson, killSwitchOn, httpErr } from '@/lib/core';
import { maybeSeal } from '@/lib/seal';
export const maxDuration = 300;
export async function POST(req) {
  try {
    if (killSwitchOn()) throw httpErr(503, 'completions_disabled', 'Model calls are temporarily disabled by the operator');
    const { key, user } = await keyFromAuth(req);
    const body = await readJson(req);
    // Receipt seals ride along with traffic: at most one pass per instance
    // every 5 minutes, after the response is sent, and only when the
    // operator has set VELTA_SEAL_PRIVATE_KEY (lib/seal.js).
    after(() => maybeSeal());
    return await complete({ user, key, body, idempotencyKey: req.headers.get('idempotency-key'), signal: req.signal });
  } catch (e) { return fail(e); }
}
