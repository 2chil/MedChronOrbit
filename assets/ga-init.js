/* MedChronOrbit — Google Consent Mode v2 + Google Analytics 4 init.
   Loaded as a same-origin script so the page CSP can stay
   script-src 'self' https://www.googletagmanager.com (no unsafe-inline).
   analytics_storage is denied until the visitor accepts in the consent banner. */
(function () {
  'use strict';
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
    wait_for_update: 500
  });
  try {
    if (window.localStorage.getItem('medchronorbit_consent') === 'granted') {
      gtag('consent', 'update', { analytics_storage: 'granted' });
    }
  } catch (e) { /* storage blocked */ }
  gtag('js', new Date());
  gtag('config', 'G-MP1WEGSGJN');
  window.rltTrack = window.rltTrack || function (name, params) {
    try { gtag('event', name, params || {}); } catch (e) { /* analytics must never break the tool */ }
  };
  try {
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=G-MP1WEGSGJN';
    document.head.appendChild(s);
  } catch (e) { /* ignore */ }
})();
