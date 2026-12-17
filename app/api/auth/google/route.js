import { cookies } from 'next/headers';
import crypto from 'node:crypto';
import { env, origin, status } from '@/lib/core';
import { pkceChallenge } from '@/lib/policy';

// Fail closed: without the full sign-in setup (database, session secret,
// Google client, APP_URL) this never redirects to Google.
export async function GET(req) {
  if (!status().signInReady) return Response.redirect(origin(req) + '/app?error=not_configured', 302);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const jar = await cookies();
  const opts = { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 600 };
  jar.set('velta_oauth', state, opts);
  jar.set('velta_oauth_pkce', verifier, opts);
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.search = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'),
    redirect_uri: origin(req) + '/api/auth/callback',
    response_type: 'code', scope: 'openid email profile', state,
    code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return Response.redirect(u.toString(), 302);
}
