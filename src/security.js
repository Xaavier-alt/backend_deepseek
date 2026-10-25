'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const { randomToken } = require('./http');

const scrypt = promisify(crypto.scrypt);

/* ---------- headers ---------- */
function securityHeaders(cfg) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
    "font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com data:",
    "img-src 'self' data: https://i.ytimg.com https://lh3.googleusercontent.com https://cdn.discordapp.com",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
    "connect-src 'self'",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const h = {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'cross-origin-opener-policy': 'same-origin',
    'x-frame-options': 'DENY',
  };
  if (cfg.isProd) h['strict-transport-security'] = 'max-age=15552000; includeSubDomains';
  return h;
}

/* ---------- passwords (scrypt) ---------- */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
const DUMMY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(64).toString('base64')}`;
async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored || DUMMY).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(key, expected) && stored !== undefined && stored !== null && stored !== DUMMY;
}

/* ---------- sessions ---------- */
const COOKIE = 'xsid';
const TTL_MS = 14 * 24 * 3600 * 1000;

function sign(id, secret) { return crypto.createHmac('sha256', secret).update(id).digest('base64url'); }

function makeSessions(store, cfg) {
  const col = store.col('sessions');
  setInterval(() => col.purgeBefore('expires', Date.now()).catch(() => {}), 3600 * 1000).unref();

  return {
    async load(cookies) {
      const raw = cookies[COOKIE];
      if (raw) {
        const [id, sig] = raw.split('.');
        if (id && sig && sig.length === sign(id, cfg.sessionSecret).length &&
            crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(id, cfg.sessionSecret)))) {
          const doc = await col.findOne({ _id: id });
          if (doc && doc.expires > Date.now()) return { id, data: doc.data || {}, isNew: false, dirty: false, destroyed: false };
        }
      }
      return { id: null, data: {}, isNew: true, dirty: false, destroyed: false };
    },
    remove: (id) => (id ? col.deleteOne(id) : Promise.resolve()),
    // Persist and return a Set-Cookie header value (or null).
    async commit(s) {
      const secure = cfg.baseUrl.startsWith('https') ? '; Secure' : '';
      if (s.destroyed) {
        if (s.id) await col.deleteOne(s.id);
        return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
      }
      if (!s.dirty) return null;
      const expires = Date.now() + TTL_MS;
      if (s.isNew || !s.id) {
        const doc = await col.insert({ data: s.data, expires });
        s.id = doc._id; s.isNew = false;
      } else {
        await col.updateOne(s.id, { data: s.data, expires });
      }
      return `${COOKIE}=${s.id}.${sign(s.id, cfg.sessionSecret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_MS / 1000}${secure}`;
    },
  };
}

/* ---------- CSRF ---------- */
function csrfToken(session) {
  if (!session.data.csrf) { session.data.csrf = randomToken(24); session.dirty = true; }
  return session.data.csrf;
}
function csrfOk(session, header) {
  const t = session.data.csrf;
  if (!t || !header || header.length !== t.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(header));
}

/* ---------- rate limiting (in memory, per process) ---------- */
const buckets = new Map();
const MULT = Number(process.env.RATE_LIMIT_MULTIPLIER) || 1; // raise only in tests
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count += 1;
  return { ok: b.count <= max * MULT, retryAfter: Math.ceil((b.reset - now) / 1000) };
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k); }, 60000).unref();

module.exports = { securityHeaders, hashPassword, verifyPassword, makeSessions, csrfToken, csrfOk, rateLimit };
