import { requireUser, db, complete, fail, httpErr, readJson, killSwitchOn } from '@/lib/core';
export const maxDuration = 300;
export async function POST(req) {
  try {
    if (killSwitchOn()) throw httpErr(503, 'completions_disabled', 'Model calls are temporarily disabled by the operator');
    const user = await requireUser(req), q = await db(), b = await readJson(req);
    const [key] = await q`SELECT * FROM api_keys WHERE id=${b.key_id} AND user_id=${user.id}`;
    if (!key) throw httpErr(404, 'not_found', 'Pick one of your keys');
    const prompt = String(b.prompt || '').slice(0, 20000);
    if (!prompt.trim()) throw httpErr(400, 'invalid_request', 'Write a prompt first');
    return await complete({ user, key, body: { model: b.model || 'velta/auto', messages: [{ role: 'user', content: prompt }], max_tokens: 1500, stream: b.stream === true }, idempotencyKey: req.headers.get('idempotency-key'), signal: req.signal });
  } catch (e) { return fail(e); }
}
