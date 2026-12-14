// === PLATFORM-SPECIFIC PWA INSTALL GUIDE MODAL ===
    window.openPlatformInstallGuide = function() {
      const ua = navigator.userAgent || '';
      const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      const isAndroid = /Android/i.test(ua);
      const isCrOS = /CrOS/i.test(ua);
      const isMac = /Macintosh|Mac OS X/i.test(ua) && !isIOS;
      const isLinux = /Linux/i.test(ua) && !isAndroid && !isCrOS;

      let platform = 'Windows PC / Laptop';
      let steps = [
        'Open <strong>pos.getfood.store</strong> in Google Chrome or Microsoft Edge.',
        'Click the <strong>Install App (⊕)</strong> icon in the right side of the address bar.',
        'Click <strong>Install</strong> to launch FitLite.Pro as a standalone desktop app.'
      ];
      if (isIOS) {
        platform = /iPad/i.test(ua) ? 'iPad (Safari)' : 'iPhone (Safari)';
        steps = [
          'Open <strong>pos.getfood.store</strong> in Apple Safari.',
          'Tap the <strong>Share (↑)</strong> icon in the toolbar.',
          'Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.'
        ];
      } else if (isAndroid) {
        platform = 'Android Mobile / Tablet';
        steps = [
          'Open <strong>pos.getfood.store</strong> in Google Chrome.',
          'Tap the <strong>⋮ Menu</strong> icon in the top-right corner.',
          'Tap <strong>Install App</strong> or <strong>Add to Home Screen</strong> and confirm.'
        ];
      } else if (isCrOS) {
        platform = 'Chromebook';
        steps = [
          'Open <strong>pos.getfood.store</strong> in Chrome.',
          'Click the <strong>Install (⊕)</strong> icon in the address bar.',
          'Click <strong>Install</strong> — FitLite.Pro will pin cleanly to your Shelf.'
        ];
      } else if (isMac) {
        platform = 'macOS / MacBook';
        steps = [
          '<strong>Chrome / Edge:</strong> Click the <strong>Install (⊕)</strong> icon in the address bar.',
          '<strong>Safari (macOS Sonoma+):</strong> Click <strong>File → Add to Dock</strong>.',
          'FitLite.Pro opens as a standalone native window with your FL icon.'
        ];
      } else if (isLinux) {
        platform = 'Linux Desktop';
        steps = [
          'Open <strong>pos.getfood.store</strong> in Chrome, Brave, or Chromium.',
          'Click the <strong>Install (⊕)</strong> icon in the address bar (or Menu → Save and Share → Install).',
          'Launch FitLite.Pro directly from your Applications menu.'
        ];
      }

      let modal = document.getElementById('pwa-platform-guide-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'pwa-platform-guide-modal';
        modal.className = 'fixed inset-0 z-[9998] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';
        modal.innerHTML = `<div class="bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl">
          <div style="height:4px;background:#f59e0b;"></div>
          <div class="p-5 space-y-4">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-3">
                <img src="/icon-192.png" alt="FL" class="w-10 h-10 rounded-xl border border-amber-400/50" />
                <div>
                  <h3 class="text-sm font-extrabold text-slate-900 dark:text-white">Install FitLite.Pro App</h3>
                  <p id="ppg-platform" class="text-[11px] font-semibold text-amber-600"></p>
                </div>
              </div>
              <button type="button" id="ppg-close" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">✕</button>
            </div>
            <ol id="ppg-steps" class="list-decimal pl-5 space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"></ol>
            <button type="button" id="ppg-done" class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">Got It</button>
          </div>
        </div>`;
        document.body.appendChild(modal);
        modal.addEventListener('click', (ev) => {
          if (ev.target === modal || ev.target.closest('#ppg-close') || ev.target.closest('#ppg-done')) modal.classList.add('hidden');
        });
      }
      modal.querySelector('#ppg-platform').textContent = 'Detected: ' + platform;
      modal.querySelector('#ppg-steps').innerHTML = steps.map(s => `<li>${s}</li>`).join('');
      modal.classList.remove('hidden');
    };

    // === INSTALLED PWA ONLY: 10-15 SECOND HONEST STARTUP BOOT SEQUENCE ===
    // Normal browser tabs, website visits, and browser refreshes bypass this splash immediately.
    (function initFitLiteStartupSplash() {
      const splash = document.getElementById('fitlite-boot-splash');
      const isNativeAndroid = window.__FITLITE_ANDROID_APP__ || Boolean(window.FitLiteNative) || document.documentElement.classList.contains('boot-android-app') || new URLSearchParams(location.search || '').get('app') === 'android' || /FitLiteAndroidApp/i.test(navigator.userAgent || '');
      if (window.__FITLITE_PREVIEW__ || isNativeAndroid) { if (splash) { splash.classList.add('boot-done'); splash.style.display = 'none'; } return; }
      const isPwaLaunch = window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches ||
        window.navigator.standalone === true;
      if (!isPwaLaunch) {
        if (splash) { splash.classList.add('boot-done'); }
        return;
      }
      if (!splash) return;
      splash.style.display = 'flex';
      splash.classList.remove('boot-done');

      const bar = document.getElementById('fbs-progress-bar');
      const pctEl = document.getElementById('fbs-pct-text');
      const statusEl = document.getElementById('fbs-status-text');
      const errPanel = document.getElementById('fbs-error-panel');
      const errMsg = document.getElementById('fbs-error-msg');
      const mntPanel = document.getElementById('fbs-maint-panel');
      const mntMsg = document.getElementById('fbs-maint-msg');
      const setupRow = document.getElementById('fbs-step-setup');

      function setProg(p, msg) {
        if (bar) bar.style.width = Math.min(100, Math.max(0, p)) + '%';
        if (pctEl) pctEl.textContent = Math.round(p) + '%';
        if (msg && statusEl) statusEl.textContent = msg;
      }
      function setBadge(id, text, cls) {
        const el = document.getElementById('fbs-badge-' + id);
        if (!el) return;
        el.textContent = text;
        el.className = 'fbs-st-badge ' + cls;
      }
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));

      async function runBootSequence(ignoreMaint) {
        const bootStart = Date.now();
        errPanel?.classList.add('hidden');
        mntPanel?.classList.add('hidden');
        setupRow?.classList.add('hidden');
        setBadge('health', 'Checking...', 'fbs-st-run');
        setBadge('session', 'Waiting', 'fbs-st-wait');
        setBadge('sync', 'Waiting', 'fbs-st-wait');
        setProg(12, 'Connecting to FitLite.Pro cloud...');

        // STEP 1: Real Server Health & Live Maintenance Check (NEVER fake success)
        let activeMaint = null;
        try {
          if (!navigator.onLine) throw new Error('Device is offline. Please reconnect to the internet.');
          const hRes = await fetch('/api/health', { cache: 'no-store' });
          if (!hRes.ok) throw new Error('Server health check returned HTTP ' + hRes.status);
          const hData = await hRes.json();
          if (!hData || !hData.ok) throw new Error('Server reported unhealthy status.');

          const mRes = await fetch('/api/public/maintenance', { cache: 'no-store' }).catch(() => null);
          if (mRes && mRes.ok) {
            const mData = await mRes.json().catch(() => ({}));
            const list = mData.notices || mData.schedules || [];
            activeMaint = list.find(m => m.status === 'Active') || null;
          }
        } catch (err) {
          setBadge('health', 'Failed', 'fbs-st-err');
          setProg(18, 'Connection failed');
          if (errMsg) errMsg.textContent = err.message || 'Unable to connect to FitLite.Pro server.';
          errPanel?.classList.remove('hidden');
          return;
        }

        if (activeMaint && !ignoreMaint) {
          setBadge('health', 'Maintenance', 'fbs-st-run');
          setProg(28, 'Maintenance window active');
          if (mntMsg) mntMsg.textContent = `${activeMaint.subject} (${activeMaint.startTime} – ${activeMaint.endTime} ${activeMaint.timezone || 'IST'})`;
          mntPanel?.classList.remove('hidden');
          return;
        }

        setBadge('health', 'Connected', 'fbs-st-ok');
        setProg(34, 'Verifying active session...');
        await sleep(1800);

        // STEP 2: Real Session Verification
        setBadge('session', 'Verifying...', 'fbs-st-run');
        const tok = getActiveAuthToken() || '';
        let sessionValid = false;
        let needsSetup = false;
        if (tok) {
          try {
            const sRes = await fetch('/api/state', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
            if (sRes.ok) {
              const sData = await sRes.json();
              sessionValid = true;
              if (sData?.restaurant?.mustChangePassword) needsSetup = true;
              setBadge('session', 'Verified', 'fbs-st-ok');
            } else if (sRes.status === 401) {
              localStorage.removeItem('fitlite_token');
              setBadge('session', 'Sign In Needed', 'fbs-st-wait');
            } else {
              throw new Error('Session check returned HTTP ' + sRes.status);
            }
          } catch (err) {
            setBadge('session', 'Error', 'fbs-st-err');
            if (errMsg) errMsg.textContent = 'Session verification failed: ' + (err.message || 'Network error');
            errPanel?.classList.remove('hidden');
            return;
          }
        } else {
          setBadge('session', 'Guest Ready', 'fbs-st-ok');
        }
        setProg(58, needsSetup ? 'Account setup required...' : 'Synchronizing workspace & cloud data...');
        await sleep(1600);

        // Show Account Setup row ONLY when actually required
        if (needsSetup && setupRow) {
          setupRow.classList.remove('hidden');
          const syncLbl = document.getElementById('fbs-step-sync-label');
          if (syncLbl) syncLbl.textContent = '4. Workspace & Cloud Synchronization';
          setBadge('setup', 'Required', 'fbs-st-run');
          setProg(72, 'Preparing first-time account setup...');
          await sleep(1400);
          setBadge('setup', 'Ready', 'fbs-st-ok');
        }

        // STEP 3: Real Workspace & Cloud Data Sync
        setBadge('sync', 'Syncing...', 'fbs-st-run');
        if (sessionValid && typeof hydrateFromBackend === 'function') {
          const synced = await hydrateFromBackend(true);
          if (!synced) {
            setBadge('sync', 'Sync Failed', 'fbs-st-err');
            if (errMsg) errMsg.textContent = 'Workspace sync could not complete. Please retry.';
            errPanel?.classList.remove('hidden');
            return;
          }
          setBadge('sync', 'Synced', 'fbs-st-ok');
        } else {
          setBadge('sync', 'Ready', 'fbs-st-ok');
        }

        // Ensure smooth 10-15s startup duration on installed PWA launches
        const elapsed = Date.now() - bootStart;
        const minDurationMs = 10500;
        if (elapsed < minDurationMs) {
          setProg(92, 'Finalizing dashboard...');
          await sleep(minDurationMs - elapsed);
        }

        setProg(100, 'Welcome to FitLite.Pro!');
        await sleep(350);
        splash.classList.add('boot-done');
      }

      document.getElementById('btn-fbs-retry')?.addEventListener('click', () => runBootSequence(false));
      document.getElementById('btn-fbs-maint-retry')?.addEventListener('click', () => runBootSequence(false));
      document.getElementById('btn-fbs-maint-continue')?.addEventListener('click', () => runBootSequence(true));

      runBootSequence(false);
    })();

    // === GLOBAL KEYBOARD ENGINE (Enter-to-Submit, Ctrl+K/S/P/Enter, Esc, Alt+1..6, Accessibility) ===
    (function initFitLiteKeyboard() {
      function isElVisible(el) {
        if (!el) return false;
        if (el.classList.contains('hidden')) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && (el.offsetParent !== null || cs.position === 'fixed');
      }

      function closeModalEl(id, closeBtnId) {
        const el = document.getElementById(id);
        if (!el || el.classList.contains('hidden') || getComputedStyle(el).display === 'none') return false;
        if (closeBtnId && document.getElementById(closeBtnId)) {
          document.getElementById(closeBtnId).click();
          return true;
        }
        el.classList.add('hidden');
        el.classList.remove('flex');
        if (el.style.display === 'flex' || el.style.display === 'block') el.style.display = 'none';
        return true;
      }

      function handleCloseTopOverlay() {
        const order = [
          ['sa-smtp-config-modal', 'btn-sa-smtp-close'],
          ['sct-member-profile-modal', 'btn-sct-prof-close'],
          ['cf-qr-welcome-modal', 'btn-cf-qr-popup-close'],
          ['bill-qr-zoom-modal', ''],
          ['sah-ticket-modal', 'btn-sah-modal-close'],
          ['sa-record-pay-modal', 'btn-sarp-close'],
          ['sa-delete-rest-modal', 'btn-close-sa-delete-rest'],
          ['sa-manage-modal', 'btn-close-sa-manage'],
          ['upgrade-lock-modal', 'btn-upg-close'],
          ['manual-pay-modal', 'btn-mp-close'],
          ['cf-auth-modal', 'btn-cf-auth-close'],
          ['cf-checkout-modal', 'btn-cf-checkout-close'],
          ['bill-detail-modal', 'btn-close-bill-detail'],
          ['waitlist-modal', 'btn-close-waitlist'],
          ['qr-print-modal', 'btn-close-qr-print'],
          ['scan-sim-modal', 'btn-close-sim'],
          ['sas-reset-modal', 'btn-sas-reset-cancel'],
          ['sa-add-outlet-drawer', ''],
          ['sm-add-drawer', ''],
          ['topbar-notif-panel', '']
        ];
        for (const [mid, bid] of order) {
          if (closeModalEl(mid, bid)) return true;
        }
        const fuModal = document.getElementById('android-force-update-modal');
        if (fuModal && !fuModal.classList.contains('hidden')) return true;
        const authGate = document.getElementById('auth-gate');
        if (authGate && !authGate.classList.contains('hidden') && !state?.authenticated) {
          const site = document.getElementById('public-website');
          if (site && !window.__FITLITE_POS_ONLY__ && !window.__FITLITE_ANDROID_APP__ && !window.FitLiteNative) {
            document.getElementById('btn-close-auth-gate')?.click();
            return true;
          }
        }
        return false;
      }

      function handleAuthOrModalEnter(target, isCtrlEnter) {
        const tag = target?.tagName || '';
        const isTextarea = tag === 'TEXTAREA';
        if (isTextarea && !isCtrlEnter) return false;
        if (tag === 'BUTTON' || tag === 'A') return false;

        // 1. Superadmin Pre-Login Pin Wall, Login & Forgot Gate
        const saGate = document.getElementById('superadmin-gate');
        if (isElVisible(saGate)) {
          const saPinWall = document.getElementById('sa-pin-wall');
          if (saPinWall && !saPinWall.classList.contains('hidden')) {
            document.getElementById('btn-sa-pin-unlock')?.click();
            return true;
          }
          const saFp = document.getElementById('sa-force-pass-box');
          if (saFp && !saFp.classList.contains('hidden')) {
            if (target.id === 'sa-fp-new' && !(document.getElementById('sa-fp-confirm')?.value || '').trim()) {
              document.getElementById('sa-fp-confirm')?.focus();
            } else {
              document.getElementById('btn-sa-fp-save')?.click();
            }
            return true;
          }
          const saForgot = document.getElementById('sa-forgot-box');
          if (saForgot && !saForgot.classList.contains('hidden')) {
            if (target.id === 'sa-forgot-email' && !(document.getElementById('sa-forgot-otp')?.value || '').trim()) {
              document.getElementById('btn-sa-send-otp')?.click();
            } else {
              document.getElementById('btn-sa-reset-pass')?.click();
            }
            return true;
          }
          if (target.id === 'sa-login-email' && !(document.getElementById('sa-login-password')?.value || '').trim()) {
            document.getElementById('sa-login-password')?.focus();
            return true;
          }
          document.getElementById('btn-sa-gate-login')?.click();
          return true;
        }

        // 2. Restaurant Auth Gate (Login / Force Password / Forgot Password / 3-Step Signup)
        const authGate = document.getElementById('auth-gate');
        if (isElVisible(authGate)) {
          const fpBox = document.getElementById('gate-force-pass-box');
          if (fpBox && !fpBox.classList.contains('hidden')) {
            if (target.id === 'gate-fp-new' && !(document.getElementById('gate-fp-confirm')?.value || '').trim()) {
              document.getElementById('gate-fp-confirm')?.focus();
            } else {
              document.getElementById('btn-gate-fp-save')?.click();
            }
            return true;
          }
          const fgBox = document.getElementById('gate-forgot-box');
          if (fgBox && !fgBox.classList.contains('hidden')) {
            if (target.id === 'gate-forgot-email' && !(document.getElementById('gate-forgot-otp')?.value || '').trim()) {
              document.getElementById('btn-gate-send-otp')?.click();
            } else {
              document.getElementById('btn-gate-reset-pass')?.click();
            }
            return true;
          }
          const sgBox = document.getElementById('gate-signup-box');
          if (sgBox && !sgBox.classList.contains('hidden')) {
            const s1 = document.getElementById('gs-step-1');
            const s2 = document.getElementById('gs-step-2');
            if (s1 && !s1.classList.contains('hidden')) {
              if (target.id === 'gate-signup-email' && !(document.getElementById('gate-signup-otp')?.value || '').trim()) {
                document.getElementById('btn-gs-send-otp')?.click();
              } else if (target.id === 'gate-signup-otp') {
                document.getElementById('btn-gs-verify-otp')?.click();
              } else {
                document.getElementById('btn-gs-next-1')?.click();
              }
            } else if (s2 && !s2.classList.contains('hidden')) {
              document.getElementById('btn-gs-next-2')?.click();
            } else {
              document.getElementById('btn-gate-signup')?.click();
            }
            return true;
          }
          const lgBox = document.getElementById('gate-login-box');
          if (!lgBox || !lgBox.classList.contains('hidden')) {
            if (target.id === 'gate-login-email' && !(document.getElementById('gate-login-password')?.value || '').trim()) {
              document.getElementById('gate-login-password')?.focus();
              return true;
            }
            document.getElementById('btn-gate-login')?.click();
            return true;
          }
        }

        // 3. Storefront Customer Login/Signup & Table QR Check-In Modals
        const cfQrPop = document.getElementById('cf-qr-welcome-modal');
        if (cfQrPop && !cfQrPop.classList.contains('hidden')) {
          document.getElementById('btn-cf-qr-popup-save')?.click();
          return true;
        }
        const cfAuth = document.getElementById('cf-auth-modal');
        if (cfAuth && !cfAuth.classList.contains('hidden')) {
          document.getElementById('btn-cf-auth-submit')?.click();
          return true;
        }

        // 4. Open App / Superadmin Modals
        const sahMod = document.getElementById('sah-ticket-modal');
        if (sahMod && !sahMod.classList.contains('hidden')) {
          document.getElementById('btn-sah-modal-reply')?.click();
          return true;
        }
        const sarpMod = document.getElementById('sa-record-pay-modal');
        if (sarpMod && !sarpMod.classList.contains('hidden')) {
          document.getElementById('btn-sarp-submit')?.click();
          return true;
        }
        const saMan = document.getElementById('sa-manage-modal');
        if (saMan && !saMan.classList.contains('hidden') && getComputedStyle(saMan).display !== 'none') {
          document.getElementById('btn-save-sa-manage')?.click();
          return true;
        }
        const wlMod = document.getElementById('waitlist-modal');
        if (wlMod && !wlMod.classList.contains('hidden')) {
          document.getElementById('btn-add-waitlist')?.click();
          return true;
        }
        const mpMod = document.getElementById('manual-pay-modal');
        if (mpMod && !mpMod.classList.contains('hidden') && target?.id === 'mp-utr-input') {
          document.getElementById('btn-mp-submit')?.click();
          return true;
        }

        // 5. Focused Form Inputs inside Views
        if (target?.id === 'seat-guest-input') {
          document.getElementById('btn-book-seat')?.click();
          return true;
        }
        if (isCtrlEnter && (target?.id === 'sup-tkt-subject' || target?.id === 'sup-tkt-msg')) {
          document.getElementById('btn-sup-submit-tkt')?.click();
          return true;
        }
        return false;
      }

      function focusActiveSearchBar() {
        const candidates = state?.activeView === 'sa_restaurants'
          ? ['sao-filter-q', 'sa-support-search']
          : state?.activeView === 'sa_transactions'
            ? ['sat-filter-q']
            : state?.activeView === 'sa_help'
              ? ['sah-search']
              : state?.activeView === 'sa_plans'
                ? ['sap-sub-search']
                : state?.activeView === 'counter'
                  ? ['counter-menu-search', 'seat-guest-input']
                  : state?.activeView === 'history'
                    ? ['hist-search']
                    : state?.activeView === 'menu'
                      ? ['menu-search']
                      : ['sa-support-search', 'counter-menu-search', 'cf-search'];
        for (const id of candidates) {
          const el = document.getElementById(id);
          if (el && el.offsetParent !== null) {
            el.focus();
            if (typeof el.select === 'function') el.select();
            return true;
          }
        }
        return false;
      }

      document.addEventListener('keydown', (e) => {
        const t = e.target;
        const isMod = e.ctrlKey || e.metaKey;
        const keyLower = String(e.key || '').toLowerCase();
        const isTyping = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

        // Escape always closes topmost modal / popup
        if (e.key === 'Escape') {
          if (handleCloseTopOverlay()) {
            e.preventDefault();
          }
          return;
        }

        // Ctrl+K or '/' (when not typing) focuses active search bar
        if ((isMod && keyLower === 'k') || (!isMod && !e.altKey && e.key === '/' && !isTyping)) {
          if (focusActiveSearchBar()) {
            e.preventDefault();
          }
          return;
        }

        // Ctrl+/ shows shortcut quick guide toast
        if (isMod && e.key === '/') {
          e.preventDefault();
          if (typeof showToast === 'function') {
            showToast('Shortcuts: Enter Submit · Esc Close · Ctrl+K Search · Ctrl+S Save · Ctrl+P Print Bill · Alt+1..6 Views', 'info');
          }
          return;
        }

        // Ctrl+S triggers Save on active modal or active settings/profile/store form
        if (isMod && keyLower === 's') {
          const saMan = document.getElementById('sa-manage-modal');
          const sarpMod = document.getElementById('sa-record-pay-modal');
          if (saMan && !saMan.classList.contains('hidden') && getComputedStyle(saMan).display !== 'none') {
            e.preventDefault();
            document.getElementById('btn-save-sa-manage')?.click();
            return;
          }
          if (sarpMod && !sarpMod.classList.contains('hidden')) {
            e.preventDefault();
            document.getElementById('btn-sarp-submit')?.click();
            return;
          }
          if (state?.authenticated) {
            const viewSaveBtn = state.activeView === 'online_store'
              ? 'btn-sb-save'
              : state.activeView === 'auth'
                ? 'btn-save-profile'
                : state.activeView === 'sa_features'
                  ? 'btn-sas-save-general'
                  : state.activeView === 'sa_plans'
                    ? 'btn-sa-save-comp-upi'
                    : '';
            if (viewSaveBtn && document.getElementById(viewSaveBtn)) {
              e.preventDefault();
              document.getElementById(viewSaveBtn).click();
              return;
            }
          }
        }

        // Ctrl+P triggers POS bill print if on Counter POS with an active bill (else keeps native print!)
        if (isMod && keyLower === 'p' && state?.authenticated && state.activeView === 'counter') {
          const prBtn = document.getElementById('btn-counter-print-bill');
          if (prBtn && !prBtn.disabled) {
            e.preventDefault();
            prBtn.click();
            return;
          }
        }

        // Alt+1..6 quick switches sidebar tabs cleanly
        if (e.altKey && !isMod && /^[1-6]$/.test(e.key) && state?.authenticated) {
          const idx = Number(e.key) - 1;
          const isSa = state.user?.role === 'Superadmin' && !state.saInspecting;
          const map = isSa
            ? ['superadmin', 'sa_restaurants', 'sa_plans', 'sa_transactions', 'sa_help', 'sa_logs']
            : ['counter', 'online_orders', 'menu', 'history', 'plans', 'support'];
          if (map[idx] && typeof switchView === 'function') {
            e.preventDefault();
            switchView(map[idx]);
          }
          return;
        }

        // Enter (and Ctrl+Enter) submits login/signup/forgot/modal forms
        if (e.key === 'Enter' && !e.shiftKey) {
          if (handleAuthOrModalEnter(t, isMod)) {
            e.preventDefault();
            return;
          }
          if (!isTyping && t?.classList?.contains('counter-tbl-btn')) {
            e.preventDefault();
            t.click();
          }
        }
      });
    })();
