'use strict';
// Small, dependency-free HTTP helpers: routing, body parsing, static files.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.woff2': 'font/woff2',
  '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json',
};
const COMPRESSIBLE = /^(text\/|application\/(json|xml|javascript)|image\/svg)/;

/* ---------- response builders (handlers return these) ---------- */
const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': MIME['.json'], ...headers }, body: JSON.stringify(body) });
const html = (body, status = 200, headers = {}) => ({ status, headers: { 'content-type': MIME['.html'], ...headers }, body });
const text = (body, status = 200, type = 'text/plain; charset=utf-8', headers = {}) => ({ status, headers: { 'content-type': type, ...headers }, body });
const redirect = (location, status = 302) => ({ status, headers: { location }, body: '' });
const raw = (status, buf, headers) => ({ status, headers, body: buf });

/* ---------- router ---------- */
class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/\/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, rx, keys, handler });
  }
  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.rx.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
      const params = {};
      r.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; } });
      return { handler: r.handler, params };
    }
    return { pathMatched };
  }
}

/* ---------- request helpers ---------- */
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) { req.resume(); return reject(new HttpError(413, 'That upload is too big. Keep your CV under 5 MB.')); }
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { req.destroy(); return reject(new HttpError(413, 'That upload is too big. Keep your CV under 5 MB.')); }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function parseMultipart(buf, boundary) {
  const fields = {}; const files = [];
  const delim = Buffer.from(`--${boundary}`);
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    const start = pos + delim.length;
    if (buf.subarray(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(delim, start);
    if (next === -1) throw new HttpError(400, 'Malformed upload.');
    const part = buf.subarray(start + 2, next - 2);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd === -1) throw new HttpError(400, 'Malformed upload.');
    const head = part.subarray(0, headEnd).toString('utf8');
    const data = part.subarray(headEnd + 4);
    const name = /name="([^"]*)"/i.exec(head);
    if (name) {
      const filename = /filename="([^"]*)"/i.exec(head);
      const type = /content-type:\s*([^\r\n]+)/i.exec(head);
      if (filename) files.push({ field: name[1], filename: path.basename(filename[1]), type: type ? type[1].trim() : '', data });
      else fields[name[1]] = data.toString('utf8');
    }
    pos = next;
  }
  return { fields, files };
}

async function parseBody(req, { limit = 64 * 1024 } = {}) {
  const type = String(req.headers['content-type'] || '');
  const buf = await readBody(req, limit);
  if (type.startsWith('application/json')) {
    try { return { fields: JSON.parse(buf.toString('utf8') || '{}'), files: [] }; } catch { throw new HttpError(400, 'Invalid JSON.'); }
  }
  if (type.startsWith('multipart/form-data')) {
    const b = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
    if (!b) throw new HttpError(400, 'Malformed upload.');
    return parseMultipart(buf, b[1] || b[2]);
  }
  if (type.startsWith('application/x-www-form-urlencoded')) {
    return { fields: Object.fromEntries(new URLSearchParams(buf.toString('utf8'))), files: [] };
  }
  if (!buf.length) return { fields: {}, files: [] };
  throw new HttpError(415, 'Unsupported content type.');
}

/* ---------- sending ---------- */
async function send(req, res, r) {
  const headers = { ...r.headers };
  let body = r.body ?? '';
  const ctype = String(headers['content-type'] || '');
  const ae = String(req.headers['accept-encoding'] || '');
  if (COMPRESSIBLE.test(ctype) && Buffer.byteLength(body) > 1024 && /\bgzip\b/.test(ae) && !headers['content-encoding']) {
    body = await new Promise((ok, no) => zlib.gzip(body, (e, b) => (e ? no(e) : ok(b))));
    headers['content-encoding'] = 'gzip';
    headers.vary = headers.vary ? `${headers.vary}, Accept-Encoding` : 'Accept-Encoding';
  }
  headers['content-length'] = Buffer.byteLength(body);
  res.writeHead(r.status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/* ---------- static files ---------- */
function serveStatic(root, pathname, req, isProd) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel.includes('\0')) return null;
  const file = path.join(root, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const base = path.basename(file);
  if (base.startsWith('.')) return null; // never serve dotfiles
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext];
  if (!type) return null;
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'content-type': type,
    etag,
    'last-modified': stat.mtime.toUTCString(),
    'cache-control': isProd ? (ext === '.html' ? 'no-cache' : 'public, max-age=3600') : 'no-cache',
  };
  if (req.headers['if-none-match'] === etag) return { status: 304, headers, body: '' };
  return { status: 200, headers, body: fs.readFileSync(file) };
}

/* ---------- misc ---------- */
const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

module.exports = { Router, HttpError, json, html, text, redirect, raw, parseBody, parseCookies, send, serveStatic, randomToken, MIME };
