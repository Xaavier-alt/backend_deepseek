/* Xylex Gaming - site scripts. No frameworks; each feature runs only on pages that have its markup. */
(() => {
  'use strict';

  /* ---------- helpers ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const imgSrc = (p) => { try { return encodeURI(decodeURI(p)); } catch { return p; } };
  const fmtDate = (iso) => new Date(iso + (iso.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const initials = (n) => String(n || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-/?=&#.%]*$/.test(n) ? n : '/account');

  let csrf = '';
  let me = null; // { user, providers }
  const state = { ready: null };

  async function api(path, { method = 'GET', body, form } = {}) {
    const headers = { accept: 'application/json' };
    let payload;
    if (form) payload = form;
    else if (body) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (method !== 'GET') headers['x-csrf-token'] = csrf;
    const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON error */ }
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.status = res.status; e.fields = data.fields; throw e; }
    return data;
  }

  function toast(msg, bad = false) {
    const box = $('#toasts'); if (!box) return;
    const t = document.createElement('div');
    t.className = `toast${bad ? ' bad' : ''}`; t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  // Broken images fall back to a branded placeholder (CSP forbids inline onerror).
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLImageElement) || el.dataset.failed) return;
    el.dataset.failed = '1';
    if (el.dataset.fallback === 'wordmark') {
      const span = document.createElement('span'); span.className = 'wordmark'; span.textContent = 'XYLEX GAMING';
      el.replaceWith(span);
    } else if (el.dataset.fallback === 'avatar') {
      const span = document.createElement('span'); span.className = 'avatar'; span.textContent = el.dataset.initials || '?';
      el.replaceWith(span);
    } else if (el.dataset.fallback === 'member') {
      const span = document.createElement('span'); span.className = 'member-photo member-ph'; span.setAttribute('aria-hidden', 'true'); span.textContent = el.dataset.initials || '?';
      el.replaceWith(span);
    } else { el.src = '/images/placeholder.svg'; }
  }, true);
  // Images that already failed before this script ran (the logo, for example).
  $$('img').forEach((img) => { if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) img.dispatchEvent(new Event('error')); });

  /* ---------- nav ---------- */
  const toggle = $('.nav-toggle');
  const nav = $('#site-nav');
  if (toggle && nav) {
    const set = (open) => { nav.classList.toggle('open', open); toggle.setAttribute('aria-expanded', String(open)); toggle.firstElementChild.className = open ? 'fa-solid fa-xmark' : 'fa-solid fa-bars'; };
    toggle.addEventListener('click', () => set(!nav.classList.contains('open')));
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
  }
  $$('[data-newsletter-link]').forEach((a) => a.addEventListener('click', (e) => {
    const target = $('#newsletter'); if (!target) return;
    e.preventDefault(); target.scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => $('#nlEmail')?.focus({ preventScroll: true }), 400);
  }));

  /* ---------- session ---------- */
  async function loadSession() {
    try {
      me = await api('/api/me'); csrf = me.csrf;
      const link = $('#authLink');
      if (link && me.user) { link.textContent = 'Account'; link.href = '/account'; }
    } catch { me = { user: null, providers: {} }; }
    return me;
  }
  state.ready = loadSession();

  /* ---------- forms ---------- */
  function clearErrors(form) {
    $$('.field.invalid', form).forEach((f) => f.classList.remove('invalid'));
    $$('[data-err]', form).forEach((p) => { p.textContent = ''; });
  }
  function showErrors(form, fields = {}) {
    for (const [name, msg] of Object.entries(fields)) {
      const p = $(`[data-err="${name}"]`, form);
      if (p) { p.textContent = msg; p.closest('.field')?.classList.add('invalid'); }
    }
    const first = $('.field.invalid input, .field.invalid select, .field.invalid textarea', form);
    first?.focus();
  }
  function checkRequired(form) {
    const fields = {};
    $$('[required]', form).forEach((el) => {
      if (el.type === 'file' ? !el.files.length : !el.value.trim()) fields[el.name] = el.type === 'file' ? 'Attach your CV to continue.' : 'This field is required.';
      else if (el.type === 'email' && !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(el.value.trim())) fields[el.name] = 'Enter a valid email address.';
    });
    return fields;
  }
  function setStatus(el, msg, ok) {
    if (!el) return; el.textContent = msg || ''; el.classList.toggle('ok', !!ok); el.classList.toggle('bad', !ok && !!msg);
  }

  async function handleForm(form, { url, multipart = false, statusEl, button, onSuccess }) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearErrors(form); setStatus(statusEl, '');
      const local = checkRequired(form);
      if (Object.keys(local).length) { showErrors(form, local); setStatus(statusEl, 'Check the highlighted fields.', false); return; }
      const btn = button || $('button[type=submit]', form);
      const label = btn.textContent; btn.disabled = true; btn.textContent = 'Sending...';
      try {
        await state.ready;
        const data = multipart ? await api(url, { method: 'POST', form: new FormData(form) }) : await api(url, { method: 'POST', body: Object.fromEntries(new FormData(form)) });
        await onSuccess(data);
      } catch (err) {
        if (err.fields) showErrors(form, err.fields);
        setStatus(statusEl, err.message, false);
      } finally { btn.disabled = false; btn.textContent = label; }
    });
  }

  /* ---------- newsletter ---------- */
  const nl = $('#newsletterForm');
  if (nl) {
    const note = $('#nlNote');
    nl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('#nlEmail').value.trim();
      note.className = 'form-note';
      if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) { note.textContent = 'Enter a valid email address.'; note.classList.add('bad'); return; }
      const btn = $('button', nl); btn.disabled = true;
      try {
        await state.ready;
        const r = await api('/api/newsletter', { method: 'POST', body: { email, website: nl.website.value, source: document.body.dataset.page } });
        note.textContent = r.message; note.classList.add('ok'); nl.reset();
      } catch (err) { note.textContent = err.message; note.classList.add('bad'); } finally { btn.disabled = false; }
    });
  }

  /* ---------- games / trailer ---------- */
  const trailerDialog = $('#trailerDialog');
  const trailerBox = $('#trailerBox');
  function openTrailer(url, title) {
    if (!trailerDialog || !/^https:\/\/www\.youtube\.com\/embed\/[\w-]{6,20}$/.test(url)) return;
    const src = url.replace('www.youtube.com', 'www.youtube-nocookie.com') + '?autoplay=1&rel=0';
    trailerBox.innerHTML = `<iframe src="${esc(src)}" title="${esc(title)} trailer" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    trailerDialog.showModal();
  }
  if (trailerDialog) {
    const close = () => { trailerDialog.close(); };
    trailerDialog.addEventListener('close', () => { trailerBox.innerHTML = ''; });
    trailerDialog.addEventListener('click', (e) => { if (e.target === trailerDialog || e.target.closest('[data-close]')) close(); });
  }
  const frameHtml = (g, extra = '') => `<span class="frame"><img src="${esc(imgSrc(g.image))}" alt="Key art for ${esc(g.title)}" width="1200" height="675" loading="lazy">${extra}<span class="c c-tl"></span><span class="c c-tr"></span><span class="c c-bl"></span><span class="c c-br"></span></span>`;

  async function loadGames() {
    const list = $('#gameList'); const spot = $('#spotlight');
    if (!list && !spot) return;
    let games;
    try { games = await api('/api/games'); } catch { if (list) list.innerHTML = '<p class="muted">We could not load the games right now. Refresh to try again.</p>'; return; }
    if (spot && games[0]) {
      const g = games[0];
      spot.innerHTML = `<a class="spotlight" href="/games/${esc(g.slug)}" aria-label="${esc(g.title)}, ${esc(g.status)}">${frameHtml(g).replace('loading="lazy"', 'fetchpriority="high"')}<span class="spotlight-cap"><strong>${esc(g.title)}</strong><span class="chip">${esc(g.status)}</span></span></a>`;
    }
    if (list) {
      const limit = Number(list.dataset.limit) || games.length;
      list.innerHTML = games.slice(0, limit).map((g) => `
        <article class="game-row">
          <a class="game-art" href="/games/${esc(g.slug)}" tabindex="-1" aria-hidden="true">${frameHtml(g)}</a>
          <div class="game-info">
            <span class="chip">${esc(g.status)}</span>
            <h3><a href="/games/${esc(g.slug)}">${esc(g.title)}</a></h3>
            <p class="tagline">${esc(g.tagline)}</p>
            <p>${esc(g.description)}</p>
            <div class="game-actions">
              <button class="btn btn-solid" type="button" data-trailer="${esc(g.youtube)}" data-title="${esc(g.title)}"><i class="fa-solid fa-play" aria-hidden="true"></i> Watch trailer</button>
              <a class="btn btn-ghost" href="/games/${esc(g.slug)}">Details</a>
            </div>
            <p class="platforms">${esc((g.platforms || []).join(', '))}</p>
          </div>
        </article>`).join('');
      list.addEventListener('click', (e) => { const b = e.target.closest('[data-trailer]'); if (b) openTrailer(b.dataset.trailer, b.dataset.title); });
    }
  }

  async function loadTech() {
    const el = $('#techList'); if (!el) return;
    try {
      const items = await api('/api/technology');
      el.innerHTML = items.map((t) => `<li><span class="tech-icon">${t.image ? `<img src="${esc(imgSrc(t.image))}" alt="" width="32" height="32" loading="lazy">` : `<i class="${esc(t.icon)}" aria-hidden="true"></i>`}</span><div><h3>${esc(t.title)}</h3><p>${esc(t.description)}</p></div></li>`).join('');
    } catch { el.innerHTML = '<li class="muted">Technology details are unavailable right now.</li>'; }
  }

  async function loadNews() {
    const el = $('#newsList'); if (!el) return;
    try {
      let items = await api('/api/news');
      if (el.dataset.limit) items = items.slice(0, Number(el.dataset.limit));
      el.innerHTML = items.map((n) => `
        <article class="news-item">
          <div class="news-media">${n.images.map((s) => `<img src="${esc(imgSrc(s))}" alt="" loading="lazy" width="800" height="450">`).join('')}</div>
          <div class="news-body"><time datetime="${esc(n.date)}">${esc(fmtDate(n.date))}</time><h3>${esc(n.title)}</h3><p>${esc(n.summary)}</p></div>
        </article>`).join('');
    } catch { el.innerHTML = '<p class="muted">News could not be loaded. Refresh to try again.</p>'; }
  }

 
/* ---------- team ---------- */
// Team cards link to dedicated server-rendered profile pages.
async function loadTeam() {
  const el = $('#teamList');
  if (!el) return;

  const safeUrl = (u) =>
    /^https?:\/\//i.test(String(u || '')) ? String(u) : '';

  const slug = (name) =>
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

  try {
    const people = await api('/api/team');

    el.innerHTML = people.map((p) => {
      const summary = String(p.bio || '').replace(/\s+/g, ' ').trim();
      const excerpt = summary.length > 230
        ? `${summary.slice(0, 227).trimEnd()}…`
        : summary;

      const ini = initials(p.name);

      const photo = p.image
        ? `<img class="member-photo"
            src="${esc(imgSrc(p.image))}"
            alt="Photo of ${esc(p.name)}"
            width="400"
            height="500"
            loading="lazy"
            data-fallback="member"
            data-initials="${esc(ini)}">`
        : `<span class="member-photo member-ph" aria-hidden="true">${esc(ini)}</span>`;

      const profileUrl = `/team/${esc(p.slug || slug(p.name))}`;

      const linkedin = safeUrl(p.linkedin);
      const portfolio = safeUrl(p.portfolio);

      const links = [
        linkedin
          ? `<a class="icon-link" href="${esc(linkedin)}"
              target="_blank" rel="noopener noreferrer"
              aria-label="${esc(p.name)} on LinkedIn">
              <i class="fa-brands fa-linkedin-in" aria-hidden="true"></i>
            </a>`
          : '',
        portfolio
          ? `<a class="link-arrow" href="${esc(portfolio)}"
              target="_blank" rel="noopener noreferrer">
              Full portfolio
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
            </a>`
          : ''
      ].filter(Boolean).join('');

      return `
        <article class="member" data-member>
          <a class="member-media"
             href="${profileUrl}"
             aria-label="View ${esc(p.name)}'s full profile">
            ${photo}
          </a>

          <div class="member-body">
            <h3>
              <a class="member-name-link" href="${profileUrl}">
                ${esc(p.name)}
              </a>
            </h3>

            <p class="role">${esc(p.role)}</p>

            <p class="member-summary">${esc(excerpt)}</p>

            <div class="member-card-actions">
              <a class="link-arrow" href="${profileUrl}">
                See More
                <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
              </a>

              ${links ? `<div class="member-links">${links}</div>` : ''}
            </div>
          </div>
        </article>`;
    }).join('');

  } catch {
    el.innerHTML =
      '<p class="muted">Team details are unavailable right now.</p>';
  }
}



  async function loadJobs() {
    const el = $('#jobList'); if (!el) return;
    try {
      const depts = await api('/api/jobs');
      el.innerHTML = depts.map((d, i) => `
        <details class="dept"${i === 0 ? ' open' : ''}>
          <summary><i class="${esc(d.icon)} dept-icon" aria-hidden="true"></i>${esc(d.department)}<span class="count">${d.roles.length} ${d.roles.length === 1 ? 'role' : 'roles'}</span><i class="fa-solid fa-chevron-down caret" aria-hidden="true"></i></summary>
          <ul class="roles">${d.roles.map((r) => `<li><a href="/apply?position=${esc(r.slug)}"><span><strong>${esc(r.title)}</strong><span>${esc(r.summary)}</span></span><i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a></li>`).join('')}</ul>
        </details>`).join('');
    } catch { el.innerHTML = '<p class="muted">Roles could not be loaded. Email us at xylexgaminginc@gmail.com.</p>'; }
  }

  async function loadFaq() {
    const el = $('#faqList'); if (!el) return;
    try {
      const items = await api('/api/faq');
      el.innerHTML = items.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('');
    } catch { el.innerHTML = '<p class="muted">Questions could not be loaded. Use the form below.</p>'; }
  }

  /* ---------- apply ---------- */
  const applyForm = $('#applyForm');
  if (applyForm) {
    (async () => {
      const sel = $('#position');
      try {
        const depts = await api('/api/jobs');
        sel.innerHTML = '<option value="">Choose a role</option>' + depts.map((d) => `<optgroup label="${esc(d.department)}">${d.roles.map((r) => `<option value="${esc(r.slug)}">${esc(r.title)}</option>`).join('')}</optgroup>`).join('') + '<option value="general">General application</option>';
        sel.value = applyForm.dataset.preselect || '';
      } catch { sel.innerHTML = '<option value="general">General application</option>'; }
      await state.ready;
      if (me?.user) { const [first, ...rest] = me.user.name.split(' '); if (!$('#firstName').value) $('#firstName').value = first || ''; if (!$('#lastName').value) $('#lastName').value = rest.join(' '); if (!$('#email').value) $('#email').value = me.user.email; }
    })();
    handleForm(applyForm, {
      url: '/api/applications', multipart: true, statusEl: $('#applyStatus'),
      onSuccess: (r) => { applyForm.reset(); setStatus($('#applyStatus'), r.message, true); toast('Application sent.'); $('#applyStatus').scrollIntoView({ behavior: 'smooth', block: 'center' }); },
    });
  }

  /* ---------- support ---------- */
  const contactForm = $('#contactForm');
  if (contactForm) handleForm(contactForm, { url: '/api/contact', statusEl: $('#contactStatus'), onSuccess: (r) => { contactForm.reset(); setStatus($('#contactStatus'), r.message, true); toast('Message sent.'); } });

  /* ---------- sign in / create account ---------- */
  const panelIn = $('#panelIn');
  if (panelIn) {
    const panelUp = $('#panelUp'); const tabIn = $('#tabIn'); const tabUp = $('#tabUp'); const banner = $('#authBanner');
    const params = new URLSearchParams(location.search);
    const next = safeNext(params.get('next'));
    const show = (up) => {
      panelIn.hidden = up; panelUp.hidden = !up;
      tabIn.setAttribute('aria-selected', String(!up)); tabUp.setAttribute('aria-selected', String(up));
    };
    tabIn.addEventListener('click', () => show(false));
    tabUp.addEventListener('click', () => show(true));
    if (params.get('mode') === 'signup') show(true);
    const messages = {
      provider_unavailable: 'That sign-in option is not available yet. Use email instead.',
      cancelled: 'Sign-in was cancelled. You can try again.',
      state: 'That sign-in link expired. Start again.',
      failed: 'We could not finish signing you in. Try again, or use email.',
      email: 'That account did not share a verified email address, so we could not sign you in.',
    };
    if (params.get('error')) { banner.textContent = messages[params.get('error')] || 'Sign-in failed. Try again.'; banner.className = 'form-status bad'; }

    state.ready.then(() => {
      if (me.user) { location.replace(next); return; }
      const wrap = $('#providers');
      for (const [name, on] of Object.entries(me.providers || {})) {
        const b = $(`#${name}Btn`);
        if (on && b) { b.hidden = false; b.href = `/auth/${name}?next=${encodeURIComponent(next)}`; wrap.hidden = false; }
      }
    });
    const done = (r) => { csrf = r.csrf; location.assign(next); };
    handleForm(panelIn, { url: '/api/auth/login', statusEl: $('[data-status]', panelIn), onSuccess: done });
    handleForm(panelUp, { url: '/api/auth/register', statusEl: $('[data-status]', panelUp), onSuccess: done });
  }

  /* ---------- account ---------- */
  const accountView = $('#accountView');
  if (accountView) {
    state.ready.then(() => {
      const u = me.user;
      if (!u) { location.replace('/signin?next=/account'); return; }
      const avatar = u.avatar ? `<img class="avatar" src="${esc(u.avatar)}" alt="" width="72" height="72" referrerpolicy="no-referrer" data-fallback="avatar" data-initials="${esc(initials(u.name))}">` : `<span class="avatar">${esc(initials(u.name))}</span>`;
      accountView.innerHTML = `
        <div class="account-head">${avatar}<div><h2>${esc(u.name)}</h2><p class="muted flush">${esc(u.email)}</p></div></div>
        <form class="panel form" id="profileForm" novalidate>
          <h3>Display name</h3>
          <div class="field"><label class="sr-only" for="pName">Display name</label><input id="pName" name="name" value="${esc(u.name)}" autocomplete="name" required><p class="err" data-err="name"></p></div>
          <p class="form-status" id="profileStatus" role="status"></p>
          <div><button class="btn btn-solid" type="submit">Save name</button></div>
        </form>
        <div class="panel">
          <h3>Sign-in methods</h3>
          <p class="muted flush">${[u.hasPassword ? 'Email and password' : '', ...u.providers.map((p) => p[0].toUpperCase() + p.slice(1))].filter(Boolean).map(esc).join(', ') || 'Email'}</p>
        </div>
        <div class="actions flush">
          ${u.role === 'admin' ? '<a class="btn btn-ghost" href="/admin">Open admin</a>' : ''}
          <button class="btn btn-ghost" id="signOut" type="button">Sign out</button>
        </div>`;
      handleForm($('#profileForm'), { url: '/api/account/profile', statusEl: $('#profileStatus'), onSuccess: () => setStatus($('#profileStatus'), 'Saved.', true) });
      $('#signOut').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST' }); } finally { location.assign('/'); } });
    });
  }

  /* ---------- admin ---------- */
  const adminApp = $('#adminApp');
  if (adminApp) {
    const gate = $('#adminGate'); const table = $('#adminTable'); const csv = $('#csvLink');
    const cols = {
      applications: [['createdAt', 'Received'], ['name', 'Name'], ['email', 'Email'], ['positionTitle', 'Role'], ['experience', 'Experience'], ['portfolio', 'Portfolio'], ['coverLetter', 'Cover letter'], ['resume', 'CV']],
      messages: [['createdAt', 'Received'], ['name', 'Name'], ['email', 'Email'], ['topic', 'Topic'], ['message', 'Message']],
      subscribers: [['createdAt', 'Joined'], ['email', 'Email'], ['source', 'Source']],
    };
    const cell = (tab, key, r) => {
      if (key === 'createdAt') return esc(new Date(r.createdAt).toLocaleString('en-GB'));
      if (key === 'name') return esc(r.name || `${r.firstName} ${r.lastName}`);
      if (key === 'resume') return `<a href="/api/admin/applications/${esc(r._id)}/resume">Download</a>`;
      if (key === 'portfolio') return r.portfolio ? `<a href="${esc(r.portfolio)}" target="_blank" rel="noopener noreferrer">Open</a>` : '';
      if (key === 'coverLetter' || key === 'message') return `<div class="clip">${esc(r[key])}</div>`;
      return esc(r[key] ?? '');
    };
    async function loadTab(tab) {
      $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      csv.href = `/api/admin/${tab}?format=csv`;
      table.innerHTML = '<p class="muted pad">Loading...</p>';
      try {
        const { rows } = await api(`/api/admin/${tab}`);
        table.innerHTML = rows.length ? `<table><thead><tr>${cols[tab].map(([, h]) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols[tab].map(([k]) => `<td>${cell(tab, k, r)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p class="muted pad">Nothing here yet.</p>';
      } catch (e) { table.innerHTML = `<p class="muted pad">${esc(e.message)}</p>`; }
    }
    state.ready.then(() => {
      if (!me.user) { gate.innerHTML = 'Sign in with an admin account to continue. <a href="/signin?next=/admin">Sign in</a>'; return; }
      if (me.user.role !== 'admin') { gate.textContent = 'This account does not have admin access.'; return; }
      gate.hidden = true; adminApp.hidden = false;
      $$('[data-tab]').forEach((b) => b.addEventListener('click', () => loadTab(b.dataset.tab)));
      loadTab('applications');
    });
  }

  /* ---------- go ---------- */
  loadGames(); loadTech(); loadNews(); loadTeam(); loadJobs(); loadFaq();
})();