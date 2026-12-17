import { cookies } from 'next/headers';
import { env, origin, db, setSession, status } from '@/lib/core';
import { timingSafeStringEqual } from '@/lib/policy';

// Public Google sign-in: any verified Google account gets a Velta account.
// Every failure lands back on /app with a plain reason; no account row is
// written for an unverified profile.
export async function GET(req) {
  const o = origin(req), url = new URL(req.url), c = await cookies();
  const bad = (e) => Response.redirect(`${o}/app?error=${e}`, 302);
  if (!status().signInReady) return bad('not_configured');
  const state = c.get('velta_oauth')?.value;
  const verifier = c.get('velta_oauth_pkce')?.value;
  c.delete('velta_oauth');
  c.delete('velta_oauth_pkce');
  if (!timingSafeStringEqual(state || '', url.searchParams.get('state') || '')) return bad('state_mismatch');
  if (!verifier) return bad('state_mismatch');
  const code = url.searchParams.get('code');
  if (!code) return bad('no_code');
  try {
    const t = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
        redirect_uri: o + '/api/auth/callback', grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
    });
    const tok = await t.json().catch(() => null);
    if (!t.ok || !tok?.access_token) return bad('token_failed');
    const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const p = await r.json().catch(() => null);
    // email_verified must be exactly true: a missing claim is not a pass.
    if (!r.ok || !p?.sub || !p.email || p.email_verified !== true) return bad('profile_failed');
    const id = 'g_' + p.sub, q = await db();
    await q`INSERT INTO users(id,email,name,picture) VALUES(${id},${String(p.email).toLowerCase()},${p.name || null},${p.picture || null})
      ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email, name=EXCLUDED.name, picture=EXCLUDED.picture`;
    await setSession(id);
    return Response.redirect(o + '/app', 302);
  } catch (e) { console.error(e); return bad('signin_failed'); }
}
