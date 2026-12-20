import { registrationFile } from '@/lib/agent-registry';
import { sealConfig } from '@/lib/seal';

export const dynamic = 'force-dynamic';

// GET /.well-known/agent-registration.json
// Velta's ERC-8004 registration file (registration-v1). Velta's agentURI in
// the Identity Registry on Robinhood Chain points here, so this file also
// proves control of the usevelta.xyz domain. Public data only.
export async function GET() {
  const seal = sealConfig();
  const body = registrationFile(process.env, { sealAddress: seal.enabled ? seal.address : null });
  return Response.json(body, {
    headers: { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' },
  });
}
