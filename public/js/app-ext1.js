// === FITLITE.PRO OFFICIAL 74 EMAIL TEMPLATES MANAGER ===
    (function initOfficialEmailTemplatesManager() {
      let etCategories = [];
      let etTemplates = [];
      let etActiveCat = 'ALL';
      let etSelectedId = 'acc_welcome';
      let etPreviewMode = 'desktop';

      function esc(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }

      function getEtOfferVars(tpl) {
        if (!tpl || !Array.isArray(tpl.variables) || !tpl.variables.includes('offer_code')) return {};
        return {
          offer_code: (document.getElementById('et-var-offer-code')?.value || 'FITLITE25').trim().toUpperCase(),
          plan_name: (document.getElementById('et-var-plan-name')?.value || 'GROWTH').trim().toUpperCase(),
          billing_cycle: document.getElementById('et-var-billing-cycle')?.value || 'monthly',
          discount_label: (document.getElementById('et-var-discount-label')?.value || '25% OFF').trim(),
          valid_until: document.getElementById('et-var-valid-until')?.value || '2026-12-31',
          offer_title: document.getElementById('et-ed-heading')?.value.trim() || tpl.name || 'Special Offer'
        };
      }

      function buildClientPreviewHtml(tpl) {
        const dynOffer = getEtOfferVars(tpl);
        const sample = {
          user_name: 'Rahul',
          restaurant_name: 'Spice House Bistro',
          restaurant_id: 'FL-101',
          plan_name: dynOffer.plan_name || 'GROWTH',
          billing_cycle: dynOffer.billing_cycle || 'monthly',
          amount: '499',
          transaction_id: 'TXN-89421',
          invoice_id: 'INV-1042',
          otp_code: '482910',
          offer_code: dynOffer.offer_code || 'FITLITE25',
          discount_label: dynOffer.discount_label || '25% OFF',
          valid_until: dynOffer.valid_until || '2026-12-31',
          expiry_date: '31 Dec 2026',
          ticket_id: 'SUP-2041',
          ticket_subject: 'Printer Setup Assistance',
          reply_message: 'Your thermal printer driver is now configured.',
          maintenance_window: 'Tonight 2:00 AM – 3:00 AM IST',
          device_info: 'Chrome on Windows',
          event_time: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          reason: 'Verification review',
          addon_name: 'Extra Tables Pack',
          usage_percent: '85',
          version_name: 'v2.2.0',
          feature_name: 'Real-Time Cloud Sync',
          announcement_body: 'New performance updates are live for all outlets.',
          store_url: 'https://pos.getfood.store/store'
        };
        const sub = (str) => String(str || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => esc(sample[k] || ''));
        const heading = sub(tpl.heading || tpl.name);
        const greeting = sub(tpl.greeting || 'Hello, {{user_name}}!');
        const bodyHtml = sub(tpl.bodyHtml || '');
        const ctaText = sub(tpl.ctaText || '');
        const ctaUrl = sub(tpl.ctaUrl || 'https://pos.getfood.store');
        const showBanner = tpl.isMarketing || tpl.id === 'acc_welcome' || tpl.id === 'rest_new_outlet';
        const bannerRow = showBanner
          ? `<tr><td style="padding:0;background:#0b162c;"><img class="email-hero" src="/hero-preview.jpg" alt="${heading}" width="580" style="width:100%;max-width:580px;max-height:165px;object-fit:cover;display:block;border:0;" /></td></tr>`
          : '';
        const cat = String(tpl.category || '').toLowerCase();
        const tid = String(tpl.id || '').toLowerCase();
        const statusVis = (tid.includes('suspended') || tid.includes('failed') || tid.includes('suspicious') || tid.includes('expired') || tid.includes('rejected') || tid.includes('cancel') || tid.includes('outage') || tid.includes('dispute'))
          ? { bg: '#ef4444', fg: '#ffffff', glyph: '!' }
          : (tid.includes('verify') || tid.includes('forgot') || tid.includes('otp') || tid.includes('warning') || tid.includes('expir') || cat === 'maintenance')
          ? { bg: '#f59e0b', fg: '#111827', glyph: '!' }
          : (cat === 'marketing' || tid.includes('offer') || tid.includes('promo') || tid.includes('trial') || tid.includes('gift'))
          ? { bg: '#0b162c', fg: '#fbbf24', glyph: '★' }
          : { bg: '#10b981', fg: '#ffffff', glyph: '✓' };
        const unsubRow = `<p style="margin:8px 0 0;font-size:11px;color:#64748b;">${tpl.isMarketing ? 'Receiving promotional emails from FitLite.Pro' : 'Email updates from FitLite.Pro'} &middot; <a href="https://pos.getfood.store" data-fl-prevent="1" style="color:#475569;text-decoration:underline;font-weight:600;">Manage Email Preferences</a>${tpl.isMarketing ? ' &middot; <a href="https://pos.getfood.store" data-fl-prevent="1" style="color:#64748b;text-decoration:underline;">Unsubscribe</a>' : ''}</p>`;
        return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><style>
          @media only screen and (max-width: 600px) {
            .email-outer { padding: 10px 6px !important; }
            .email-hdr { padding: 13px 16px !important; }
            .email-body { padding: 20px 16px 18px !important; }
            .email-ftr { padding: 14px 14px 16px !important; }
            .email-h1 { font-size: 18px !important; }
            .email-hero { max-height: 135px !important; }
            .guide-thumb-cell { width: 52px !important; padding-right: 8px !important; }
            .guide-thumb-cell img { width: 46px !important; height: 38px !important; }
          }
        </style></head>
        <body class="email-outer" style="margin:0;padding:18px 10px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,Arial,sans-serif;color:#1e293b;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;width:100%;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
            <tr><td class="email-hdr" style="padding:14px 22px;background:#0b162c;text-align:left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
                <td width="38" style="vertical-align:middle;"><div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:8px;background:#10213f;border:1px solid #334155;font-weight:900;font-size:15px;letter-spacing:-0.5px;"><span style="color:#ffffff;">F</span><span style="color:#f59e0b;">L</span></div></td>
                <td style="vertical-align:middle;padding-left:10px;">
                  <div style="font-size:17px;font-weight:800;letter-spacing:-0.2px;color:#ffffff;line-height:1.15;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
                  <div style="font-size:11px;color:#cbd5e1;margin-top:1px;">Restaurant &amp; Hotel POS</div>
                </td>
              </tr></table>
            </td></tr>
            ${bannerRow}
            <tr><td class="email-body" style="padding:24px 24px 20px;background:#ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 14px;"><tr>
                <td width="30" style="vertical-align:middle;"><span style="display:inline-block;width:26px;height:26px;line-height:26px;border-radius:50%;background:${statusVis.bg};color:${statusVis.fg};font-size:14px;font-weight:800;text-align:center;">${statusVis.glyph}</span></td>
                <td style="vertical-align:middle;padding-left:10px;"><h1 class="email-h1" style="margin:0;text-align:left;font-size:20px;font-weight:800;color:#0f172a;line-height:1.25;">${heading}</h1></td>
              </tr></table>
              <p style="margin:0 0 10px;font-size:13.5px;font-weight:400;color:#334155;line-height:1.55;">${greeting}</p>
              <div style="margin:0 0 12px;font-size:13.5px;line-height:1.6;color:#334155;word-break:break-word;">${bodyHtml}</div>
              ${ctaText ? `<div style="margin:18px 0 18px;text-align:left;"><a href="${ctaUrl}" target="_blank" style="display:inline-block;background:#0b162c;color:#ffffff;text-decoration:none;font-weight:700;font-size:13.5px;padding:11px 22px;border-radius:8px;line-height:1.2;">${ctaText}${ctaText.includes('→') ? '' : ' &rarr;'}</a></div>` : ''}
              <p style="margin:14px 0 0;font-size:13px;line-height:1.55;color:#475569;">Regards,<br/><strong style="color:#0f172a;">The FitLite.Pro Team</strong></p>
            </td></tr>
            <tr><td class="email-ftr" style="padding:16px 18px 18px;background:#ffffff;border-top:1px solid #e2e8f0;text-align:center;">
              <p style="margin:0 0 6px;font-size:12px;color:#475569;text-align:center;"><strong style="color:#0f172a;">FitLite.Pro</strong> &mdash; Restaurant &amp; Hotel Management Software</p>
              <p style="margin:0 0 6px;font-size:11px;line-height:1.7;color:#64748b;text-align:center;"><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#127760;</span>&nbsp;<a href="https://pos.getfood.store" style="color:#2563eb;text-decoration:none;font-weight:500;">pos.getfood.store</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9993;</span>&nbsp;<a href="mailto:contactpos.pr@gmail.com" style="color:#2563eb;text-decoration:none;font-weight:500;">contactpos.pr@gmail.com</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9742;</span>&nbsp;<a href="tel:+917821960307" style="color:#2563eb;text-decoration:none;font-weight:500;">+91&nbsp;7821960307</a></span></p>
              ${unsubRow}
            </td></tr>
          </table>
        </body></html>`;
      }

      function renderCatPills() {
        const box = document.getElementById('et-cat-pills');
        if (!box) return;
        const allBtn = `<button type="button" data-et-cat="ALL" class="et-cat-btn px-2.5 py-1 rounded-lg text-[11px] font-bold ${etActiveCat === 'ALL' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700'}">All (${etTemplates.length})</button>`;
        const catBtns = etCategories.map(c => `<button type="button" data-et-cat="${c.id}" class="et-cat-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold ${etActiveCat === c.id ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700'}">${c.label.replace(/^\d+\.\s*/, '')} (${c.count})</button>`).join('');
        box.innerHTML = allBtn + catBtns;
        box.querySelectorAll('.et-cat-btn').forEach(b => {
          b.addEventListener('click', () => {
            etActiveCat = b.dataset.etCat;
            renderCatPills();
            renderList();
          });
        });
      }

      function renderList() {
        const listEl = document.getElementById('et-template-list');
        if (!listEl) return;
        const q = (document.getElementById('et-search')?.value || '').trim().toLowerCase();
        const filtered = etTemplates.filter(t => (etActiveCat === 'ALL' || t.category === etActiveCat) && (!q || t.name.toLowerCase().includes(q) || t.subject.toLowerCase().includes(q)));
        const cntEl = document.getElementById('et-list-count');
        if (cntEl) cntEl.textContent = `${filtered.length} of ${etTemplates.length} Templates`;
        listEl.innerHTML = filtered.map(t => `
          <button type="button" data-et-id="${t.id}" class="et-row-btn w-full text-left p-2.5 rounded-lg border transition flex items-center justify-between gap-2 ${t.id === etSelectedId ? 'border-amber-500 bg-amber-50/70' : 'border-slate-200 bg-white hover:bg-slate-50'}">
            <div class="min-w-0">
              <p class="text-xs font-bold text-slate-900 truncate">${t.icon} ${esc(t.name)}</p>
              <p class="text-[10.5px] text-slate-500 truncate">${esc(t.subject)}</p>
            </div>
            <span class="shrink-0 px-2 py-0.5 rounded-full text-[9.5px] font-bold ${t.essential ? 'bg-amber-100 text-amber-800' : t.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}">${t.essential ? 'Essential' : (t.enabled ? 'Active' : 'Inactive')}</span>
          </button>
        `).join('');
        listEl.querySelectorAll('.et-row-btn').forEach(b => {
          b.addEventListener('click', () => {
            etSelectedId = b.dataset.etId;
            renderList();
            renderEditor();
          });
        });
      }

      function updateLivePreviewFromEditor() {
        const tpl = etTemplates.find(t => t.id === etSelectedId);
        if (!tpl) return;
        const draft = {
          ...tpl,
          subject: document.getElementById('et-ed-subject')?.value || tpl.subject,
          heading: document.getElementById('et-ed-heading')?.value || tpl.heading,
          bodyHtml: document.getElementById('et-ed-body')?.value || tpl.bodyHtml,
          ctaText: document.getElementById('et-ed-cta-text')?.value ?? tpl.ctaText,
          ctaUrl: document.getElementById('et-ed-cta-url')?.value || tpl.ctaUrl
        };
        const frame = document.getElementById('et-preview-frame');
        if (frame) {
          frame.style.width = etPreviewMode === 'mobile' ? '375px' : '600px';
          frame.srcdoc = buildClientPreviewHtml(draft);
        }
      }

      function renderEditor() {
        const tpl = etTemplates.find(t => t.id === etSelectedId) || etTemplates[0];
        if (!tpl) return;
        etSelectedId = tpl.id;
        const catObj = etCategories.find(c => c.id === tpl.category);
        document.getElementById('et-ed-title').textContent = `${tpl.icon} ${tpl.name}`;
        document.getElementById('et-ed-meta').textContent = `${catObj ? catObj.label : tpl.category} • Event: ${tpl.eventKey || 'Manual'}${tpl.lastModifiedAt ? ' • Modified ' + new Date(tpl.lastModifiedAt).toLocaleString('en-IN') : ''}`;
        const enChk = document.getElementById('et-ed-enabled');
        if (enChk) {
          enChk.checked = !!tpl.enabled;
          enChk.disabled = !!tpl.essential;
        }
        const enLbl = document.getElementById('et-ed-enabled-lbl');
        if (enLbl) enLbl.textContent = tpl.essential ? 'Essential (Locked Active)' : (tpl.enabled ? 'Active' : 'Inactive');
        document.getElementById('et-ed-subject').value = tpl.subject || '';
        document.getElementById('et-ed-heading').value = tpl.heading || '';
        document.getElementById('et-ed-body').value = tpl.bodyHtml || '';
        document.getElementById('et-ed-cta-text').value = tpl.ctaText || '';
        document.getElementById('et-ed-cta-url').value = tpl.ctaUrl || '';

        const varBox = document.getElementById('et-var-chips');
        if (varBox) {
          varBox.innerHTML = (tpl.variables || []).map(v => `<button type="button" data-var="{{${v}}}" class="et-var-btn px-1.5 py-0.5 rounded bg-slate-100 hover:bg-amber-100 text-slate-700 font-mono-bill text-[10px]">{{${v}}}</button>`).join('');
          varBox.querySelectorAll('.et-var-btn').forEach(b => {
            b.addEventListener('click', () => {
              const ta = document.getElementById('et-ed-body');
              if (!ta) return;
              ta.value = ta.value + ' ' + b.dataset.var;
              updateLivePreviewFromEditor();
            });
          });
        }

        document.getElementById('et-mkt-send-box')?.classList.remove('hidden');
        const catBadge = document.getElementById('et-cat-send-badge');
        if (catBadge) catBadge.textContent = (catObj ? catObj.label.replace(/^\d+\.\s*/, '') : tpl.category);
        if (typeof window.__refreshEtUserPicker === 'function') window.__refreshEtUserPicker();
        const hasOfferVars = Array.isArray(tpl.variables) && tpl.variables.includes('offer_code');
        document.getElementById('et-offer-vars-box')?.classList.toggle('hidden', !hasOfferVars);

        const histEl = document.getElementById('et-history-list');
        if (histEl) {
          const h = Array.isArray(tpl.history) ? tpl.history : [];
          histEl.innerHTML = h.length
            ? h.map(item => `<div class="flex items-center justify-between gap-2 py-1 border-b border-slate-100"><span><strong>${esc(item.note)}</strong> by ${esc(item.by || 'Superadmin')}</span><span class="text-slate-400 font-mono-bill">${new Date(item.at).toLocaleString('en-IN')}</span></div>`).join('')
            : '<p class="text-slate-400">Using official default template (no custom edits yet).</p>';
        }
        updateLivePreviewFromEditor();
      }

      async function loadOfficialTemplates() {
        const tok = getActiveAuthToken() || '';
        if (!tok || window.__FITLITE_PREVIEW__) return;
        try {
          const r = await fetch('/api/superadmin/email-templates', { headers: { Authorization: 'Bearer ' + tok } });
          if (!r.ok) return;
          const d = await r.json();
          if (d && d.ok) {
            etCategories = d.categories || [];
            etTemplates = d.templates || [];
            renderCatPills();
            renderList();
            renderEditor();
          }
        } catch (e) {}
      }

      document.getElementById('em-mode-tab-tpl')?.addEventListener('click', () => {
        document.getElementById('em-panel-templates')?.classList.remove('hidden');
        document.getElementById('em-panel-campaigns')?.classList.add('hidden');
        document.getElementById('em-mode-tab-tpl').className = 'px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5';
        document.getElementById('em-mode-tab-camp').className = 'px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold';
        if (!etTemplates.length) loadOfficialTemplates();
      });
      document.getElementById('em-mode-tab-camp')?.addEventListener('click', () => {
        document.getElementById('em-panel-templates')?.classList.add('hidden');
        document.getElementById('em-panel-campaigns')?.classList.remove('hidden');
        document.getElementById('em-mode-tab-camp').className = 'px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold';
        document.getElementById('em-mode-tab-tpl').className = 'px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5';
      });

      document.getElementById('et-search')?.addEventListener('input', renderList);
      ['et-ed-subject', 'et-ed-heading', 'et-ed-body', 'et-ed-cta-text', 'et-ed-cta-url', 'et-var-offer-code', 'et-var-plan-name', 'et-var-billing-cycle', 'et-var-discount-label', 'et-var-valid-until'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', updateLivePreviewFromEditor);
        document.getElementById(id)?.addEventListener('change', updateLivePreviewFromEditor);
      });
      document.getElementById('et-ed-enabled')?.addEventListener('change', (e) => {
        const lbl = document.getElementById('et-ed-enabled-lbl');
        if (lbl) lbl.textContent = e.target.checked ? 'Active' : 'Inactive';
      });

      document.getElementById('btn-et-prev-desktop')?.addEventListener('click', () => {
        etPreviewMode = 'desktop';
        document.getElementById('btn-et-prev-desktop').className = 'px-3 py-1 rounded-md bg-white text-slate-900 shadow-sm';
        document.getElementById('btn-et-prev-mobile').className = 'px-3 py-1 rounded-md text-slate-600';
        updateLivePreviewFromEditor();
      });
      document.getElementById('btn-et-prev-mobile')?.addEventListener('click', () => {
        etPreviewMode = 'mobile';
        document.getElementById('btn-et-prev-mobile').className = 'px-3 py-1 rounded-md bg-white text-slate-900 shadow-sm';
        document.getElementById('btn-et-prev-desktop').className = 'px-3 py-1 rounded-md text-slate-600';
        updateLivePreviewFromEditor();
      });

      document.getElementById('btn-et-save')?.addEventListener('click', async () => {
        const tok = getActiveAuthToken() || '';
        if (!tok || !etSelectedId) return;
        const payload = {
          enabled: !!document.getElementById('et-ed-enabled')?.checked,
          subject: document.getElementById('et-ed-subject')?.value || '',
          heading: document.getElementById('et-ed-heading')?.value || '',
          bodyHtml: document.getElementById('et-ed-body')?.value || '',
          ctaText: document.getElementById('et-ed-cta-text')?.value || '',
          ctaUrl: document.getElementById('et-ed-cta-url')?.value || ''
        };
        const r = await fetch('/api/superadmin/email-templates/' + encodeURIComponent(etSelectedId), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify(payload)
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.template) {
          const idx = etTemplates.findIndex(x => x.id === etSelectedId);
          if (idx >= 0) etTemplates[idx] = d.template;
          renderList();
          renderEditor();
          if (typeof showToast === 'function') showToast(d.essentialProtected ? 'Template saved (Essential security/OTP emails stay active).' : 'Template changes saved!', 'success');
        }
      });

      document.getElementById('btn-et-restore')?.addEventListener('click', async () => {
        const tok = getActiveAuthToken() || '';
        if (!tok || !etSelectedId) return;
        const r = await fetch('/api/superadmin/email-templates/' + encodeURIComponent(etSelectedId) + '/restore', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + tok }
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.template) {
          const idx = etTemplates.findIndex(x => x.id === etSelectedId);
          if (idx >= 0) etTemplates[idx] = d.template;
          renderList();
          renderEditor();
          if (typeof showToast === 'function') showToast('Restored official default template!', 'success');
        }
      });

      document.getElementById('btn-et-send-test')?.addEventListener('click', async () => {
        const tok = getActiveAuthToken() || '';
        const to = (document.getElementById('et-test-email')?.value || '').trim();
        if (!to.includes('@')) { if (typeof showToast === 'function') showToast('Enter a valid test email address.'); return; }
        const curTpl = etTemplates.find(t => t.id === etSelectedId);
        const vars = getEtOfferVars(curTpl);
        const btn = document.getElementById('btn-et-send-test');
        if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
        try {
          const r = await fetch('/api/superadmin/email-templates/' + encodeURIComponent(etSelectedId) + '/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
            body: JSON.stringify({ to, vars })
          });
          const d = await r.json().catch(() => ({}));
          if (d.offer && Array.isArray(state.offers)) {
            const oi = state.offers.findIndex(x => x.code === d.offer.code);
            if (oi >= 0) state.offers[oi] = d.offer; else state.offers.unshift(d.offer);
          }
          if (r.ok && d.sent) {
            if (typeof showToast === 'function') showToast(`Test email sent to ${to}!${d.offer ? ' Coupon ' + d.offer.code + ' activated.' : ''}`, 'success');
          } else {
            if (typeof showToast === 'function') showToast('Test email note: ' + (d.reason || d.error || 'Check SMTP config'));
          }
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = 'Send Test Email'; }
        }
      });

      const etUserPicker = typeof window.createSaUserEmailPicker === 'function'
        ? window.createSaUserEmailPicker({
            selectId: 'et-mkt-audience',
            wrapId: 'et-selected-users-box',
            customInputId: 'et-custom-emails',
            searchId: 'et-user-search',
            listId: 'et-sel-users-list',
            countId: 'et-sel-count',
            selectAllId: 'btn-et-sel-all',
            clearId: 'btn-et-sel-clear'
          })
        : null;
      window.__refreshEtUserPicker = () => { if (etUserPicker) etUserPicker.render(); };

      document.getElementById('btn-et-mkt-send')?.addEventListener('click', async () => {
        const tok = getActiveAuthToken() || '';
        const audience = document.getElementById('et-mkt-audience')?.value || 'ALL';
        const scheduledAt = document.getElementById('et-mkt-schedule')?.value || '';
        const curTpl = etTemplates.find(t => t.id === etSelectedId);
        const vars = getEtOfferVars(curTpl);
        const selPick = etUserPicker ? etUserPicker.getSelection() : { selectedRestaurantIds: [], selectedEmails: [], customEmails: [], totalSelected: 0 };
        if ((audience === 'SELECTED' || audience === 'CUSTOM') && !selPick.totalSelected) {
          if (typeof showToast === 'function') showToast('Please select at least one user or enter a valid email address.', 'error');
          return;
        }
        const btn = document.getElementById('btn-et-mkt-send');
        if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
        try {
          const r = await fetch('/api/superadmin/email-templates/' + encodeURIComponent(etSelectedId) + '/send-campaign', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
            body: JSON.stringify({
              audience,
              selectedRestaurantIds: selPick.selectedRestaurantIds,
              selectedEmails: selPick.selectedEmails,
              customEmails: selPick.customEmails,
              scheduledAt: scheduledAt || null,
              vars
            })
          });
          const d = await r.json().catch(() => ({}));
          if (d.offer && Array.isArray(state.offers)) {
            const oi = state.offers.findIndex(x => x.code === d.offer.code);
            if (oi >= 0) state.offers[oi] = d.offer; else state.offers.unshift(d.offer);
            if (typeof renderSaEmailMarketingView === 'function') renderSaEmailMarketingView();
          }
          if (r.ok && d.ok) {
            if (typeof showToast === 'function') showToast(d.scheduled ? `Scheduled for ${d.job?.recipientCount || 0} users!` : `Processed for ${d.totalRecipients} recipient(s) (${d.sentCount} sent)!`, 'success');
          } else {
            if (typeof showToast === 'function') showToast(d.error || 'Failed to send email.', 'error');
          }
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = 'Send / Schedule'; }
        }
      });

      window.loadOfficialEmailTemplates = loadOfficialTemplates;
      document.addEventListener('click', (e) => {
        if (e.target.closest('[data-view="sa_email_marketing"]')) setTimeout(loadOfficialTemplates, 150);
      });
      setTimeout(() => { if (state.user?.role === 'Superadmin') loadOfficialTemplates(); }, 1200);
    })();
