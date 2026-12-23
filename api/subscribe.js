// Two-Step 6-Digit Email Code Verification & Institutional Research Registration (/api/subscribe)
// Uses 4-ESP Circuit-Breaker Mailer (Resend -> Postmark -> SMTP2GO -> Brevo).
// Flow:
//   Step 1: POST { action: "request", email, role, organization, source }
//           -> Validates email + MX record + disposable-domain block + rate limits
//           -> Emails a 6-digit code (valid 10 min) and returns stateless HMAC challenge_token
//   Step 2: POST { action: "verify", email, code, challenge_token }
//           -> Verifies 6-digit code (timing-safe, max 5 wrong tries, single-use replay guard)
//           -> Persists to Resend Contacts (if configured), alerts maintainer, sends confirmation email
//   Unsubscribe: GET/POST /api/subscribe?u=<signed_token> (RFC 8058 one-click + human button)
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import { getConfiguredProviders, getSigningSecret, sendEmailWithFailover } from './_lib/multi_esp_mailer.js';

const SITE = 'https://conformalquant.com';
const CODE_TTL_MS = 10 * 60 * 1000;
const REQUEST_GAP_MS = 45 * 1000;
const LOCK_MINUTES = 30;
const MAX_WRONG_TRIES = 5;

const CONSENT_TEXT =
  'ConformalQuant Research Briefings: occasional notices when new verified research notes, Lean 4 proofs, or open-source releases publish. Confirmed by 6-digit email verification code; unsubscribe anytime.';

const ALLOWED_ORIGINS = new Set([
  'https://conformalquant.com',
  'https://www.conformalquant.com',
  'https://conformalfinance.com',
  'https://conformalmarkets.com',
]);

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamailblock.com', '10minutemail.com',
  'temp-mail.org', 'tempmail.com', 'yopmail.com', 'sharklasers.com', 'trashmail.com',
  'throwawaymail.com', 'dispostable.com', 'getnada.com', 'maildrop.cc', 'fakeinbox.com',
  'mintemail.com', 'mohmal.com', 'tempail.com', 'burnermail.io',
]);

const ipRequestHits = new Map();
const ipVerifyHits = new Map();
const emailLastSent = new Map();
const emailWrongTries = new Map();
const usedNonces = new Map();

export function _resetSubscribeStateForTests() {
  ipRequestHits.clear();
  ipVerifyHits.clear();
  emailLastSent.clear();
  emailWrongTries.clear();
  usedNonces.clear();
}

function getFromAddress() {
  return process.env.SUBMIT_FROM_EMAIL || 'ConformalQuant <briefings@conformalquant.com>';
}

function getToAddress() {
  return process.env.SUBMIT_TO_EMAIL || 'val@valeriy.ai';
}

function getOtpSecret() {
  return (
    process.env.CQ_SIGNING_SECRET ||
    getSigningSecret() ||
    process.env.VERCEL_PROJECT_ID ||
    ''
  );
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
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

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

function deriveKey(secret, purpose) {
  return createHash('sha256').update(`conformalquant-subscribe-v2:${purpose}:${secret}`).digest();
}

function computeCodeHash(secret, email, nonce, code) {
  return createHmac('sha256', deriveKey(secret, 'otp-code'))
    .update(`${email}|${nonce}|${code}`)
    .digest('base64url');
}

function signPayload(secret, purpose, obj) {
  const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sig = createHmac('sha256', deriveKey(secret, purpose)).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedPayload(secret, purpose, token) {
  if (typeof token !== 'string' || token.length > 2400 || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = createHmac('sha256', deriveKey(secret, purpose)).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function pruneExpiredNonces() {
  const now = Date.now();
  if (usedNonces.size < 2000) return;
  for (const [k, exp] of usedNonces.entries()) {
    if (exp <= now) usedNonces.delete(k);
  }
}

function sendHtml(res, status, title, bodyHtml) {
  res.status(status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} &mdash; ConformalQuant</title></head>` +
    `<body style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:64px auto;padding:0 20px;line-height:1.65;color:#0F172A;background:#F8FAFC">` +
    `<div style="background:#FFFFFF;border:1px solid #CBD5E1;border-top:4px solid #9B2226;border-radius:8px;padding:28px 30px">` +
    `<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9B2226">ConformalQuant</p>` +
    `<h1 style="margin:0 0 12px;font-family:Georgia,serif;font-size:1.55rem">${esc(title)}</h1>${bodyHtml}` +
    `<p style="margin-top:24px;font-size:14px"><a href="/" style="color:#9B2226;font-weight:600">&larr; Return to conformalquant.com</a></p>` +
    `</div></body></html>`
  );
}

async function addResendContact(email, role, org, source) {
  const key = process.env.RESEND_API_KEY || process.env.RESEND_SUBSCRIBE_API_KEY || '';
  if (!key) return false;
  const base = process.env.RESEND_BASE || 'https://api.resend.com';
  const segmentId = process.env.RESEND_CONFORMALQUANT_SEGMENT_ID || process.env.RESEND_SEGMENT_ID || '';
  const audienceId = process.env.RESEND_CONFORMALQUANT_AUDIENCE_ID || process.env.RESEND_AUDIENCE_ID || '';
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    if (audienceId) {
      const r = await fetch(`${base}/audiences/${encodeURIComponent(audienceId)}/contacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, first_name: role || undefined, last_name: org || undefined, unsubscribed: false }),
        signal: AbortSignal.timeout(4500),
      });
      return r.ok;
    }
    const properties = {
      source: source || 'conformalquant',
      ...(role ? { role } : {}),
      ...(org ? { organization: org } : {}),
    };
    const body = segmentId
      ? { email, unsubscribed: false, segments: [{ id: segmentId }], properties }
      : { email, unsubscribed: false, properties };
    const r = await fetch(`${base}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4500),
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function unsubscribeResendContact(email) {
  const key = process.env.RESEND_API_KEY || process.env.RESEND_SUBSCRIBE_API_KEY || '';
  if (!key) return true;
  const base = process.env.RESEND_BASE || 'https://api.resend.com';
  try {
    const r = await fetch(`${base}/contacts/${encodeURIComponent(email)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ unsubscribed: true }),
      signal: AbortSignal.timeout(4500),
    });
    return r.ok || r.status === 404;
  } catch {
    return false;
  }
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    if (body.length > 8192) return { tooLarge: true };
    const raw = body.trim();
    if (!raw) return {};
    if (raw.startsWith('{')) {
      try { return JSON.parse(raw); } catch { return { invalidJson: true }; }
    }
    return Object.fromEntries(new URLSearchParams(raw));
  }
  if (body && typeof body === 'object') return body;
  return {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  const origin = req.headers.origin || '';
  if (!isAllowedOrigin(origin)) {
    return res.status(403).json({ ok: false, error: 'Forbidden origin.' });
  }

  const secret = getOtpSecret();
  const urlObj = new URL(req.url || '/api/subscribe', SITE);
  const queryUnsub = (req.query && req.query.u) || urlObj.searchParams.get('u') || '';

  // One-click unsubscribe landing page (GET renders human button; immune to email link prefetchers)
  if (req.method === 'GET') {
    if (!queryUnsub || !secret) {
      return sendHtml(res, 405, 'Registration Endpoint', '<p>Use the registration form on conformalquant.com to request a 6-digit verification code.</p>');
    }
    const parsed = verifySignedPayload(secret, 'unsub', String(queryUnsub));
    if (!parsed || !parsed.e) {
      return sendHtml(res, 400, 'Invalid Unsubscribe Link', '<p>This unsubscribe link is invalid. Reply &ldquo;unsubscribe&rdquo; to any ConformalQuant email for immediate removal.</p>');
    }
    return sendHtml(
      res,
      200,
      'Unsubscribe from ConformalQuant',
      `<p>Press the button below to remove <strong>${esc(parsed.e)}</strong> from ConformalQuant research briefing notifications.</p>` +
      `<form method="POST" action="/api/subscribe" style="margin-top:18px">` +
      `<input type="hidden" name="action" value="unsubscribe">` +
      `<input type="hidden" name="token" value="${esc(String(queryUnsub))}">` +
      `<button type="submit" style="background:#9B2226;color:#FFFFFF;border:0;border-radius:6px;padding:11px 20px;font-size:15px;font-weight:600;cursor:pointer">Confirm Unsubscribe</button>` +
      `</form>`
    );
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed.' });
  }

  const body = parseBody(req);
  if (body.tooLarge) return res.status(413).json({ ok: false, error: 'Payload too large.' });
  if (body.invalidJson) return res.status(400).json({ ok: false, error: 'Invalid JSON payload.' });

  const ip = clientIp(req);
  const ipHash = createHash('sha256').update(ip + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 16);
  const country = String(req.headers['x-vercel-ip-country'] || '').slice(0, 8) || null;
  const action = String(body.action || (queryUnsub ? 'unsubscribe' : 'request')).trim().toLowerCase();

  // --- ACTION: UNSUBSCRIBE ---
  if (action === 'unsubscribe') {
    const tok = String(body.token || queryUnsub || '');
    const parsed = secret ? verifySignedPayload(secret, 'unsub', tok) : null;
    if (!parsed || !parsed.e) {
      return String(req.headers.accept || '').includes('application/json')
        ? res.status(400).json({ ok: false, error: 'Invalid unsubscribe token.' })
        : sendHtml(res, 400, 'Invalid Unsubscribe Link', '<p>This unsubscribe link is invalid.</p>');
    }
    await unsubscribeResendContact(parsed.e);
    const subHash = createHash('sha256').update(parsed.e + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 12).toUpperCase();
    console.log('[CQ_SUBSCRIBE_UNSUBSCRIBED] ' + JSON.stringify({ sub_hash: subHash, ts_utc: new Date().toISOString(), ip_hash: ipHash, country }));
    return String(req.headers.accept || '').includes('application/json')
      ? res.status(200).json({ ok: true, unsubscribed: true })
      : sendHtml(res, 200, 'You Are Unsubscribed', '<p>Your email address has been removed from ConformalQuant research briefing notifications.</p>');
  }

  // Honeypot anti-spam trap
  if (String(body.website || '').trim()) {
    return res.status(200).json({
      ok: true,
      step: 'verify',
      challenge_token: 'hp.' + randomBytes(12).toString('base64url'),
      expires_in_sec: 600,
      message: 'We sent a 6-digit verification code. Enter it below to confirm.',
    });
  }

  if (!secret) {
    return res.status(503).json({ ok: false, error: 'Verification service is not configured yet.' });
  }

  // --- ACTION: STEP 1 — REQUEST 6-DIGIT VERIFICATION CODE ---
  if (action === 'request') {
    const parsedEmail = normaliseEmail(body.email);
    if (!parsedEmail) {
      return res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
    }
    if (DISPOSABLE_DOMAINS.has(parsedEmail.domain)) {
      return res.status(400).json({ ok: false, error: 'Please use a work, academic, or personal email address (disposable domains are not accepted).' });
    }
    if (hitRateLimit(ipRequestHits, ip, 5, 60_000)) {
      return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute and try again.' });
    }
    const lockState = emailWrongTries.get(parsedEmail.email);
    if (lockState && lockState.lockedUntil && lockState.lockedUntil > Date.now()) {
      return res.status(429).json({ ok: false, error: 'Too many incorrect code attempts. Please try again later.' });
    }
    const lastSentAt = emailLastSent.get(parsedEmail.email) || 0;
    if (Date.now() - lastSentAt < REQUEST_GAP_MS) {
      const waitSec = Math.max(1, Math.ceil((REQUEST_GAP_MS - (Date.now() - lastSentAt)) / 1000));
      return res.status(429).json({ ok: false, error: `A verification code was just sent. Please check your inbox or wait ${waitSec}s to resend.` });
    }

    const canMail = await domainCanReceiveMail(parsedEmail.domain);
    if (!canMail) {
      return res.status(400).json({ ok: false, error: 'That email domain does not appear to accept mail. Please check for typos.' });
    }

    if (getConfiguredProviders().length === 0) {
      return res.status(503).json({
        ok: false,
        error: 'Email verification is temporarily unavailable. Please try again shortly.',
      });
    }

    const role = String(body.role || '').trim().slice(0, 100);
    const org = String(body.organization || '').trim().slice(0, 120);
    const source = String(body.source || 'home_register').trim().slice(0, 60);
    const code = String(randomInt(100000, 1000000));
    const nonce = randomBytes(12).toString('base64url');
    const now = Date.now();
    const challengeToken = signPayload(secret, 'otp-challenge', {
      p: 'otp',
      e: parsedEmail.email,
      r: role,
      o: org,
      s: source,
      n: nonce,
      h: computeCodeHash(secret, parsedEmail.email, nonce, code),
      i: now,
      x: now + CODE_TTL_MS,
    });

    const sendRes = await sendEmailWithFailover({
      from: getFromAddress(),
      to: [parsedEmail.email],
      replyTo: getToAddress(),
      subject: `Your verification code for ConformalQuant: ${code}`,
      idempotencyKey: `cq-otp-${nonce}`,
      html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;line-height:1.65;color:#0F172A">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9B2226">ConformalQuant &middot; Email Verification</p>
        <p style="font-size:15px;margin:0 0 14px">Your 6-digit verification code is:</p>
        <p style="margin:0 0 18px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#0F172A;background:#F1F5F9;border:1px solid #CBD5E1;border-radius:8px;padding:14px 20px;display:inline-block">${code}</p>
        <p style="font-size:14px;margin:0 0 12px">Enter this code on <strong>conformalquant.com</strong> to confirm your email for occasional research notes, Lean&nbsp;4 proof updates, and open-source release announcements. This code expires in <strong>10 minutes</strong>.</p>
        <p style="font-size:12px;color:#64748B;margin-top:18px">If you did not request this code, you can safely ignore this email &mdash; your address has not been added. Quantitative research notifications only; not investment advice. Copyright &copy; 2026 Valery Manokhin.</p>
      </div>`,
    });

    if (!sendRes.ok) {
      return res.status(502).json({
        ok: false,
        error: 'Could not send verification email right now. Please try again shortly.',
      });
    }

    emailLastSent.set(parsedEmail.email, now);
    if (emailLastSent.size > 4000) emailLastSent.clear();

    const subHash = createHash('sha256').update(parsedEmail.email + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 12).toUpperCase();
    console.log('[CQ_SUBSCRIBE_OTP_SENT] ' + JSON.stringify({
      sub_hash: subHash,
      ts_utc: new Date(now).toISOString(),
      source,
      provider: sendRes.provider || null,
      ip_hash: ipHash,
      country,
    }));

    return res.status(200).json({
      ok: true,
      step: 'verify',
      challenge_token: challengeToken,
      expires_in_sec: Math.floor(CODE_TTL_MS / 1000),
      message: `Verification code sent to ${parsedEmail.email}. Enter the 6-digit code below to confirm.`,
    });
  }

  // --- ACTION: STEP 2 — VERIFY 6-DIGIT CODE ---
  if (action === 'verify') {
    if (hitRateLimit(ipVerifyHits, ip, 10, 10 * 60_000)) {
      return res.status(429).json({ ok: false, error: 'Too many verification attempts. Please wait a few minutes.' });
    }

    const parsedEmail = normaliseEmail(body.email);
    const code = String(body.code || '').replace(/[\s-]+/g, '');
    const challengeToken = String(body.challenge_token || '');

    if (!parsedEmail || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ ok: false, error: 'Please enter the 6-digit verification code sent to your email.' });
    }

    const lockState = emailWrongTries.get(parsedEmail.email);
    if (lockState && lockState.lockedUntil && lockState.lockedUntil > Date.now()) {
      return res.status(429).json({ ok: false, error: 'Too many incorrect attempts. Please request a new code later.' });
    }

    const challenge = verifySignedPayload(secret, 'otp-challenge', challengeToken);
    if (!challenge || challenge.p !== 'otp' || challenge.e !== parsedEmail.email) {
      return res.status(400).json({ ok: false, error: 'Invalid verification session. Please request a new 6-digit code.' });
    }
    if (typeof challenge.x !== 'number' || Date.now() > challenge.x) {
      return res.status(400).json({ ok: false, error: 'That verification code has expired. Please request a new code.' });
    }

    pruneExpiredNonces();
    if (usedNonces.has(challenge.n)) {
      return res.status(400).json({ ok: false, error: 'This verification code has already been used.' });
    }

    const expectedHash = Buffer.from(String(challenge.h || ''), 'utf8');
    const actualHash = Buffer.from(computeCodeHash(secret, parsedEmail.email, challenge.n, code), 'utf8');
    const matched = expectedHash.length === actualHash.length && timingSafeEqual(expectedHash, actualHash);

    if (!matched) {
      const prev = emailWrongTries.get(parsedEmail.email) || { wrong: 0, lockedUntil: 0 };
      const wrong = prev.wrong + 1;
      if (wrong >= MAX_WRONG_TRIES) {
        emailWrongTries.set(parsedEmail.email, { wrong: 0, lockedUntil: Date.now() + LOCK_MINUTES * 60_000 });
        return res.status(429).json({ ok: false, error: 'Too many incorrect code attempts. Please try again in 30 minutes.' });
      }
      emailWrongTries.set(parsedEmail.email, { wrong, lockedUntil: 0 });
      const left = MAX_WRONG_TRIES - wrong;
      return res.status(400).json({
        ok: false,
        error: `Incorrect verification code (${left} ${left === 1 ? 'attempt' : 'attempts'} remaining).`,
        attempts_left: left,
      });
    }

    // Verified! Mark nonce single-use and clear failure counter.
    usedNonces.set(challenge.n, challenge.x);
    emailWrongTries.delete(parsedEmail.email);

    const role = String(challenge.r || '').slice(0, 100);
    const org = String(challenge.o || '').slice(0, 120);
    const source = String(challenge.s || 'home_register').slice(0, 60);
    const subHash = createHash('sha256').update(parsedEmail.email + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 12).toUpperCase();

    console.log('[CQ_SUBSCRIBE_VERIFIED] ' + JSON.stringify({
      sub_hash: subHash,
      ts_utc: new Date().toISOString(),
      code_issued_at: new Date(challenge.i || Date.now()).toISOString(),
      source,
      role: role || null,
      org_present: Boolean(org),
      ip_hash: ipHash,
      country,
      consent: CONSENT_TEXT,
    }));

    // Persist subscriber in Resend Contacts if configured
    const contactSaved = await addResendContact(parsedEmail.email, role, org, source);

    const unsubToken = signPayload(secret, 'unsub', { e: parsedEmail.email, i: Date.now() });
    const unsubUrl = `${SITE}/api/subscribe?u=${encodeURIComponent(unsubToken)}`;

    if (getConfiguredProviders().length > 0) {
      // 1. Notify maintainer of verified institutional registration
      await sendEmailWithFailover({
        from: getFromAddress(),
        to: [getToAddress()],
        replyTo: parsedEmail.email,
        subject: `[ConformalQuant] Verified Research Subscriber (${subHash})`,
        idempotencyKey: `cq-sub-admin-${challenge.n}`,
        html: `<div style="font-family:system-ui,sans-serif;max-width:560px;line-height:1.6;color:#0F172A">
          <h3 style="margin:0 0 8px;color:#9B2226">Verified ConformalQuant Research Registration</h3>
          <p style="margin:0;font-size:14px"><strong>Email (6-Digit OTP Verified):</strong> ${esc(parsedEmail.email)}<br>
          <strong>Role / Desk:</strong> ${esc(role || 'Not specified')}<br>
          <strong>Organization:</strong> ${esc(org || 'Not specified')}<br>
          <strong>Source:</strong> ${esc(source)} &middot; <strong>Country:</strong> ${esc(country || 'n/a')} &middot; <strong>Contact Saved:</strong> ${contactSaved ? 'Yes' : 'Log/Email only'}</p>
        </div>`,
      }).catch(() => {});

      // 2. Clean, zero-obligation welcome confirmation to verified subscriber
      await sendEmailWithFailover({
        from: getFromAddress(),
        to: [parsedEmail.email],
        replyTo: getToAddress(),
        subject: 'Confirmed: ConformalQuant Research Briefings & Executive Brief',
        idempotencyKey: `cq-sub-welcome-${challenge.n}`,
        headers: {
          'List-Unsubscribe': `<${unsubUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;line-height:1.65;color:#0F172A">
          <h2 style="margin:0 0 10px;color:#0F172A">Email Confirmed &mdash; ConformalQuant</h2>
          <p style="font-size:14px">Thank you for confirming your email address with <strong>ConformalQuant</strong>. You will receive occasional notifications when new formally verified research notes, Lean&nbsp;4 proofs, or open-source releases publish.</p>
          <p style="font-size:14px;margin-top:14px">
            &bull; <a href="https://conformalquant.com/assets/institutional_brief_rotfeld_ermoliev.pdf">1-Page Institutional Executive Brief (PDF)</a><br>
            &bull; <a href="https://conformalquant.com/lean4-proofs">Lean 4.35.0 Machine-Checked Proof Registry (10/10 Theorems)</a><br>
            &bull; <a href="https://conformalquant.com/guides/conformal-prediction-in-finance">Guide: Conformal Prediction in Finance</a><br>
            &bull; <a href="https://valeriy.ai/books/conformal-prediction-for-finance/">Book: Conformal Prediction for Finance (Valery Manokhin, PhD, MBA, CQF)</a>
          </p>
          <p style="font-size:12px;color:#64748B;margin-top:18px">Quantitative research notifications only; not investment advice. <a href="${esc(unsubUrl)}" style="color:#64748B">Unsubscribe anytime</a>. Copyright &copy; 2026 Valery Manokhin.</p>
        </div>`,
      }).catch(() => {});
    }

    return res.status(200).json({
      ok: true,
      verified: true,
      ref: subHash,
      contact_saved: contactSaved,
      message: 'Email confirmed! You are registered for ConformalQuant research briefings.',
    });
  }

  return res.status(400).json({ ok: false, error: 'Unsupported action.' });
}
