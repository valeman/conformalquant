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

  // 6. Institutional Email Registration (/api/subscribe)
  document.querySelectorAll('[data-subscribe-form]').forEach(function (form) {
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var msg = form.querySelector('.subscribe-msg');
      var emailEl = form.querySelector('input[name="email"]');
      var roleEl = form.querySelector('select[name="role"]');
      var hpEl = form.querySelector('input[name="website"]');
      var btn = form.querySelector('button[type="submit"]');
      var email = (emailEl && emailEl.value || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        if (msg) { msg.className = 'subscribe-msg err'; msg.textContent = 'Please enter a valid email address.'; }
        return;
      }
      if (btn) btn.disabled = true;
      if (msg) { msg.className = 'subscribe-msg'; msg.textContent = 'Registering...'; }
      fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email,
          role: roleEl ? roleEl.value : '',
          website: hpEl ? hpEl.value : '',
          source: form.getAttribute('data-source') || location.pathname,
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
        .then(function (res) {
          if (res.ok && res.data && res.data.ok) {
            if (msg) { msg.className = 'subscribe-msg ok'; msg.textContent = res.data.message || 'Registered!'; }
            if (emailEl) emailEl.value = '';
            if (typeof window.cqTrack === 'function') window.cqTrack('email_register', form.getAttribute('data-source') || 'form');
          } else {
            if (msg) { msg.className = 'subscribe-msg err'; msg.textContent = (res.data && res.data.error) || 'Registration failed. Please try again.'; }
          }
        })
        .catch(function () {
          if (msg) { msg.className = 'subscribe-msg err'; msg.textContent = 'Network error. Please try again.'; }
        })
        .finally(function () {
          if (btn) btn.disabled = false;
        });
    });
  });
})();
