'use strict';
// Tiny validation helpers. Every function returns the cleaned value or throws a
// ValidationError whose `fields` map is sent back to the browser.
class ValidationError extends Error {
  constructor(fields) { super('Please check the highlighted fields.'); this.fields = fields; }
}

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;
const clean = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();

function collect(rules, input) {
  const out = {}; const errors = {};
  for (const [key, rule] of Object.entries(rules)) {
    const v = clean(input[key]);
    if (!v) {
      if (rule.required) errors[key] = rule.message || 'This field is required.';
      out[key] = '';
      continue;
    }
    if (rule.max && v.length > rule.max) { errors[key] = `Keep this under ${rule.max} characters.`; continue; }
    if (rule.min && v.length < rule.min) { errors[key] = rule.message || `Use at least ${rule.min} characters.`; continue; }
    if (rule.type === 'email' && !EMAIL.test(v)) { errors[key] = 'Enter a valid email address.'; continue; }
    if (rule.type === 'url') {
      try { const u = new URL(v); if (!/^https?:$/.test(u.protocol)) throw new Error(); } catch { errors[key] = 'Enter a full link starting with https://'; continue; }
    }
    if (rule.oneOf && !rule.oneOf.includes(v)) { errors[key] = 'Choose one of the listed options.'; continue; }
    out[key] = rule.type === 'email' ? v.toLowerCase() : v;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return out;
}

// Verify an uploaded file is really a PDF / DOC / DOCX, not just named like one.
function resumeKind(buf) {
  if (buf.length < 8) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  if (buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return { ext: 'doc', mime: 'application/msword' };
  return null;
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

module.exports = { ValidationError, collect, clean, resumeKind, escapeHtml, slugify };
