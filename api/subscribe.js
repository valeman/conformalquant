// First-Party Institutional Research Briefing Registration (/api/subscribe)
// Uses 4-ESP Circuit-Breaker Mailer (Resend -> Postmark -> SMTP2GO -> Brevo).
// Research notifications only; zero recurring-cadence obligations.
import { createHash } from 'node:crypto';
import { getConfiguredProviders, sendEmailWithFailover } from './_lib/multi_esp_mailer.js';

const FROM = process.env.SUBMIT_FROM_EMAIL || 'ConformalQuant <briefings@conformalquant.com>';
const TO = process.env.SUBMIT_TO_EMAIL || 'val@valeriy.ai';

const ALLOWED_ORIGINS = new Set([
  'https://conformalquant.com',
  'https://www.conformalquant.com',
  'https://conformalfinance.com',
  'https://conformalmarkets.com',
]);

const hits = new Map();

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip) {
  const now = Date.now();
  if (hits.size > 3000) hits.clear();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  if (list.length >= 5) return true;
  list.push(now);
  hits.set(ip, list);
  return false;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed.' });
  }

  const origin = req.headers.origin || '';
  if (origin && !ALLOWED_ORIGINS.has(origin) && !origin.endsWith('.vercel.app')) {
    return res.status(403).json({ ok: false, error: 'Forbidden origin.' });
  }

  let body = {};
  try {
    if (typeof req.body === 'string') {
      if (req.body.length > 4096) {
        return res.status(413).json({ ok: false, error: 'Payload too large.' });
      }
      body = JSON.parse(req.body || '{}');
    } else {
      body = req.body || {};
    }
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid JSON payload.' });
  }

  // Honeypot anti-spam trap (silently accept to waste bot cycles)
  if (String(body.website || '').trim()) {
    return res.status(200).json({ ok: true, message: 'Registration received.' });
  }

  const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
  const role = String(body.role || '').trim().slice(0, 100);
  const org = String(body.organization || '').trim().slice(0, 120);
  const source = String(body.source || 'home_register').trim().slice(0, 60);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
  }
  if (isRateLimited(clientIp(req))) {
    return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute and try again.' });
  }

  const subHash = createHash('sha256').update(email + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 12).toUpperCase();
  const country = String(req.headers['x-vercel-ip-country'] || '').slice(0, 8) || null;

  console.log('[CQ_SUBSCRIBE] ' + JSON.stringify({
    sub_hash: subHash,
    ts_utc: new Date().toISOString(),
    source,
    role: role || null,
    org_present: Boolean(org),
    country,
  }));

  const providers = getConfiguredProviders();
  if (providers.length > 0) {
    // 1. Notify ConformalQuant maintainer
    await sendEmailWithFailover({
      from: FROM,
      to: [TO],
      replyTo: email,
      subject: `[ConformalQuant] New Research Registration (${subHash})`,
      idempotencyKey: `cq-sub-admin-${subHash}-${Math.floor(Date.now() / 86400000)}`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:560px;line-height:1.6;color:#0F172A">
        <h3 style="margin:0 0 8px;color:#9B2226">New ConformalQuant Research Registration</h3>
        <p style="margin:0;font-size:14px"><strong>Email:</strong> ${esc(email)}<br>
        <strong>Role / Desk:</strong> ${esc(role || 'Not specified')}<br>
        <strong>Organization:</strong> ${esc(org || 'Not specified')}<br>
        <strong>Source:</strong> ${esc(source)} &middot; <strong>Country:</strong> ${esc(country || 'n/a')}</p>
      </div>`,
    }).catch(() => {});

    // 2. Clean, zero-obligation confirmation to subscriber
    await sendEmailWithFailover({
      from: FROM,
      to: [email],
      subject: 'Confirmed: ConformalQuant Research Briefings & Release Notifications',
      idempotencyKey: `cq-sub-welcome-${subHash}-${Math.floor(Date.now() / 86400000)}`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:600px;line-height:1.65;color:#0F172A">
        <h2 style="margin:0 0 10px;color:#0F172A">Registration Confirmed &mdash; ConformalQuant</h2>
        <p style="font-size:14px">Thank you for registering with <strong>ConformalQuant</strong>. You will receive occasional notifications when new formally verified research notes, Lean&nbsp;4 proofs, or open-source releases publish.</p>
        <p style="font-size:14px;margin-top:14px">
          &bull; <a href="https://conformalquant.com/assets/institutional_brief_rotfeld_ermoliev.pdf">1-Page Institutional Executive Brief (PDF)</a><br>
          &bull; <a href="https://conformalquant.com/lean4-proofs">Lean 4.35.0 Machine-Checked Proof Registry (10/10 Theorems)</a><br>
          &bull; <a href="https://conformalquant.com/guides/conformal-prediction-in-finance">Guide: Conformal Prediction in Finance</a><br>
          &bull; <a href="https://valeriy.ai/books/conformal-prediction-for-finance/">Book: Conformal Prediction for Finance (Valery Manokhin, PhD, MBA, CQF)</a>
        </p>
        <p style="font-size:12px;color:#64748B;margin-top:18px">Quantitative research notifications only; not investment advice. Reply &ldquo;unsubscribe&rdquo; at any time to be removed immediately. Copyright &copy; 2026 Valery Manokhin.</p>
      </div>`,
    }).catch(() => {});
  }

  return res.status(200).json({
    ok: true,
    ref: subHash,
    message: 'Registered! You are on the ConformalQuant research briefing list.',
  });
}
