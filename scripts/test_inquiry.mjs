#!/usr/bin/env node
// Automated regression test suite for POST /api/inquiry (Direct NDA Evaluation Form).
import assert from 'node:assert/strict';
import http from 'node:http';
import handler, { _resetInquiryStateForTests } from '../api/inquiry.js';
import { resetCircuitState } from '../api/_lib/multi_esp_mailer.js';

const sentEmails = [];
const mockPostmark = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.method === 'POST' && req.url === '/email') {
      sentEmails.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ MessageID: `pm_${sentEmails.length}` }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
});

await new Promise((r) => mockPostmark.listen(0, '127.0.0.1', r));
const { port } = mockPostmark.address();

process.env.POSTMARK_BASE = `http://127.0.0.1:${port}`;
process.env.POSTMARK_SERVER_TOKEN = 'pm_mock_test_token';
process.env.EMAIL_PROVIDER_ORDER = 'postmark';
process.env.CQ_SKIP_MX_CHECK = '1';
delete process.env.RESEND_API_KEY;

function invoke({ method = 'POST', headers = {}, body = undefined }) {
  return new Promise((resolve) => {
    const outHeaders = {};
    let statusCode = 200;
    const req = {
      method,
      headers: {
        origin: 'https://conformalquant.com',
        'x-forwarded-for': '203.0.113.10',
        ...headers,
      },
      body,
      socket: { remoteAddress: '203.0.113.10' },
    };
    const res = {
      status(code) { statusCode = code; return this; },
      setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
      json(obj) { resolve({ status: statusCode, headers: outHeaders, body: obj }); },
      end(str) { resolve({ status: statusCode, headers: outHeaders, body: str }); },
    };
    Promise.resolve(handler(req, res));
  });
}

try {
  _resetInquiryStateForTests();
  resetCircuitState();

  // 1. Foreign origin blocked + X-Robots-Tag set
  const rForeign = await invoke({ headers: { origin: 'https://evil.example' }, body: {} });
  assert.equal(rForeign.status, 403);
  assert.equal(rForeign.headers['x-robots-tag'], 'noindex, nofollow');
  console.log('PASS 1: Blocks foreign origin (403) and emits X-Robots-Tag: noindex, nofollow');

  // 2. Honeypot silently discards bot without sending email
  const rHp = await invoke({ body: { website: 'https://spam.invalid', email: 'a@b.example' } });
  assert.equal(rHp.status, 200);
  assert.equal(sentEmails.length, 0);
  console.log('PASS 2: Honeypot silently discards bot without sending email');

  // 3. Rejects disposable domain & short message
  const rDisp = await invoke({ body: { name: 'Jane', email: 'jane@mailinator.com', organization: 'Fund', message: 'Evaluating Track 1 on equities.' } });
  assert.equal(rDisp.status, 400);
  const rShort = await invoke({ body: { name: 'Jane', email: 'jane@fund.example', organization: 'Fund', message: 'Hi' } });
  assert.equal(rShort.status, 400);
  console.log('PASS 3: Rejects disposable domains and short messages');

  // 4. Valid NDA inquiry delivers to val@valeriy.ai with Reply-To set and HTML escaped
  const rOk = await invoke({
    body: {
      name: 'Dr. Alex <Quant>',
      email: 'alex@tier1fund.example',
      organization: 'Tier-1 Quant Capital',
      track: 'Track 2 — SZ-D2 (Algebraic Multi-LLM Router)',
      message: 'Evaluating SZ-D2 on 20M monthly multi-LLM inference logs inside VPC.',
      source: 'home_proprietary_engines',
    },
  });
  assert.equal(rOk.status, 200);
  assert.equal(rOk.body.ok, true);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].To, 'val@valeriy.ai');
  assert.equal(sentEmails[0].ReplyTo, 'alex@tier1fund.example');
  assert.match(sentEmails[0].HtmlBody, /&lt;Quant&gt;/);
  console.log('PASS 4: Valid NDA inquiry dispatches to val@valeriy.ai with Reply-To and XSS escaping');

  // 5. Per-email 60s cooldown blocks duplicate burst
  const rDup = await invoke({
    body: {
      name: 'Dr. Alex',
      email: 'alex@tier1fund.example',
      organization: 'Tier-1 Quant Capital',
      message: 'Second rapid submission inside 60 seconds should be rate-limited.',
    },
  });
  assert.equal(rDup.status, 429);
  console.log('PASS 5: Enforces 60s per-email cooldown (429)');

  console.log('\nALL 5/5 /api/inquiry TESTS PASSED');
} finally {
  mockPostmark.close();
}
