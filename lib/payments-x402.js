// x402 challenge + structural validation — HARD DISABLED, not wired to any
// route. No resource answers 402, no payTo address exists in this codebase,
// and nothing here verifies a signature cryptographically or settles
// anything.
//
// Specification verified 2026-12-17 from the official source:
// https://github.com/coinbase/x402/blob/main/specs/x402-specification-v2.md
// (protocol version 2). From that spec: the PaymentRequired object
// {x402Version: 2, error?, resource: {url, description?, mimeType?},
// accepts: [{scheme, network (CAIP-2, e.g. "eip155:84532"), amount (atomic
// units, string), asset, payTo, maxTimeoutSeconds, extra?}], extensions?}
// travels base64-encoded in the PAYMENT-REQUIRED response header; the client
// retries with a PaymentPayload {x402Version, resource?, accepted, payload,
// extensions?} whose exact-EVM payload is {signature, authorization: {from,
// to, value, validAfter, validBefore, nonce (32 bytes)}} — an EIP-3009
// transferWithAuthorization authorization signed as EIP-712.
//
// Honest gaps, which is why this stops at structure:
// - USDG on Robinhood Chain 4663 answers authorizationState() and
//   DOMAIN_SEPARATOR() (checked read-only 2026-12-17), which suggests
//   EIP-3009 surface exists, but transferWithAuthorization has never been
//   exercised, and version() reverts — so the EIP-712 domain version is
//   UNKNOWN and must not be guessed. buildChallenge therefore requires the
//   caller to pass extra {name, version} explicitly.
// - No facilitator is known to support eip155:4663, and Velta has no
//   operator wallet, no accounts and no legal review (see PAYMENTS.md).
// - Signature recovery / on-chain settlement belong to a facilitator or a
//   reviewed verifier; a hand-rolled ecrecover here would be a liability.
// So validatePaymentPayload returns signatureVerified: false and
// settleable: false, always.
import { USDG } from './payments-deposits.js';

export const X402_ENABLED = false;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');

export function createX402({ enabled = X402_ENABLED } = {}) {
  const usedNonces = new Set(); // `${from}:${nonce}` — replay guard, per process only
  const gate = () => { if (!enabled) throw err(403, 'x402_disabled', 'x402 payments are disabled'); };

  return {
    enabled,

    // Build the spec-v2 PaymentRequired object + its PAYMENT-REQUIRED header
    // value. payTo and the EIP-712 domain extra are required arguments: this
    // module holds no recipient address and guesses no domain version.
    buildChallenge({
      resourceUrl, description, amountMicro, payTo, extra,
      maxTimeoutSeconds = 60, network = `eip155:${USDG.chainId}`, asset = USDG.address,
    } = {}) {
      gate();
      let url;
      try { url = new URL(resourceUrl); } catch { throw err(400, 'invalid', 'resourceUrl must be a URL'); }
      if (url.protocol !== 'https:') throw err(400, 'invalid', 'resourceUrl must be https');
      if (!Number.isSafeInteger(amountMicro) || amountMicro <= 0) throw err(400, 'invalid', 'amountMicro must be a positive safe integer');
      if (!ADDRESS.test(payTo || '')) throw err(500, 'not_configured', 'payTo must be explicit; there is no default recipient');
      if (!ADDRESS.test(asset || '')) throw err(400, 'invalid', 'asset must be a token address');
      if (!/^eip155:\d+$/.test(network || '')) throw err(400, 'invalid', 'network must be CAIP-2 eip155:<chainId>');
      if (!Number.isSafeInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 5 || maxTimeoutSeconds > 3600) throw err(400, 'invalid', 'maxTimeoutSeconds must be 5..3600');
      if (!extra || typeof extra.name !== 'string' || !extra.name || typeof extra.version !== 'string' || !extra.version) {
        throw err(500, 'not_configured', 'extra {name, version} (EIP-712 domain) must be verified and passed explicitly');
      }
      const requirements = {
        scheme: 'exact', network, amount: String(amountMicro), asset, payTo,
        maxTimeoutSeconds, extra: { name: extra.name, version: extra.version },
      };
      const body = {
        x402Version: 2,
        error: 'PAYMENT-SIGNATURE header is required',
        resource: { url: url.toString(), ...(description ? { description: String(description).slice(0, 200) } : {}), mimeType: 'application/json' },
        accepts: [requirements],
      };
      return {
        status: 402, body, requirements,
        headers: { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(body), 'utf8').toString('base64') },
      };
    },

    // Structural validation of a decoded PaymentPayload against the exact
    // requirements we issued. Every field must match; the authorization
    // window must contain `nowSeconds`; the nonce must be fresh. This does
    // NOT check the signature, the payer balance, or on-chain nonce state.
    validatePaymentPayload(payload, requirements, { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
      gate();
      const bad = (reason) => ({ structurallyValid: false, signatureVerified: false, settleable: false, reason });
      if (!payload || typeof payload !== 'object' || !requirements) return bad('malformed');
      if (payload.x402Version !== 2) return bad('wrong_version');
      const a = payload.accepted || {};
      if (a.scheme !== requirements.scheme || a.network !== requirements.network
        || String(a.amount) !== String(requirements.amount)
        || lower(a.asset) !== lower(requirements.asset)
        || lower(a.payTo) !== lower(requirements.payTo)) return bad('requirements_mismatch');
      const p = payload.payload || {};
      if (!/^0x[0-9a-fA-F]{130}$/.test(p.signature || '')) return bad('malformed_signature');
      const auth = p.authorization || {};
      if (!ADDRESS.test(auth.from || '') || !ADDRESS.test(auth.to || '')) return bad('malformed_addresses');
      if (lower(auth.to) !== lower(requirements.payTo)) return bad('wrong_recipient');
      if (String(auth.value) !== String(requirements.amount)) return bad('wrong_amount');
      if (!/^0x[0-9a-fA-F]{64}$/.test(auth.nonce || '')) return bad('malformed_nonce');
      const validAfter = Number(auth.validAfter); const validBefore = Number(auth.validBefore);
      if (!Number.isSafeInteger(validAfter) || !Number.isSafeInteger(validBefore) || validBefore <= validAfter) return bad('malformed_window');
      if (nowSeconds <= validAfter) return bad('not_yet_valid');
      if (nowSeconds >= validBefore) return bad('expired');
      if (validBefore - validAfter > requirements.maxTimeoutSeconds + 300) return bad('window_too_long');
      if (usedNonces.has(`${lower(auth.from)}:${lower(auth.nonce)}`)) return bad('nonce_replay');
      return {
        structurallyValid: true, signatureVerified: false, settleable: false,
        reason: 'structure only: signature, balance and settlement require a facilitator or reviewed verifier, neither of which exists for Velta',
        payer: lower(auth.from), nonce: lower(auth.nonce), amountMicro: Number(requirements.amount),
      };
    },

    decodePaymentHeader(headerValue) {
      gate();
      if (typeof headerValue !== 'string' || !headerValue || headerValue.length > 16384) throw err(400, 'invalid', 'bad payment header');
      try { return JSON.parse(Buffer.from(headerValue, 'base64').toString('utf8')); }
      catch { throw err(400, 'invalid', 'payment header is not base64 JSON'); }
    },

    // Only a future, reviewed settlement path may call this, after a
    // facilitator confirms; kept here so the replay rule is testable.
    markNonceUsed({ from, nonce } = {}) {
      gate();
      const key = `${lower(from)}:${lower(nonce)}`;
      if (usedNonces.has(key)) throw err(409, 'nonce_replay', 'nonce already used');
      usedNonces.add(key);
      return { used: true };
    },
  };
}

export const x402 = createX402();
