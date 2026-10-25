'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

// Minimal .env loader (no dependency). Real environment variables always win.
(function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
})();

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const port = Number(env.PORT) || 5000;
const baseUrl = (env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');

let sessionSecret = env.SESSION_SECRET;
if (!sessionSecret || sessionSecret.length < 24 || sessionSecret === 'supersecretkey') {
  if (isProd) {
    console.error('FATAL: SESSION_SECRET must be set to a random string of 24+ characters in production.');
    process.exit(1);
  }
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('! SESSION_SECRET not set - using a temporary one. Sessions reset on every restart.');
}

module.exports = {
  ROOT,
  isProd,
  port,
  baseUrl,
  publicDir: path.join(ROOT, 'public'),
  viewsDir: path.join(ROOT, 'views'),
  dataDir: path.join(ROOT, 'data'),
  storeDir: env.STORE_DIR || path.join(ROOT, 'data', '.store'),
  sessionSecret,
  trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY === 'true' : isProd,
  mongoUri: env.MONGODB_URI || '',
  mongoDb: env.MONGODB_DB || 'xylex',
  google: { id: env.GOOGLE_CLIENT_ID || '', secret: env.GOOGLE_CLIENT_SECRET || '' },
  discord: { id: env.DISCORD_CLIENT_ID || '', secret: env.DISCORD_CLIENT_SECRET || '' },
  adminEmails: (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  resendKey: env.RESEND_API_KEY || '',
  mailFrom: env.MAIL_FROM || 'Xylex Gaming <onboarding@resend.dev>',
  notifyEmail: env.NOTIFY_EMAIL || '',
  site: {
    name: 'Xylex Gaming Inc.',
    email: 'xylexgaminginc@gmail.com',
    phone: '+234 808 677 6186',
    phoneHref: '+2348086776186',
    address: 'Gwarinpa, Abuja, Nigeria',
  },
};
