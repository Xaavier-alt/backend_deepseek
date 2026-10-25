'use strict';
const fs = require('fs');
const path = require('path');
const { escapeHtml } = require('./validate');

module.exports = function makeRenderer(cfg) {
  const cache = new Map();
  const read = (name) => {
    if (cfg.isProd && cache.has(name)) return cache.get(name);
    const txt = fs.readFileSync(path.join(cfg.viewsDir, name), 'utf8');
    if (cfg.isProd) cache.set(name, txt);
    return txt;
  };
  // {{name}} is HTML-escaped, {{{name}}} is inserted as-is. Single pass, so
  // inserted values are never re-interpreted as template code.
  const fill = (tpl, vars) => tpl.replace(/\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g, (_, raw, esc) => {
    if (raw) return vars[raw] ?? '';
    return escapeHtml(vars[esc] ?? '');
  });

  return function render(view, vars = {}) {
    const base = {
      description: 'Xylex Gaming builds action, adventure and vehicular combat games.',
      page: view,
      canonical: cfg.baseUrl + '/',
      robots: 'index, follow',
      ogImage: `${cfg.baseUrl}/images/og-card.png`,
      ...vars,
    };
    return fill(read('layout.html'), {
      ...base,
      header: fill(read('partials/header.html'), base),
      footer: fill(read('partials/footer.html'), base),
      content: fill(read(`pages/${view}.html`), base),
    });
  };
};
