// First-Party Cross-Domain Visitor Token Endpoint (/api/dv)
// Issues HttpOnly visitor cookie (cq_vid) + HMAC-signed opaque cross-domain token (dv)
// and serves PostHog EU public key from Vercel Env Vars (zero hardcoded keys in Git).
import crypto from 'node:crypto';

const COOKIE_NAME = 'cq_vid';

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function getSecret() {
  return process.env.CQ_SIGNING_SECRET || process.env.VERCEL_PROJECT_ID || 'cq-default-ephemeral-key';
}

function signVisitor(vid) {
  const ts = Math.floor(Date.now() / 1000).toString(36);
  const payload = `${vid}.${ts}`;
  const sig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url').slice(0, 16);
  return `${payload}.${sig}`;
}

export default function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }

  const cookies = parseCookies(req.headers.cookie || '');
  let vid = cookies[COOKIE_NAME];
  if (!vid || !/^[a-z0-9_-]{12,64}$/i.test(vid)) {
    vid = 'cq_' + crypto.randomBytes(12).toString('base64url');
  }

  const dv = signVisitor(vid);
  const isHttps = (req.headers['x-forwarded-proto'] || 'https') === 'https';
  const cookieAttrs = [
    `${COOKIE_NAME}=${encodeURIComponent(vid)}`,
    'Path=/',
    'Max-Age=31536000',
    'HttpOnly',
    'SameSite=Lax',
    isHttps ? 'Secure' : '',
  ].filter(Boolean).join('; ');

  res.setHeader('Set-Cookie', cookieAttrs);
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.status(200).json({
    ok: true,
    vid,
    dv,
    posthogKey: process.env.POSTHOG_PUBLIC_KEY || '',
    geo: {
      country: req.headers['x-vercel-ip-country'] || null,
      city: req.headers['x-vercel-ip-city'] ? decodeURIComponent(String(req.headers['x-vercel-ip-city'])) : null,
    },
  });
}
