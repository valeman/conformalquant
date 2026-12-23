// Institutional NDA Evaluation & Direct Inquiry Endpoint (/api/inquiry)
// Delivers institutional evaluation inquiries directly to SUBMIT_TO_EMAIL (val@valeriy.ai)
// with Reply-To set to the sender's work email.
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { getConfiguredProviders, sendEmailWithFailover } from './_lib/multi_esp_mailer.js';

const ALLOWED_ORIGINS = new Set([
  'https://conformalquant.com',
  'https://www.conformalquant.com',
  'https://conformalfinance.com',
  'https://conformalmarkets.com',
]);

const ALLOWED_TRACKS = new Set([
  'Track 1 — RV-UCF v3 (Tail-Risk & Regime Engine)',
  'Track 2 — SZ-D2 (Algebraic Multi-LLM Router)',
  'Both Tracks (RV-UCF v3 + SZ-D2)',
  'Institutional Advisory / FRTB Validation / Workshop',
]);

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamailblock.com', '10minutemail.com',
  'temp-mail.org', 'tempmail.com', 'yopmail.com', 'sharklasers.com', 'trashmail.com',
  'throwawaymail.com', 'dispostable.com', 'getnada.com', 'maildrop.cc', 'fakeinbox.com',
  'mintemail.com', 'mohmal.com', 'tempail.com', 'burnermail.io',
]);

const ipHits = new Map();
const emailCooldown = new Map();

export function _resetInquiryStateForTests() {
  ipHits.clear();
  emailCooldown.clear();
}

function getFromAddress() {
  return process.env.SUBMIT_FROM_EMAIL || 'ConformalQuant <briefings@conformalquant.com>';
}

function getToAddress() {
  return process.env.SUBMIT_TO_EMAIL || 'val@valeriy.ai';
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.hostname.endsWith('.vercel.app') || u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function hitRateLimit(bucketMap, key, limit, windowMs) {
  const now = Date.now();
  if (bucketMap.size > 4000) bucketMap.clear();
  const list = (bucketMap.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) return true;
  list.push(now);
  bucketMap.set(key, list);
  return false;
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function cleanText(raw, maxLen) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\0\x08\x0B\x0C]/g, '')
    .trim()
    .slice(0, maxLen);
}

function normaliseEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email || email.length > 254 || /[\r\n\0]/.test(email)) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  const domain = email.split('@')[1];
  return { email, domain };
}

async function domainCanReceiveMail(domain) {
  if (process.env.CQ_SKIP_MX_CHECK === '1') return true;
  const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 2500));
  const lookup = async () => {
    try {
      const mx = await dns.resolveMx(domain);
      return Array.isArray(mx) && mx.length > 0;
    } catch (err) {
      if (err && (err.code === 'ENOTFOUND' || err.code === 'ENODATA')) {
        try {
          await dns.resolve4(domain);
          return true;
        } catch {
          return false;
        }
      }
      return 'unknown';
    }
  };
  const result = await Promise.race([lookup(), timeout]);
  return result !== false;
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    if (body.length > 12288) return { tooLarge: true };
    const raw = body.trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return { invalidJson: true };
    }
  }
  if (body && typeof body === 'object') return body;
  return {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed.' });
    return;
  }

  const origin = req.headers.origin || '';
  if (!isAllowedOrigin(origin)) {
    res.status(403).json({ ok: false, error: 'Origin not permitted.' });
    return;
  }

  const body = parseBody(req);
  if (body.tooLarge) {
    res.status(413).json({ ok: false, error: 'Request payload is too large.' });
    return;
  }
  if (body.invalidJson) {
    res.status(400).json({ ok: false, error: 'Malformed JSON body.' });
    return;
  }

  // Honeypot trap: silently accept bot submissions without sending mail
  if (String(body.website || '').trim()) {
    res.status(200).json({
      ok: true,
      message: 'Inquiry received. All NDA evaluation requests are reviewed bilaterally.',
    });
    return;
  }

  const ip = clientIp(req);
  if (hitRateLimit(ipHits, ip, 5, 15 * 60 * 1000)) {
    res.status(429).json({ ok: false, error: 'Too many inquiries from this connection. Please wait 15 minutes.' });
    return;
  }

  const parsed = normaliseEmail(body.email);
  if (!parsed) {
    res.status(400).json({ ok: false, error: 'Please provide a valid work email address.' });
    return;
  }
  const { email, domain } = parsed;

  if (DISPOSABLE_DOMAINS.has(domain)) {
    res.status(400).json({ ok: false, error: 'Please use a permanent institutional or work email address.' });
    return;
  }

  const name = cleanText(body.name, 120);
  const organization = cleanText(body.organization, 160);
  const rawTrack = cleanText(body.track, 120);
  const track = ALLOWED_TRACKS.has(rawTrack) ? rawTrack : 'Track 1 — RV-UCF v3 (Tail-Risk & Regime Engine)';
  const message = cleanText(body.message, 2500);
  const source = cleanText(body.source || 'conformalquant', 80);

  if (name.length < 2) {
    res.status(400).json({ ok: false, error: 'Please provide your name.' });
    return;
  }
  if (organization.length < 2) {
    res.status(400).json({ ok: false, error: 'Please provide your institution or organization.' });
    return;
  }
  if (message.length < 15) {
    res.status(400).json({ ok: false, error: 'Please include a brief summary of your evaluation scope (at least 15 characters).' });
    return;
  }

  const now = Date.now();
  const prevSend = emailCooldown.get(email) || 0;
  if (now - prevSend < 60 * 1000) {
    res.status(429).json({ ok: false, error: 'An inquiry from this address was just submitted. Please wait one minute.' });
    return;
  }

  const mxOk = await domainCanReceiveMail(domain);
  if (!mxOk) {
    res.status(400).json({ ok: false, error: 'That email domain does not appear to accept mail. Please check for typos.' });
    return;
  }

  if (getConfiguredProviders().length === 0) {
    res.status(503).json({
      ok: false,
      error: 'Direct email dispatch is temporarily unavailable. Please reach out via https://valeriy.ai.',
    });
    return;
  }

  const timestampIso = new Date().toISOString();
  const idempotencyKey = createHash('sha256')
    .update(`cq-inquiry:${email}:${track}:${message.slice(0, 120)}:${Math.floor(now / 60000)}`)
    .digest('hex')
    .slice(0, 32);

  const html =
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;color:#0F172A;line-height:1.6">` +
    `<div style="border-top:4px solid #9B2226;border:1px solid #CBD5E1;border-radius:8px;padding:24px 28px;background:#FFFFFF">` +
    `<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9B2226">ConformalQuant &middot; Private NDA Evaluation Inquiry</p>` +
    `<h2 style="margin:0 0 16px;font-family:Georgia,serif;font-size:1.35rem">${esc(track)}</h2>` +
    `<table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:16px">` +
    `<tr><td style="padding:6px 0;color:#475569;width:130px"><strong>Name</strong></td><td style="padding:6px 0">${esc(name)}</td></tr>` +
    `<tr><td style="padding:6px 0;color:#475569"><strong>Work Email</strong></td><td style="padding:6px 0"><a href="mailto:${esc(email)}">${esc(email)}</a></td></tr>` +
    `<tr><td style="padding:6px 0;color:#475569"><strong>Organization</strong></td><td style="padding:6px 0">${esc(organization)}</td></tr>` +
    `<tr><td style="padding:6px 0;color:#475569"><strong>Track</strong></td><td style="padding:6px 0">${esc(track)}</td></tr>` +
    `<tr><td style="padding:6px 0;color:#475569"><strong>Source Page</strong></td><td style="padding:6px 0">${esc(source)}</td></tr>` +
    `<tr><td style="padding:6px 0;color:#475569"><strong>Submitted (UTC)</strong></td><td style="padding:6px 0">${esc(timestampIso)}</td></tr>` +
    `</table>` +
    `<div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;padding:14px 16px;white-space:pre-wrap;font-size:14px">${esc(message)}</div>` +
    `<p style="margin:16px 0 0;font-size:12px;color:#64748B">Reply directly to this email to respond to ${esc(name)} (${esc(email)}).</p>` +
    `</div></div>`;

  const mailRes = await sendEmailWithFailover({
    from: getFromAddress(),
    to: getToAddress(),
    replyTo: email,
    subject: `[ConformalQuant NDA Inquiry] ${track} — ${organization}`,
    html,
    idempotencyKey,
  });

  if (!mailRes.ok) {
    res.status(502).json({
      ok: false,
      error: 'Could not dispatch your inquiry right now. Please try again or contact via https://valeriy.ai.',
    });
    return;
  }

  emailCooldown.set(email, now);
  if (emailCooldown.size > 4000) emailCooldown.clear();

  res.status(200).json({
    ok: true,
    message: 'Inquiry delivered to Valery Manokhin. All NDA evaluations and licensing terms are scoped bilaterally following owner review.',
  });
}
