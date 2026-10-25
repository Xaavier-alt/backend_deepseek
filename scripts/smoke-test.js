'use strict';
// End-to-end smoke test: boots the server on a temp store and exercises the main flows.
const fs = require('fs'); const os = require('os'); const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xylex-'));
process.env.STORE_DIR = tmp; process.env.PORT = process.env.TEST_PORT || '5055';
process.env.RATE_LIMIT_MULTIPLIER = '3'; process.env.ADMIN_EMAILS = 'boss@example.com'; process.env.BASE_URL = `http://localhost:${process.env.PORT}`;
const cfg = require('../src/config');
const { createStore } = require('../src/store');
const { createApp } = require('../src/app');
const sec = require('../src/security');

let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const B = cfg.baseUrl;

function client() {
  let cookie = ''; let csrf = '';
  const req = async (p, { method = 'GET', json, form, headers = {} } = {}) => {
    const h = { ...headers, cookie };
    let body;
    if (json) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    if (method !== 'GET') h['x-csrf-token'] = csrf;
    const res = await fetch(B + p, { method, headers: h, body, redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].startsWith('xsid=;') ? '' : sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  };
  req.boot = async () => { const r = await req('/api/me'); csrf = r.data.csrf; return r; };
  req.setCsrf = (c) => { csrf = c; };
  return req;
}
const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const mkForm = (extra = {}, file = pdf(), name = 'cv.pdf') => {
  const f = new FormData();
  const base = { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com', position: 'qa-tester', experience: '1-3', coverLetter: 'I love finding bugs before players do, every single time.', ...extra };
  for (const [k, v] of Object.entries(base)) f.append(k, v);
  if (file) f.append('resume', new Blob([file]), name);
  return f;
};

(async () => {
  const store = await createStore(cfg);
  const server = await createApp(cfg, store);
  await new Promise((r) => server.listen(cfg.port, r));
  try {
    console.log('Pages');
    const c = client(); await c.boot();
    for (const p of ['/', '/games', '/games/john-wick', '/company', '/jobs', '/apply?position=qa-tester', '/news', '/support', '/docs', '/signin', '/account', '/admin', '/privacy', '/terms', '/robots.txt', '/sitemap.xml', '/healthz']) {
      const r = await c(p); ok(r.status === 200, `GET ${p} -> ${r.status}`);
    }
    let r = await c('/nope'); ok(r.status === 404 && r.data.includes('not here'), '404 page renders');
    r = await c('/jobs.html'); ok(r.status === 301 && r.headers.get('location') === '/jobs', 'legacy /jobs.html redirects');
    r = await c('/games/does-not-exist'); ok(r.status === 404, 'unknown game 404');
    r = await c('/apply?position=<script>'); ok(!r.data.includes('<script>alert') && r.data.includes('data-preselect=""'), 'apply preselect rejects junk');
    r = await c('/'); ok(r.headers.get('content-security-policy')?.includes("script-src 'self'"), 'CSP header present');
    ok(!/\{\{/.test((await c('/games/john-wick')).data), 'no unfilled template tags');
    r = await c('/..%2f..%2fetc/passwd'); ok(r.status === 404, 'path traversal blocked');
    r = await c('/%2e%2e/server.js'); ok(r.status === 404, 'dotdot blocked');
    r = await c('/.env'); ok(r.status === 404, 'dotfiles not served');
    r = await c('/data/games.json'); ok(r.status === 404, 'data dir not public');

    console.log('Public API');
    for (const n of ['games', 'technology', 'news', 'jobs', 'team', 'faq']) { r = await c('/api/' + n); ok(r.status === 200 && Array.isArray(r.data) && r.data.length > 0, `/api/${n}`); }
    r = await c('/api/news'); ok(r.data[0].date >= r.data[1].date, 'news sorted newest first');

    console.log('CSRF + origin');
    const raw = client(); await raw.boot();
    r = await fetch(B + '/api/newsletter', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co' }) });
    ok(r.status === 403, 'POST without csrf token rejected');
    r = await c('/api/newsletter', { method: 'POST', json: { email: 'a@b.co' }, headers: { origin: 'https://evil.example' } }); ok(r.status === 403, 'cross-origin POST rejected');

    console.log('Newsletter / contact');
    r = await c('/api/newsletter', { method: 'POST', json: { email: 'Fan@Example.com' } }); ok(r.status === 200, 'subscribe');
    r = await c('/api/newsletter', { method: 'POST', json: { email: 'fan@example.com' } }); ok(r.status === 200, 'duplicate subscribe is idempotent');
    ok((await store.col('subscribers', ['email']).count({})) === 1, 'one subscriber stored (lowercased)');
    r = await c('/api/newsletter', { method: 'POST', json: { email: 'bad' } }); ok(r.status === 422 && r.data.fields.email, 'bad email rejected');
    r = await c('/api/newsletter', { method: 'POST', json: { email: 'bot@x.co', website: 'spam' } }); ok(r.status === 200 && (await store.col('subscribers', ['email']).count({})) === 1, 'honeypot silently dropped');
    r = await c('/api/contact', { method: 'POST', json: { name: 'Sam', email: 'sam@example.com', topic: 'Bug report', message: 'The trailer will not play on my phone.' } }); ok(r.status === 201, 'contact message');
    r = await c('/api/contact', { method: 'POST', json: { name: 'Sam', email: 'sam@example.com', topic: 'Hax', message: 'The trailer will not play.' } }); ok(r.status === 422 && r.data.fields.topic, 'contact topic validated');

    console.log('Auth');
    r = await c('/api/auth/register', { method: 'POST', json: { name: 'Ada', email: 'ada@example.com', password: 'short' } }); ok(r.status === 422 && r.data.fields.password, 'short password rejected');
    r = await c('/api/auth/register', { method: 'POST', json: { name: 'Ada', email: 'ada@example.com', password: 'correct horse battery' } }); ok(r.status === 201 && r.data.user.email === 'ada@example.com', 'register');
    c.setCsrf(r.data.csrf);
    ok(!('passwordHash' in r.data.user), 'password hash never returned');
    r = await c('/api/me'); ok(r.data.user && r.data.user.name === 'Ada', 'session persists');
    r = await c('/api/account/profile', { method: 'POST', json: { name: 'Ada O.' } }); ok(r.status === 200 && r.data.user.name === 'Ada O.', 'profile update');
    r = await c('/api/auth/logout', { method: 'POST' }); ok(r.status === 200, 'logout');
    r = await c('/api/me'); ok(r.data.user === null, 'logged out');
    await c.boot();
    r = await c('/api/auth/login', { method: 'POST', json: { email: 'ada@example.com', password: 'wrong password!' } }); ok(r.status === 401, 'wrong password rejected');
    r = await c('/api/auth/login', { method: 'POST', json: { email: 'nobody@example.com', password: 'whatever123' } }); ok(r.status === 401 && r.data.error === 'Email or password is incorrect.', 'unknown user same message');
    r = await c('/api/auth/login', { method: 'POST', json: { email: 'ADA@example.com', password: 'correct horse battery' } }); ok(r.status === 200, 'login (case-insensitive email)');
    c.setCsrf(r.data.csrf);
    r = await c('/api/auth/register', { method: 'POST', json: { name: 'Ada2', email: 'ada@example.com', password: 'another long one' } }); ok(r.status === 422, 'duplicate email rejected');
    const stored = JSON.parse(fs.readFileSync(path.join(tmp, 'users.json'), 'utf8'))[0];
    ok(stored.passwordHash.startsWith('scrypt$') && !stored.passwordHash.includes('correct'), 'password stored as scrypt hash');
    r = await c('/auth/google'); ok(r.status === 302 && r.headers.get('location').startsWith('/signin?error=provider_unavailable'), 'google disabled without credentials');

    console.log('Applications');
    r = await c('/api/applications', { method: 'POST', form: mkForm() }); ok(r.status === 201, 'application with PDF accepted');
    r = await c('/api/applications', { method: 'POST', form: mkForm({}, null) }); ok(r.status === 422 && r.data.fields.resume, 'missing CV rejected');
    r = await c('/api/applications', { method: 'POST', form: mkForm({}, Buffer.from('MZ\x90\x00 definitely an exe'), 'cv.pdf') }); ok(r.status === 422 && r.data.fields.resume, 'exe renamed .pdf rejected by magic bytes');
    r = await c('/api/applications', { method: 'POST', form: mkForm({ position: 'ceo-of-everything' }) }); ok(r.status === 422 && r.data.fields.position, 'unknown role rejected');
    r = await c('/api/applications', { method: 'POST', form: mkForm({ portfolio: 'javascript:alert(1)' }) }); ok(r.status === 422 && r.data.fields.portfolio, 'non-http portfolio link rejected');
    r = await c('/api/applications', { method: 'POST', form: mkForm({}, Buffer.concat([pdf(), Buffer.alloc(5.5 * 1024 * 1024)])) }); ok(r.status === 413 || r.status === 422 || r.status === 429, 'oversize CV rejected');
    const apps = JSON.parse(fs.readFileSync(path.join(tmp, 'applications.json'), 'utf8'));
    ok(apps.length === 1 && apps[0].positionTitle === 'QA Tester' && apps[0].resumeId, 'one application stored with resume reference');

    console.log('Admin');
    r = await c('/api/admin/applications'); ok(r.status === 403, 'non-admin blocked');
    const anon = client(); await anon.boot();
    r = await anon('/api/admin/applications'); ok(r.status === 401, 'anonymous blocked');
    r = await anon('/api/admin/applications/x/resume'); ok(r.status === 401, 'anonymous cannot fetch resumes');
    await store.col('users', ['email']).insert({ name: 'Boss', email: 'boss@example.com', passwordHash: await sec.hashPassword('boss password 1'), providers: {}, role: 'admin', emailVerified: true });
    const admin = client(); await admin.boot();
    r = await admin('/api/auth/login', { method: 'POST', json: { email: 'boss@example.com', password: 'boss password 1' } }); ok(r.status === 200 && r.data.user.role === 'admin', 'admin login');
    admin.setCsrf(r.data.csrf);
    r = await admin('/api/admin/applications'); ok(r.status === 200 && r.data.rows.length === 1, 'admin lists applications');
    ok(!JSON.stringify(r.data).includes('passwordHash'), 'no password hashes in admin output');
    const id = r.data.rows[0]._id;
    r = await admin(`/api/admin/applications/${id}/resume`); ok(r.status === 200 && r.headers.get('content-type') === 'application/pdf' && r.headers.get('content-disposition').includes('Ada-Obi-CV.pdf'), 'admin downloads resume');
    r = await admin('/api/admin/subscribers?format=csv'); ok(r.status === 200 && r.data.startsWith('createdAt,email,source') && r.data.includes('fan@example.com'), 'CSV export');
    await store.col('subscribers', ['email']).insert({ email: 'evil@example.com', source: '=HYPERLINK("http://x")' });
    r = await admin('/api/admin/subscribers?format=csv'); ok(r.data.includes(`"'=HYPERLINK`), 'CSV formula injection neutralised');

    console.log('Rate limiting');
    for (let i = 0; i < 16; i++) r = await c('/api/applications', { method: 'POST', form: mkForm() }); ok(r.status === 429, 'application submissions rate limited');
    let limited = false;
    for (let i = 0; i < 60; i++) { r = await c('/api/auth/login', { method: 'POST', json: { email: 'x@y.co', password: 'nope nope nope' } }); if (r.status === 429) { limited = true; break; } }
    ok(limited, 'login attempts rate limited');
  } finally {
    server.close(); await store.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
