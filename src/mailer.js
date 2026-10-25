'use strict';
// Optional email notifications through the Resend HTTP API.
// Set RESEND_API_KEY and NOTIFY_EMAIL to turn it on. Everything is stored in the
// database either way, so a failed email never loses a submission.
module.exports = function makeMailer(cfg) {
  const enabled = !!(cfg.resendKey && cfg.notifyEmail);
  return {
    enabled,
    async notify(subject, lines, attachments = []) {
      if (!enabled) return false;
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: `Bearer ${cfg.resendKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            from: cfg.mailFrom,
            to: [cfg.notifyEmail],
            subject,
            text: lines.join('\n'),
            attachments: attachments.map((a) => ({ filename: a.filename, content: a.data.toString('base64') })),
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) console.error('Mail notify failed:', res.status);
        return res.ok;
      } catch (e) {
        console.error('Mail notify error:', e.message);
        return false;
      }
    },
  };
};
