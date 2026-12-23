// Vercel Edge Middleware — Hostile Bot Shield + LLM-Friendly GEO Allowlist + Burst Limiter
// Edge protection and canonical domain redirects for conformalquant.com.

const ALLOWED_GOOD_BOTS = /(googlebot|google-extended|bingbot|duckduckbot|applebot|yandexbot|twitterbot|linkedinbot|facebookexternalhit|slackbot|discordbot|telegrambot|whatsapp|oai-searchbot|gptbot|chatgpt-user|claudebot|claude-searchbot|claude-user|anthropic-ai|perplexitybot|perplexity-user|gemini|grok|xai|applebot-extended|ahrefsbot)/i;

const PUBLIC_AGENT_ENDPOINTS = /^\/(llms\.txt|llms-full\.txt|sitemap\.xml|rss\.xml|robots\.txt|site\.webmanifest|og-image\.png|cq7f4e9a2b1c8d3056f1a2b3c4d5e6f7\.txt|assets\/institutional_brief_rotfeld_ermoliev\.pdf)$/i;

const HOSTILE_AND_AGGRESSIVE_BOTS = /(bytespider|petalbot|pangubot|iaskspider|sogou|yisouspider|360spider|haosouspider|shenma|baiduspider|yodaobot|sosospider|tencenttraveler|aliyun|qcloud|amazonbot|diffbot|imagesiftbot|omgili|youbot|ai2bot|timpibot|duckassistbot|magpie-crawler|img2dataset|icc-crawler|webzio|dataforseobot|semrushbot|mj12bot|dotbot|blexbot|httrack|colly|scrapy|censys|zgrab|nikto|sqlmap|nmap|masscan|nuclei|acunetix|nessus|openvas|wpscan)/i;

const SCRIPTED_SCRAPERS = /(python-urllib|python-requests|aiohttp|httpx|go-http-client|okhttp|java\/|libwww-perl|lwp-trivial|php\/|axios\/|node-fetch|undici|got \(|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver)/i;

const BAD_PATHS = /^\/(\.env|\.git|\.aws|\.ssh|wp-login|wp-admin|wp-content|xmlrpc\.php|phpmyadmin|cgi-bin|admin\.php|pipeline\/|wip\/|config\.php|shell\.php)/i;

const REDIRECT_HOSTS = new Set([
  'www.conformalquant.com',
  'conformalfinance.com',
  'www.conformalfinance.com',
  'conformalmarkets.com',
  'www.conformalmarkets.com',
  'conformalquant.vercel.app',
]);

const BURST_MAP = new Map();
const BURST_WINDOW_MS = 60_000;
const BURST_LIMIT = 90;

function checkBurst(ip) {
  if (!ip) return true;
  const now = Date.now();
  let b = BURST_MAP.get(ip);
  if (!b || now - b.start > BURST_WINDOW_MS) {
    b = { start: now, count: 1 };
    BURST_MAP.set(ip, b);
    if (BURST_MAP.size > 4000) BURST_MAP.clear();
    return true;
  }
  b.count += 1;
  return b.count <= BURST_LIMIT;
}

export const config = {
  matcher: ['/((?!_vercel/insights|_vercel/speed-insights|favicon\\.svg|og-image\\.png|site\\.webmanifest|robots\\.txt|sitemap\\.xml|rss\\.xml|cq7f4e9a2b1c8d3056f1a2b3c4d5e6f7\\.txt).*)'],
};

export default function middleware(request) {
  const url = new URL(request.url);
  const host = (request.headers.get('host') || url.hostname || '').toLowerCase();
  const path = url.pathname;
  const ua = (request.headers.get('user-agent') || '').trim();
  const ip = (request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '').split(',')[0].trim();
  const isApi = path.startsWith('/api/');
  const isAsset = /\.(js|css|jpg|jpeg|png|webp|svg|woff2?|ico|pdf)$/i.test(path);

  // 0. Canonicalize sister/alias hosts -> https://conformalquant.com
  if (REDIRECT_HOSTS.has(host)) {
    return Response.redirect(`https://conformalquant.com${path}${url.search}`, 308);
  }

  // 1. Instant 403 on vulnerability & internal path probes
  if (BAD_PATHS.test(path)) {
    return new Response('Forbidden', {
      status: 403,
      headers: { 'X-Bot-Shield': 'blocked-probe', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' },
    });
  }

  // 2. Instant 403 on hostile/aggressive scrapers & vulnerability scanners
  if (HOSTILE_AND_AGGRESSIVE_BOTS.test(ua)) {
    return new Response('Automated access is not permitted.', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Bot-Shield': 'blocked-hostile-bot',
        'X-Robots-Tag': 'noindex, nofollow',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 3. Always allow public LLM/GEO/brief endpoints for non-hostile agents & researchers
  if (PUBLIC_AGENT_ENDPOINTS.test(path)) {
    return undefined;
  }

  // 4. Block empty or malformed User-Agents
  if (!ua || ua.length < 8) {
    return new Response('Automated access is not permitted.', {
      status: 403,
      headers: { 'X-Bot-Shield': 'blocked-empty-ua', 'Cache-Control': 'no-store' },
    });
  }

  // 5. Block crawlers/scrapers from hitting telemetry APIs (/api/track, /api/dv, /api/region)
  if (isApi && (ALLOWED_GOOD_BOTS.test(ua) || SCRIPTED_SCRAPERS.test(ua))) {
    return new Response(JSON.stringify({ ok: false, error: 'blocked' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', 'X-Bot-Shield': 'blocked-api-bot', 'Cache-Control': 'no-store' },
    });
  }

  // 6. Welcome legitimate search engines, social preview cards & LLM reading/search agents
  if (ALLOWED_GOOD_BOTS.test(ua)) {
    return undefined;
  }

  // 7. Block scripted HTTP scrapers & headless browsers on reader HTML pages
  if (SCRIPTED_SCRAPERS.test(ua)) {
    return new Response('Automated access is not permitted.', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Bot-Shield': 'blocked-scripted-scraper',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 8. Per-IP burst rate limit on HTML/API traffic
  if (!isAsset && !checkBurst(ip)) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': '60', 'X-Bot-Shield': 'rate-limited', 'Cache-Control': 'no-store' },
    });
  }

  return undefined;
}
