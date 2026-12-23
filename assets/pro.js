/* MedChronOrbit Pro — Gumroad license activation (100% client-side).
   The license key is checked with Gumroad's license API only when the
   visitor clicks "Activate license" (or during a rare 7-day re-check). */
(function () {
  'use strict';

  var PRODUCT_NAME = 'MedChronOrbit Pro';
  var PRODUCT_URL = 'https://2chil.gumroad.com/l/medchronorbit-pro';
  var PRODUCT_ID = 'X955LTQYZO6wK6AeFpqM3A==';
  var VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
  var STORAGE_KEY = 'medchronorbit_pro_license';
  var RECHECK_MS = 7 * 24 * 3600 * 1000;
  var API = 'MedChronPro';

  var pro = { active: false, key: '', email: '', activatedAt: 0, checkedAt: 0 };
  var listeners = [];
  var revalidatedThisLoad = false;

  function $(id) { return document.getElementById(id); }

  /* GA4 event helper — Consent Mode v2 default is set in <head>; gtag drops
   * storage (cookieless) until the visitor accepts in the consent banner. */
  function track(name, params) {
    try {
      if (typeof window.rltTrack === 'function') window.rltTrack(name, params || {});
      else if (typeof window.gtag === 'function') window.gtag('event', name, params || {});
    } catch (e) { /* analytics must never break the tool */ }
  }

  function maskKey(key) {
    var k = String(key || '');
    if (k.length <= 8) return '••••';
    return k.slice(0, 4) + '…' + k.slice(-4);
  }

  function readStoredLicense() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (d && typeof d.key === 'string' && d.key && d.productId === PRODUCT_ID) return d;
    } catch (e) { /* corrupt or blocked storage */ }
    return null;
  }

  function persistLicense() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        key: pro.key, productId: PRODUCT_ID, email: pro.email || '',
        activatedAt: pro.activatedAt, checkedAt: pro.checkedAt
      }));
    } catch (e) { /* private mode — Pro stays active for this tab only */ }
  }

  async function verifyLicenseWithGumroad(key) {
    var body = new URLSearchParams();
    body.set('product_id', PRODUCT_ID);
    body.set('license_key', key);
    body.set('increment_uses_count', 'false');
    var res = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data: data };
  }

  function licensePurchaseProblem(p) {
    if (!p) return null;
    if (p.refunded) return 'This license was refunded and is no longer active.';
    if (p.chargebacked) return 'This license was charged back and is no longer active.';
    if (p.disputed) return 'This license is under a payment dispute and is not active.';
    if (p.product_id && p.product_id !== PRODUCT_ID) return 'This key belongs to a different product.';
    return null;
  }

  function setLicenseStatus(message, kind) {
    var el = $('licenseStatus');
    if (!el) return;
    el.textContent = message || '';
    el.className = 'license-status' + (kind ? ' is-' + kind : '');
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](pro.active); } catch (e) { /* listener error must not break activation */ }
    }
    try {
      document.dispatchEvent(new CustomEvent('prostatechange', { detail: { active: pro.active } }));
    } catch (e) { /* older browsers */ }
  }

  function applyUI() {
    var on = !!pro.active;
    document.body.classList.toggle('pro-active', on);
    var stateEl = $('proState');
    if (stateEl) stateEl.classList.toggle('is-active', on);
    var stateText = $('proStateText');
    if (stateText) {
      stateText.textContent = on
        ? 'Pro is active on this browser — key ' + maskKey(pro.key)
        : 'Pro is not active on this browser yet.';
    }
    var actBtn = $('proActivateBtn');
    if (actBtn) actBtn.textContent = on ? 'Manage license' : 'Already bought? Activate license';
    var modalActivate = $('modalActivate');
    if (modalActivate) modalActivate.hidden = on;
    var modalActive = $('modalActive');
    if (modalActive) modalActive.hidden = !on;
    var activeKey = $('modalActiveKey');
    if (activeKey) {
      activeKey.textContent = on
        ? 'License: ' + maskKey(pro.key) + (pro.email ? ' · ' + pro.email : '') +
          (pro.activatedAt ? ' · activated ' + new Date(pro.activatedAt).toLocaleDateString() : '')
        : '';
    }
    notify();
  }

  async function activate(rawKey) {
    var key = String(rawKey || '').trim();
    if (!key) { setLicenseStatus('Paste your Gumroad license key first.', 'error'); track('pro_activate', { result: 'empty' }); return false; }
    if (key.length < 8) { setLicenseStatus('That doesn\u2019t look like a Gumroad license key. Paste the full key from your receipt.', 'error'); track('pro_activate', { result: 'short' }); return false; }
    setLicenseStatus('Verifying your license with Gumroad…', 'pending');
    var btn = $('btnActivate');
    if (btn) btn.disabled = true;
    try {
      var r = await verifyLicenseWithGumroad(key);
      var data = r.data;
      if (data && data.success === true) {
        var p = data.purchase || {};
        var problem = licensePurchaseProblem(p);
        if (problem) {
          setLicenseStatus(problem, 'error');
          track('pro_activate', { result: 'inactive' });
          return false;
        }
        var now = Date.now();
        pro = { active: true, key: key, email: p.email || '', activatedAt: now, checkedAt: now };
        persistLicense();
        track('pro_activate', { result: 'success' });
        applyUI();
        setLicenseStatus('Pro unlocked on this browser.', 'success');
        if (window.__toast) window.__toast('Pro unlocked on this browser — case library, firm header, DOCX/XLSX and batch ZIP are ready.');
        var input = $('licenseKeyInput');
        if (input) input.value = '';
        return true;
      }
      setLicenseStatus('That license key wasn\u2019t recognized for ' + PRODUCT_NAME + '. Check for typos and paste the key from your Gumroad receipt.', 'error');
      track('pro_activate', { result: 'invalid' });
      return false;
    } catch (err) {
      setLicenseStatus('Couldn\u2019t reach Gumroad to verify the key. Check your connection and try again.', 'error');
      track('pro_activate', { result: 'error' });
      return false;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function deactivate(silent) {
    pro = { active: false, key: '', email: '', activatedAt: 0, checkedAt: 0 };
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    applyUI();
    setLicenseStatus('', '');
    if (!silent) {
      if (window.__toast) window.__toast('Pro deactivated on this browser.');
    }
  }

  async function revalidateLicense() {
    if (!pro.active || revalidatedThisLoad) return;
    revalidatedThisLoad = true;
    try {
      var r = await verifyLicenseWithGumroad(pro.key);
      var data = r.data;
      if (data && data.success === true) {
        var problem = licensePurchaseProblem(data.purchase || {});
        if (problem) { deactivate(true); if (window.__toast) window.__toast(problem); return; }
        pro.checkedAt = Date.now();
        persistLicense();
      } else if (data && data.success === false) {
        deactivate(true);
        if (window.__toast) window.__toast('This Pro license is no longer valid. Please check your Gumroad receipt.');
      }
    } catch (e) { /* offline — keep the locally verified license */ }
  }

  function openModal() {
    var modal = $('proModal');
    if (!modal) return;
    modal.hidden = false;
    requestAnimationFrame(function () { modal.classList.add('open'); });
    document.body.classList.add('modal-open');
    setLicenseStatus('', '');
    if (!pro.active) {
      var input = $('licenseKeyInput');
      if (input) setTimeout(function () { try { input.focus(); } catch (e) { /* noop */ } }, 60);
    }
    applyUI();
  }

  function closeModal() {
    var modal = $('proModal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  function bindModal() {
    var modal = $('proModal');
    if (!modal) return;
    var closeBtn = $('btnProClose');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) closeModal(); });
    var btnActivate = $('btnActivate');
    if (btnActivate) btnActivate.addEventListener('click', function () {
      var input = $('licenseKeyInput');
      activate(input ? input.value : '');
    });
    var input = $('licenseKeyInput');
    if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); activate(input.value); } });
    var btnDeactivate = $('btnDeactivate');
    if (btnDeactivate) btnDeactivate.addEventListener('click', function () { deactivate(false); });
    var activateBtn = $('proActivateBtn');
    if (activateBtn) activateBtn.addEventListener('click', function () { openModal(); });
    var stateLink = $('proModalBuy');
    if (stateLink) stateLink.setAttribute('href', PRODUCT_URL);
    /* GA4: Pro buy-button clicks (never sends the license key or email) */
    var buyLinks = document.querySelectorAll('a[href*="gumroad.com/l/"]');
    for (var i = 0; i < buyLinks.length; i++) {
      (function (a) {
        a.addEventListener('click', function () {
          var placement = a.id === 'proBuyBtn' ? 'section' : (a.id === 'proModalBuy' ? 'modal' : 'faq');
          track('pro_buy_click', { placement: placement });
        });
      })(buyLinks[i]);
    }
  }

  function init() {
    var stored = readStoredLicense();
    if (stored) {
      pro = { active: true, key: stored.key, email: stored.email || '', activatedAt: stored.activatedAt || 0, checkedAt: stored.checkedAt || 0 };
    }
    bindModal();
    applyUI();
    if (pro.active && Date.now() - (pro.checkedAt || 0) > RECHECK_MS) revalidateLicense();
  }

  window[API] = {
    isActive: function () { return !!pro.active; },
    key: function () { return pro.key; },
    maskKey: maskKey,
    openModal: openModal,
    closeModal: closeModal,
    activate: activate,
    deactivate: deactivate,
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    PRODUCT_URL: PRODUCT_URL,
    PRODUCT_ID: PRODUCT_ID
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
