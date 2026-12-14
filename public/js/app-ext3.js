(function initAndroidForceUpdater() {
      function parseVer(v) {
        return String(v || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
      }
      function compareSemver(a, b) {
        const pa = parseVer(a), pb = parseVer(b);
        for (let i = 0; i < 3; i++) {
          const da = pa[i] || 0, db = pb[i] || 0;
          if (da > db) return 1;
          if (da < db) return -1;
        }
        return 0;
      }
      let _pendingForceRel = null;
      let _visualPct = 0;
      let _targetPct = 0;
      let _lastStageMsg = '';
      let _animTimer = null;
      let _installerOpenedPending = false;
      const RING_CIRCUMFERENCE = 144.51;

      function renderProgressFrame(pct, msg) {
        const clamped = Math.max(1, Math.min(100, Math.round(pct)));
        const bar = document.getElementById('afu-progress-bar');
        const pctEl = document.getElementById('afu-progress-pct');
        const ring = document.getElementById('afu-ring-circle');
        const txt = document.getElementById('afu-progress-text');
        const stageEl = document.getElementById('afu-stage-label');
        const s1 = document.getElementById('afu-step-1');
        const s2 = document.getElementById('afu-step-2');
        const s3 = document.getElementById('afu-step-3');
        if (bar) bar.style.width = clamped + '%';
        if (pctEl) pctEl.textContent = clamped + '%';
        if (ring) ring.style.strokeDashoffset = (RING_CIRCUMFERENCE * (1 - clamped / 100)).toFixed(2);
        if (stageEl) {
          stageEl.textContent = clamped >= 100
            ? 'Ready to Install (100%)'
            : clamped >= 85
              ? 'Preparing Android Installer'
              : 'Downloading Update Package';
        }
        if (s1) s1.className = clamped >= 1 ? 'text-amber-300 font-bold' : 'text-slate-500';
        if (s2) s2.className = clamped >= 85 ? 'text-amber-300 font-bold' : 'text-slate-500';
        if (s3) s3.className = clamped >= 99 ? 'text-emerald-400 font-bold' : 'text-slate-500';
        if (txt && msg) {
          txt.textContent = msg === 'permission_required'
            ? 'Enable "Allow from this source" in Settings, then return here...'
            : msg === 'installer_opened'
              ? 'Update ready (100%) — Tap Update on Android popup!'
              : msg;
        }
      }

      function ensureAnimLoop() {
        if (_animTimer) return;
        _animTimer = setInterval(() => {
          if (_visualPct < _targetPct) {
            const diff = _targetPct - _visualPct;
            _visualPct += diff > 15 ? Math.ceil(diff / 4) : 1;
            renderProgressFrame(_visualPct, _lastStageMsg);
          } else if (_visualPct < 88 && _targetPct >= 1 && !_installerOpenedPending) {
            // Smooth creep during chunked/slow responses so animation keeps flowing
            _visualPct += 1;
            renderProgressFrame(_visualPct, _lastStageMsg);
          } else if (_visualPct >= 100) {
            clearInterval(_animTimer);
            _animTimer = null;
          }
        }, 45);
      }

      window.__onFitLiteApkProgress = function(pct, msg) {
        const wrap = document.getElementById('afu-progress-wrap');
        const errEl = document.getElementById('afu-err');
        const btn = document.getElementById('btn-afu-install');
        if (pct < 0) {
          if (_animTimer) { clearInterval(_animTimer); _animTimer = null; }
          _visualPct = 0; _targetPct = 0;
          if (errEl) { errEl.textContent = msg || 'Update download failed. Please retry.'; errEl.classList.remove('hidden'); }
          if (btn) { btn.disabled = false; btn.innerHTML = '<span>Retry Update</span><span>&rarr;</span>'; }
          return;
        }
        if (errEl) errEl.classList.add('hidden');
        if (wrap) wrap.classList.remove('hidden');
        const nextPct = Math.max(1, Math.min(100, Number(pct) || 1));
        _targetPct = Math.max(_targetPct, nextPct);
        if (msg) _lastStageMsg = msg;
        if (msg === 'installer_opened') {
          _installerOpenedPending = true;
          _targetPct = 100;
          if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span>Install / Re-open Update</span><span>&rarr;</span>';
          }
        }
        ensureAnimLoop();
      };

      window.__onFitLiteAppResume = function() {
        checkAndroidAppForceUpdate();
      };

      window.checkAndroidAppForceUpdate = async function(pushEv) {
        if (!window.FitLiteNative || typeof window.FitLiteNative.getVersionName !== 'function') return false;
        let installedVer = '2.1.0';
        try { installedVer = window.FitLiteNative.getVersionName() || '2.1.0'; } catch {}
        let targetRel = null;
        try {
          if (pushEv && pushEv.version) {
            const curRestId = window.state?.user?.restId || window.state?.user?.restaurantId || '';
            const audOk = !pushEv.audienceMode || pushEv.audienceMode === 'PUBLIC_ALL' || (Array.isArray(pushEv.allowedRestIds) && pushEv.allowedRestIds.includes(curRestId));
            if (audOk) targetRel = pushEv;
          }
          if (!targetRel) {
            const tok = getActiveAuthToken() || '';
            if (tok) {
              const vr = await fetch('/api/versions', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
              if (vr.ok) {
                const vd = await vr.json();
                if (Array.isArray(vd.releases) && vd.releases[0]) targetRel = vd.releases[0];
              }
            }
          }
          if (!targetRel) {
            const pr = await fetch('/api/public/android-app', { cache: 'no-store' });
            if (pr.ok) targetRel = await pr.json();
          }
        } catch {}
        if (!targetRel || !targetRel.version || targetRel.forceUpdate === false) return false;
        if (compareSemver(targetRel.version, installedVer) <= 0) return false;

        _pendingForceRel = targetRel;
        const m = document.getElementById('android-force-update-modal');
        if (!m) return true;
        const curEl = document.getElementById('afu-cur-ver');
        const newEl = document.getElementById('afu-new-ver');
        const ttlEl = document.getElementById('afu-title');
        const ntsEl = document.getElementById('afu-notes');
        if (curEl) curEl.textContent = installedVer.startsWith('v') ? installedVer : ('v' + installedVer);
        if (newEl) newEl.textContent = targetRel.version.startsWith('v') ? targetRel.version : ('v' + targetRel.version);
        if (ttlEl) ttlEl.textContent = targetRel.title || `FitLite.Pro ${targetRel.version}`;
        if (ntsEl) ntsEl.textContent = targetRel.notes || 'A mandatory new version of FitLite.Pro POS has been released. Update now to continue.';
        m.classList.remove('hidden');
        m.classList.add('flex');
        return true;
      };

      document.getElementById('btn-afu-install')?.addEventListener('click', () => {
        if (!_pendingForceRel || !window.FitLiteNative) return;
        const btn = document.getElementById('btn-afu-install');
        const wrap = document.getElementById('afu-progress-wrap');
        if (wrap) wrap.classList.remove('hidden');
        _visualPct = 1;
        _targetPct = 12;
        _installerOpenedPending = false;
        _lastStageMsg = 'Downloading update package...';
        renderProgressFrame(1, _lastStageMsg);
        ensureAnimLoop();
        if (btn) { btn.disabled = true; btn.innerHTML = '<span>Updating App (1% &ndash; 100%)...</span>'; }
        const url = _pendingForceRel.apkUrl || '/downloads/fitlite-pos.apk';
        window.FitLiteNative.downloadAndInstallUpdate(url, _pendingForceRel.version || '');
      });

      function closeAndroidMoreSheet() {
        document.getElementById('android-more-sheet')?.classList.remove('is-open');
      }
      function syncAndroidMoreSheetMeta() {
        const rn = document.getElementById('mob-sheet-rest-name');
        const um = document.getElementById('mob-sheet-user-meta');
        const vl = document.getElementById('mob-app-ver-label');
        const isSa = typeof isPlatformPortalUser === 'function' && isPlatformPortalUser(window.state?.user) && !window.state?.saInspecting;
        if (rn) rn.textContent = isSa ? 'FitLite.Pro Control Center' : (window.state?.profile?.restaurantName || 'FitLite.Pro POS');
        if (um) um.textContent = (window.state?.user?.role || 'Staff') + (window.state?.subscription?.planId ? (' • ' + window.state.subscription.planId + ' Plan') : '');
        if (vl) {
          if (window.FitLiteNative?.getVersionName) {
            let vStr = 'v2.3.2';
            try { vStr = 'v' + window.FitLiteNative.getVersionName(); } catch {}
            vl.textContent = 'APK ' + vStr;
          } else {
            const webV = (typeof currentAppVersion !== 'undefined' && currentAppVersion) ? currentAppVersion : 'v2.4.0';
            vl.textContent = 'Web ' + (webV.startsWith('v') ? webV : ('v' + webV));
          }
        }
      }
      document.getElementById('btn-mob-nav-more')?.addEventListener('click', () => {
        const sheet = document.getElementById('android-more-sheet');
        if (!sheet) return;
        syncAndroidMoreSheetMeta();
        if (typeof applySidebarPermissions === 'function') applySidebarPermissions();
        if (window.lucide) lucide.createIcons();
        sheet.classList.toggle('is-open');
      });
      document.getElementById('btn-mob-sheet-close')?.addEventListener('click', closeAndroidMoreSheet);
      document.getElementById('android-more-backdrop')?.addEventListener('click', closeAndroidMoreSheet);
      document.querySelectorAll('.mob-sheet-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          closeAndroidMoreSheet();
          if (typeof switchView === 'function' && btn.dataset.view) switchView(btn.dataset.view);
        });
      });
      document.getElementById('btn-mob-sheet-theme')?.addEventListener('click', () => {
        if (typeof toggleDarkLightTheme === 'function') toggleDarkLightTheme();
      });
      document.getElementById('btn-mob-sheet-logout')?.addEventListener('click', () => {
        closeAndroidMoreSheet();
        if (typeof logoutUser === 'function') logoutUser();
      });
      document.getElementById('btn-mob-check-update')?.addEventListener('click', async () => {
        closeAndroidMoreSheet();
        if (!window.FitLiteNative) {
          if (typeof switchView === 'function') switchView('versions');
          return;
        }
        const found = await window.checkAndroidAppForceUpdate();
        if (!found && typeof showToast === 'function') showToast('You are already on the latest FitLite.Pro Android build!', 'success');
      });
      document.getElementById('btn-mob-replay-tour')?.addEventListener('click', () => {
        closeAndroidMoreSheet();
        if (typeof window.openAndroidOnboardingTour === 'function') window.openAndroidOnboardingTour();
      });

      window.setAndroidMenuTab = function(tab) {
        const catBtn = document.getElementById('btn-mob-menu-tab-catalog');
        const formBtn = document.getElementById('btn-mob-menu-tab-form');
        const catWrap = document.getElementById('android-menu-catalog-wrap');
        const formWrap = document.getElementById('android-menu-form-wrap');
        const isForm = tab === 'form';
        catWrap?.classList.toggle('android-mob-hidden', isForm);
        formWrap?.classList.toggle('android-mob-hidden', !isForm);
        if (catBtn) catBtn.className = isForm ? 'py-2 px-3 rounded-full text-[#4A5D52] text-xs font-bold transition' : 'py-2 px-3 rounded-full bg-[#0B4F30] text-white text-xs font-extrabold shadow-sm transition';
        if (formBtn) formBtn.className = isForm ? 'py-2 px-3 rounded-full bg-[#0B4F30] text-white text-xs font-extrabold shadow-sm transition' : 'py-2 px-3 rounded-full text-[#4A5D52] text-xs font-bold transition';
      };
      document.getElementById('btn-mob-menu-tab-catalog')?.addEventListener('click', () => window.setAndroidMenuTab('catalog'));
      document.getElementById('btn-mob-menu-tab-form')?.addEventListener('click', () => window.setAndroidMenuTab('form'));

      window.jumpAndroidPosSection = function(sec) {
        const mode = (sec === 'menu' || sec === 'bill') ? sec : 'tables';
        const cardId = mode === 'bill' ? 'android-pos-card-bill' : (mode === 'menu' ? 'android-pos-card-menu' : 'android-pos-card-tables');
        const target = document.getElementById(cardId);
        const mainEl = document.querySelector('#app-sidebar + div > main') || document.querySelector('main');
        const updatePills = (activeSec) => {
          const actCls = 'py-1.5 px-2 rounded-full bg-[#0B4F30] text-white shadow-sm active:scale-95 transition';
          const idleCls = 'py-1.5 px-2 rounded-full bg-white border border-[#E5DFCE] text-[#0B4F30] shadow-xs active:scale-95 transition';
          const bt = document.getElementById('btn-jump-pos-tables');
          const bm = document.getElementById('btn-jump-pos-menu');
          const bb = document.getElementById('btn-jump-pos-bill');
          if (bt) bt.className = activeSec === 'tables' ? actCls : idleCls;
          if (bm) bm.className = activeSec === 'menu' ? actCls : idleCls;
          if (bb) bb.className = activeSec === 'bill' ? actCls : idleCls;
        };
        updatePills(mode);
        window._fitlitePosScrollLockUntil = Date.now() + 750;
        if (target && mainEl) {
          const stickBar = document.getElementById('android-pos-quickjump');
          const stickH = (stickBar && stickBar.offsetHeight) ? stickBar.offsetHeight + 8 : 48;
          const mRect = mainEl.getBoundingClientRect();
          const tRect = target.getBoundingClientRect();
          const topTarget = mode === 'tables' ? 0 : Math.max(0, mainEl.scrollTop + (tRect.top - mRect.top) - stickH);
          try { mainEl.scrollTo({ top: topTarget, behavior: 'smooth' }); }
          catch (_) { mainEl.scrollTop = topTarget; }
          target.style.transition = 'box-shadow 0.25s ease';
          target.style.boxShadow = '0 0 0 2px #0B4F30';
          setTimeout(() => { if (target) target.style.boxShadow = ''; }, 900);
        }
      };
      (function bindAndroidPosScrollTracker() {
        const mainEl = document.querySelector('#app-sidebar + div > main') || document.querySelector('main');
        if (!mainEl || mainEl._fitlitePosScrollBound) return;
        mainEl._fitlitePosScrollBound = true;
        mainEl.addEventListener('scroll', () => {
          if (window._fitlitePosScrollLockUntil && Date.now() < window._fitlitePosScrollLockUntil) return;
          if (!document.documentElement.classList.contains('boot-android-app')) return;
          const vc = document.getElementById('view-counter');
          if (!vc || vc.classList.contains('hidden')) return;
          const bC = document.getElementById('android-pos-card-bill');
          const mC = document.getElementById('android-pos-card-menu');
          const mTop = mainEl.getBoundingClientRect().top + 90;
          let activeSec = 'tables';
          if (bC && bC.getBoundingClientRect().top <= mTop + 140) activeSec = 'bill';
          else if (mC && mC.getBoundingClientRect().top <= mTop + 40) activeSec = 'menu';
          const actCls = 'py-1.5 px-2 rounded-full bg-[#0B4F30] text-white shadow-sm active:scale-95 transition';
          const idleCls = 'py-1.5 px-2 rounded-full bg-white border border-[#E5DFCE] text-[#0B4F30] shadow-xs active:scale-95 transition';
          const bt = document.getElementById('btn-jump-pos-tables');
          const bm = document.getElementById('btn-jump-pos-menu');
          const bb = document.getElementById('btn-jump-pos-bill');
          if (bt) bt.className = activeSec === 'tables' ? actCls : idleCls;
          if (bm) bm.className = activeSec === 'menu' ? actCls : idleCls;
          if (bb) bb.className = activeSec === 'bill' ? actCls : idleCls;
        }, { passive: true });
      })();

      window.__fitliteAndroidBack = function() {
        const fuModal = document.getElementById('android-force-update-modal');
        if (fuModal && !fuModal.classList.contains('hidden')) return true;
        const stScreen = document.getElementById('android-status-screen');
        if (stScreen && stScreen.classList.contains('is-open')) {
          stScreen.classList.remove('is-open');
          return true;
        }
        const sheet = document.getElementById('android-more-sheet');
        if (sheet && sheet.classList.contains('is-open')) { closeAndroidMoreSheet(); return true; }
        const sb = document.getElementById('app-sidebar');
        if (sb && sb.classList.contains('translate-x-0') && window.innerWidth < 1024) {
          if (typeof closeMobileSidebar === 'function') closeMobileSidebar();
          return true;
        }
        const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
        document.dispatchEvent(escEv);
        if (window.state?.authenticated) {
          const isSa = typeof isPlatformPortalUser === 'function' && isPlatformPortalUser(window.state?.user) && !window.state?.saInspecting;
          const homeView = isSa ? 'superadmin' : 'counter';
          if (window.state.activeView && window.state.activeView !== homeView && typeof switchView === 'function') {
            switchView(homeView);
            return true;
          }
        }
        return false;
      };

      // Android 3-Step Onboarding Carousel Controller
      let _aoIdx = 0;
      let _aoTouchX = 0;
      function setAoSlide(idx) {
        _aoIdx = Math.max(0, Math.min(2, Number(idx) || 0));
        const track = document.getElementById('ao-track');
        if (track) track.style.transform = `translateX(-${_aoIdx * 100}%)`;
        const ctaWrap = document.getElementById('ao-cta-wrap');
        const finalWrap = document.getElementById('ao-final-cta');
        if (ctaWrap && finalWrap) {
          ctaWrap.classList.toggle('hidden', _aoIdx === 2);
          finalWrap.classList.toggle('hidden', _aoIdx !== 2);
        }
        document.querySelectorAll('[data-ao-dot]').forEach(d => {
          const di = Number(d.getAttribute('data-ao-dot'));
          d.className = di === _aoIdx
            ? 'w-5 h-2 rounded-full bg-[#E5AF3A] transition-all'
            : 'w-2 h-2 rounded-full bg-[#D7CEB8] transition-all';
        });
      }
      function finishAndroidOnboarding(mode) {
        try { localStorage.setItem('fitlite_onboarded_v2', '1'); } catch {}
        document.documentElement.classList.remove('boot-android-onboarding');
        document.getElementById('android-onboarding')?.classList.remove('is-tour-open');
        if (!window.state?.authenticated) {
          document.documentElement.classList.add('boot-open-auth-gate');
          if (mode && typeof setAuthGateMode === 'function') setAuthGateMode(mode);
        }
      }
      window.openAndroidOnboardingTour = function() {
        setAoSlide(0);
        const onb = document.getElementById('android-onboarding');
        if (onb) onb.classList.add('is-tour-open');
        document.documentElement.classList.add('boot-android-onboarding');
      };
      document.getElementById('btn-ao-skip')?.addEventListener('click', () => finishAndroidOnboarding('login'));
      document.getElementById('btn-ao-next')?.addEventListener('click', () => setAoSlide(_aoIdx + 1));
      document.getElementById('btn-ao-get-started')?.addEventListener('click', () => finishAndroidOnboarding('signup'));
      document.querySelectorAll('[data-ao-dot]').forEach(d => {
        d.addEventListener('click', () => setAoSlide(Number(d.getAttribute('data-ao-dot'))));
      });
      const aoVp = document.getElementById('ao-viewport');
      aoVp?.addEventListener('touchstart', (ev) => { _aoTouchX = ev.changedTouches?.[0]?.clientX || 0; }, { passive: true });
      aoVp?.addEventListener('touchend', (ev) => {
        const dx = (ev.changedTouches?.[0]?.clientX || 0) - _aoTouchX;
        if (Math.abs(dx) > 45) setAoSlide(_aoIdx + (dx < 0 ? 1 : -1));
      }, { passive: true });

      // Android Account Status Overlay Controller (Screens 9, 10, 11)
      let _assCurrentKind = 'blocked';
      window.showAndroidStatusScreen = function(kind, reasonText) {
        const el = document.getElementById('android-status-screen');
        if (!el) return;
        _assCurrentKind = kind || 'blocked';
        const img = document.getElementById('ass-img');
        const title = document.getElementById('ass-title');
        const desc = document.getElementById('ass-desc');
        const detailsBox = document.getElementById('ass-details');
        const detailsMsg = document.getElementById('ass-details-msg');
        const btnP = document.getElementById('ass-btn-primary-label');
        const btnS = document.getElementById('ass-btn-secondary');
        if (detailsBox) detailsBox.classList.add('hidden');
        if (detailsMsg) detailsMsg.textContent = reasonText || '';
        if (_assCurrentKind === 'suspended') {
          if (img) img.src = '/app-art/chef-suspended.gif';
          if (title) title.textContent = 'Account suspended';
          if (desc) desc.textContent = 'Your account access is on hold.';
          if (btnP) btnP.textContent = 'View details';
          if (btnS) btnS.textContent = 'Back to Login';
        } else if (_assCurrentKind === 'trial') {
          if (img) img.src = '/app-art/chef-trial.gif';
          if (title) title.textContent = 'Free trial ended';
          if (desc) desc.textContent = 'Choose a plan to continue using FitLite.Pro.';
          if (btnP) btnP.textContent = 'View plans';
          if (btnS) btnS.textContent = 'Continue on 7-Day Free Trial';
        } else if (_assCurrentKind === 'offline') {
          if (img) img.src = '/app-art/chef-offline.gif';
          if (title) title.textContent = 'No internet connection';
          if (desc) desc.textContent = 'Check your connection and try again.';
          if (btnP) btnP.textContent = 'Try again';
          if (btnS) btnS.textContent = 'Close';
        } else {
          if (img) img.src = '/app-art/chef-blocked.gif';
          if (title) title.textContent = 'Account blocked';
          if (desc) desc.textContent = 'Contact support to review your access.';
          if (btnP) btnP.textContent = 'Contact support';
          if (btnS) btnS.textContent = 'Back to Login';
        }
        el.classList.add('is-open');
      };
      document.getElementById('ass-btn-primary')?.addEventListener('click', () => {
        const el = document.getElementById('android-status-screen');
        if (_assCurrentKind === 'trial') {
          el?.classList.remove('is-open');
          if (typeof switchView === 'function') switchView('plans');
        } else if (_assCurrentKind === 'offline') {
          if (navigator.onLine) {
            el?.classList.remove('is-open');
            if (typeof hydrateFromBackend === 'function') hydrateFromBackend(true);
          } else {
            document.getElementById('ass-details')?.classList.remove('hidden');
            const m = document.getElementById('ass-details-msg');
            if (m) m.textContent = 'Still offline. Connect to Wi-Fi or mobile data and tap Try again.';
          }
        } else if (_assCurrentKind === 'suspended') {
          document.getElementById('ass-details')?.classList.toggle('hidden');
        } else {
          window.open('mailto:contactpos.pr@gmail.com?subject=FitLite.Pro%20Account%20Review', '_blank');
        }
      });
      document.getElementById('ass-btn-secondary')?.addEventListener('click', () => {
        document.getElementById('android-status-screen')?.classList.remove('is-open');
        if (_assCurrentKind !== 'trial' && _assCurrentKind !== 'offline' && typeof logoutUser === 'function' && window.state?.authenticated) {
          logoutUser();
        }
      });
      window.addEventListener('offline', () => {
        if (document.documentElement.classList.contains('boot-android-app')) {
          window.showAndroidStatusScreen?.('offline', 'Waiting for internet connection...');
        }
      });
      window.addEventListener('online', () => {
        if (_assCurrentKind === 'offline') {
          document.getElementById('android-status-screen')?.classList.remove('is-open');
        }
      });

      try {
        if (window.lucide) lucide.createIcons();
        window.FitLiteNative?.onAppReady?.();
      } catch {}
      window.addEventListener('load', () => {
        try { window.FitLiteNative?.onAppReady?.(); } catch {}
        syncAndroidMoreSheetMeta();
        checkAndroidAppForceUpdate();
        if (window.FitLiteNative) {
          setInterval(() => {
            if (document.visibilityState === 'visible') checkAndroidAppForceUpdate();
          }, 20000);
        }
      });
    })();
