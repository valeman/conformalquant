// First-Party Edge Geo, Cross-Domain & Behavioral Telemetry Collector (/api/track)
// - SHA-256 IP hash + Vercel Edge Geo (country, region, city, lat/lon, ASN)
// - Cross-domain visitor stitching (cq_vid cookie + inbound ?dv= / ?rv= token + PostHog distinct_id)
// - Origin enforcement, payload cap (<= 4 KB), bot risk score (0-100), per-IP sliding-window rate limit
// - Structured JSON log line ([CQ_TELEMETRY]) + optional async webhook mirror
import crypto from 'node:crypto';

const ALLOWED_ORIGINS = new Set([
  'https://conformalquant.com',
  'https://www.conformalquant.com',
  'https://conformalfinance.com',
  'https://www.conformalfinance.com',
  'https://conformalmarkets.com',
  'https://www.conformalmarkets.com',
]);

const RATE_BUCKETS = new Map();
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(ip) {
  const now = Date.now();
  let bucket = RATE_BUCKETS.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    bucket = { start: now, count: 1 };
    RATE_BUCKETS.set(ip, bucket);
    if (RATE_BUCKETS.size > 5000) RATE_BUCKETS.clear();
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RATE_LIMIT;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  const xri = req.headers['x-real-ip'];
  if (typeof xri === 'string' && xri.trim()) return xri.trim();
  return req.socket?.remoteAddress || 'unknown';
}

const CLOUD_DATACENTER_ASNS = new Set([
  '16509', '14618', '8075', '396982', '15169', '13335', '14061', '24940', '20473', '63949',
]);

function scoreBot(ua, req) {
  let score = 0;
  const u = (ua || '').toLowerCase();
  const asn = String(req.headers['x-vercel-ip-as-number'] || '').trim();
  if (!u || u.length < 15) score += 60;
  if (/(headless|puppeteer|playwright|selenium|phantom|bot|crawl|spider|scrape|curl|wget|python|http)/i.test(u)) score += 70;
  if (CLOUD_DATACENTER_ASNS.has(asn)) score += 55;
  if (!req.headers['accept-language']) score += 20;
  if (!req.headers['sec-fetch-site'] && !req.headers['origin']) score += 15;
  return Math.min(100, score);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }

  const origin = req.headers.origin || '';
  if (origin && !ALLOWED_ORIGINS.has(origin) && !origin.endsWith('.vercel.app')) {
    res.status(403).json({ ok: false, error: 'forbidden_origin' });
    return;
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(ip)) {
    res.status(429).json({ ok: false, error: 'rate_limited' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    if (body.length > 4096) {
      res.status(413).json({ ok: false, error: 'payload_too_large' });
      return;
    }
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  if (!body || typeof body !== 'object') body = {};

  const cookies = parseCookies(req.headers.cookie || '');
  let vid = cookies.cq_vid;
  if (!vid || !/^[a-z0-9_-]{12,64}$/i.test(vid)) {
    vid = 'cq_' + crypto.randomBytes(12).toString('base64url');
    res.setHeader('Set-Cookie', `cq_vid=${encodeURIComponent(vid)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure`);
  }

  const ua = String(req.headers['user-agent'] || '').slice(0, 260);
  const ipHash = crypto.createHash('sha256').update(ip + '|' + (process.env.CQ_IP_SALT || 'cq')).digest('hex').slice(0, 16);
  const botScore = scoreBot(ua, req);

  const record = {
    event_id: crypto.randomUUID(),
    ts_utc: new Date().toISOString(),
    site: 'conformalquant',
    host: String(req.headers.host || 'conformalquant.com').slice(0, 80),
    vid,
    cross_dv: typeof body.dv === 'string' ? body.dv.slice(0, 128) : null,
    ph_did: typeof body.ph_did === 'string' ? body.ph_did.slice(0, 128) : null,
    ip_hash: ipHash,
    country: req.headers['x-vercel-ip-country'] || null,
    region: req.headers['x-vercel-ip-country-region'] || null,
    city: req.headers['x-vercel-ip-city'] ? decodeURIComponent(String(req.headers['x-vercel-ip-city'])) : null,
    lat: req.headers['x-vercel-ip-latitude'] || null,
    lon: req.headers['x-vercel-ip-longitude'] || null,
    asn: req.headers['x-vercel-ip-as-number'] || null,
    kind: String(body.kind || 'page_view').slice(0, 48),
    path: String(body.path || '/').slice(0, 200),
    value: typeof body.value === 'string' ? body.value.slice(0, 240) : null,
    referrer: typeof body.referrer === 'string' ? body.referrer.slice(0, 160) : null,
    utm: body.utm && typeof body.utm === 'object' ? {
      source: body.utm.source ? String(body.utm.source).slice(0, 64) : null,
      medium: body.utm.medium ? String(body.utm.medium).slice(0, 64) : null,
      campaign: body.utm.campaign ? String(body.utm.campaign).slice(0, 64) : null,
    } : null,
    bot_score: botScore,
    ua,
  };

  console.log('[CQ_TELEMETRY] ' + JSON.stringify(record));

  const hookUrl = process.env.TELEMETRY_INGEST_URL;
  const hookToken = process.env.TELEMETRY_INGEST_TOKEN;
  if (hookUrl && hookToken && botScore < 70) {
    try {
      await fetch(hookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hookToken}` },
        body: JSON.stringify(record),
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // Never block client response on optional mirror latency
    }
  }

  res.status(200).json({ ok: true, vid, bot_score: botScore });
}
