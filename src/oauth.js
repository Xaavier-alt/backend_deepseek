'use strict';
// Minimal OAuth 2.0 authorization-code flow for Google and Discord (no dependencies).
const providers = (cfg) => ({
  google: {
    enabled: !!(cfg.google.id && cfg.google.secret),
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    extra: { prompt: 'select_account' },
    id: cfg.google.id, secret: cfg.google.secret,
    profile: (u) => ({ providerId: String(u.sub), email: (u.email || '').toLowerCase(), emailVerified: u.email_verified === true, name: u.name || (u.email || '').split('@')[0], avatar: u.picture || '' }),
  },
  discord: {
    enabled: !!(cfg.discord.id && cfg.discord.secret),
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    userinfo: 'https://discord.com/api/users/@me',
    scope: 'identify email',
    extra: { prompt: 'none' },
    id: cfg.discord.id, secret: cfg.discord.secret,
    profile: (u) => ({
      providerId: String(u.id), email: (u.email || '').toLowerCase(), emailVerified: u.verified === true,
      name: u.global_name || u.username,
      avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : '',
    }),
  },
});

const redirectUri = (cfg, name) => `${cfg.baseUrl}/auth/${name}/callback`;

function authorizeUrl(cfg, name, state) {
  const p = providers(cfg)[name];
  const q = new URLSearchParams({ client_id: p.id, redirect_uri: redirectUri(cfg, name), response_type: 'code', scope: p.scope, state, ...p.extra });
  return `${p.authorize}?${q}`;
}

async function exchange(cfg, name, code) {
  const p = providers(cfg)[name];
  const tokenRes = await fetch(p.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: p.id, client_secret: p.secret, grant_type: 'authorization_code', code, redirect_uri: redirectUri(cfg, name) }),
    signal: AbortSignal.timeout(10000),
  });
  if (!tokenRes.ok) throw new Error(`${name} token exchange failed (${tokenRes.status})`);
  const { access_token: token } = await tokenRes.json();
  if (!token) throw new Error(`${name} returned no access token`);
  const infoRes = await fetch(p.userinfo, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  if (!infoRes.ok) throw new Error(`${name} profile request failed (${infoRes.status})`);
  return p.profile(await infoRes.json());
}

module.exports = { providers, authorizeUrl, exchange };
