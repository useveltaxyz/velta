import { keyFromAuth, complete, fail, readJson, killSwitchOn, httpErr } from '@/lib/core';
export const maxDuration = 300;
export async function POST(req) {
  try {
    if (killSwitchOn()) throw httpErr(503, 'completions_disabled', 'Model calls are temporarily disabled by the operator');
    const { key, user } = await keyFromAuth(req);
    const body = await readJson(req);
    return await complete({ user, key, body, idempotencyKey: req.headers.get('idempotency-key'), signal: req.signal });
  } catch (e) { return fail(e); }
}
