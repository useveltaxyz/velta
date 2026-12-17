import { status } from '@/lib/core';
import { buildStatusPayload } from '../../status/status-logic.js';

export const dynamic = 'force-dynamic';

// Booleans only, never values. The original top-level fields are unchanged
// (the landing page and the console read them); `features` adds the parts a
// caller otherwise has to guess at, including the ones that do not exist:
// no money balance or payments, no vault, no vCREDIT, no on-chain records.
// /status renders exactly this payload, so the page and the API cannot
// disagree about what is live.
export async function GET() { return Response.json(buildStatusPayload(status())); }
