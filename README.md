# ConformalQuant — Institutional Portal (`conformalquant.com`)

Public web portal for **[ConformalQuant](https://conformalquant.com)** — distribution-free conformal risk control, non-convex spectral portfolio geometry, and formally verified quantitative finance research by **Valery Manokhin, PhD, MBA, CQF**.

> **Scope of this repository:** This public repository contains **only** the public web portal (`conformalquant.com`), public educational guides, public executive brief, and serverless edge/telemetry scaffolding. Proprietary research code, pre-publication manuscripts, private Lean 4 proof sources, benchmark datasets, and internal tooling are **not** stored in this repository.

## Live Portal & Key Pages

- **Flagship Portal:** https://conformalquant.com
- **Pillar Guides:**
  - [What Is Conformal Prediction?](https://conformalquant.com/guides/what-is-conformal-prediction)
  - [Conformal Prediction in Finance](https://conformalquant.com/guides/conformal-prediction-in-finance)
  - [FRTB Expected Shortfall (97.5% CVaR) & Conformal Risk Control](https://conformalquant.com/guides/frtb-expected-shortfall-conformal-risk-control)
- **Research & Formal Verification Overview:**
  - [Research Benchmarks](https://conformalquant.com/research)
  - [Lean 4.35.0 Machine-Checked Proof Registry](https://conformalquant.com/lean4-proofs)
  - [Deterministic Quant MCP & SDK Architecture](https://conformalquant.com/mcp-and-sdk)
  - [Institutional Advisory & Briefings](https://conformalquant.com/institutional)
  - [1-Page Executive Brief (PDF)](https://conformalquant.com/assets/institutional_brief_rotfeld_ermoliev.pdf)
- **Machine-Readable Discovery:** `robots.txt`, `sitemap.xml`, `rss.xml`, `llms.txt`, `llms-full.txt`

## Companion Open-Source Libraries & Book

- **Book:** [*Conformal Prediction for Finance*](https://valeriy.ai/books/conformal-prediction-for-finance/)
- **Open-Source Ecosystem:**
  - [pyconformal](https://github.com/valeman/pyconformal)
  - [conformalforecasting](https://github.com/valeman/conformalforecasting)
  - [conformal_finance](https://github.com/valeman/conformal_finance)
  - [awesome-conformal-prediction](https://github.com/valeman/awesome-conformal-prediction)
- **Author & Advisory:** [valeriy.ai](https://valeriy.ai) · [conformalprediction.com](https://conformalprediction.com) · [conformalbenchmark.org](https://conformalbenchmark.org)

## Architecture

- Static institutional HTML/CSS/JS pages served on Vercel with strict security headers (`vercel.json`: HSTS preload, CSP, `X-Frame-Options: DENY`, `COOP`/`CORP`).
- Edge bot protection, canonical host redirects (`www.conformalquant.com`, `conformalfinance.com`, `conformalmarkets.com` → `conformalquant.com`), and burst rate limiting (`middleware.js`).
- Serverless endpoints (`api/`):
  - `/api/region` — EU/UK/EEA region check for opt-in analytics gating.
  - `/api/dv` — First-party visitor token and runtime config delivery (secrets via Vercel Environment Variables only).
  - `/api/track` — First-party edge geo and behavioral telemetry collector.
  - `/api/subscribe` — Two-step 6-digit email verification code (OTP) registration, MX/disposable-domain validation, Resend contact persistence, RFC 8058 one-click unsubscribe, and multi-ESP circuit-breaker failover (`api/_lib/multi_esp_mailer.js`).

### Required Runtime Environment Variables (Vercel)

Secrets are configured exclusively in Vercel Project Environment Variables and never committed to Git:

- `POSTHOG_PUBLIC_KEY`
- `CQ_SIGNING_SECRET`
- `CQ_IP_SALT`
- `RESEND_API_KEY` (optional failover keys: `POSTMARK_SERVER_TOKEN`, `SMTP2GO_API_KEY`, `BREVO_API_KEY`)
- `SUBMIT_FROM_EMAIL`, `SUBMIT_TO_EMAIL` (optional overrides)

## Research Disclaimer & Copyright

All historical backtests, empirical metrics, and mathematical expositions published on `conformalquant.com` are quantitative research for educational and institutional evaluation purposes only and do **not** constitute personalized investment advice.

Copyright © 2026 Valery Manokhin. All rights reserved.
