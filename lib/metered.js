import {
  actualCostMicro, FEE, isUpstreamUnfunded, policyErr, reservationMicro, sha256, stableJson,
  upstreamUnfundedErr, validateCompletion, validateIdempotencyKey,
} from './policy.js';

const reserveErrors = {
  insufficient_balance: [402, 'insufficient_balance', 'Not enough credits for the maximum cost of this request'],
  insufficient_budget: [402, 'insufficient_budget', 'Not enough agent budget for the maximum cost of this request'],
  key_limit_reached: [402, 'key_limit_reached', 'This key cap cannot cover the maximum cost of this request'],
  daily_cap_reached: [402, 'daily_cap_reached', 'This agent daily cap cannot cover the maximum cost of this request'],
  per_call_limit_reached: [402, 'per_call_limit_reached', 'The maximum cost of this request is above this agent per-call limit; lower max_tokens or raise the limit'],
  key_daily_cap_reached: [402, 'key_daily_cap_reached', 'This key daily cap cannot cover the maximum cost of this request'],
  account_daily_cap_reached: [402, 'account_daily_cap_reached', 'The account daily cap cannot cover the maximum cost of this request'],
  key_paused: [401, 'key_paused', 'This key is paused'],
  key_revoked: [401, 'key_revoked', 'This key was revoked'],
  key_expired: [401, 'key_expired', 'This key has expired'],
  agent_paused: [403, 'agent_paused', 'This agent or one of its parent agents is paused'],
  account_paused: [403, 'account_paused', 'Model calls are paused for this account'],
  loop_detected: [409, 'loop_detected', 'The same step was sent too many times in 10 minutes'],
  not_found: [403, 'account_missing', 'The account, key or agent no longer exists'],
};

// Exact-cost pass-through receipt. FEE is 0 forever: charged_usd is the
// upstream cost (rounded up to the nearest micro-credit, capped at the
// hold), fee_usd is identically 0, and reserved - charged is refunded.
function receiptPub({ receiptId, usedModel, tier, why, reserved, actual }) {
  return {
    receipt: receiptId, model: usedModel, tier, route: why,
    cost_usd: actual.cost / 1e6,
    charged_usd: actual.cost / 1e6,
    upstream_cost_usd: actual.upstreamMicro / 1e6,
    fee_usd: actual.feeMicro / 1e6,
    fee: FEE,
    cost_source: actual.costSource,
    capped_at_hold: actual.upstreamMicro > reserved,
    reserved_usd: reserved / 1e6,
    refunded_usd: (reserved - actual.cost) / 1e6,
    tokens_in: actual.tin, tokens_out: actual.tout, free_model: reserved === 0,
  };
}

export async function meteredCompletion({
  user, key, body, idempotencyKey, store, catalog, allowed, tiers,
  fetchUpstream, fetchUpstreamStream, signal = null, enabled = true, makeId,
  limits = { keyPerMinute: 20, userPerMinute: 60, loopLimit: 20, maxRequestMicro: 0 },
}) {
  if (!enabled) throw policyErr(503, 'completions_disabled', 'Model calls are temporarily disabled by the operator');
  const idem = validateIdempotencyKey(idempotencyKey);
  const v = validateCompletion(body, { allowed, tiers });
  const wantStream = v.request.stream === true;
  if (wantStream && limits.streamingEnabled === false) {
    throw policyErr(400, 'streaming_disabled', 'Streaming is disabled by the operator; omit stream or send stream: false');
  }
  if (wantStream && typeof fetchUpstreamStream !== 'function') {
    throw policyErr(503, 'streaming_unavailable', 'Streaming is not available on this deployment; omit stream or send stream: false');
  }

  for (const [bucket, limit] of [[`key:${key.id}`, limits.keyPerMinute], [`user:${user.id}`, limits.userPerMinute]]) {
    const r = await store.rateLimit(bucket, limit, 60);
    if (!r.allowed) {
      const e = policyErr(429, 'rate_limited', 'Rate limit reached; slow down and try again in a minute');
      e.retryAfter = r.retryAfter || 60;
      throw e;
    }
  }
  // Reserve the maximum possible cost up front (worst fallback model,
  // conservative input bound, buffer). Settlement charges only the exact
  // actual upstream cost and refunds the rest of the hold.
  const reserved = reservationMicro({
    messages: v.request.messages, maxTokens: v.request.max_tokens,
    models: v.models, catalog,
  });
  if (limits.maxRequestMicro > 0 && reserved > limits.maxRequestMicro) {
    throw policyErr(402, 'request_too_expensive',
      `The maximum cost of this request is above the server ceiling of $${limits.maxRequestMicro / 1e6}; shorten it or lower max_tokens`);
  }
  // Free-tier quotas count requests that cost nothing (verified $0 models).
  // A paid request is bounded by credits and the account spend cap instead,
  // so these never block it, and paid mode never lifts them off free calls.
  if (reserved === 0) {
    if (limits.accountDaily) {
      const { bucket, limit, seconds } = limits.accountDaily;
      const r = await store.rateLimit(bucket, limit, seconds);
      if (!r.allowed) {
        const e = policyErr(429, 'daily_free_quota_reached',
          `Daily free quota reached: ${limit} free requests per account per UTC day. It resets at 00:00 UTC.`);
        e.retryAfter = r.retryAfter || seconds;
        throw e;
      }
    }
    for (const [bucket, limit, seconds] of limits.global || []) {
      const r = await store.rateLimit(bucket, limit, seconds);
      if (!r.allowed) {
        const e = policyErr(429, 'rate_limited', 'Shared free-model limit reached; try again later');
        e.retryAfter = r.retryAfter || seconds;
        throw e;
      }
    }
  }

  const promptHash = sha256(v.model + JSON.stringify(v.request.messages.slice(-2)));
  if (limits.loopLimit > 0 && await store.loopCount(key.id, promptHash) >= limits.loopLimit) {
    throw policyErr(409, 'loop_detected', `The same step was sent ${limits.loopLimit} times in 10 minutes`);
  }

  const reservationId = makeId('h_');
  // Velta-sponsored pool: an account key short of credits for this hold may
  // be topped up from the operator's daily pool. Agent keys spend their own
  // budget and are never sponsored. The pool decides; it can only add.
  if (reserved > 0 && !key.agent_id && typeof limits.sponsor === 'function') {
    await limits.sponsor({ userId: user.id, need: reserved, reservationId });
  }
  const requestHash = sha256(stableJson(v.request));
  const held = await store.reserve({
    id: reservationId, userId: user.id, agentId: key.agent_id || null, keyId: key.id,
    amount: reserved, promptHash, requestHash,
    idempotencyHash: idem ? sha256(`${key.id}\0${idem}`) : null,
  });
  if (!held.ok) {
    if (held.code === 'duplicate') {
      if (!held.requestHashMatches) throw policyErr(409, 'idempotency_conflict', 'Idempotency-Key was already used for a different request');
      if (held.status === 'held') throw policyErr(409, 'request_in_progress', 'A request with this Idempotency-Key is still in progress');
      const e = policyErr(409, 'request_already_processed', 'A request with this Idempotency-Key was already processed; it was not charged again');
      e.receipt = held.receiptId || null;
      throw e;
    }
    const [status, code, message] = reserveErrors[held.code] || [409, 'reservation_failed', 'Could not reserve credits'];
    throw policyErr(status, code, message);
  }

  const payload = {
    ...v.request,
    model: v.models[0],
    ...(v.models.length > 1 ? { models: v.models } : {}),
    stream: wantStream,
    usage: { include: true },
    provider: { data_collection: 'deny' },
  };
  const settleWith = async (receiptId, usedModel, actual) => {
    const settled = await store.settle({
      reservationId, receiptId, userId: user.id, agentId: key.agent_id || null, keyId: key.id,
      keyName: key.name, model: usedModel, tier: v.tier, tokensIn: actual.tin,
      tokensOut: actual.tout, cost: actual.cost, promptHash,
    });
    if (!settled) throw policyErr(500, 'settlement_failed', 'The reservation could not be settled safely');
  };
  const normalizeModel = (m) => {
    if (typeof m !== 'string' || !m) return null;
    if (allowed.includes(m)) return m;
    if (allowed.includes(m + ':free')) return m + ':free';
    return false;
  };

  if (wantStream) {
    return streamCompletion({
      v, payload, reserved, reservationId, store, catalog, makeId, settleWith,
      normalizeModel, fetchUpstreamStream, signal,
    });
  }

  let upstream;
  try {
    upstream = await fetchUpstream(payload);
  } catch (e) {
    await store.refund(reservationId, 'upstream_unreachable');
    if (e?.status) throw e;
    throw policyErr(502, 'upstream_error', 'The model provider could not be reached (no charge)');
  }
  if (!upstream?.ok) {
    await store.refund(reservationId, isUpstreamUnfunded(upstream?.status, upstream?.message) ? 'upstream_unfunded' : 'upstream_error');
    if (isUpstreamUnfunded(upstream?.status, upstream?.message)) throw upstreamUnfundedErr();
    throw policyErr(upstream?.status === 429 ? 429 : 502, upstream?.status === 429 ? 'rate_limited' : 'upstream_error', `${upstream?.message || 'The model provider returned an error'} (no charge)`);
  }
  const data = upstream.data;
  if (!data || !Array.isArray(data.choices) || !data.choices.length) {
    await store.refund(reservationId, 'malformed_upstream');
    throw policyErr(502, 'upstream_error', 'The model provider returned no usable answer (no charge)');
  }
  const usedModel = normalizeModel(data.model) || (data.model ? false : v.models[0]);
  if (!usedModel) {
    await store.refund(reservationId, 'upstream_model_mismatch');
    throw policyErr(502, 'upstream_model_mismatch', 'The provider answered with a model outside the current allowlist (no charge)');
  }
  const actual = actualCostMicro({ usage: data.usage || {}, usedModel, catalog, reserved });
  const receiptId = makeId('r_');
  await settleWith(receiptId, usedModel, actual);
  const pub = receiptPub({ receiptId, usedModel, tier: v.tier, why: v.why, reserved, actual });
  return {
    data: { ...data, velta: pub },
    headers: {
      'x-velta-model': usedModel, 'x-velta-tier': v.tier,
      'x-velta-cost': String(pub.cost_usd), 'x-velta-fee': '0',
      'x-velta-receipt': receiptId, 'x-velta-route': v.why,
    },
  };
}

// Streaming settlement rules (billing-safe, exactly one settle or refund):
// - The maximum-cost hold is already reserved before upstream is called.
// - Upstream SSE chunks are forwarded verbatim; model and usage are read
//   from the chunks (usage.include asks upstream for a final usage chunk).
// - On clean finish: settle exact actual cost, refund hold remainder, then
//   emit one `data: {"velta": receipt}` event before `data: [DONE]`.
// - Client abort / downstream cancel: upstream is aborted too. If no
//   content and no usage arrived, the hold is refunded in full. If content
//   arrived, settle from usage if present; with no usage the hold is kept
//   (actualCostMicro usageMissing) instead of inventing a smaller charge.
//   For verified $0 free models the hold is 0, so abort settles $0 either way.
// - Upstream error / model outside allowlist before any content: refund.
//   A mismatched chunk is never forwarded.
// - Free-quota and rate-limit counters are spent at reservation time, so an
//   aborted stream still counts against the daily free quota (anti-abuse).
const MAX_STREAM_BYTES = 4 * 1024 * 1024;

async function streamCompletion({
  v, payload, reserved, reservationId, store, catalog, makeId, settleWith,
  normalizeModel, fetchUpstreamStream, signal,
}) {
  const receiptId = makeId('r_');
  const upstreamAbort = new AbortController();
  const onClientAbort = () => upstreamAbort.abort();
  if (signal) {
    if (signal.aborted) upstreamAbort.abort();
    else signal.addEventListener('abort', onClientAbort, { once: true });
  }
  let upstream;
  try {
    upstream = await fetchUpstreamStream(payload, { signal: upstreamAbort.signal });
  } catch (e) {
    if (signal) signal.removeEventListener('abort', onClientAbort);
    await store.refund(reservationId, 'upstream_unreachable');
    if (e?.status) throw e;
    throw policyErr(502, 'upstream_error', 'The model provider could not be reached (no charge)');
  }
  if (!upstream?.ok || !upstream.body) {
    if (signal) signal.removeEventListener('abort', onClientAbort);
    await store.refund(reservationId, isUpstreamUnfunded(upstream?.status, upstream?.message) ? 'upstream_unfunded' : 'upstream_error');
    if (isUpstreamUnfunded(upstream?.status, upstream?.message)) throw upstreamUnfundedErr();
    const status = upstream?.status === 429 ? 429 : 502;
    throw policyErr(status, upstream?.status === 429 ? 'rate_limited' : 'upstream_error',
      `${upstream?.message || 'The model provider returned an error'} (no charge)`);
  }

  const state = {
    usedModel: null, usage: null, sawContent: false, mismatch: false,
    upstreamError: null, aborted: false, bytes: 0, finalized: null,
  };
  const finalize = (reason) => {
    if (!state.finalized) {
      state.finalized = (async () => {
        if (signal) signal.removeEventListener('abort', onClientAbort);
        const noCharge = state.mismatch
          || (state.upstreamError && !state.sawContent && !state.usage)
          || (!state.sawContent && !state.usage);
        if (noCharge) {
          await store.refund(reservationId, reason || (state.mismatch ? 'upstream_model_mismatch' : 'stream_no_content'));
          return null;
        }
        const usedModel = state.usedModel || v.models[0];
        const actual = actualCostMicro({ usage: state.usage || {}, usedModel, catalog, reserved });
        await settleWith(receiptId, usedModel, actual);
        return receiptPub({ receiptId, usedModel, tier: v.tier, why: v.why, reserved, actual });
      })();
    }
    return state.finalized;
  };

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (text) => { try { controller.enqueue(enc.encode(text)); } catch { /* downstream gone */ } };
      const decoder = new TextDecoder();
      let buffer = '';
      let failure = null;
      try {
        for await (const chunk of upstream.body) {
          const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
          state.bytes += text.length;
          if (state.bytes > MAX_STREAM_BYTES) { upstreamAbort.abort(); failure = 'stream_too_large'; break; }
          buffer += text;
          let idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx).replace(/\r$/, '');
            buffer = buffer.slice(idx + 1);
            if (!line) continue;
            if (!line.startsWith('data:')) { send(line + '\n\n'); continue; }
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            let obj = null;
            try { obj = JSON.parse(raw); } catch { /* forward as-is */ }
            if (obj) {
              if (obj.error) { state.upstreamError = obj.error?.message || 'upstream error'; continue; }
              const m = normalizeModel(obj.model);
              if (m === false) { state.mismatch = true; upstreamAbort.abort(); break; }
              if (m) state.usedModel = m;
              if (obj.usage && typeof obj.usage === 'object') state.usage = obj.usage;
              const delta = obj.choices?.[0]?.delta?.content ?? obj.choices?.[0]?.message?.content;
              if (typeof delta === 'string' && delta.length) state.sawContent = true;
            }
            send(`data: ${raw}\n\n`);
          }
          if (state.mismatch) break;
        }
      } catch (e) {
        state.aborted = upstreamAbort.signal.aborted || signal?.aborted || e?.name === 'AbortError';
        failure = state.aborted ? 'client_aborted' : 'upstream_stream_error';
        if (!state.aborted) state.upstreamError = state.upstreamError || 'stream interrupted';
      }
      let pub = null;
      try {
        pub = await finalize(failure || (state.mismatch ? 'upstream_model_mismatch' : undefined));
      } catch (e) {
        send(`data: ${JSON.stringify({ error: { code: e.code || 'settlement_failed', message: e.message } })}\n\n`);
        send('data: [DONE]\n\n');
        try { controller.close(); } catch { /* already closed */ }
        return;
      }
      if (pub) send(`data: ${JSON.stringify({ velta: pub })}\n\n`);
      else if (!state.aborted) {
        const unfunded = !state.mismatch && isUpstreamUnfunded(null, state.upstreamError);
        send(`data: ${JSON.stringify({ error: { code: state.mismatch ? 'upstream_model_mismatch' : unfunded ? 'upstream_unfunded' : 'upstream_error', message: unfunded ? upstreamUnfundedErr().message : `${state.upstreamError || 'The model provider returned no usable answer'} (no charge)`, velta: { receipt: receiptId, cost_usd: 0, fee_usd: 0, refunded_usd: reserved / 1e6 } } })}\n\n`);
      }
      send('data: [DONE]\n\n');
      try { controller.close(); } catch { /* downstream already cancelled */ }
    },
    async cancel() {
      state.aborted = true;
      upstreamAbort.abort();
      await finalize('client_aborted').catch(() => {});
    },
  });

  return {
    stream,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      'x-velta-tier': v.tier, 'x-velta-receipt': receiptId,
      'x-velta-reserved': String(reserved / 1e6), 'x-velta-fee': '0',
      'x-velta-route': v.why,
    },
  };
}
