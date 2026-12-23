/* ConformalQuant — Interactive UI Controller (Theme, Tabs, Filters, Copy) */
(function () {
  'use strict';

  // 1. Theme persistence
  var root = document.documentElement;
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('cq-theme'); } catch (e) {}
  if (savedTheme === 'dark' || savedTheme === 'light') {
    root.setAttribute('data-theme', savedTheme);
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    root.setAttribute('data-theme', 'dark');
  }

  function updateThemeBtn(btn) {
    if (!btn) return;
    var isDark = root.getAttribute('data-theme') === 'dark';
    btn.textContent = isDark ? 'LIGHT' : 'DARK';
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  }

  var themeBtn = document.getElementById('theme-toggle');
  updateThemeBtn(themeBtn);
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('cq-theme', next); } catch (e) {}
      updateThemeBtn(themeBtn);
    });
  }

  // 2. Mobile menu drawer
  var navToggle = document.getElementById('nav-toggle');
  var navLinks = document.getElementById('nav-links');
  if (navToggle && navLinks) {
    navToggle.addEventListener('click', function () {
      var open = navLinks.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // 3. Generic tab groups ([data-tab-group])
  document.querySelectorAll('[data-tab-group]').forEach(function (group) {
    var btns = group.querySelectorAll('.tab-btn');
    var panels = group.querySelectorAll('.tab-panel');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-tab');
        btns.forEach(function (b) {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
        });
        panels.forEach(function (p) {
          p.classList.toggle('active', p.getAttribute('data-panel') === target);
        });
      });
    });
  });

  // 4. Filter buttons ([data-filter-group])
  document.querySelectorAll('[data-filter-group]').forEach(function (group) {
    var btns = group.querySelectorAll('[data-filter]');
    var items = group.querySelectorAll('[data-category]');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var f = btn.getAttribute('data-filter');
        btns.forEach(function (b) { b.classList.toggle('active', b === btn); });
        items.forEach(function (el) {
          el.style.display = (f === 'all' || el.getAttribute('data-category') === f) ? '' : 'none';
        });
      });
    });
  });

  // 5. Copy-to-clipboard for code blocks
  document.querySelectorAll('.copy-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var pre = btn.closest('.code-block').querySelector('pre');
      if (!pre) return;
      var text = pre.innerText || pre.textContent;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          var prev = btn.textContent;
          btn.textContent = 'COPIED';
          setTimeout(function () { btn.textContent = prev; }, 1400);
        });
      }
    });
  });

  // 6. Two-Step 6-Digit Email Code Verification (/api/subscribe)
  document.querySelectorAll('[data-subscribe-form]').forEach(function (form) {
    var state = { step: 'request', email: '', role: '', challengeToken: '' };
    var msg = form.querySelector('.subscribe-msg');
    var emailEl = form.querySelector('input[name="email"]');
    var roleEl = form.querySelector('select[name="role"]');
    var hpEl = form.querySelector('input[name="website"]');
    var submitBtn = form.querySelector('button[type="submit"]');
    var initialBtnText = submitBtn ? submitBtn.textContent : 'Register';

    // Inject inline 6-digit OTP verification panel (hidden until Step 1 succeeds)
    var otpWrap = document.createElement('div');
    otpWrap.className = 'subscribe-otp-panel';
    otpWrap.hidden = true;
    otpWrap.innerHTML =
      '<div class="subscribe-otp-row">' +
      '<input type="text" name="otp_code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="6-digit code" aria-label="6-digit email verification code" class="subscribe-otp-input" />' +
      '<button type="button" class="btn btn-primary subscribe-otp-confirm">Confirm Code</button>' +
      '</div>' +
      '<div class="subscribe-otp-actions">' +
      '<button type="button" class="subscribe-link-btn subscribe-otp-resend">Resend code</button>' +
      '<span aria-hidden="true">&middot;</span>' +
      '<button type="button" class="subscribe-link-btn subscribe-otp-reset">Use a different email</button>' +
      '</div>';
    if (msg && msg.parentNode === form) {
      form.insertBefore(otpWrap, msg);
    } else {
      form.appendChild(otpWrap);
    }

    var otpInput = otpWrap.querySelector('.subscribe-otp-input');
    var confirmBtn = otpWrap.querySelector('.subscribe-otp-confirm');
    var resendBtn = otpWrap.querySelector('.subscribe-otp-resend');
    var resetBtn = otpWrap.querySelector('.subscribe-otp-reset');

    function setMsg(text, cls) {
      if (!msg) return;
      msg.className = 'subscribe-msg' + (cls ? ' ' + cls : '');
      msg.textContent = text;
    }

    function showRequestStep() {
      state.step = 'request';
      state.challengeToken = '';
      if (emailEl) { emailEl.hidden = false; emailEl.disabled = false; }
      if (roleEl) { roleEl.hidden = false; roleEl.disabled = false; }
      if (submitBtn) { submitBtn.hidden = false; submitBtn.disabled = false; submitBtn.textContent = initialBtnText; }
      otpWrap.hidden = true;
      if (otpInput) otpInput.value = '';
    }

    function showVerifyStep() {
      state.step = 'verify';
      if (emailEl) emailEl.hidden = true;
      if (roleEl) roleEl.hidden = true;
      if (submitBtn) submitBtn.hidden = true;
      otpWrap.hidden = false;
      if (otpInput) { otpInput.value = ''; otpInput.focus(); }
    }

    function requestCode() {
      var email = (emailEl && emailEl.value || state.email || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setMsg('Please enter a valid email address.', 'err');
        return;
      }
      state.email = email;
      state.role = roleEl ? roleEl.value : state.role;
      if (submitBtn) submitBtn.disabled = true;
      if (resendBtn) resendBtn.disabled = true;
      setMsg('Sending 6-digit verification code...', '');

      fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          action: 'request',
          email: state.email,
          role: state.role,
          website: hpEl ? hpEl.value : '',
          source: form.getAttribute('data-source') || location.pathname,
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
        .then(function (res) {
          if (res.ok && res.data && res.data.ok && res.data.challenge_token) {
            state.challengeToken = res.data.challenge_token;
            showVerifyStep();
            setMsg(res.data.message || 'Check your inbox and enter the 6-digit verification code.', 'ok');
            if (typeof window.cqTrack === 'function') window.cqTrack('email_otp_requested', form.getAttribute('data-source') || 'form');
          } else {
            setMsg((res.data && res.data.error) || 'Could not send verification code. Please try again.', 'err');
          }
        })
        .catch(function () {
          setMsg('Network error. Please try again.', 'err');
        })
        .finally(function () {
          if (submitBtn) submitBtn.disabled = false;
          if (resendBtn) resendBtn.disabled = false;
        });
    }

    function verifyCode() {
      var code = (otpInput && otpInput.value || '').replace(/[\s-]+/g, '');
      if (!/^\d{6}$/.test(code)) {
        setMsg('Please enter the 6-digit numeric code from your email.', 'err');
        if (otpInput) otpInput.focus();
        return;
      }
      if (confirmBtn) confirmBtn.disabled = true;
      setMsg('Verifying code...', '');

      fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          action: 'verify',
          email: state.email,
          code: code,
          challenge_token: state.challengeToken,
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
        .then(function (res) {
          if (res.ok && res.data && res.data.ok && res.data.verified) {
            showRequestStep();
            if (emailEl) emailEl.value = '';
            setMsg(res.data.message || 'Email confirmed! You are registered.', 'ok');
            if (typeof window.cqTrack === 'function') window.cqTrack('email_otp_verified', form.getAttribute('data-source') || 'form');
          } else {
            setMsg((res.data && res.data.error) || 'Verification failed. Check the code and try again.', 'err');
          }
        })
        .catch(function () {
          setMsg('Network error. Please try again.', 'err');
        })
        .finally(function () {
          if (confirmBtn) confirmBtn.disabled = false;
        });
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (state.step === 'verify') verifyCode();
      else requestCode();
    });

    if (confirmBtn) confirmBtn.addEventListener('click', verifyCode);
    if (resendBtn) resendBtn.addEventListener('click', requestCode);
    if (resetBtn) resetBtn.addEventListener('click', function () {
      showRequestStep();
      setMsg('', '');
      if (emailEl) emailEl.focus();
    });
    if (otpInput) {
      otpInput.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          verifyCode();
        }
      });
    }
  });

  // 7. Direct Institutional NDA Evaluation Inquiry Form (/api/inquiry)
  document.querySelectorAll('[data-select-track]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var trackVal = btn.getAttribute('data-select-track');
      var form = document.querySelector('[data-inquiry-form]');
      if (!form) return;
      var selectEl = form.querySelector('select[name="track"]');
      if (selectEl && trackVal) {
        for (var i = 0; i < selectEl.options.length; i++) {
          if (selectEl.options[i].value === trackVal) {
            selectEl.value = trackVal;
            break;
          }
        }
      }
      var nameEl = form.querySelector('input[name="name"]');
      if (nameEl) setTimeout(function () { nameEl.focus(); }, 250);
    });
  });

  document.querySelectorAll('[data-inquiry-form]').forEach(function (form) {
    var msg = form.querySelector('.subscribe-msg');
    var submitBtn = form.querySelector('button[type="submit"]');
    var initialText = submitBtn ? submitBtn.textContent : 'Send NDA Inquiry';

    function setMsg(text, cls) {
      if (!msg) return;
      msg.className = 'subscribe-msg' + (cls ? ' ' + cls : '');
      msg.textContent = text;
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = ((form.querySelector('input[name="name"]') || {}).value || '').trim();
      var email = ((form.querySelector('input[name="email"]') || {}).value || '').trim();
      var organization = ((form.querySelector('input[name="organization"]') || {}).value || '').trim();
      var track = ((form.querySelector('select[name="track"]') || {}).value || '').trim();
      var message = ((form.querySelector('textarea[name="message"]') || {}).value || '').trim();
      var website = ((form.querySelector('input[name="website"]') || {}).value || '').trim();

      if (name.length < 2) {
        setMsg('Please enter your name.', 'err');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setMsg('Please enter a valid work email address.', 'err');
        return;
      }
      if (organization.length < 2) {
        setMsg('Please enter your institution or organization.', 'err');
        return;
      }
      if (message.length < 15) {
        setMsg('Please describe your evaluation scope (at least 15 characters).', 'err');
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';
      }
      setMsg('Dispatching inquiry...', '');

      fetch('/api/inquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          name: name,
          email: email,
          organization: organization,
          track: track,
          message: message,
          website: website,
          source: form.getAttribute('data-source') || location.pathname,
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
        .then(function (res) {
          if (res.ok && res.data && res.data.ok) {
            form.reset();
            setMsg(res.data.message || 'Inquiry sent.', 'ok');
            if (typeof window.cqTrack === 'function') {
              window.cqTrack('nda_inquiry_submitted', track || form.getAttribute('data-source') || 'form');
            }
          } else {
            setMsg((res.data && res.data.error) || 'Could not dispatch inquiry. Please try again.', 'err');
          }
        })
        .catch(function () {
          setMsg('Network error. Please try again or reach out via valeriy.ai.', 'err');
        })
        .finally(function () {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = initialText;
          }
        });
    });
  });
})();
