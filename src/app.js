'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Router, HttpError, json, html, text, redirect, raw, parseBody, parseCookies, send, serveStatic, randomToken } = require('./http');
const sec = require('./security');
const oauth = require('./oauth');
const { collect, ValidationError, resumeKind, escapeHtml, slugify } = require('./validate');
const { DuplicateError } = require('./store');
const makeRenderer = require('./render');
const makeMailer = require('./mailer');

const PAGES = {
  '/': { view: 'home', title: 'Xylex Gaming | Games built for players', description: 'Xylex Gaming builds action, adventure and vehicular combat games. See what we are making and join the list for release news.' },
  '/games': { view: 'games', title: 'Games | Xylex Gaming', description: 'Every game in development at Xylex Gaming, with trailers and platforms.' },
  '/company': { view: 'company', title: 'Company | Xylex Gaming', description: 'Who we are, what we believe and how to reach Xylex Gaming Inc. in Abuja.' },
  '/jobs': { view: 'jobs', title: 'Jobs | Xylex Gaming', description: 'Open roles in game development, technology, creative, audio, production and community.' },
  '/apply': { view: 'apply', title: 'Apply | Xylex Gaming', description: 'Apply for a role at Xylex Gaming.' },
  '/news': { view: 'news', title: 'News | Xylex Gaming', description: 'Announcements and updates from Xylex Gaming.' },
  '/support': { view: 'support', title: 'Support | Xylex Gaming', description: 'Answers to common questions, plus a form to reach the Xylex Gaming team.' },
  '/docs': { view: 'docs', title: 'Docs | Xylex Gaming', description: 'Guides for players and partners.' },
  '/signin': { view: 'signin', title: 'Sign in | Xylex Gaming', description: 'Sign in or create a Xylex Gaming account.', noindex: true },
  '/account': { view: 'account', title: 'Your account | Xylex Gaming', description: 'Your Xylex Gaming account.', noindex: true },
  '/admin': { view: 'admin', title: 'Admin | Xylex Gaming', description: 'Xylex Gaming admin.', noindex: true },
  '/privacy': { view: 'privacy', title: 'Privacy | Xylex Gaming', description: 'How Xylex Gaming handles your data.' },
  '/terms': { view: 'terms', title: 'Terms | Xylex Gaming', description: 'Terms of use for the Xylex Gaming website.' },
};
// Old URLs from the previous site keep working.
const LEGACY = {
  '/index.html': '/', '/company.html': '/company', '/jobs.html': '/jobs', '/careers.html': '/apply', '/news.html': '/news',
  '/support.html': '/support', '/documentation.html': '/docs', '/login': '/signin', '/profile': '/account', '/technology': '/#technology',
};

async function createApp(cfg, store) {
  const router = new Router();
  const render = makeRenderer(cfg);
  const mailer = makeMailer(cfg);
  const sessions = sec.makeSessions(store, cfg);
  const baseHeaders = sec.securityHeaders(cfg);
  const providers = oauth.providers(cfg);

  const users = store.col('users', ['email']);
  const subscribers = store.col('subscribers', ['email']);
  const messages = store.col('messages');
  const applications = store.col('applications');

  /* ---------- data files (re-read when edited) ---------- */
  const dataCache = new Map();
  const data = (name) => {
    const file = path.join(cfg.dataDir, `${name}.json`);
    const mtime = fs.statSync(file).mtimeMs;
    const hit = dataCache.get(name);
    if (hit && hit.mtime === mtime) return hit.value;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    dataCache.set(name, { mtime, value });
    return value;
  };
  const roleList = () => data('jobs').flatMap((d) => d.roles.map((r) => ({ ...r, department: d.department })));

  /* ---------- helpers ---------- */
  const publicUser = (u) => u && ({ id: u._id, name: u.name, email: u.email, avatar: u.avatar || '', role: u.role, providers: Object.keys(u.providers || {}), hasPassword: !!u.passwordHash });
  const isAdminEmail = (email) => cfg.adminEmails.includes(String(email).toLowerCase());
  const roleFor = (email, verified) => (verified && isAdminEmail(email) ? 'admin' : 'player');
  const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-/?=&#.%]*$/.test(n) ? n : '/account');

  async function currentUser(ctx) {
    if (ctx.userLoaded) return ctx.user;
    ctx.userLoaded = true;
    const id = ctx.session.data.userId;
    ctx.user = id ? await users.findOne({ _id: id }) : null;
    return ctx.user;
  }
  const requireUser = async (ctx) => {
    const u = await currentUser(ctx);
    if (!u) throw new HttpError(401, 'Sign in to continue.');
    return u;
  };
  const requireAdmin = async (ctx) => {
    const u = await requireUser(ctx);
    if (u.role !== 'admin' || !isAdminEmail(u.email)) throw new HttpError(403, 'You do not have access to this.');
    return u;
  };
  const limit = (ctx, bucket, max, windowMs) => {
    const r = sec.rateLimit(`${bucket}:${ctx.ip}`, max, windowMs);
    if (!r.ok) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(r.retryAfter / 60)} minute(s).`);
  };
  async function startSession(ctx, user) {
    const old = ctx.session.id;
    ctx.session = { id: null, data: { userId: user._id, csrf: randomToken(24) }, isNew: true, dirty: true, destroyed: false };
    ctx.user = user; ctx.userLoaded = true;
    if (old) await sessions.remove(old);
  }

  /* ---------- API: session / config ---------- */
  router.get('/api/csrf', async (ctx) => json(200, { csrf: sec.csrfToken(ctx.session) }, { 'cache-control': 'no-store' }));
  router.get('/api/me', async (ctx) => {
    const u = await currentUser(ctx);
    return json(200, { user: publicUser(u) || null, csrf: sec.csrfToken(ctx.session), providers: { google: providers.google.enabled, discord: providers.discord.enabled } }, { 'cache-control': 'no-store' });
  });

  /* ---------- API: public content ---------- */
  const pub = (name, transform = (x) => x) => router.get(`/api/${name}`, async () => json(200, transform(data(name)), { 'cache-control': 'public, max-age=60' }));
  pub('games'); pub('technology'); pub('jobs'); pub('team'); pub('faq');
  pub('news', (items) => [...items].sort((a, b) => b.date.localeCompare(a.date)));

  /* ---------- API: auth ---------- */
  router.post('/api/auth/register', async (ctx) => {
    limit(ctx, 'register', 8, 3600e3);
    const { fields } = await ctx.body();
    const v = collect({
      name: { required: true, max: 80 },
      email: { required: true, type: 'email', max: 160 },
      password: { required: true, min: 8, max: 128, message: 'Use at least 8 characters.' },
    }, fields);
    if (await users.findOne({ email: v.email })) throw new ValidationError({ email: 'An account with this email already exists. Sign in instead.' });
    let user;
    try {
      user = await users.insert({ name: v.name, email: v.email, passwordHash: await sec.hashPassword(v.password), emailVerified: false, providers: {}, avatar: '', role: roleFor(v.email, false) });
    } catch (e) {
      if (e instanceof DuplicateError) throw new ValidationError({ email: 'An account with this email already exists. Sign in instead.' });
      throw e;
    }
    await startSession(ctx, user);
    return json(201, { user: publicUser(user), csrf: ctx.session.data.csrf });
  });

  router.post('/api/auth/login', async (ctx) => {
    limit(ctx, 'login', 15, 600e3);
    const { fields } = await ctx.body();
    const email = String(fields.email || '').trim().toLowerCase();
    const password = String(fields.password || '');
    const user = email ? await users.findOne({ email }) : null;
    const ok = await sec.verifyPassword(password, user && user.passwordHash);
    if (!user || !ok) {
      const social = user && !user.passwordHash && Object.keys(user.providers || {})[0];
      throw new HttpError(401, social ? `This account uses ${social[0].toUpperCase() + social.slice(1)} sign-in. Use that button instead.` : 'Email or password is incorrect.');
    }
    await startSession(ctx, user);
    return json(200, { user: publicUser(user), csrf: ctx.session.data.csrf });
  });

  router.post('/api/auth/logout', async (ctx) => {
    ctx.session.destroyed = true;
    return json(200, { ok: true });
  });

  /* ---------- OAuth (Google, Discord) ---------- */
  for (const name of ['google', 'discord']) {
    router.get(`/auth/${name}`, async (ctx) => {
      if (!providers[name].enabled) return redirect('/signin?error=provider_unavailable');
      limit(ctx, 'oauth', 30, 600e3);
      const state = randomToken(18);
      ctx.session.data.oauthState = state;
      ctx.session.data.next = safeNext(ctx.query.get('next'));
      ctx.session.dirty = true;
      return redirect(oauth.authorizeUrl(cfg, name, state));
    });

    router.get(`/auth/${name}/callback`, async (ctx) => {
      if (!providers[name].enabled) return redirect('/signin?error=provider_unavailable');
      const expected = ctx.session.data.oauthState;
      const next = safeNext(ctx.session.data.next);
      delete ctx.session.data.oauthState; delete ctx.session.data.next; ctx.session.dirty = true;
      if (ctx.query.get('error')) return redirect('/signin?error=cancelled');
      const state = ctx.query.get('state');
      const code = ctx.query.get('code');
      if (!expected || !state || state !== expected || !code) return redirect('/signin?error=state');
      let profile;
      try { profile = await oauth.exchange(cfg, name, code); } catch (e) { console.error('OAuth error:', e.message); return redirect('/signin?error=failed'); }

      const all = await users.find({}, { limit: 100000 });
      let user = all.find((u) => u.providers && u.providers[name] === profile.providerId) || null;
      if (!user && profile.email && profile.emailVerified) {
        // Only link to an existing account when the provider has verified that email.
        user = all.find((u) => u.email === profile.email) || null;
        if (user) {
          const patch = { providers: { ...(user.providers || {}), [name]: profile.providerId }, avatar: user.avatar || profile.avatar };
          // Password sign-ups never proved they own the email. If someone registered this address
          // before its real owner arrived, drop that password so it cannot be used to get in.
          if (!user.emailVerified) { patch.passwordHash = null; patch.emailVerified = true; }
          await users.updateOne(user._id, patch);
          user = { ...user, ...patch };
        }
      }
      if (!user) {
        if (!profile.email || !profile.emailVerified) return redirect('/signin?error=email');
        try {
          user = await users.insert({ name: profile.name, email: profile.email, emailVerified: true, providers: { [name]: profile.providerId }, avatar: profile.avatar, role: roleFor(profile.email, true) });
        } catch (e) { if (e instanceof DuplicateError) return redirect('/signin?error=failed'); throw e; }
      }
      if (profile.emailVerified && profile.email === user.email && user.role !== 'admin' && isAdminEmail(user.email)) {
        await users.updateOne(user._id, { role: 'admin' });
        user = { ...user, role: 'admin' };
      }
      await startSession(ctx, user);
      return redirect(next);
    });
  }

  /* ---------- API: account ---------- */
  router.post('/api/account/profile', async (ctx) => {
    const u = await requireUser(ctx);
    const { fields } = await ctx.body();
    const v = collect({ name: { required: true, max: 80 } }, fields);
    await users.updateOne(u._id, { name: v.name });
    return json(200, { user: publicUser({ ...u, name: v.name }) });
  });

  /* ---------- API: newsletter, contact ---------- */
  router.post('/api/newsletter', async (ctx) => {
    limit(ctx, 'newsletter', 10, 3600e3);
    const { fields } = await ctx.body();
    if (fields.website) return json(200, { message: 'You are on the list.' }); // honeypot
    const v = collect({ email: { required: true, type: 'email', max: 160 } }, fields);
    try { await subscribers.insert({ email: v.email, source: String(fields.source || 'site').slice(0, 40) }); } catch (e) { if (!(e instanceof DuplicateError)) throw e; }
    return json(200, { message: 'You are on the list. We will email you when there is news.' });
  });

  router.post('/api/contact', async (ctx) => {
    limit(ctx, 'contact', 6, 3600e3);
    const { fields } = await ctx.body();
    if (fields.website) return json(200, { message: 'Message sent.' });
    const v = collect({
      name: { required: true, max: 80 },
      email: { required: true, type: 'email', max: 160 },
      topic: { required: true, oneOf: ['Bug report', 'Account help', 'Press or partnerships', 'Something else'] },
      message: { required: true, min: 10, max: 4000 },
    }, fields);
    const doc = await messages.insert({ ...v, status: 'new' });
    mailer.notify(`New message: ${v.topic}`, [`From: ${v.name} <${v.email}>`, `Topic: ${v.topic}`, '', v.message, '', `ID: ${doc._id}`]);
    return json(201, { message: 'Message sent. We will reply by email.' });
  });

  /* ---------- API: job applications ---------- */
  const MAX_RESUME = 5 * 1024 * 1024;
  router.post('/api/applications', async (ctx) => {
    limit(ctx, 'apply', 5, 3600e3);
    const { fields, files } = await ctx.body({ limit: MAX_RESUME + 256 * 1024 });
    if (fields.website) return json(200, { message: 'Application received.' });
    const positions = [...roleList().map((r) => r.slug), 'general'];
    const v = collect({
      firstName: { required: true, max: 60 },
      lastName: { required: true, max: 60 },
      email: { required: true, type: 'email', max: 160 },
      phone: { max: 40 },
      position: { required: true, oneOf: positions, message: 'Pick a role.' },
      experience: { required: true, oneOf: ['0-1', '1-3', '3-5', '5+'] },
      coverLetter: { required: true, min: 30, max: 5000, message: 'Tell us a little more (at least 30 characters).' },
      portfolio: { type: 'url', max: 300 },
      howHeard: { max: 60 },
    }, fields);
    const file = files.find((f) => f.field === 'resume');
    if (!file || !file.data.length) throw new ValidationError({ resume: 'Attach your CV as a PDF, DOC or DOCX file.' });
    if (file.data.length > MAX_RESUME) throw new ValidationError({ resume: 'This file is over 5 MB. Upload a smaller one.' });
    const kind = resumeKind(file.data);
    if (!kind) throw new ValidationError({ resume: 'We could not read this file. Upload a PDF, DOC or DOCX.' });

    const role = roleList().find((r) => r.slug === v.position);
    const safeName = `${v.firstName}-${v.lastName}-CV.${kind.ext}`.replace(/[^\w.\-]+/g, '_');
    const resumeId = await store.putFile(file.data, { mime: kind.mime, filename: safeName });
    const user = await currentUser(ctx);
    const doc = await applications.insert({ ...v, positionTitle: role ? role.title : 'General application', resumeId, resumeName: safeName, userId: user ? user._id : null, status: 'new' });
    mailer.notify(`New application: ${doc.positionTitle}`, [
      `${v.firstName} ${v.lastName} <${v.email}>`, `Phone: ${v.phone || '-'}`, `Role: ${doc.positionTitle}`, `Experience: ${v.experience}`,
      `Portfolio: ${v.portfolio || '-'}`, `Heard about us: ${v.howHeard || '-'}`, '', v.coverLetter, '', `ID: ${doc._id}`,
    ], [{ filename: safeName, data: file.data }]);
    return json(201, { message: 'Application received. If your profile fits an opening, we will email you.' });
  });

  /* ---------- API: admin ---------- */
  const csvCell = (val) => {
    let s = String(val ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const toCsv = (rows, cols) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');
  const adminList = (name, col, cols) => {
    router.get(`/api/admin/${name}`, async (ctx) => {
      await requireAdmin(ctx);
      const rows = await col.find({}, { sort: { createdAt: -1 }, limit: 1000 });
      if (ctx.query.get('format') === 'csv') {
        return text(toCsv(rows, cols), 200, 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="${name}.csv"`, 'cache-control': 'no-store' });
      }
      return json(200, { rows: rows.map(({ passwordHash, ...r }) => r) }, { 'cache-control': 'no-store' });
    });
  };
  adminList('applications', applications, ['createdAt', 'firstName', 'lastName', 'email', 'phone', 'positionTitle', 'experience', 'portfolio', 'howHeard', 'coverLetter']);
  adminList('subscribers', subscribers, ['createdAt', 'email', 'source']);
  adminList('messages', messages, ['createdAt', 'name', 'email', 'topic', 'message']);
  router.get('/api/admin/applications/:id/resume', async (ctx) => {
    await requireAdmin(ctx);
    const app = await applications.findOne({ _id: ctx.params.id });
    const file = app && (await store.getFile(app.resumeId));
    if (!file) throw new HttpError(404, 'Resume not found.');
    return raw(200, file.data, { 'content-type': file.meta.mime, 'content-disposition': `attachment; filename="${file.meta.filename}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  });

  /* ---------- Pages ---------- */
  const pageResponse = (def, vars = {}) => html(render(def.view, { title: def.title, description: def.description, canonical: cfg.baseUrl + (vars.path || '/'), robots: def.noindex ? 'noindex, nofollow' : 'index, follow', ...cfg.site && { siteEmail: cfg.site.email, sitePhone: cfg.site.phone, sitePhoneHref: cfg.site.phoneHref, siteAddress: cfg.site.address, year: new Date().getFullYear() }, ...vars }));
  for (const [p, def] of Object.entries(PAGES)) {
    router.get(p, async (ctx) => {
      if (p === '/apply') {
        const slug = ctx.query.get('position');
        return pageResponse(def, { path: p, preselect: roleList().some((r) => r.slug === slug) ? slug : '' });
      }
      return pageResponse(def, { path: p });
    });
  }
  for (const [from, to] of Object.entries(LEGACY)) router.get(from, async () => redirect(to, 301));

  router.get('/team/:slug', async (ctx) => {
    const person = data('team').find((x) => slugify(x.name) === ctx.params.slug);
    if (!person) return notFound(ctx);
    const safeExternalUrl = (value) => /^https?:\/\//i.test(String(value || '').trim()) ? String(value).trim() : '';
    const initials = String(person.name || '?').split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
    const image = /^\/images\/[a-zA-Z0-9_./-]+\.(?:jpe?g|png|webp|avif)$/i.test(person.image || '')
      ? `<img class="profile-photo" src="${escapeHtml(encodeURI(person.image))}" alt="Portrait of ${escapeHtml(person.name)}" width="600" height="750" data-fallback="member" data-initials="${escapeHtml(initials)}">`
      : `<span class="profile-photo member-ph" aria-hidden="true">${escapeHtml(initials)}</span>`;
    const paragraphs = String(person.bio || '').split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
    const bio = paragraphs.map((part) => `<p>${escapeHtml(part)}</p>`).join('\n');
    const linkedin = safeExternalUrl(person.linkedin);
    const portfolio = safeExternalUrl(person.portfolio);
    const links = [
      linkedin ? `<a class="icon-link" href="${escapeHtml(linkedin)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(person.name)} on LinkedIn"><i class="fa-brands fa-linkedin-in" aria-hidden="true"></i><span class="sr-only">LinkedIn</span></a>` : '',
      portfolio ? `<a class="btn btn-ghost" href="${escapeHtml(portfolio)}" target="_blank" rel="noopener noreferrer">Visit portfolio <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>` : '',
    ].filter(Boolean).join('');
    const description = (paragraphs[0] || `${person.name} is part of the Xylex Gaming team.`).slice(0, 190);
    return pageResponse({ view: 'team-member', title: `${person.name} | Xylex Gaming`, description }, {
      path: `/team/${slugify(person.name)}`, profileName: person.name, profileRole: person.role,
      profilePhoto: image, profileBio: bio, profileLinks: links,
      ogImage: person.image ? cfg.baseUrl + encodeURI(person.image) : `${cfg.baseUrl}/images/og-card.png`,
    });
  });

  router.get('/games/:slug', async (ctx) => {
    const g = data('games').find((x) => x.slug === ctx.params.slug);
    if (!g) return notFound(ctx);
    const embed = /^https:\/\/www\.youtube\.com\/embed\/[\w-]{6,20}$/.test(g.youtube || '') ? g.youtube.replace('www.youtube.com', 'www.youtube-nocookie.com') : '';
    const trailer = embed
      ? `<div class="trailer"><iframe src="${escapeHtml(embed)}" title="${escapeHtml(g.title)} trailer" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`
      : '';
    const plats = (g.platforms || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('');
    return pageResponse({ view: 'game', title: `${g.title} | Xylex Gaming`, description: g.description }, {
      path: `/games/${g.slug}`, gameTitle: g.title, gameStatus: g.status, gameGenre: g.genre, gameTagline: g.tagline,
      gameDescription: g.description, gameImage: encodeURI(g.image), trailer, platforms: plats,
      ogImage: cfg.baseUrl + encodeURI(g.image),
    });
  });

  router.get('/robots.txt', async () => text(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nDisallow: /account\nSitemap: ${cfg.baseUrl}/sitemap.xml\n`));
  router.get('/sitemap.xml', async () => {
    const urls = [...Object.entries(PAGES).filter(([, d]) => !d.noindex).map(([p]) => p), ...data('games').map((g) => `/games/${g.slug}`), ...data('team').map((person) => `/team/${slugify(person.name)}`)];
    return text(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${cfg.baseUrl}${u === '/' ? '' : u}</loc></url>`).join('\n')}\n</urlset>\n`, 200, 'application/xml; charset=utf-8');
  });
  router.get('/healthz', async () => json(200, { ok: true, storage: store.kind }));

  const notFound = (ctx) => (ctx.isApi
    ? json(404, { error: 'Not found.' })
    : html(render('404', { title: 'Page not found | Xylex Gaming', description: 'This page does not exist.', canonical: cfg.baseUrl, robots: 'noindex', year: new Date().getFullYear(), siteEmail: cfg.site.email, sitePhone: cfg.site.phone, sitePhoneHref: cfg.site.phoneHref, siteAddress: cfg.site.address }), 404));

  /* ---------- request pipeline ---------- */
  async function handle(req, res) {
    const started = Date.now();
    let outcome;
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname.replace(/\/{2,}/g, '/');
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ip = (cfg.trustProxy && xff) || req.socket.remoteAddress || 'unknown';
    const ctx = {
      req, ip, query: url.searchParams, params: {}, session: null, isApi: pathname.startsWith('/api/'),
      body: (opts) => parseBody(req, opts),
    };
    try {
      if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw new HttpError(405, 'Method not allowed.');

      if (req.method !== 'POST') {
        const file = serveStatic(cfg.publicDir, pathname, req, cfg.isProd);
        if (file) { await send(req, res, { ...file, headers: { ...baseHeaders, ...file.headers } }); return; }
      }

      const m = router.match(req.method, pathname);
      if (!m.handler) {
        outcome = m.pathMatched ? json(405, { error: 'Method not allowed.' }) : notFound(ctx);
      } else {
        ctx.params = m.params;
        const needsSession = ctx.isApi || pathname.startsWith('/auth/');
        if (needsSession) ctx.session = await sessions.load(parseCookies(req.headers.cookie));
        else ctx.session = { id: null, data: {}, isNew: true, dirty: false, destroyed: false };

        if (req.method === 'POST') {
          const origin = req.headers.origin;
          if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-site request blocked.');
          if (!sec.csrfOk(ctx.session, req.headers['x-csrf-token'])) throw new HttpError(403, 'Your session expired. Refresh the page and try again.');
        }
        if (ctx.isApi) {
          const g = sec.rateLimit(`api:${ip}`, 300, 60e3);
          if (!g.ok) throw new HttpError(429, 'Too many requests. Slow down and try again shortly.');
        }
        outcome = await m.handler(ctx);
        if (needsSession) {
          const cookie = await sessions.commit(ctx.session);
          if (cookie) outcome.headers = { ...outcome.headers, 'set-cookie': cookie };
        }
      }
    } catch (err) {
      if (err instanceof ValidationError) outcome = json(422, { error: err.message, fields: err.fields });
      else if (err instanceof HttpError) outcome = ctx.isApi || req.method === 'POST' ? json(err.status, { error: err.message }) : text(err.message, err.status);
      else { console.error(`[${new Date().toISOString()}] ${req.method} ${pathname}`, err); outcome = ctx.isApi ? json(500, { error: 'Something went wrong on our side. Try again in a moment.' }) : text('Something went wrong.', 500); }
    }
    outcome.headers = { ...baseHeaders, ...outcome.headers };
    if (!outcome.headers['cache-control']) outcome.headers['cache-control'] = 'no-cache';
    await send(req, res, outcome);
    if (!cfg.isProd) console.log(`${req.method} ${pathname} ${outcome.status} ${Date.now() - started}ms`);
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error('Unhandled', e); if (!res.headersSent) { res.writeHead(500); } res.end(); });
  });
}

module.exports = { createApp };
