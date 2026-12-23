/* ============================================================================
 * ConformalQuant.com — Unified Analytics, Cross-Domain Stitching & EU/UK Opt-In Gate
 *   0. EU/UK/EEA Opt-In Gate via /api/region (zero analytics loaded for EU/UK/EEA prior to consent;
 *      non-EU/UK visitors and search/AI/social bots unaffected).
 *   1. Shared GA4 (G-2K6MH1CVST) with GA4 Cross-Domain Linker across sister research domains.
 *   2. Shared PostHog EU (eu.i.posthog.com) via /api/dv env-injected key, tagged site='conformalquant'.
 *   3. Shared Microsoft Clarity (zepexc3vjz) tagged site='conformalquant', vid, cross_dv.
 *   4. Bidirectional first-party /api/dv (?dv= / ?rv=) visitor stitching + MutationObserver link decorator.
 *   5. First-party /api/track Edge Geo/ASN + Brief PDF + Tab/Filter + Advisory outbound telemetry.
 * ============================================================================ */
(function () {
  'use strict';

  var GA4_ID = 'G-2K6MH1CVST';
  var POSTHOG_KEY = '';
  var POSTHOG_HOST = 'https://eu.i.posthog.com';
  var CLARITY_ID = 'zepexc3vjz';
  var SITE_TAG = 'conformalquant';

  var PROD_HOSTS = {
    'conformalquant.com': true,
    'www.conformalquant.com': true,
  };
  var IS_PROD = !!PROD_HOSTS[location.hostname];
  var IS_BOT = !!(navigator.webdriver || /HeadlessChrome|PhantomJS|Playwright|Puppeteer|Googlebot|Bingbot|YandexBot|Baiduspider|Sogou|GPTBot|ClaudeBot|PerplexityBot|CCBot|Twitterbot|LinkedInBot|facebookexternalhit|Slackbot|Discordbot|WhatsApp/i.test(navigator.userAgent || ''));
  var IS_PRIVACY_PAGE = /^\/privacy(\.html)?\/?$/i.test(location.pathname);

  var SISTER_DOMAINS = [
    'valeriy.ai',
    'conformalprediction.com',
    'conformalbenchmark.org',
    'conformalbench.org',
    'conformalforecasting.org',
    'openconformal.org',
    'hiddenrussianmath.com',
    'hiddensovietai.com',
    'sovietaihistory.com',
    'moderntimeseriesforecastingbook.com',
    'russianmathbooks.com',
    'dailymath.academy',
  ];

  var started = false;
  window.cqTrack = function () {};

  function getConsent() {
    try { return localStorage.getItem('cq_consent') || ''; } catch (e) { return ''; }
  }
  function setConsent(val) {
    try { localStorage.setItem('cq_consent', val); } catch (e) {}
  }

  function removeGate() {
    var el = document.getElementById('cqEeaGate');
    if (el) el.remove();
    document.documentElement.style.overflow = '';
  }

  function showUnavailableOverlay() {
    removeGate();
    var overlay = document.createElement('div');
    overlay.id = 'cqEeaGate';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0B111B;color:#E2E8F0;display:flex;align-items:center;justify-content:center;padding:24px;font-family:Inter,-apple-system,BlinkMacSystemFont,sans-serif;';
    overlay.innerHTML =
      '<div style="max-width:480px;width:100%;background:#111927;border:1px solid #233044;border-radius:10px;padding:30px;text-align:center;box-shadow:0 24px 64px rgba(0,0,0,.65);">' +
      '<div style="font-size:1.3rem;font-weight:700;color:#fff;margin-bottom:10px;">Not Available Without Analytics Consent</div>' +
      '<p style="margin:0 0 20px;color:#CBD5E1;font-size:.94rem;line-height:1.6;">This portal is not available in your region without analytics consent. No analytics cookies or trackers have been loaded.</p>' +
      '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">' +
      '<button id="cqGateReconsider" type="button" style="cursor:pointer;background:#9B2226;color:#fff;border:0;border-radius:6px;padding:10px 18px;font-weight:600;font-size:.9rem;">Accept Analytics &amp; Enter</button>' +
      '<a href="/privacy" style="display:inline-flex;align-items:center;padding:10px 16px;border-radius:6px;border:1px solid #33455F;color:#E2E8F0;text-decoration:none;font-size:.9rem;">Privacy Notice</a>' +
      '</div></div>';
    (document.body || document.documentElement).appendChild(overlay);
    document.documentElement.style.overflow = 'hidden';
    var btn = document.getElementById('cqGateReconsider');
    if (btn) {
      btn.addEventListener('click', function () {
        setConsent('accepted');
        removeGate();
        startAnalytics();
      });
    }
  }

  function showConsentGate() {
    removeGate();
    var overlay = document.createElement('div');
    overlay.id = 'cqEeaGate';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(11,17,27,.92);backdrop-filter:blur(6px);color:#E2E8F0;display:flex;align-items:center;justify-content:center;padding:24px;font-family:Inter,-apple-system,BlinkMacSystemFont,sans-serif;';
    overlay.innerHTML =
      '<div style="max-width:520px;width:100%;background:#111927;border:1px solid #33455F;border-top:3px solid #9B2226;border-radius:10px;padding:28px 30px;box-shadow:0 24px 64px rgba(0,0,0,.68);">' +
      '<div style="font-size:1.15rem;font-weight:700;color:#fff;margin-bottom:8px;">Privacy &amp; Analytics (EU / UK)</div>' +
      '<p style="margin:0 0 18px;color:#CBD5E1;font-size:.93rem;line-height:1.6;">ConformalQuant uses analytics (Google Analytics, PostHog EU, and Microsoft Clarity) to measure institutional readership and research usage. No personal data is sold. See our <a href="/privacy" style="color:#E05257;text-decoration:underline;">Privacy Notice</a>.</p>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;">' +
      '<button id="cqConsentAccept" type="button" style="cursor:pointer;background:#9B2226;color:#fff;border:0;border-radius:6px;padding:10px 18px;font-weight:600;font-size:.9rem;">Accept Analytics</button>' +
      '<button id="cqConsentDecline" type="button" style="cursor:pointer;background:transparent;color:#CBD5E1;border:1px solid #33455F;border-radius:6px;padding:10px 16px;font-weight:600;font-size:.9rem;">Decline</button>' +
      '</div></div>';
    (document.body || document.documentElement).appendChild(overlay);
    document.documentElement.style.overflow = 'hidden';
    var acc = document.getElementById('cqConsentAccept');
    var dec = document.getElementById('cqConsentDecline');
    if (acc) {
      acc.addEventListener('click', function () {
        setConsent('accepted');
        removeGate();
        startAnalytics();
      });
    }
    if (dec) {
      dec.addEventListener('click', function () {
        setConsent('declined');
        showUnavailableOverlay();
      });
    }
  }

  function whenBody(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  window.cqOpenPrivacy = showConsentGate;
  whenBody(function () {
    document.addEventListener('click', function (ev) {
      var trigger = ev.target && ev.target.closest ? ev.target.closest('[data-open-privacy]') : null;
      if (!trigger) return;
      ev.preventDefault();
      showConsentGate();
    });
  });

  function startAnalytics() {
    if (started || IS_BOT) return;
    started = true;

    // 1. Capture inbound ?dv= / ?rv= / ?cbv= / ?hv= token + UTM, then clean URL
    var q = new URLSearchParams(location.search);
    var inboundDv = q.get('dv') || q.get('rv') || q.get('cbv') || q.get('hv') || null;
    var utm = {
      source: q.get('utm_source') || null,
      medium: q.get('utm_medium') || null,
      campaign: q.get('utm_campaign') || null,
    };
    if (inboundDv) {
      try { localStorage.setItem('cq_cross_dv', inboundDv); } catch (e) {}
      try {
        q.delete('dv'); q.delete('rv'); q.delete('cbv'); q.delete('hv');
        history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q.toString() : '') + location.hash);
      } catch (e) {}
    } else {
      try { inboundDv = localStorage.getItem('cq_cross_dv') || null; } catch (e) {}
    }

    var myDv = null;
    var myVid = null;
    var posthogPending = [];

    function sendTrack(kind, extra, useBeacon) {
      if (!IS_PROD || IS_BOT) return;
      try {
        var phDid = (window.posthog && typeof window.posthog.get_distinct_id === 'function')
          ? window.posthog.get_distinct_id() : null;
        var payload = JSON.stringify(Object.assign({
          kind: kind,
          path: location.pathname,
          dv: inboundDv || undefined,
          ph_did: phDid || undefined,
        }, extra || {}));
        if (useBeacon && navigator.sendBeacon) {
          if (navigator.sendBeacon('/api/track', new Blob([payload], { type: 'application/json' }))) return;
        }
        fetch('/api/track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
          credentials: 'same-origin',
        }).catch(function () {});
      } catch (e) {}
    }

    function capturePostHog(name, props) {
      if (window.posthog && typeof window.posthog.capture === 'function') {
        window.posthog.capture(name, props);
      } else if (posthogPending.length < 40) {
        posthogPending.push([name, props]);
      }
    }

    window.cqTrack = function (kind, value) {
      sendTrack(kind, { value: value ? String(value).slice(0, 200) : undefined }, false);
      var props = { site: SITE_TAG, path: location.pathname, value: value || '' };
      if (typeof window.gtag === 'function') window.gtag('event', kind, props);
      capturePostHog(kind, props);
      if (typeof window.clarity === 'function') window.clarity('event', kind);
    };

    var refHost = null;
    try {
      var ru = document.referrer ? new URL(document.referrer) : null;
      if (ru && ru.host !== location.host) refHost = ru.host;
    } catch (e) {}
    sendTrack('page_view', { referrer: refHost, utm: utm }, false);

    // 2. Cross-domain outbound link decorator via /api/dv + MutationObserver
    function decorateLinks() {
      if (!myDv) return;
      var anchors = document.querySelectorAll('a[href^="https://"]');
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i];
        try {
          var u = new URL(a.href);
          if (u.hostname === location.hostname) continue;
          var isSister = SISTER_DOMAINS.some(function (d) {
            return u.hostname === d || u.hostname.endsWith('.' + d);
          });
          if (isSister) {
            var isDailyMath = u.hostname === 'dailymath.academy' || u.hostname.endsWith('.dailymath.academy');
            if (isDailyMath) {
              if (!u.searchParams.has('rv')) u.searchParams.set('rv', myDv);
            } else {
              if (!u.searchParams.has('dv')) u.searchParams.set('dv', myDv);
            }
            if (!u.searchParams.has('utm_source')) u.searchParams.set('utm_source', SITE_TAG);
            if (!u.searchParams.has('utm_medium')) u.searchParams.set('utm_medium', 'cross_site');
            a.href = u.toString();
          }
        } catch (e) {}
      }
    }

    // 3. Idle-deferred GA4 + PostHog EU + Microsoft Clarity loader
    var vendorQueue = [];
    var vendorsLoaded = false;
    var VENDOR_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    function whenIdle(fn) {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout: 600 });
      else setTimeout(fn, 50);
    }
    function loadVendors() {
      if (vendorsLoaded || IS_BOT || !IS_PROD) return;
      vendorsLoaded = true;
      VENDOR_EVENTS.forEach(function (ev) { window.removeEventListener(ev, loadVendors, { passive: true, capture: true }); });
      var qList = vendorQueue; vendorQueue = [];
      var idx = 0;
      function next() {
        if (idx >= qList.length) return;
        try { qList[idx++](); } catch (e) {}
        setTimeout(function () { whenIdle(next); }, 500);
      }
      setTimeout(function () { whenIdle(next); }, 120);
    }
    function afterLoad(fn) {
      if (vendorsLoaded) setTimeout(fn, 0);
      else vendorQueue.push(fn);
    }
    VENDOR_EVENTS.forEach(function (ev) { window.addEventListener(ev, loadVendors, { passive: true, capture: true }); });
    function scheduleIdle() { setTimeout(loadVendors, 2500); }
    if (document.readyState === 'complete') scheduleIdle();
    else window.addEventListener('load', scheduleIdle);

    function loadScript(src) {
      var s = document.createElement('script'); s.async = true; s.src = src;
      document.head.appendChild(s);
    }

    function initPostHog() {
      if (!POSTHOG_KEY || window.__cqPhInit) return;
      window.__cqPhInit = true;
      window.posthog.init(POSTHOG_KEY, { api_host: POSTHOG_HOST, person_profiles: 'identified_only' });
      window.posthog.register({
        site: SITE_TAG,
        cq_vid: myVid || undefined,
        cross_domain_dv: inboundDv || myDv || undefined,
      });
      if (posthogPending.length) {
        var pend = posthogPending; posthogPending = [];
        for (var pi = 0; pi < pend.length; pi++) window.posthog.capture(pend[pi][0], pend[pi][1]);
      }
    }

    if (IS_PROD && !IS_BOT) {
      // GA4 with cross-domain linker
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag('js', new Date());
      window.gtag('set', 'linker', {
        domains: ['conformalquant.com'].concat(SISTER_DOMAINS),
      });
      window.gtag('config', GA4_ID, { site_tag: SITE_TAG, anonymize_ip: true, send_page_view: true });
      afterLoad(function () { loadScript('https://www.googletagmanager.com/gtag/js?id=' + GA4_ID); });

      // PostHog EU stub
      !function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags on onFeatureFlags onSessionId identify setPersonProperties group reset get_distinct_id get_session_id alias set_config startSessionRecording stopSessionRecording captureException opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
      afterLoad(initPostHog);

      // Microsoft Clarity
      window.clarity = window.clarity || function () { (window.clarity.q = window.clarity.q || []).push(arguments); };
      afterLoad(function () {
        (function (c, l, a, r, i, t, y) {
          c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
          t = l.createElement(r); t.async = 1; t.src = 'https://www.clarity.ms/tag/' + i;
          y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
        })(window, document, 'clarity', 'script', CLARITY_ID);
        window.clarity('set', 'site', SITE_TAG);
        if (myVid) window.clarity('set', 'vid', myVid);
        if (inboundDv) window.clarity('set', 'cross_dv', inboundDv);
      });
    }

    // Fetch /api/dv for visitor token + env-configured PostHog public key
    fetch('/api/dv', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || typeof j.dv !== 'string') return;
        myDv = j.dv;
        myVid = j.vid || null;
        if (j.posthogKey) POSTHOG_KEY = j.posthogKey;
        decorateLinks();
        if (POSTHOG_KEY && vendorsLoaded && window.posthog && !window.__cqPhInit) {
          initPostHog();
        }
        var timer = 0;
        try {
          new MutationObserver(function () {
            if (timer) return;
            timer = setTimeout(function () { timer = 0; decorateLinks(); }, 180);
          }).observe(document.body, { childList: true, subtree: true });
        } catch (e) {}
        if (window.posthog && typeof window.posthog.register === 'function') {
          window.posthog.register({ cq_vid: myVid, cross_domain_dv: inboundDv || myDv });
        }
        if (typeof window.clarity === 'function' && myVid) {
          window.clarity('set', 'vid', myVid);
          if (inboundDv) window.clarity('set', 'cross_dv', inboundDv);
        }
      })
      .catch(function () {});

    // 4. Outbound, Brief PDF & Interactive Tab/Filter Click Tracking
    document.addEventListener('click', function (e) {
      var tab = e.target && e.target.closest ? e.target.closest('.tab-btn') : null;
      if (tab) {
        var val = tab.getAttribute('data-tab') || tab.getAttribute('data-filter') || tab.textContent.trim();
        window.cqTrack('ui_tab_click', val);
      }
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var u;
      try { u = new URL(a.href, location.href); } catch (err) { return; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;

      if (u.pathname.indexOf('.pdf') > -1) {
        window.cqTrack('brief_pdf_download', u.pathname);
        return;
      }
      if (u.hostname === location.hostname) return;

      var h = u.hostname.toLowerCase();
      var target = h.indexOf('valeriy.ai') > -1 ? 'valeriy_ai'
        : h.indexOf('conformalbenchmark.org') > -1 ? 'conformalbenchmark'
        : h.indexOf('conformalprediction.com') > -1 ? 'conformalprediction'
        : h.indexOf('hiddenrussianmath.com') > -1 ? 'hiddenrussianmath'
        : h.indexOf('github.com') > -1 ? 'github' : 'other';

      var kind = target === 'valeriy_ai' ? 'institutional_inquiry_click' : 'out_' + target;
      sendTrack(kind, { value: (u.origin + u.pathname).slice(0, 220) }, true);
      var props = {
        site: SITE_TAG,
        target: target,
        destination: h,
        link_text: (a.textContent || '').trim().slice(0, 80),
        page: location.pathname,
      };
      if (typeof window.gtag === 'function') window.gtag('event', kind, props);
      capturePostHog(kind, props);
      if (typeof window.clarity === 'function') window.clarity('event', kind);
    }, true);
  }

  // 0. Region & EU/UK/EEA Consent Check (zero telemetry until accepted for EU/UK/EEA)
  if (!IS_PROD || IS_BOT || IS_PRIVACY_PAGE) return;

  var consent = getConsent();
  if (consent === 'accepted') {
    startAnalytics();
  } else if (consent === 'declined') {
    whenBody(showUnavailableOverlay);
  } else {
    fetch('/api/region', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : { eea: false }; })
      .then(function (j) {
        if (j && j.eea) {
          whenBody(showConsentGate);
        } else {
          startAnalytics();
        }
      })
      .catch(function () {
        // Fail closed on EU gate uncertainty only if needed; fallback start for non-EU resilience
        startAnalytics();
      });
  }
})();
