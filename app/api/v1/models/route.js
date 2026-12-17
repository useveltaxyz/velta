import { getCatalog, fail, modelTiers, paidModelsEnabled } from '@/lib/core';
import { accountDailyCapMicro, FEE, maxRequestMicro, PRICING_SOURCE, publicCatalog } from '@/lib/policy';
import { rateLimit } from '@/lib/tools-common';
export const dynamic = 'force-dynamic';

// Callable models only: the velta/auto aliases (with their tier routing)
// plus the models that can actually be called right now, fail-closed on
// pricing. Live mode is free-only: verified $0 :free models, paid models
// absent and paid_models_enabled false until BOTH operator flags are set
// (upstream funded). Prices are exact upstream pass-through, fee 0.
// The far broader browsing catalog is /api/models/catalog.
export async function GET(req) {
  try {
    rateLimit(req, 'v1-models', 60);
    const catalog = await getCatalog();
    const paid = paidModelsEnabled(process.env);
    const data = publicCatalog(catalog, { tiers: modelTiers(catalog), paidEnabled: paid })
      .map((m) => ({ ...m, completion_allowlisted: true }));
    return Response.json({
      object: 'list',
      free_tier: !paid,
      paid_models_enabled: paid,
      fee: FEE,
      pricing_source: PRICING_SOURCE,
      caps: {
        max_request_usd: maxRequestMicro(process.env) / 1e6,
        account_daily_cap_usd: accountDailyCapMicro(process.env) / 1e6,
      },
      catalog: '/api/models/catalog',
      data,
    });
  } catch (e) { return fail(e); }
}
