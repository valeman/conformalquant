#!/usr/bin/env node
// Notify IndexNow-participating search engines (Bing, Yandex, Seznam, Naver, Yep & Bing-backed AI search)
const KEY = 'cq7f4e9a2b1c8d3056f1a2b3c4d5e6f7';
const HOST = 'conformalquant.com';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;
const ENDPOINT = 'https://api.indexnow.org/indexnow';

const DEFAULT_URLS = [
  'https://conformalquant.com/',
  'https://conformalquant.com/guides',
  'https://conformalquant.com/guides/what-is-conformal-prediction',
  'https://conformalquant.com/guides/conformal-prediction-in-finance',
  'https://conformalquant.com/guides/frtb-expected-shortfall-conformal-risk-control',
  'https://conformalquant.com/guides/conformal-volatility-vix-forecasting',
  'https://conformalquant.com/guides/lean4-formal-verification-quant-model-risk',
  'https://conformalquant.com/research',
  'https://conformalquant.com/lean4-proofs',
  'https://conformalquant.com/mcp-and-sdk',
  'https://conformalquant.com/institutional',
  'https://conformalquant.com/llms.txt',
  'https://conformalquant.com/llms-full.txt',
  'https://conformalquant.com/rss.xml',
  'https://conformalquant.com/assets/institutional_brief_rotfeld_ermoliev.pdf',
];

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const urls = args.filter((a) => a !== '--dry-run');
const urlList = urls.length ? urls : DEFAULT_URLS;

const payload = { host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList };
console.log(`IndexNow -> ${ENDPOINT} (${urlList.length} URLs)`);
if (dryRun) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const res = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload),
});
const body = await res.text();
console.log(`HTTP ${res.status}: ${body || 'Accepted'}`);
if (res.status !== 200 && res.status !== 202) process.exit(1);
