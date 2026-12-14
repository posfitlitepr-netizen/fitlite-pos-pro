(function () {
  try {
    var p = (location.pathname || '').toLowerCase();
    var hst = (location.hostname || '').toLowerCase();
    var sp = new URLSearchParams(location.search || '');
    var hasDeepLink = !!(sp.get('claimOffer') || sp.get('go'));
    var reservedSubs = { www: 1, pos: 1, admin: 1, superadmin: 1, api: 1 };
    var subSlug = '';
    if (hst.endsWith('.pos.getfood.store')) {
      var s1 = hst.slice(0, -'.pos.getfood.store'.length);
      if (s1 && s1.indexOf('.') === -1 && !reservedSubs[s1]) subSlug = s1;
    } else if (hst.endsWith('.getfood.store')) {
      var s2 = hst.slice(0, -'.getfood.store'.length);
      if (s2 && s2.indexOf('.') === -1 && !reservedSubs[s2]) subSlug = s2;
    } else if (hst.endsWith('.localhost')) {
      var s3 = hst.slice(0, -'.localhost'.length);
      if (s3 && s3.indexOf('.') === -1 && !reservedSubs[s3]) subSlug = s3;
    }
    var qrMatch = p.match(/^\/qr\/([a-z0-9-]+)(?:\/([a-z0-9_-]+))?/i);
    var storeMatch = p.match(/^\/store\/([a-z0-9-]+)/i);
    var qrSlug = qrMatch ? qrMatch[1].toLowerCase() : (sp.get('qr') ? String(sp.get('slug') || subSlug || '').toLowerCase() : '');
    var storeSlug = storeMatch ? storeMatch[1].toLowerCase() : subSlug;
    var isPublicStore = Boolean(qrSlug || storeSlug);
    var isSa = !isPublicStore && (hst.indexOf('superadmin.') === 0 || hst === 'superadmin' || p.endsWith('/superadmin') || p.indexOf('/superadmin/') !== -1 || location.hash === '#superadmin');
    var isAndroidApp = !isPublicStore && (sp.get('app') === 'android' || /FitLiteAndroidApp/i.test(navigator.userAgent || '') || Boolean(window.FitLiteNative));
    window.__FITLITE_ANDROID_APP__ = isAndroidApp;
    window.__FITLITE_IS_PUBLIC_STORE__ = isPublicStore;

    function _bootJwtRole(t) {
      try {
        var b = String(t || '').split('.')[1];
        if (!b) return '';
        var d = JSON.parse(atob(b.replace(/-/g, '+').replace(/_/g, '/')));
        return (d && d.role) || '';
      } catch (e) { return ''; }
    }
    var rawSaSess = localStorage.getItem('fitlite_sa_session_v1');
    var saTok = sessionStorage.getItem('fitlite_sa_token') || localStorage.getItem('fitlite_sa_token');
    if (localStorage.getItem('fitlite_sa_token')) {
      try { if (saTok) sessionStorage.setItem('fitlite_sa_token', saTok); localStorage.removeItem('fitlite_sa_token'); } catch (e) {}
    }
    var legacyTok = localStorage.getItem('fitlite_token');
    var legacyRole = _bootJwtRole(legacyTok);
    if (!saTok && (legacyRole === 'Superadmin' || legacyRole === 'PlatformTeam')) {
      saTok = legacyTok;
      try { sessionStorage.setItem('fitlite_sa_token', saTok); } catch (e) {}
      if (!rawSaSess && localStorage.getItem('fitlite_session_v1')) {
        rawSaSess = localStorage.getItem('fitlite_session_v1');
        try { localStorage.setItem('fitlite_sa_session_v1', rawSaSess); } catch (e) {}
      }
    }
    var rawSess = isSa ? rawSaSess : localStorage.getItem('fitlite_session_v1');
    var sess = rawSess ? JSON.parse(rawSess) : null;
    var tok = isSa ? saTok : legacyTok;
    var theme = localStorage.getItem('fitlite_theme');
    if (theme === 'dark') document.documentElement.classList.add('dark-mode');

    if (isPublicStore) {
      document.documentElement.classList.add('boot-public-store', 'boot-hide-website', 'boot-hide-gates');
      document.documentElement.classList.remove('app-logged-in', 'boot-dashboard-loading', 'boot-open-auth-gate', 'boot-android-app');
      try {
        if (qrSlug) {
          var qrTbl = qrMatch ? (qrMatch[2] || 'T1').toUpperCase() : String(sp.get('table') || 'T1').toUpperCase();
          var did = '';
          try { did = localStorage.getItem('fitlite_qr_device_id') || ''; } catch (e2) {}
          window.__fitlitePrefetchedQrKey = qrSlug + ':' + qrTbl;
          window.__fitlitePrefetchedQrPromise = fetch('/api/public/qr-table?slug=' + encodeURIComponent(qrSlug) + '&table=' + encodeURIComponent(qrTbl) + '&deviceId=' + encodeURIComponent(did))
            .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
            .catch(function () { return null; });
        } else if (storeSlug) {
          window.__fitlitePrefetchedStoreSlug = storeSlug;
          window.__fitlitePrefetchedStorePromise = fetch('/api/public/store?slug=' + encodeURIComponent(storeSlug))
            .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
            .catch(function () { return null; });
        }
      } catch (ep) {}
    } else if (isAndroidApp && !isSa) {
      document.documentElement.classList.add('boot-hide-website', 'boot-android-app');
      if (sp.get('insets') === '1') {
        document.documentElement.style.setProperty('--android-top-safe', '12px');
      }
      var onboardDone = false;
      try { onboardDone = localStorage.getItem('fitlite_onboarded_v2') === '1'; } catch (eo) {}
      if (sess && sess.authenticated && sess.user && sess.user.role !== 'Superadmin' && sess.user.role !== 'PlatformTeam' && tok) {
        document.documentElement.classList.add('boot-hide-gates', 'app-logged-in');
      } else {
        document.documentElement.classList.add('boot-open-auth-gate');
        document.documentElement.classList.remove('app-logged-in');
        if (!onboardDone && !hasDeepLink && !isPublicStore) {
          document.documentElement.classList.add('boot-android-onboarding');
        }
      }
    } else if (isSa) {
      document.documentElement.classList.add('boot-hide-website', 'boot-sa-brand');
      if (sess && sess.authenticated && sess.user && (sess.user.role === 'Superadmin' || sess.user.role === 'PlatformTeam') && tok) {
        document.documentElement.classList.add('boot-hide-gates');
        if (!isAndroidApp && !isPublicStore) document.documentElement.classList.add('boot-dashboard-loading');
        if (isAndroidApp) document.documentElement.classList.add('boot-android-app', 'app-logged-in');
      }
    } else if (sess && sess.authenticated && sess.user && sess.user.role !== 'Superadmin' && sess.user.role !== 'PlatformTeam') {
      document.documentElement.classList.add('boot-hide-website', 'boot-hide-gates', 'app-logged-in');
      if (!isAndroidApp && !isPublicStore && tok) document.documentElement.classList.add('boot-dashboard-loading');
    } else if (hasDeepLink && !isPublicStore) {
      document.documentElement.classList.add('boot-hide-website', 'boot-open-auth-gate');
    }

    window.__fitliteDashBootStart = performance.now();
    window.__fitliteShowDashboardLoader = function (statusText, customTitle) {
      if (window.__FITLITE_IS_PUBLIC_STORE__) return;
      var root = document.documentElement;
      root.classList.add('boot-dashboard-loading');
      root.classList.remove('boot-dashboard-leaving');
      var titleEl = document.getElementById('fdl-title-custom');
      var loaderEl = document.getElementById('fitlite-dashboard-loader');
      if (titleEl && loaderEl) {
        if (customTitle) {
          titleEl.textContent = customTitle;
          loaderEl.classList.add('fdl-custom-mode');
        } else {
          loaderEl.classList.remove('fdl-custom-mode');
        }
      }
      var st = document.getElementById('fdl-status-text');
      if (st) st.textContent = statusText || 'Loading Dashboard...';
      if (window.__fitliteDashTimer) clearTimeout(window.__fitliteDashTimer);
      window.__fitliteDashTimer = setTimeout(function () {
        if (window.__fitliteDismissDashboardLoader) window.__fitliteDismissDashboardLoader(true);
      }, customTitle ? 9000 : 5000);
    };
    window.__fitliteDismissDashboardLoader = function (immediate) {
      var root = document.documentElement;
      if (!root.classList.contains('boot-dashboard-loading')) return;
      if (window.__fitliteDashTimer) { clearTimeout(window.__fitliteDashTimer); window.__fitliteDashTimer = null; }
      var finish = function () {
        root.classList.add('boot-dashboard-leaving');
        setTimeout(function () {
          root.classList.remove('boot-dashboard-loading', 'boot-dashboard-leaving');
          var loaderEl = document.getElementById('fitlite-dashboard-loader');
          if (loaderEl) loaderEl.classList.remove('fdl-custom-mode');
        }, immediate ? 60 : 240);
      };
      var elapsed = performance.now() - (window.__fitliteDashBootStart || 0);
      if (!immediate && elapsed < 360) {
        setTimeout(finish, Math.max(0, 360 - elapsed));
      } else {
        finish();
      }
    };
    window.showActionLoader = function (subjectTitle, statusSubtitle) {
      window.__fitliteDashBootStart = performance.now();
      if (window.__fitliteShowDashboardLoader) {
        window.__fitliteShowDashboardLoader(statusSubtitle || 'Please wait...', subjectTitle || 'Processing...');
      }
    };
    window.hideActionLoader = function (immediate) {
      if (window.__fitliteDismissDashboardLoader) {
        window.__fitliteDismissDashboardLoader(Boolean(immediate));
      }
    };
    if (document.documentElement.classList.contains('boot-dashboard-loading')) {
      window.__fitliteDashTimer = setTimeout(function () {
        if (window.__fitliteDismissDashboardLoader) window.__fitliteDismissDashboardLoader(true);
      }, 5000);
    }
  } catch (e) {}
})();
