import { fail } from '@/lib/core';
import { listStatements } from '@/lib/statements';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// GET /api/statements  public list of Velta's daily ERC-8004 statements:
// totals, Merkle roots over the day's seal roots, and transaction hashes.
export async function GET(req) {
  try {
    rateLimit(req, 'statements', 60);
    return Response.json(await listStatements());
  } catch (e) { return fail(e); }
}
