import { fail, holderStore, httpErr, requireUser } from '@/lib/core';
import { evaluateHolder, holderConfig, VELTA_TOKEN, HOLDER_CHAIN } from '@/lib/holder';
import { holderReserveConfig } from '@/lib/holder-pool';

export const dynamic = 'force-dynamic';

const publicConfig = (cfg) => ({
  enabled: cfg.enabled,
  token: VELTA_TOKEN,
  chain_id: HOLDER_CHAIN.chain_id,
  ...(cfg.enabled ? {
    min_tokens: cfg.min.toString(),
    free_daily_limit: cfg.baseDaily,
    holder_daily_limit: cfg.daily,
    hold_hours: cfg.holdHours,
    reserve_usd_per_day: holderReserveConfig(process.env).reserveMicro / 1e6,
  } : {}),
});

// Holder tier status for the signed-in account. Read-only.
export async function GET(req) {
  try {
    const cfg = holderConfig(process.env);
    if (!cfg.enabled) return Response.json({ holder: null, config: publicConfig(cfg) });
    const u = await requireUser(req);
    const row = await (await holderStore()).getHolder(u.id);
    const state = evaluateHolder(row, Date.now(), cfg);
    return Response.json({
      config: publicConfig(cfg),
      holder: row ? {
        address: row.address,
        balance_tokens: row.balance,
        checked_at: row.checked_at ? new Date(row.checked_at).toISOString() : null,
        ...state,
      } : { ...state },
    });
  } catch (e) { return fail(e); }
}

// Unlink the wallet. Always allowed, even when the tier is off.
export async function DELETE(req) {
  try {
    const u = await requireUser(req);
    if (!holderConfig(process.env).enabled) throw httpErr(404, 'holder_tier_disabled', 'The $VELTA holder tier is not switched on');
    await (await holderStore()).unlinkWallet(u.id);
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}
