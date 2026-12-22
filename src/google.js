// Signing in with Google (OAuth 2.0), for Google Ads, and keeping the
// access token fresh. You make your own OAuth client in Google Cloud; see the README.
import { request, SourceError } from './http.js';

export const SCOPES = ['https://www.googleapis.com/auth/adwords', 'openid', 'email'];
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';

export function authorizeUrl(cfg, { state, redirectUri }) {
  if (!cfg?.clientId) throw new SourceError('Add your Google OAuth client id and secret under Connections first. The README says how to make them.', { status: 409, code: 'SETUP' });
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), state, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' });
  return `${AUTH}?${q}`;
}

async function tokenCall(cfg, params, f) {
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret ?? '', ...params }).toString();
  try {
    const t = await request(f, TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, label: 'Google', tries: 2 });
    if (!t?.access_token) throw new SourceError('Google didn\'t send an access token.');
    return t;
  } catch (e) {
    if (e.status === 401 || /400|invalid_grant|invalid_client/.test(e.message)) throw new SourceError(`Google turned down the sign-in. ${/invalid_grant/.test(e.message) ? 'Access was removed or has run out, so connect Google again.' : 'Check the client id and secret.'}`, { status: 401, code: 'AUTH' });
    throw e;
  }
}

/** Swaps the code from Google's redirect for tokens, and reads which account signed in. */
export async function exchange(cfg, { code, redirectUri }, f = globalThis.fetch, now = Date.now()) {
  const t = await tokenCall(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f);
  if (!t.refresh_token) throw new SourceError('Google didn\'t send a refresh token, so Trimtab couldn\'t stay connected. Remove Trimtab from your Google account\'s third-party access and connect again.', { status: 401, code: 'AUTH' });
  let email = '';
  try { email = JSON.parse(Buffer.from(String(t.id_token ?? '').split('.')[1] ?? '', 'base64url').toString()).email ?? ''; } catch { email = ''; }
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + (Number(t.expires_in) || 3600) * 1000, email };
}

/** A token getter that refreshes a minute before the token runs out. */
export function tokens(cfg, secrets, { f = globalThis.fetch, now = () => Date.now(), save } = {}) {
  let inflight = null;
  return async () => {
    if (secrets.accessToken && secrets.expiresAt > now() + 60e3) return secrets.accessToken;
    inflight ??= (async () => {
      const t = await tokenCall(cfg, { grant_type: 'refresh_token', refresh_token: secrets.refreshToken }, f);
      secrets.accessToken = t.access_token;
      secrets.expiresAt = now() + (Number(t.expires_in) || 3600) * 1000;
      await save?.(secrets);
      return secrets.accessToken;
    })().finally(() => { inflight = null; });
    return inflight;
  };
}
