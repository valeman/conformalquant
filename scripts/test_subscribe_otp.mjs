#!/usr/bin/env node
// End-to-end automated test suite for /api/subscribe 2-step 6-digit OTP email verification.
// Spins up a local mock Resend HTTP server to verify real code issuance, wrong-code lockout,
// HMAC tamper rejection, single-use replay rejection, contact persistence, welcome email,
// and one-click unsubscribe — zero external network calls or secrets required.
import assert from 'node:assert/strict';
import http from 'node:http';
import handler, { _resetSubscribeStateForTests } from '../api/subscribe.js';
import { resetCircuitState } from '../api/_lib/multi_esp_mailer.js';

const sentEmails = [];
const savedContacts = [];
const unsubscribedContacts = [];

const mockResend = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.method === 'POST' && req.url === '/emails') {
      sentEmails.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: `mock_${sentEmails.length}` }));
      return;
    }
    if (req.method === 'POST' && req.url === '/contacts') {
      savedContacts.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: `contact_${savedContacts.length}` }));
      return;
    }
    if (req.method === 'PATCH' && req.url.startsWith('/contacts/')) {
      unsubscribedContacts.push({ url: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
});

await new Promise((resolve) => mockResend.listen(0, '127.0.0.1', resolve));
const { port } = mockResend.address();

process.env.RESEND_BASE = `http://127.0.0.1:${port}`;
process.env.CQ_SIGNING_SECRET = 'unit-test-signing-secret-do-not-use-in-prod';
process.env.CQ_IP_SALT = 'unit-test-salt';
process.env.CQ_SKIP_MX_CHECK = '1';

function invoke({ method = 'POST', url = '/api/subscribe', headers = {}, body = undefined }) {
  return new Promise((resolve) => {
    const outHeaders = {};
    let statusCode = 200;
    let payload = null;
    const req = {
      method,
      url,
      headers: {
        origin: 'https://conformalquant.com',
        accept: 'application/json',
        'x-forwarded-for': '198.51.100.42',
        ...headers,
      },
      body,
      socket: { remoteAddress: '198.51.100.42' },
    };
    const res = {
      status(code) { statusCode = code; return this; },
      setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
      json(obj) { payload = obj; resolve({ status: statusCode, headers: outHeaders, body: payload }); },
      end(str) { payload = str; resolve({ status: statusCode, headers: outHeaders, body: payload }); },
    };
    Promise.resolve(handler(req, res));
  });
}

try {
  // 1. Honest 503 when no ESP key is configured
  delete process.env.RESEND_API_KEY;
  _resetSubscribeStateForTests();
  resetCircuitState();
  const rNoEsp = await invoke({ body: { action: 'request', email: 'quant@institution.example' } });
  assert.equal(rNoEsp.status, 503, 'Expected 503 when no ESP key is configured');
  assert.equal(rNoEsp.body.ok, false);
  console.log('PASS 1: Honest 503 when no ESP key configured');

  // Enable mock Resend key for remaining tests
  process.env.RESEND_API_KEY = 're_mock_test_key';

  // 2. Reject invalid email & disposable domain
  const rBad = await invoke({ body: { action: 'request', email: 'not-an-email' } });
  assert.equal(rBad.status, 400);
  const rDisp = await invoke({ body: { action: 'request', email: 'test@mailinator.com' } });
  assert.equal(rDisp.status, 400);
  assert.match(rDisp.body.error, /disposable/i);
  console.log('PASS 2: Rejects invalid syntax and disposable domains');

  // 3. Reject foreign origin
  const rForeign = await invoke({ headers: { origin: 'https://evil.example' }, body: { action: 'request', email: 'a@b.example' } });
  assert.equal(rForeign.status, 403);
  console.log('PASS 3: Rejects foreign origin with 403');

  // 4. Honeypot silent accept without sending any email
  const rHp = await invoke({ body: { action: 'request', email: 'bot@example.com', website: 'http://spam.invalid' } });
  assert.equal(rHp.status, 200);
  assert.equal(sentEmails.length, 0);
  console.log('PASS 4: Honeypot silently discards bot without sending email');

  // 5. Step 1: Request 6-digit OTP code
  _resetSubscribeStateForTests();
  const rReq = await invoke({
    body: { action: 'request', email: 'Desk.Lead@QuantFund.Example', role: 'Portfolio Manager / CIO', source: 'home_register' },
  });
  assert.equal(rReq.status, 200);
  assert.equal(rReq.body.ok, true);
  assert.equal(rReq.body.step, 'verify');
  assert.ok(rReq.body.challenge_token.includes('.'));
  assert.equal(sentEmails.length, 1);
  const otpMatch = sentEmails[0].subject.match(/(\d{6})/);
  assert.ok(otpMatch, 'Expected 6-digit code in verification email subject');
  const otpCode = otpMatch[1];
  assert.equal(sentEmails[0].to[0], 'desk.lead@quantfund.example');
  // Ensure raw code is NOT leaked inside base64 payload of challenge_token
  const decodedChallenge = Buffer.from(rReq.body.challenge_token.split('.')[0], 'base64url').toString('utf8');
  assert.ok(!decodedChallenge.includes(otpCode), '6-digit code must never be stored in plaintext inside challenge_token');
  console.log(`PASS 5: Issued 6-digit OTP (${otpCode}) with opaque HMAC challenge`);

  // 6. Reject wrong 6-digit code + tampered challenge token
  const wrongCode = otpCode === '000000' ? '111111' : '000000';
  const rWrong = await invoke({
    body: { action: 'verify', email: 'desk.lead@quantfund.example', code: wrongCode, challenge_token: rReq.body.challenge_token },
  });
  assert.equal(rWrong.status, 400);
  assert.equal(rWrong.body.attempts_left, 4);

  const rTamper = await invoke({
    body: { action: 'verify', email: 'desk.lead@quantfund.example', code: otpCode, challenge_token: rReq.body.challenge_token + 'x' },
  });
  assert.equal(rTamper.status, 400);
  console.log('PASS 6: Rejects wrong OTP code and tampered HMAC token');

  // 7. Step 2: Verify valid 6-digit code -> saves contact, alerts admin, sends welcome + unsubscribe link
  const rVer = await invoke({
    body: { action: 'verify', email: 'desk.lead@quantfund.example', code: otpCode, challenge_token: rReq.body.challenge_token },
  });
  assert.equal(rVer.status, 200);
  assert.equal(rVer.body.ok, true);
  assert.equal(rVer.body.verified, true);
  assert.equal(rVer.body.contact_saved, true);
  assert.equal(savedContacts.length, 1);
  assert.equal(savedContacts[0].email, 'desk.lead@quantfund.example');
  assert.equal(sentEmails.length, 3, 'Expected OTP + admin alert + subscriber welcome emails');
  assert.equal(sentEmails[1].to[0], 'val@valeriy.ai');
  assert.equal(sentEmails[2].to[0], 'desk.lead@quantfund.example');
  assert.ok(sentEmails[2].headers['List-Unsubscribe'], 'Expected RFC 8058 List-Unsubscribe header');
  console.log('PASS 7: Verified valid 6-digit code -> Resend contact + admin alert + welcome email');

  // 8. Replay protection: same code + token cannot be verified twice
  const rReplay = await invoke({
    body: { action: 'verify', email: 'desk.lead@quantfund.example', code: otpCode, challenge_token: rReq.body.challenge_token },
  });
  assert.equal(rReplay.status, 400);
  assert.match(rReplay.body.error, /already been used/i);
  console.log('PASS 8: Blocks replay of spent verification code');

  // 9. Lockout after 5 wrong tries
  const rReq2 = await invoke({
    headers: { 'x-forwarded-for': '198.51.100.99' },
    body: { action: 'request', email: 'locktest@quantfund.example' },
  });
  assert.equal(rReq2.status, 200);
  for (let i = 1; i <= 4; i++) {
    const rw = await invoke({
      headers: { 'x-forwarded-for': '198.51.100.99' },
      body: { action: 'verify', email: 'locktest@quantfund.example', code: '999999', challenge_token: rReq2.body.challenge_token },
    });
    assert.equal(rw.status, 400);
  }
  const rLocked = await invoke({
    headers: { 'x-forwarded-for': '198.51.100.99' },
    body: { action: 'verify', email: 'locktest@quantfund.example', code: '999999', challenge_token: rReq2.body.challenge_token },
  });
  assert.equal(rLocked.status, 429);
  console.log('PASS 9: Locks address after 5 incorrect OTP attempts (429)');

  // 10. One-click unsubscribe GET confirmation page + POST unsubscribe
  const unsubHref = sentEmails[2].headers['List-Unsubscribe'].replace(/^<|>$/g, '');
  const unsubTok = new URL(unsubHref).searchParams.get('u');
  const rUnsubGet = await invoke({ method: 'GET', url: `/api/subscribe?u=${encodeURIComponent(unsubTok)}` });
  assert.equal(rUnsubGet.status, 200);
  assert.match(rUnsubGet.body, /Confirm Unsubscribe/);
  const rUnsubPost = await invoke({ method: 'POST', url: `/api/subscribe?u=${encodeURIComponent(unsubTok)}`, body: {} });
  assert.equal(rUnsubPost.status, 200);
  assert.equal(rUnsubPost.body.unsubscribed, true);
  assert.equal(unsubscribedContacts.length, 1);
  console.log('PASS 10: One-click unsubscribe GET button + POST removal verified');

  console.log('\nALL 10/10 TWO-STEP 6-DIGIT EMAIL OTP TESTS PASSED');
} finally {
  mockResend.close();
}
