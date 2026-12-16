/* [ANWAR_START] Project ANWAR — Frontend Google Auth + 1-Click Google Drive Backup Module */
(function initAnwarProjectModule() {
  if (typeof window === 'undefined') return;

  function anwarEsc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getAnwarToken() {
    try {
      if (typeof window.getActiveAuthToken === 'function') return window.getActiveAuthToken() || '';
      return localStorage.getItem('fitlite_token') || sessionStorage.getItem('fitlite_sa_token') || '';
    } catch {
      return '';
    }
  }

  function getSaAnwarToken() {
    try {
      return sessionStorage.getItem('fitlite_sa_token') || '';
    } catch {
      return '';
    }
  }

  function notify(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  function showAuthNotice(msg) {
    const el = document.getElementById('anwar-google-auth-msg');
    if (el) {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
    notify(msg, 'info');
  }

  async function startGoogleAuth(mode) {
    const btn = document.getElementById(mode === 'signup' ? 'btn-anwar-google-signup' : 'btn-anwar-google-login');
    const prevHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Connecting to Google...';
    }
    try {
      const r = await fetch(`/api/anwar/google/auth-url?mode=${encodeURIComponent(mode === 'signup' ? 'signup' : 'login')}`, { cache: 'no-store' });
      const d = await r.json().catch(() => ({}));
      if (!d.configured || !d.authUrl) {
        const errTxt = d.error || 'Google OAuth Client ID & Secret are not configured on server yet.';
        showAuthNotice(errTxt);
        return;
      }
      window.location.assign(d.authUrl);
    } catch (err) {
      showAuthNotice(err?.message || 'Unable to start Google Sign-In.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    }
  }

  async function handleOAuthReturnParams() {
    const qs = new URLSearchParams(window.location.search || '');
    const authCode = qs.get('anwar_auth_code');
    const isNew = qs.get('anwar_new') === '1';
    const driveSt = qs.get('anwar_drive');
    const errMsg = qs.get('anwar_error');
    if (!authCode && !driveSt && !errMsg) return;

    try {
      const cleanUrl = window.location.pathname || '/';
      window.history.replaceState({}, '', cleanUrl);
    } catch {}

    if (errMsg) {
      setTimeout(() => notify(errMsg, 'error'), 250);
      return;
    }

    if (driveSt === 'connected') {
      setTimeout(() => {
        if (window.state?.authenticated && typeof window.switchView === 'function') {
          window.switchView('anwar_backup');
        }
        notify('Google Drive connected cleanly for 1-click cloud backups!', 'success');
      }, 450);
      return;
    }

    if (authCode) {
      try {
        const res = await fetch('/api/anwar/google/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: authCode })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.token) {
          notify(data.error || 'Google login failed. Please try again.', 'error');
          return;
        }
        try {
          localStorage.setItem('fitlite_token', data.token);
        } catch {}
        if (window.state) {
          window.state.authenticated = true;
          window.state.saInspecting = false;
          window.state.accountStatus = String(data.restaurant?.status || 'Active');
          if (data.restaurant?.name) window.state.profile.restaurantName = data.restaurant.name;
          if (data.restaurant?.plan && window.state.subscription) window.state.subscription.planId = data.restaurant.plan;
          window.state.user = {
            ...(window.state.user || {}),
            ...(data.user || {}),
            isSuperAdmin: false,
            restId: data.user?.restId || data.restaurant?.id || '',
            restaurantId: data.user?.restId || data.restaurant?.id || ''
          };
        }
        const ag = document.getElementById('auth-gate');
        if (ag) { ag.style.display = ''; ag.classList.add('hidden'); ag.classList.remove('flex'); }
        document.getElementById('public-website')?.classList.add('hidden');
        document.documentElement.classList.remove('boot-hide-website', 'boot-hide-gates', 'boot-open-auth-gate');
        document.documentElement.classList.add('app-logged-in');
        if (typeof window.hydrateFromBackend === 'function') await window.hydrateFromBackend('login');
        if (typeof window.restoreCurrentUserTheme === 'function') window.restoreCurrentUserTheme();
        if (typeof window.saveTempTestState === 'function') window.saveTempTestState(true);
        if (typeof window.switchView === 'function') window.switchView('counter');
        notify(isNew ? `Welcome to FitLite.Pro! Account verified with Google (${data.user?.email}).` : `Signed in via Google (${data.user?.email}).`, 'success');
      } catch (e) {
        notify(e?.message || 'Google authentication error.', 'error');
      }
    }
  }

  function triggerJsonFileDownload(fileName, jsonObjOrStr) {
    const content = typeof jsonObjOrStr === 'string' ? jsonObjOrStr : JSON.stringify(jsonObjOrStr, null, 2);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName || 'fitlite-backup.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  async function renderAnwarBackupView() {
    const tok = getAnwarToken();
    const badgeEl = document.getElementById('anwar-drv-status-badge');
    const emailEl = document.getElementById('anwar-drv-email');
    const lastAtEl = document.getElementById('anwar-drv-last-at');
    const countEl = document.getElementById('anwar-drv-count');
    const folderEl = document.getElementById('anwar-drv-folder-pill');
    const connBtn = document.getElementById('btn-anwar-drive-connect');
    const discBtn = document.getElementById('btn-anwar-drive-disconnect');
    const noticeEl = document.getElementById('anwar-drv-oauth-notice');
    const tbody = document.getElementById('anwar-backup-tbody');
    if (!tbody) return;

    if (!tok) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-6 text-center text-slate-400">Sign in to manage cloud backups.</td></tr>';
      return;
    }
    try {
      const r = await fetch('/api/anwar/backup/status', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) {
        if (badgeEl) badgeEl.textContent = d.error || 'Unavailable';
        return;
      }

      if (d.driveConnected) {
        if (badgeEl) {
          badgeEl.textContent = 'Google Drive Connected';
          badgeEl.className = 'px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
        }
        if (emailEl) emailEl.textContent = d.driveEmail || 'Connected Account';
        if (connBtn) connBtn.innerHTML = '<i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i> <span>Reconnect Google Drive</span>';
        discBtn?.classList.remove('hidden');
      } else {
        if (badgeEl) {
          badgeEl.textContent = d.googleConfigured ? 'Ready to Connect' : 'Local Snapshot Mode';
          badgeEl.className = 'px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border border-amber-200';
        }
        if (emailEl) emailEl.textContent = 'Not Connected';
        if (connBtn) connBtn.innerHTML = '<i data-lucide="hard-drive" class="w-3.5 h-3.5"></i> <span>Connect Google Drive (1 Click)</span>';
        discBtn?.classList.add('hidden');
      }

      if (folderEl) folderEl.textContent = d.folderName || 'FitLite.Pro Backups';
      if (lastAtEl) lastAtEl.textContent = d.lastBackupAt ? new Date(d.lastBackupAt).toLocaleString('en-IN') : 'Never';
      const backups = Array.isArray(d.backups) ? d.backups : [];
      if (countEl) countEl.textContent = String(backups.length);

      if (noticeEl) {
        if (!d.googleConfigured) {
          noticeEl.classList.remove('hidden');
          noticeEl.innerHTML = '<strong>Google Drive OAuth keys not configured yet:</strong> You can still take instant local JSON backups and restore anytime. To enable 1-click Google Drive cloud uploads, ask Superadmin to set <code>GOOGLE_CLIENT_ID</code> &amp; <code>GOOGLE_CLIENT_SECRET</code>.';
        } else {
          noticeEl.classList.add('hidden');
        }
      }

      tbody.innerHTML = backups.length ? backups.map(b => {
        const isCloud = b.target === 'google_drive';
        const kb = Math.max(1, Math.round((Number(b.sizeBytes || 0)) / 1024));
        const dtStr = b.createdAt ? new Date(b.createdAt).toLocaleString('en-IN') : '—';
        return `<tr class="hover:bg-slate-50/70">
          <td class="py-2.5 pr-3">
            <p class="font-bold text-slate-900 font-mono-bill">${anwarEsc(b.id)}</p>
            <p class="text-[10.5px] text-slate-500 truncate max-w-[220px]">${anwarEsc(b.fileName)}</p>
          </td>
          <td class="py-2.5 pr-3">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isCloud ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-700 border border-slate-200'}">${isCloud ? 'Google Drive' : 'Local Snapshot'}</span>
          </td>
          <td class="py-2.5 pr-3 text-[11px] text-slate-700">${b.menuCount} dishes · ${b.billsCount} bills · ${b.ordersCount} orders</td>
          <td class="py-2.5 pr-3 font-mono-bill text-slate-600">${kb} KB</td>
          <td class="py-2.5 pr-3 text-[11px] text-slate-600">${anwarEsc(dtStr)}</td>
          <td class="py-2.5 text-right whitespace-nowrap space-x-1">
            ${b.driveWebLink ? `<a href="${anwarEsc(b.driveWebLink)}" target="_blank" rel="noopener noreferrer" class="inline-block px-2.5 py-1 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10.5px] font-bold hover:bg-emerald-100">Drive ↗</a>` : ''}
            <button type="button" data-anwar-dl="${anwarEsc(b.id)}" data-anwar-fname="${anwarEsc(b.fileName)}" class="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[10.5px] font-bold">Download</button>
          </td>
        </tr>`;
      }).join('') : '<tr><td colspan="6" class="py-6 text-center text-slate-400">No backups created yet. Click &ldquo;Backup Now&rdquo; above to create your first backup.</td></tr>';
      if (window.lucide) window.lucide.createIcons();
    } catch {}
  }

  async function runAnwarBackup(targetMode) {
    const tok = getAnwarToken();
    if (!tok) return;
    const btn = document.getElementById(targetMode === 'local' ? 'btn-anwar-backup-local' : 'btn-anwar-backup-now');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch('/api/anwar/backup/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({ target: targetMode })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) {
        notify(d.error || 'Backup creation failed.', 'error');
        return;
      }
      if (targetMode === 'local' && d.payload) {
        triggerJsonFileDownload(d.backup?.fileName || 'fitlite-backup.json', d.payload);
      }
      if (d.driveWarning) notify(d.driveWarning, 'info');
      else if (d.backup?.target === 'google_drive') notify(`Backup ${d.backup.id} uploaded to Google Drive!`, 'success');
      else notify(`Backup ${d.backup.id} created & ready to download!`, 'success');
      await renderAnwarBackupView();
    } catch (e) {
      notify(e?.message || 'Backup error.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function renderAnwarSaOAuthCard() {
    const tok = getSaAnwarToken() || getAnwarToken();
    const card = document.getElementById('anwar-sa-oauth-card');
    if (!card || !tok) return;
    try {
      const r = await fetch('/api/anwar/superadmin/google-config', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) return;
      const badge = document.getElementById('anwar-sa-status-badge');
      const uriEl = document.getElementById('anwar-sa-redirect-uri');
      const idInp = document.getElementById('anwar-sa-client-id');
      const secInp = document.getElementById('anwar-sa-client-secret');
      if (uriEl && d.redirectUri) uriEl.textContent = d.redirectUri;
      if (badge) {
        badge.textContent = d.configured ? `Active (${d.source === 'env' ? 'Railway Env' : 'Saved Encrypted'})` : 'Keys Required';
        badge.className = `px-2 py-0.5 rounded-full text-[10px] font-bold ${d.configured ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`;
      }
      if (idInp && d.clientId && !idInp.value) idInp.value = d.clientId;
      if (secInp && d.hasSecret && !secInp.value) secInp.placeholder = '•••••••••••• (Saved securely — enter new value to rotate)';
    } catch {}
  }

  document.addEventListener('DOMContentLoaded', () => {
    handleOAuthReturnParams();

    document.getElementById('btn-anwar-google-login')?.addEventListener('click', () => startGoogleAuth('login'));
    document.getElementById('btn-anwar-google-signup')?.addEventListener('click', () => startGoogleAuth('signup'));

    document.getElementById('btn-anwar-drive-connect')?.addEventListener('click', async () => {
      const tok = getAnwarToken();
      if (!tok) return;
      try {
        const r = await fetch('/api/anwar/drive/connect-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }
        });
        const d = await r.json().catch(() => ({}));
        if (!d.configured || !d.authUrl) {
          notify(d.error || 'Google Drive OAuth keys are not configured yet on server.', 'info');
          return;
        }
        window.location.assign(d.authUrl);
      } catch (e) {
        notify(e?.message || 'Unable to start Google Drive connect.', 'error');
      }
    });

    document.getElementById('btn-anwar-drive-disconnect')?.addEventListener('click', async () => {
      const tok = getAnwarToken();
      if (!tok) return;
      try {
        const r = await fetch('/api/anwar/drive/disconnect', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + tok }
        });
        if (r.ok) {
          notify('Google Drive disconnected.', 'info');
          renderAnwarBackupView();
        }
      } catch {}
    });

    document.getElementById('btn-anwar-backup-now')?.addEventListener('click', () => runAnwarBackup('auto'));
    document.getElementById('btn-anwar-backup-local')?.addEventListener('click', () => runAnwarBackup('local'));
    document.getElementById('btn-anwar-refresh-bkp')?.addEventListener('click', () => renderAnwarBackupView());

    document.getElementById('anwar-backup-tbody')?.addEventListener('click', async (e) => {
      const dlBtn = e.target.closest('[data-anwar-dl]');
      if (!dlBtn) return;
      const tok = getAnwarToken();
      if (!tok) return;
      const bid = dlBtn.dataset.anwarDl;
      const fname = dlBtn.dataset.anwarFname || `fitlite-backup-${bid}.json`;
      try {
        const r = await fetch(`/api/anwar/backup/${encodeURIComponent(bid)}/download`, {
          headers: { Authorization: 'Bearer ' + tok }
        });
        if (!r.ok) { notify('Download failed.', 'error'); return; }
        const text = await r.text();
        triggerJsonFileDownload(fname, text);
        notify(`Downloaded ${fname}`, 'success');
      } catch {
        notify('Download error.', 'error');
      }
    });

    document.getElementById('btn-anwar-restore-btn')?.addEventListener('click', async () => {
      const tok = getAnwarToken();
      const inp = document.getElementById('anwar-restore-file');
      const file = inp?.files?.[0];
      if (!tok || !file) {
        notify('Please choose a FitLite backup .json file first.', 'error');
        return;
      }
      try {
        const rawText = await file.text();
        const parsed = JSON.parse(rawText);
        if (parsed.backupSchema !== 'fitlite-anwar-backup-v1') {
          notify('Invalid backup file schema.', 'error');
          return;
        }
        const r = await fetch('/api/anwar/backup/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ backup: parsed })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
          notify(d.error || 'Restore failed.', 'error');
          return;
        }
        if (inp) inp.value = '';
        if (typeof window.hydrateFromBackend === 'function') await window.hydrateFromBackend(true);
        notify(`Restored ${d.restoredMenuCount} menu items cleanly!`, 'success');
      } catch (err) {
        notify(err?.message || 'Could not parse backup JSON file.', 'error');
      }
    });

    document.getElementById('btn-anwar-copy-redirect')?.addEventListener('click', () => {
      const txt = document.getElementById('anwar-sa-redirect-uri')?.textContent?.trim() || '';
      if (txt && navigator.clipboard) {
        navigator.clipboard.writeText(txt).then(() => notify('Copied Authorized Redirect URI!', 'success')).catch(() => {});
      }
    });

    document.getElementById('btn-anwar-sa-save-cfg')?.addEventListener('click', async () => {
      const tok = getSaAnwarToken() || getAnwarToken();
      const clientId = document.getElementById('anwar-sa-client-id')?.value.trim() || '';
      const clientSecret = document.getElementById('anwar-sa-client-secret')?.value.trim() || '';
      if (!clientId || !clientSecret) {
        notify('Enter both Google Client ID and Client Secret.', 'error');
        return;
      }
      try {
        const r = await fetch('/api/anwar/superadmin/google-config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ clientId, clientSecret })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
          notify(d.error || 'Could not save Google OAuth keys.', 'error');
          return;
        }
        notify('Google OAuth keys saved & encrypted cleanly!', 'success');
        document.getElementById('anwar-sa-client-secret').value = '';
        renderAnwarSaOAuthCard();
      } catch (e) {
        notify(e?.message || 'Failed to save OAuth keys.', 'error');
      }
    });
  });

  window.renderAnwarBackupView = renderAnwarBackupView;
  window.renderAnwarSaOAuthCard = renderAnwarSaOAuthCard;
})();
/* [ANWAR_END] */
