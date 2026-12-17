import { FEE } from '@/lib/policy';

export const dynamic = 'force-dynamic';

// API base index. /api/v1 itself is not a callable endpoint; it exists so
// anyone opening the base URL gets a map of the real endpoints instead of
// a bare 404. No auth needed to read this.
export async function GET() {
  return Response.json({
    service: 'Velta API',
    version: 'v1',
    auth: 'Bearer <Velta key>',
    fee: FEE,
    docs: '/docs',
    endpoints: {
      chat_completions: { method: 'POST', path: '/api/v1/chat/completions' },
      models: { method: 'GET', path: '/api/v1/models' },
    },
  });
}
