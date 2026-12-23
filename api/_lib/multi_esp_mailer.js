/**
 * Multi-ESP Circuit Breaker Mailer
 *
 * Failover chain (configurable via EMAIL_PROVIDER_ORDER):
 *   resend -> postmark -> smtp2go -> brevo
 *
 * Circuit Breaker Contract:
 *   - 1 hard auth/policy failure (HTTP 401/403) OR 3 consecutive 5xx/timeouts
 *     immediately trips that provider to OPEN for 30 minutes (0ms bypass overhead).
 *   - <= 8s per-provider timeout, zero blocking retries.
 *   - Passes deterministic Idempotency-Key where supported to prevent double-sends.
 *   - Never logs recipient email addresses or API keys.
 */

const COOLDOWN_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 8_000;

// Per-instance circuit state: provider -> { failures, openUntil, lastError }
const circuit = new Map();

export function resetCircuitState() {
  circuit.clear();
}

export function getCircuitSnapshot() {
  const now = Date.now();
  const out = {};
  for (const name of ['resend', 'postmark', 'smtp2go', 'brevo']) {
    const st = circuit.get(name);
    const open = Boolean(st && st.openUntil > now);
    out[name] = {
      configured: Boolean(providerKey(name)),
      state: open ? 'OPEN' : 'CLOSED',
      ...(open ? { cooldown_remaining_s: Math.ceil((st.openUntil - now) / 1000) } : {}),
    };
  }
  return out;
}

function providerKey(name) {
  switch (name) {
    case 'resend':
      return process.env.RESEND_API_KEY || process.env.RESEND_SUBSCRIBE_API_KEY || '';
    case 'postmark':
      return process.env.POSTMARK_SERVER_TOKEN || '';
    case 'smtp2go':
      return process.env.SMTP2GO_API_KEY || '';
    case 'brevo':
      return process.env.BREVO_API_KEY || '';
    default:
      return '';
  }
}

export function getProviderOrder() {
  const raw = process.env.EMAIL_PROVIDER_ORDER || 'resend,postmark,smtp2go,brevo';
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => ['resend', 'postmark', 'smtp2go', 'brevo'].includes(s));
}

export function getConfiguredProviders() {
  return getProviderOrder().filter((p) => Boolean(providerKey(p)));
}

export function getSigningSecret() {
  return (
    process.env.EMAIL_SIGNING_SECRET ||
    process.env.RESEND_API_KEY ||
    process.env.RESEND_SUBSCRIBE_API_KEY ||
    process.env.POSTMARK_SERVER_TOKEN ||
    process.env.SMTP2GO_API_KEY ||
    process.env.BREVO_API_KEY ||
    ''
  );
}

function isOpen(name) {
  const st = circuit.get(name);
  if (!st) return false;
  if (Date.now() >= st.openUntil) {
    circuit.delete(name);
    return false;
  }
  return true;
}

function recordFailure(name, status, reason) {
  const hardAuth = status === 401 || status === 403;
  const prev = circuit.get(name) || { failures: 0, openUntil: 0, lastError: '' };
  const failures = prev.failures + 1;
  const shouldTrip = hardAuth || failures >= 3;
  circuit.set(name, {
    failures,
    openUntil: shouldTrip ? Date.now() + COOLDOWN_MS : 0,
    lastError: `${status || 'ERR'}: ${String(reason || '').slice(0, 120)}`,
  });
}

function recordSuccess(name) {
  circuit.delete(name);
}

function parseFrom(fromStr) {
  const m = String(fromStr || '').match(/^(.*?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].trim().replace(/^"|"$/g, ''), email: m[2].trim() };
  return { name: '', email: String(fromStr || '').trim() };
}

/**
 * Permanent Anti-Impersonation Guard (Resend compliance invariant):
 * Never allow an email address (@) or "via <brand>" relay string inside the From display name.
 * Strips unsafe display names to bare own-domain email so external brand addresses can never trigger an ESP hold.
 */
export function sanitizeFromHeader(fromStr) {
  const parsed = parseFrom(fromStr);
  if (!parsed.email) return String(fromStr || '');
  if (!parsed.name) return parsed.email;
  const unsafe = /@|\bvia\b|[a-z0-9-]+\.(com|org|net|io|co|uk|de|fr|edu|gov)\b/i.test(parsed.name);
  if (unsafe) return parsed.email;
  return `${parsed.name} <${parsed.email}>`;
}

async function sendViaProvider(name, msg, fetchImpl) {
  const key = providerKey(name);
  const safeFrom = sanitizeFromHeader(msg.from);
  const toList = Array.isArray(msg.to) ? msg.to : [msg.to];
  const headersObj = msg.headers || {};

  if (name === 'resend') {
    const base = process.env.RESEND_BASE || 'https://api.resend.com';
    const r = await fetchImpl(`${base}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(msg.idempotencyKey ? { 'Idempotency-Key': msg.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: safeFrom,
        to: toList,
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        subject: msg.subject,
        html: msg.html,
        ...(Object.keys(headersObj).length ? { headers: headersObj } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status, error: j.message || j.name || `HTTP ${r.status}` };
    return { ok: true, id: `resend:${j.id || 'sent'}`, provider: 'resend' };
  }

  if (name === 'postmark') {
    const base = process.env.POSTMARK_BASE || 'https://api.postmarkapp.com';
    const pmHeaders = Object.entries(headersObj).map(([Name, Value]) => ({ Name, Value }));
    const r = await fetchImpl(`${base}/email`, {
      method: 'POST',
      headers: {
        'X-Postmark-Server-Token': key,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        From: safeFrom,
        To: toList.join(','),
        ...(msg.replyTo ? { ReplyTo: msg.replyTo } : {}),
        Subject: msg.subject,
        HtmlBody: msg.html,
        MessageStream: process.env.POSTMARK_MESSAGE_STREAM || 'outbound',
        ...(pmHeaders.length ? { Headers: pmHeaders } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status, error: j.Message || `HTTP ${r.status}` };
    return { ok: true, id: `postmark:${j.MessageID || 'sent'}`, provider: 'postmark' };
  }

  if (name === 'smtp2go') {
    const base = process.env.SMTP2GO_BASE || 'https://api.smtp2go.com/v3';
    const customHeaders = Object.entries(headersObj).map(([header, value]) => ({ header, value }));
    if (msg.replyTo) customHeaders.push({ header: 'Reply-To', value: msg.replyTo });
    const r = await fetchImpl(`${base}/email/send`, {
      method: 'POST',
      headers: {
        'X-Smtp2go-Api-Key': key,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: safeFrom,
        to: toList,
        subject: msg.subject,
        html_body: msg.html,
        ...(customHeaders.length ? { custom_headers: customHeaders } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await r.json().catch(() => ({}));
    const succeeded = r.ok && (!j.data || Number(j.data.succeeded || 0) >= 1);
    if (!succeeded) return { ok: false, status: r.status, error: j.data?.error || j.message || `HTTP ${r.status}` };
    return { ok: true, id: `smtp2go:${j.data?.email_id || j.request_id || 'sent'}`, provider: 'smtp2go' };
  }

  if (name === 'brevo') {
    const base = process.env.BREVO_BASE || 'https://api.brevo.com/v3';
    const sender = parseFrom(safeFrom);
    const r = await fetchImpl(`${base}/smtp/email`, {
      method: 'POST',
      headers: {
        'api-key': key,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: sender.name ? { name: sender.name, email: sender.email } : { email: sender.email },
        to: toList.map((email) => ({ email })),
        ...(msg.replyTo ? { replyTo: { email: msg.replyTo } } : {}),
        subject: msg.subject,
        htmlContent: msg.html,
        ...(Object.keys(headersObj).length ? { headers: headersObj } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status, error: j.message || `HTTP ${r.status}` };
    return { ok: true, id: `brevo:${j.messageId || 'sent'}`, provider: 'brevo' };
  }

  return { ok: false, status: 0, error: `Unknown provider ${name}` };
}

/**
 * Send email with automatic Multi-ESP circuit-breaker failover.
 * Returns { ok: true, id, provider } or { ok: false, attempts }.
 */
export async function sendEmailWithFailover(msg, fetchImpl = globalThis.fetch) {
  const configured = getConfiguredProviders();
  if (configured.length === 0) {
    return { ok: false, reason: 'no_providers_configured', attempts: [] };
  }

  // First try all CLOSED providers; if all are OPEN, probe half-open in order as last resort
  const closed = configured.filter((p) => !isOpen(p));
  const candidates = closed.length > 0 ? closed : configured;
  const attempts = [];

  for (const name of candidates) {
    try {
      const res = await sendViaProvider(name, msg, fetchImpl);
      if (res.ok) {
        recordSuccess(name);
        return { ok: true, id: res.id, provider: res.provider, attempts };
      }
      recordFailure(name, res.status, res.error);
      attempts.push({ provider: name, status: res.status, error: res.error });
    } catch (err) {
      const emsg = err instanceof Error ? err.message : String(err);
      recordFailure(name, 0, emsg);
      attempts.push({ provider: name, status: 0, error: emsg });
    }
  }

  return { ok: false, reason: 'all_providers_failed', attempts };
}
