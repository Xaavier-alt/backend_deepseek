'use strict';

// Run this script from the root of the Xylex Gaming project:
// node apply-team-profiles.js
// It makes a backup before changing existing files and is safe to run twice.

const fs = require('fs');
const path = require('path');

const root = process.cwd();
const firstExisting = (paths) => paths.map((p) => path.join(root, p)).find((p) => fs.existsSync(p));
const backendPath = firstExisting(['src/app.js', 'app.js']);
const frontendPath = path.join(root, 'public/js/app.js');
const cssPath = path.join(root, 'public/css/styles.css');
const companyPath = path.join(root, 'views/pages/company.html');
const templatePath = path.join(root, 'views/pages/team-member.html');

for (const [label, file] of [['backend app.js', backendPath], ['public/js/app.js', frontendPath], ['public/css/styles.css', cssPath], ['views/pages/company.html', companyPath]]) {
  if (!file || !fs.existsSync(file)) throw new Error(`Could not find ${label}. Check that you are running this script from your project root.`);
}

function backup(file) {
  const target = `${file}.team-profiles-backup`;
  if (!fs.existsSync(target)) fs.copyFileSync(file, target);
}
function save(file, content) { backup(file); fs.writeFileSync(file, content, 'utf8'); }

// 1) Server: add safe slug generation, individual profile route and sitemap entries.
let backend = fs.readFileSync(backendPath, 'utf8');
if (!backend.includes("router.get('/team/:slug'")) {
  const importLine = "const { collect, ValidationError, resumeKind, escapeHtml } = require('./validate');";
  if (!backend.includes(importLine)) throw new Error('Could not locate the validate.js import in backend app.js; no server changes were made.');
  backend = backend.replace(importLine, "const { collect, ValidationError, resumeKind, escapeHtml, slugify } = require('./validate');");

  const routeAnchor = "  router.get('/games/:slug', async (ctx) => {";
  if (!backend.includes(routeAnchor)) throw new Error('Could not locate the dynamic games route in backend app.js; no server changes were made.');
  const teamRoute = [
    "  router.get('/team/:slug', async (ctx) => {",
    "    const person = data('team').find((x) => slugify(x.name) === ctx.params.slug);",
    "    if (!person) return notFound(ctx);",
    "    const safeExternalUrl = (value) => /^https?:\\/\\//i.test(String(value || '').trim()) ? String(value).trim() : '';",
    "    const initials = String(person.name || '?').split(/\\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();",
    "    const image = /^\\/images\\/[a-zA-Z0-9_./-]+\\.(?:jpe?g|png|webp|avif)$/i.test(person.image || '')",
    "      ? `<img class=\"profile-photo\" src=\"${escapeHtml(encodeURI(person.image))}\" alt=\"Portrait of ${escapeHtml(person.name)}\" width=\"600\" height=\"750\" data-fallback=\"member\" data-initials=\"${escapeHtml(initials)}\">`",
    "      : `<span class=\"profile-photo member-ph\" aria-hidden=\"true\">${escapeHtml(initials)}</span>`;",
    "    const paragraphs = String(person.bio || '').split(/\\n{2,}/).map((part) => part.trim()).filter(Boolean);",
    "    const bio = paragraphs.map((part) => `<p>${escapeHtml(part)}</p>`).join('\\n');",
    "    const linkedin = safeExternalUrl(person.linkedin);",
    "    const portfolio = safeExternalUrl(person.portfolio);",
    "    const links = [",
    "      linkedin ? `<a class=\"icon-link\" href=\"${escapeHtml(linkedin)}\" target=\"_blank\" rel=\"noopener noreferrer\" aria-label=\"${escapeHtml(person.name)} on LinkedIn\"><i class=\"fa-brands fa-linkedin-in\" aria-hidden=\"true\"></i><span class=\"sr-only\">LinkedIn</span></a>` : '',",
    "      portfolio ? `<a class=\"btn btn-ghost\" href=\"${escapeHtml(portfolio)}\" target=\"_blank\" rel=\"noopener noreferrer\">Visit portfolio <i class=\"fa-solid fa-arrow-up-right-from-square\" aria-hidden=\"true\"></i></a>` : '',",
    "    ].filter(Boolean).join('');",
    "    const description = (paragraphs[0] || `${person.name} is part of the Xylex Gaming team.`).slice(0, 190);",
    "    return pageResponse({ view: 'team-member', title: `${person.name} | Xylex Gaming`, description }, {",
    "      path: `/team/${slugify(person.name)}`, profileName: person.name, profileRole: person.role,",
    "      profilePhoto: image, profileBio: bio, profileLinks: links,",
    "      ogImage: person.image ? cfg.baseUrl + encodeURI(person.image) : `${cfg.baseUrl}/images/og-card.png`,",
    "    });",
    "  });",
    "",
    ""
  ].join('\n');
  backend = backend.replace(routeAnchor, teamRoute + routeAnchor);

  const sitemapOld = "const urls = [...Object.entries(PAGES).filter(([, d]) => !d.noindex).map(([p]) => p), ...data('games').map((g) => `/games/${g.slug}`)];";
  const sitemapNew = "const urls = [...Object.entries(PAGES).filter(([, d]) => !d.noindex).map(([p]) => p), ...data('games').map((g) => `/games/${g.slug}`), ...data('team').map((person) => `/team/${slugify(person.name)}`)];";
  if (!backend.includes(sitemapOld)) throw new Error('Could not locate sitemap URL list in backend app.js.');
  backend = backend.replace(sitemapOld, sitemapNew);
  save(backendPath, backend);
}

// 2) Frontend: fixed-height excerpts link to profiles; no inline expansion handler.
let frontend = fs.readFileSync(frontendPath, 'utf8');
if (!frontend.includes('data-team-profile')) {
  const start = frontend.indexOf('  async function loadTeam() {');
  const end = frontend.indexOf('\n  async function loadJobs()', start);
  if (start < 0 || end < 0) throw new Error('Could not locate loadTeam() in public/js/app.js. No frontend changes were made.');
  const replacement = fs.readFileSync(path.join(__dirname, 'loadTeam-replacement.txt'), 'utf8');
  frontend = frontend.slice(0, start) + replacement + frontend.slice(end);
  save(frontendPath, frontend);
}

// 3) Company section gets a stable anchor for the profile-page breadcrumb.
let company = fs.readFileSync(companyPath, 'utf8');
company = company.replace('<section class="section section-alt">', '<section class="section section-alt" id="team">');
save(companyPath, company);

// 4) Add profile page template and profile/card styling.
const template = `
<section class="page-head profile-page-head">
  <div class="wrap">
    <p class="crumb"><a href="/company#team"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Company</a></p>
    <p class="eyebrow">THE PEOPLE BEHIND XYLEX</p>
    <h1>{{profileName}}</h1>
    <p class="lede profile-role">{{profileRole}}</p>
  </div>
</section>

<section class="section tight">
  <div class="wrap profile-layout">
    <aside class="profile-aside">
      {{{profilePhoto}}}
      {{{profileLinks}}}
    </aside>
    <article class="profile-content">
      <div class="section-head"><h2>About</h2></div>
      <div class="profile-bio">{{{profileBio}}}</div>
      <a class="link-arrow profile-back" href="/company#team"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to the team</a>
    </article>
  </div>
</section>
`;
fs.mkdirSync(path.dirname(templatePath), { recursive: true });
if (!fs.existsSync(templatePath) || !fs.readFileSync(templatePath, 'utf8').includes('profile-layout')) {
  if (fs.existsSync(templatePath)) backup(templatePath);
  fs.writeFileSync(templatePath, template, 'utf8');
}

const cssMarker = '/* ---------- individual team profiles ---------- */';
let css = fs.readFileSync(cssPath, 'utf8');
if (!css.includes(cssMarker)) {
  css += `\n\n${cssMarker}
.member { align-items: stretch; min-height: 100%; }
.member-media { display: block; align-self: start; text-decoration: none; }
.member-media .member-photo { height: auto; }
.member-name-link { color: var(--text); text-decoration: none; }
.member-name-link:hover { color: var(--signal); }
.member-summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; min-height: 6.2em; margin: .65rem 0 .9rem; color: #c3d3c7; font-size: .97rem; }
.member-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; margin-top: auto; }
.member-card-actions .member-links { margin: 0; }
.member-card-actions .icon-link { width: 40px; height: 40px; }
.link-arrow { display: inline-flex; align-items: center; gap: .5rem; font-weight: 600; text-decoration: none; }
.link-arrow:hover { text-decoration: underline; text-underline-offset: .2em; }
.profile-page-head { padding-bottom: 1.5rem; }
.profile-page-head .crumb { margin-bottom: 1.6rem; }
.profile-page-head .eyebrow { color: var(--signal); font-size: .82rem; font-weight: 700; letter-spacing: .14em; margin-bottom: .8rem; }
.profile-role { color: var(--signal); font-weight: 600; margin: .8rem 0 0; }
.profile-layout { display: grid; grid-template-columns: minmax(240px, 360px) minmax(0, 1fr); gap: clamp(2rem, 6vw, 5rem); align-items: start; }
.profile-aside { display: grid; gap: 1rem; }
.profile-photo { display: block; width: 100%; aspect-ratio: 4 / 5; object-fit: cover; object-position: center top; border: 1px solid #2c4a35; border-radius: 10px; background: var(--panel-2); }
.profile-aside .icon-link { width: 48px; height: 48px; }
.profile-aside .btn { justify-self: start; }
.profile-content { min-width: 0; }
.profile-content .section-head { margin-bottom: 1.25rem; }
.profile-bio { max-width: 58rem; }
.profile-bio p { color: #c3d3c7; margin: 0 0 1.2em; line-height: 1.85; }
.profile-bio p:last-child { margin-bottom: 0; }
.profile-back { margin-top: 2rem; }
@media (max-width: 760px) { .profile-layout { grid-template-columns: 1fr; } .profile-aside { grid-template-columns: minmax(0, 320px); } }
`;
  save(cssPath, css);
}

console.log('Team profile pages installed. Existing files have .team-profiles-backup copies.');
console.log('Profiles: /team/joe-ugwu-fortune, /team/agom-joseph, /team/linus-princewill, /team/lawrence-adula');
