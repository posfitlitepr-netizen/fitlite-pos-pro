(() => {
  'use strict';

  const STORAGE_KEY = 'fitlite_staff_app_v2';
  const JWT_KEY = 'fitlite_staff_jwt';
  const PAGE_TITLES = {
    'mark-att': 'Mark Attendance',
    'att-history': 'Punch History',
    'apply-leave': 'Apply Leave',
    'payslip': 'Payslip',
    'sal-history': 'Advance & History',
    'shifts': 'My Shifts',
    'notifs': 'Notifications',
    'prof-sub': 'Profile Details'
  };

  const st = {
    token: '',
    view: 'home',
    prevView: 'home',
    user: null,
    restaurantName: '',
    restaurantSlug: '',
    configuredQrCode: 'FITLITE-QR-01',
    punchedIn: false,
    punchInTs: null,
    attMethod: 'selfie',
    allowedMethods: { punch: true, selfie: true, qr: true, gps: true },
    gpsLabel: '',
    selfieDataUrl: '',
    scannedQrRaw: '',
    logs: {},
    leaves: [],
    leaveFilter: 'ALL',
    shiftTab: 'Current',
    shifts: [],
    shiftWindow: { startStr: '09:00 am', endStr: '05:00 pm', dutyHours: 8, graceMins: 15 },
    serverOffsetMs: 0,
    notifications: [],
    payroll: { basic: 0, monthlyBasic: 0, earnedBasic: 0, hourlyRate: 0, dutyHoursPerDay: 8, salaryDaysBasis: 30, workedHours: 0, creditedHours: 0, lateDays: 0, totalLateMins: 0, allowance: 0, overtime: 0, leaveDed: 0, statutoryDed: 0, advanceDed: 0, records: [] },
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth()
  };

  try { st.token = localStorage.getItem(JWT_KEY) || ''; } catch (e) {}

  let _punchBusy = false;
  let _leaveBusy = false;
  let _mpinBusy = false;
  let _staffSocket = null;
  let _deferredInstallPrompt = null;
  let _camStream = null;
  let _qrRafId = 0;

  function todayKey() {
    const d = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function fmtTime(d) {
    return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
  }

  function fmtDur(ms, withSecs) {
    const s = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return withSecs ? `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s` : `${h}h ${m}m`;
  }

  function nowSyncedMs() {
    return Date.now() + Number(st.serverOffsetMs || 0);
  }

  function escHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const t = document.getElementById('staff-toast');
    if (!t) return;
    t.textContent = String(msg || '');
    t.classList.remove('hidden');
    clearTimeout(t._tm);
    t._tm = setTimeout(() => t.classList.add('hidden'), 2800);
  }

  function saveLocal() {
    try {
      const snapshot = { ...st, selfieDataUrl: '' };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch (e) {}
  }

  function loadLocal() {
    try {
      const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (d && d.user) Object.assign(st, d);
      const tok = localStorage.getItem(JWT_KEY) || '';
      if (tok) st.token = tok;
    } catch (e) {}
  }

  function stopCameraStream() {
    if (_qrRafId) {
      cancelAnimationFrame(_qrRafId);
      _qrRafId = 0;
    }
    if (_camStream) {
      try { _camStream.getTracks().forEach(t => t.stop()); } catch (e) {}
      _camStream = null;
    }
    const vid = document.getElementById('ma-cam-video');
    if (vid) {
      try { vid.pause(); } catch (e) {}
      vid.srcObject = null;
      vid.classList.add('hidden');
    }
    document.getElementById('ma-qr-reticle')?.classList.add('hidden');
    document.getElementById('ma-cam-status')?.classList.add('hidden');
  }

  function setPreviewIdleMessage(htmlText) {
    stopCameraStream();
    const box = document.getElementById('ma-preview-box');
    const msg = document.getElementById('ma-preview-msg');
    const oldImg = box?.querySelector('.ma-captured-img');
    if (oldImg) oldImg.remove();
    if (msg) {
      msg.innerHTML = htmlText;
      msg.classList.remove('hidden');
    }
  }

  function parseTableOrStaffQr(rawText) {
    const raw = String(rawText || '').trim();
    if (!raw) return null;
    const tblMatch = raw.match(/\/qr\/([a-z0-9-]+)\/([a-z0-9_-]+)/i);
    if (tblMatch) {
      return { kind: 'table', slug: tblMatch[1].toLowerCase(), tableKey: tblMatch[2], raw };
    }
    const subMatch = raw.match(/^https?:\/\/([a-z0-9-]+)\.(?:pos\.)?getfood\.store/i);
    if (subMatch) {
      return { kind: 'store', slug: subMatch[1].toLowerCase(), raw };
    }
    const pathStore = raw.match(/\/store\/([a-z0-9-]+)/i);
    if (pathStore) {
      return { kind: 'store', slug: pathStore[1].toLowerCase(), raw };
    }
    return { kind: 'code', code: raw, raw };
  }

  function onQrDecoded(rawText) {
    const parsed = parseTableOrStaffQr(rawText);
    if (!parsed) return false;
    const inputEl = document.getElementById('ma-qr-code');
    if (inputEl) inputEl.value = parsed.raw;
    st.scannedQrRaw = parsed.raw;

    if (parsed.kind === 'table') {
      if (st.restaurantSlug && parsed.slug !== st.restaurantSlug.toLowerCase()) {
        setPreviewIdleMessage(`<span style="color:var(--red);font-weight:800;">Wrong Restaurant QR (${escHtml(parsed.slug)})</span>`);
        showToast('This Table QR belongs to a different restaurant.');
        return true;
      }
      setPreviewIdleMessage(`<span style="color:var(--green);font-weight:800;">Table QR Verified ✓ (${escHtml(parsed.tableKey.toUpperCase())}) — Tap Punch!</span>`);
      showToast(`Table QR ${parsed.tableKey.toUpperCase()} scanned! Ready to Punch.`);
      return true;
    }
    if (parsed.kind === 'store') {
      if (st.restaurantSlug && parsed.slug !== st.restaurantSlug.toLowerCase()) {
        setPreviewIdleMessage(`<span style="color:var(--red);font-weight:800;">Wrong Store QR</span>`);
        showToast('This Store QR belongs to a different restaurant.');
        return true;
      }
      setPreviewIdleMessage(`<span style="color:var(--green);font-weight:800;">Restaurant Store QR Verified ✓ — Tap Punch!</span>`);
      showToast('Restaurant QR scanned! Ready to Punch.');
      return true;
    }
    setPreviewIdleMessage(`<span style="color:var(--green);font-weight:800;">QR Captured ✓ (${escHtml(parsed.code)})</span>`);
    showToast('QR code captured! Tap Punch In / Out.');
    return true;
  }

  async function startCameraFeed(mode) {
    stopCameraStream();
    const vid = document.getElementById('ma-cam-video');
    const canvas = document.getElementById('ma-cam-canvas');
    const msg = document.getElementById('ma-preview-msg');
    const reticle = document.getElementById('ma-qr-reticle');
    const statusPill = document.getElementById('ma-cam-status');
    const oldImg = document.getElementById('ma-preview-box')?.querySelector('.ma-captured-img');
    if (oldImg) oldImg.remove();

    if (window.FitLiteNative && typeof window.FitLiteNative.requestCameraPermission === 'function') {
      try {
        const res = await window.FitLiteNative.requestCameraPermission();
        if (res === false || (res && res.granted === false)) {
          setPreviewIdleMessage(`<span style="color:var(--red);font-weight:700;">Allow camera permission in Android Settings</span>`);
          return;
        }
      } catch (e) {}
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setPreviewIdleMessage(
        mode === 'qr'
          ? '<span style="color:var(--amber);font-weight:700;">Live camera unavailable — use Scan QR Photo or enter code below</span>'
          : '<span style="color:var(--amber);font-weight:700;">Live camera unavailable — tap Upload Photo below</span>'
      );
      return;
    }

    try {
      const facing = mode === 'qr' ? 'environment' : 'user';
      try {
        _camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 640 } },
          audio: false
        });
      } catch (err) {
        if (err && err.name !== 'NotAllowedError' && err.name !== 'PermissionDeniedError') {
          _camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else {
          throw err;
        }
      }
      if (!vid) return;
      vid.srcObject = _camStream;
      await vid.play().catch(() => {});
      if (msg) msg.classList.add('hidden');
      vid.classList.remove('hidden');
      if (statusPill) {
        statusPill.textContent = mode === 'qr' ? 'Point camera at Table QR or Counter QR...' : 'Align face & tap Capture Camera Selfie';
        statusPill.classList.remove('hidden');
      }

      if (mode === 'qr') {
        if (reticle) reticle.classList.remove('hidden');
        let detector = null;
        if ('BarcodeDetector' in window) {
          try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (_) { detector = null; }
        }
        const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;
        let lastScan = 0;
        const loop = async (ts) => {
          if (!_camStream || st.attMethod !== 'qr' || st.view !== 'mark-att') return;
          if (ts - lastScan >= 160 && vid.readyState >= 2 && vid.videoWidth > 0) {
            lastScan = ts;
            try {
              if (detector) {
                const hits = await detector.detect(vid);
                if (hits && hits[0]?.rawValue && onQrDecoded(hits[0].rawValue)) return;
              }
              if (typeof window.jsQR === 'function' && ctx && canvas) {
                const w = Math.min(640, vid.videoWidth);
                const h = Math.round(vid.videoHeight * (w / vid.videoWidth));
                if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
                ctx.drawImage(vid, 0, 0, w, h);
                const imgData = ctx.getImageData(0, 0, w, h);
                const code = window.jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
                if (code && code.data && onQrDecoded(code.data)) return;
              }
            } catch (_) {}
          }
          _qrRafId = requestAnimationFrame(loop);
        };
        _qrRafId = requestAnimationFrame(loop);
      }
    } catch (err) {
      setPreviewIdleMessage(
        mode === 'qr'
          ? '<span style="color:var(--red);font-weight:700;">Camera permission denied — tap Scan QR Photo or enter QR code</span>'
          : '<span style="color:var(--red);font-weight:700;">Camera blocked — tap Upload Photo below</span>'
      );
    }
  }

  function applyServerStatePayload(d) {
    if (!d || !d.user) return;
    if (Number.isFinite(Number(d.serverNowMs))) {
      st.serverOffsetMs = Number(d.serverNowMs) - Date.now();
    }
    st.user = d.user;
    st.restaurantName = d.restaurantName || st.restaurantName || 'FitLite.Pro Outlet';
    if (d.restaurantSlug !== undefined) st.restaurantSlug = String(d.restaurantSlug || '').toLowerCase();
    if (d.configuredQrCode) st.configuredQrCode = String(d.configuredQrCode);
    if (d.shiftWindow) st.shiftWindow = d.shiftWindow;
    st.punchedIn = Boolean(d.user.onDuty);
    if (d.logs && typeof d.logs === 'object') st.logs = d.logs;
    const tLog = st.logs[todayKey()];
    st.punchInTs = st.punchedIn && tLog?.inTs ? Number(tLog.inTs) : (st.punchedIn ? st.punchInTs : null);
    if (Array.isArray(d.leaves)) st.leaves = d.leaves;
    if (d.allowedMethods) st.allowedMethods = Object.assign({ punch: true, selfie: true, qr: true, gps: true }, d.allowedMethods);
    if (d.payroll) {
      st.payroll = Object.assign({ basic: 0, monthlyBasic: 0, earnedBasic: 0, hourlyRate: 0, dutyHoursPerDay: 8, salaryDaysBasis: 30, workedHours: 0, creditedHours: 0, lateDays: 0, totalLateMins: 0, allowance: 0, overtime: 0, leaveDed: 0, statutoryDed: 0, advanceDed: 0, records: [] }, d.payroll);
    } else if (d.user.salary) {
      st.payroll.basic = Number(d.user.salary);
    }
    if (Array.isArray(d.shifts)) st.shifts = d.shifts;
    if (Array.isArray(d.notifications)) st.notifications = d.notifications;
    saveLocal();
    renderAll();
  }

  function forceStaffLogout(msg) {
    stopCameraStream();
    st.user = null;
    st.token = '';
    st.punchedIn = false;
    st.punchInTs = null;
    try {
      if (_staffSocket) { _staffSocket.disconnect(); _staffSocket = null; }
      localStorage.removeItem(JWT_KEY);
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}
    document.getElementById('staff-login-gate')?.classList.remove('hidden');
    if (msg) showToast(msg);
  }

  async function refreshStaffFromBackend(silent) {
    if (!st.token) return false;
    try {
      const r = await fetch('/api/staff/me', {
        headers: { Authorization: 'Bearer ' + st.token },
        cache: 'no-store'
      });
      if (r.status === 401 || r.status === 403 || r.status === 404) {
        const d = await r.json().catch(() => ({}));
        forceStaffLogout(d.error || 'Session expired. Please login again.');
        return false;
      }
      if (!r.ok) return false;
      const d = await r.json().catch(() => ({}));
      if (d.ok && d.user) {
        applyServerStatePayload(d);
        if (!silent) showToast('Synced with FitLite POS!');
        return true;
      }
    } catch (e) {
      if (!silent) showToast('Offline mode — showing last synced data.');
    }
    return false;
  }

  function connectStaffSocket() {
    if (!st.token || !st.user || typeof window.io !== 'function') return;
    if (_staffSocket && _staffSocket.connected) return;
    try {
      if (_staffSocket) { _staffSocket.disconnect(); _staffSocket = null; }
      _staffSocket = window.io({ auth: { token: st.token }, transports: ['polling', 'websocket'] });
      _staffSocket.on('staff_attendance_updated', (ev) => {
        if (!ev || ev.staffId === st.user?.id) refreshStaffFromBackend(true);
      });
      _staffSocket.on('state:updated', () => refreshStaffFromBackend(true));
    } catch (e) {}
  }

  try {
    if (localStorage.getItem('fitlite_theme') === 'dark') document.body.classList.add('dark-mode');
  } catch (e) {}
  document.getElementById('btn-theme')?.addEventListener('click', () => {
    const dk = document.body.classList.toggle('dark-mode');
    try { localStorage.setItem('fitlite_theme', dk ? 'dark' : 'light'); } catch (e) {}
  });
  document.getElementById('btn-staff-refresh')?.addEventListener('click', () => refreshStaffFromBackend(false));

  document.getElementById('btn-sl-eye')?.addEventListener('click', () => {
    const inp = document.getElementById('sl-mpin');
    if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  document.getElementById('btn-sl-forgot')?.addEventListener('click', () => {
    document.getElementById('sl-forgot-msg')?.classList.toggle('hidden');
  });

  function navigateStaff(viewName, customTitle) {
    if (viewName !== 'mark-att') stopCameraStream();
    const isMain = ['home', 'attendance', 'leaves', 'salary', 'profile'].includes(viewName);
    if (isMain) st.prevView = viewName;
    else st.prevView = ['home', 'attendance', 'leaves', 'salary', 'profile'].includes(st.view) ? st.view : 'home';
    st.view = viewName;

    document.getElementById('hdr-main-left')?.classList.toggle('hidden', !isMain);
    document.getElementById('hdr-sub-left')?.classList.toggle('hidden', isMain);
    if (!isMain) {
      const titleEl = document.getElementById('hdr-page-title');
      if (titleEl) titleEl.textContent = customTitle || PAGE_TITLES[viewName] || 'Details';
    }

    document.querySelectorAll('.staff-view').forEach(s => s.classList.toggle('hidden', s.id !== 'view-' + viewName));
    const activeMain = ['mark-att', 'att-history'].includes(viewName) ? 'attendance'
      : (viewName === 'apply-leave' ? 'leaves'
      : (['payslip', 'sal-history'].includes(viewName) ? 'salary'
      : (viewName === 'prof-sub' ? 'profile'
      : (['shifts', 'notifs'].includes(viewName) ? 'home' : viewName))));
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === activeMain));

    if (viewName === 'apply-leave') {
      const today = todayKey();
      const fEl = document.getElementById('lv-from');
      const tEl = document.getElementById('lv-to');
      if (fEl && !fEl.value) fEl.value = today;
      if (tEl && !tEl.value) tEl.value = today;
    }
    if (viewName === 'mark-att') {
      renderMethodButtons();
      selectAttMethod(st.attMethod || 'selfie');
    }
    renderAll();
  }

  function goBackStaff() {
    navigateStaff(st.prevView || 'home');
  }

  document.getElementById('btn-staff-back')?.addEventListener('click', goBackStaff);
  document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.nav) navigateStaff(b.dataset.nav);
  }));
  document.getElementById('btn-hm-punch-card')?.addEventListener('click', () => navigateStaff('mark-att'));
  document.getElementById('btn-open-mark-att')?.addEventListener('click', () => navigateStaff('mark-att'));
  document.getElementById('btn-open-att-history')?.addEventListener('click', () => navigateStaff('att-history'));
  document.getElementById('btn-open-apply-leave')?.addEventListener('click', () => navigateStaff('apply-leave'));
  document.getElementById('btn-open-shifts')?.addEventListener('click', () => navigateStaff('shifts'));
  document.getElementById('btn-open-notifs')?.addEventListener('click', () => navigateStaff('notifs'));
  document.getElementById('btn-open-payslip')?.addEventListener('click', () => navigateStaff('payslip'));
  document.getElementById('btn-open-sal-history')?.addEventListener('click', () => navigateStaff('sal-history'));

  document.getElementById('btn-sl-login')?.addEventListener('click', async () => {
    const ident = (document.getElementById('sl-ident')?.value || '').trim();
    const mpin = (document.getElementById('sl-mpin')?.value || '').trim();
    const err = document.getElementById('sl-err');
    const btn = document.getElementById('btn-sl-login');
    const showErr = (m) => { if (err) { err.textContent = m; err.classList.remove('hidden'); } };
    if (err) err.classList.add('hidden');
    if (!ident || mpin.length < 4) return showErr('Enter your Employee ID / Mobile / Email and Password / MPIN.');

    if (btn) { btn.disabled = true; btn.textContent = 'Signing in...'; }
    try {
      const r = await fetch('/api/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: ident, mobile: ident, mpin })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.token || !d.user) {
        return showErr(d.error || 'Invalid credentials. Please verify your Staff ID / Mobile & MPIN.');
      }
      st.token = d.token;
      try { localStorage.setItem(JWT_KEY, d.token); } catch (e) {}
      applyServerStatePayload(d);
      document.getElementById('staff-login-gate')?.classList.add('hidden');
      connectStaffSocket();
      navigateStaff('home');
      showToast('Welcome, ' + (d.user.name || 'Staff'));
    } catch (e) {
      showErr('Network error connecting to FitLite server. Check internet and try again.');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = '<span>Login</span><span>&rarr;</span>'; }
    }
  });

  function renderMethodButtons() {
    if (st.allowedMethods && st.allowedMethods[st.attMethod] === false) {
      const fallback = ['selfie', 'qr', 'gps'].find(k => st.allowedMethods[k] !== false);
      if (fallback) st.attMethod = fallback;
    }
    ['selfie', 'qr', 'gps'].forEach(k => {
      const b = document.getElementById('mbtn-' + k);
      if (!b) return;
      const disabled = st.allowedMethods && st.allowedMethods[k] === false;
      b.classList.toggle('active', !disabled && k === st.attMethod);
      b.classList.toggle('disabled', disabled);
    });
    document.getElementById('ma-selfie-actions')?.classList.toggle('hidden', st.attMethod !== 'selfie');
    document.getElementById('ma-qr-input-wrap')?.classList.toggle('hidden', st.attMethod !== 'qr');
    document.getElementById('ma-gps-actions')?.classList.toggle('hidden', st.attMethod !== 'gps');

    const canPunch = !(st.allowedMethods && st.allowedMethods.punch === false);
    const inBtn = document.getElementById('btn-ma-punch-in');
    const outBtn = document.getElementById('btn-ma-punch-out');
    if (inBtn) inBtn.disabled = !canPunch || st.punchedIn;
    if (outBtn) outBtn.disabled = !canPunch || !st.punchedIn;
  }

  function detectGpsLocation() {
    setPreviewIdleMessage('<span style="font-size:12px;color:var(--primary);font-weight:700;">Detecting GPS location...</span>');
    if (!navigator.geolocation) {
      setPreviewIdleMessage('<span style="font-size:12px;color:var(--red);font-weight:700;">GPS not supported on this device/browser</span>');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        st.gpsLabel = `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`;
        setPreviewIdleMessage(`<span style="font-size:12px;color:var(--green);font-weight:800;">GPS Verified ✓ (${escHtml(st.gpsLabel)})</span>`);
      },
      () => {
        setPreviewIdleMessage('<span style="font-size:12px;color:var(--red);font-weight:700;">Enable location permission in browser &amp; tap Detect GPS</span>');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function selectAttMethod(m) {
    if (st.allowedMethods && st.allowedMethods[m] === false) {
      showToast(m.toUpperCase() + ' is disabled by your manager.');
      return;
    }
    st.attMethod = m;
    renderMethodButtons();
    if (m === 'selfie') {
      if (st.selfieDataUrl) {
        setPreviewIdleMessage('');
        const box = document.getElementById('ma-preview-box');
        document.getElementById('ma-preview-msg')?.classList.add('hidden');
        if (box) {
          const img = document.createElement('img');
          img.src = st.selfieDataUrl;
          img.alt = 'Selfie';
          img.className = 'ma-captured-img';
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
          box.appendChild(img);
        }
      } else {
        startCameraFeed('selfie');
      }
    } else if (m === 'qr') {
      startCameraFeed('qr');
    } else if (m === 'gps') {
      detectGpsLocation();
    }
  }

  document.querySelectorAll('.method-btn[data-att-method]').forEach(btn => {
    btn.addEventListener('click', () => selectAttMethod(btn.dataset.attMethod));
  });

  document.getElementById('btn-ma-capture-selfie')?.addEventListener('click', () => {
    const vid = document.getElementById('ma-cam-video');
    const canvas = document.getElementById('ma-cam-canvas');
    if (!vid || !_camStream || vid.videoWidth === 0) {
      startCameraFeed('selfie');
      return;
    }
    const w = Math.min(480, vid.videoWidth);
    const h = Math.round(vid.videoHeight * (w / vid.videoWidth));
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(vid, 0, 0, w, h);
    st.selfieDataUrl = canvas.toDataURL('image/jpeg', 0.8);
    setPreviewIdleMessage('');
    document.getElementById('ma-preview-msg')?.classList.add('hidden');
    const box = document.getElementById('ma-preview-box');
    if (box) {
      const img = document.createElement('img');
      img.src = st.selfieDataUrl;
      img.alt = 'Captured Selfie';
      img.className = 'ma-captured-img';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
      box.appendChild(img);
    }
    showToast('Selfie captured! Tap Punch In / Out.');
  });

  document.getElementById('btn-ma-pick-selfie')?.addEventListener('click', () => {
    document.getElementById('ma-selfie-file')?.click();
  });

  document.getElementById('ma-selfie-file')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = (ev) => {
      st.selfieDataUrl = String(ev.target?.result || '');
      setPreviewIdleMessage('');
      document.getElementById('ma-preview-msg')?.classList.add('hidden');
      const box = document.getElementById('ma-preview-box');
      if (box && st.selfieDataUrl) {
        const img = document.createElement('img');
        img.src = st.selfieDataUrl;
        img.alt = 'Selfie';
        img.className = 'ma-captured-img';
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
        box.appendChild(img);
      }
      showToast('Selfie photo ready!');
    };
    r.readAsDataURL(f);
  });

  document.getElementById('btn-ma-qr-scan-cam')?.addEventListener('click', () => startCameraFeed('qr'));
  document.getElementById('btn-ma-qr-scan-photo')?.addEventListener('click', () => {
    document.getElementById('ma-qr-photo-file')?.click();
  });

  document.getElementById('ma-qr-photo-file')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = async () => {
        try {
          if ('BarcodeDetector' in window) {
            const det = new window.BarcodeDetector({ formats: ['qr_code'] });
            const hits = await det.detect(img).catch(() => []);
            if (hits && hits[0]?.rawValue && onQrDecoded(hits[0].rawValue)) return;
          }
          const canvas = document.getElementById('ma-cam-canvas');
          const ctx = canvas?.getContext('2d');
          if (canvas && ctx && typeof window.jsQR === 'function') {
            const scale = Math.min(800 / img.width, 800 / img.height, 1);
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = window.jsQR(data.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
            if (code && code.data && onQrDecoded(code.data)) return;
          }
          showToast('No QR code detected in photo. Try a clearer photo.');
        } catch (err) {
          showToast('Could not read QR from photo.');
        }
      };
      img.src = String(ev.target?.result || '');
    };
    reader.readAsDataURL(f);
  });

  document.getElementById('btn-ma-gps-retry')?.addEventListener('click', detectGpsLocation);

  async function doPunch(action) {
    if (_punchBusy) return;
    if (!st.token) { forceStaffLogout('Please log in first.'); return; }
    if (st.allowedMethods && st.allowedMethods.punch === false) {
      showToast('Self Punch In/Out is disabled by your manager.');
      return;
    }
    const qrCodeVal = st.attMethod === 'qr' ? (document.getElementById('ma-qr-code')?.value || '').trim() : '';
    if (st.attMethod === 'qr' && !qrCodeVal) {
      showToast('Scan Table QR / Counter QR or enter code first.');
      document.getElementById('ma-qr-code')?.focus();
      return;
    }
    if (st.attMethod === 'gps' && !st.gpsLabel) {
      showToast('Detect GPS location first before punching.');
      detectGpsLocation();
      return;
    }

    _punchBusy = true;
    const activeBtn = document.getElementById(action === 'PUNCH_IN' ? 'btn-ma-punch-in' : 'btn-ma-punch-out');
    const prevTxt = activeBtn?.textContent || '';
    if (activeBtn) { activeBtn.disabled = true; activeBtn.textContent = action === 'PUNCH_IN' ? 'Punching In...' : 'Punching Out...'; }

    try {
      const r = await fetch('/api/staff/punch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.token },
        body: JSON.stringify({
          action,
          method: st.attMethod,
          gps: st.gpsLabel,
          qrCode: qrCodeVal,
          hasSelfie: !!st.selfieDataUrl,
          timestamp: new Date().toISOString()
        })
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) { forceStaffLogout('Session expired. Please sign in again.'); return; }
      if (!r.ok) { showToast(d.error || 'Could not update punch status.'); return; }
      if (Number.isFinite(Number(d.serverNowMs))) st.serverOffsetMs = Number(d.serverNowMs) - Date.now();
      st.punchedIn = Boolean(d.onDuty);
      if (d.attendanceLogs) st.logs = d.attendanceLogs;
      if (d.shiftWindow) st.shiftWindow = d.shiftWindow;
      if (d.payroll) st.payroll = Object.assign({}, st.payroll || {}, d.payroll);
      const tLog = st.logs[todayKey()];
      st.punchInTs = st.punchedIn ? Number(tLog?.inTs || nowSyncedMs()) : null;
      if (st.user) {
        st.user.onDuty = st.punchedIn;
        st.user.inTime = d.inTime || st.user.inTime;
        st.user.outTime = d.outTime || st.user.outTime;
        st.user.daysPresent = Number(d.daysPresent ?? st.user.daysPresent ?? 0);
      }
      saveLocal();
      const lateNote = (action === 'PUNCH_IN' && Number(d.log?.lateMins || 0) > 0) ? ` (Late +${d.log.lateMins}m)` : '';
      showToast(action === 'PUNCH_IN' ? `Punched In at ${d.inTime || fmtTime(new Date())}${lateNote}` : `Punched Out at ${d.outTime || fmtTime(new Date())}`);
      goBackStaff();
    } catch (e) {
      showToast('Network error saving attendance. Please retry.');
    } finally {
      _punchBusy = false;
      if (activeBtn) { activeBtn.disabled = false; activeBtn.textContent = prevTxt; }
      renderMethodButtons();
    }
  }

  document.getElementById('btn-ma-punch-in')?.addEventListener('click', () => doPunch('PUNCH_IN'));
  document.getElementById('btn-ma-punch-out')?.addEventListener('click', () => doPunch('PUNCH_OUT'));

  document.querySelectorAll('.lv-ftab[data-lf]').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.lf || 'ALL';
      st.leaveFilter = f;
      document.querySelectorAll('.lv-ftab').forEach(b => b.classList.toggle('active', b.dataset.lf === f));
      renderAll();
    });
  });

  document.getElementById('btn-lv-submit')?.addEventListener('click', async () => {
    if (_leaveBusy) return;
    if (!st.token) { forceStaffLogout('Please log in first.'); return; }
    const type = document.getElementById('lv-type')?.value || 'Personal Leave';
    const from = document.getElementById('lv-from')?.value || '';
    const to = document.getElementById('lv-to')?.value || from;
    const reason = (document.getElementById('lv-reason')?.value || '').trim();
    if (!from || reason.length < 2) { showToast('Select From Date and enter a valid Reason.'); return; }
    if (to && to < from) { showToast('To Date cannot be earlier than From Date.'); return; }
    _leaveBusy = true;
    const btn = document.getElementById('btn-lv-submit');
    if (btn) { btn.disabled = true; btn.textContent = 'Submitting...'; }
    try {
      const r = await fetch('/api/staff/leaves', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.token },
        body: JSON.stringify({ type, fromDate: from, toDate: to, date: from, reason })
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) { forceStaffLogout('Session expired.'); return; }
      if (!r.ok || !d.item) { showToast(d.error || 'Could not submit leave request.'); return; }
      st.leaves.unshift(d.item);
      if (document.getElementById('lv-reason')) document.getElementById('lv-reason').value = '';
      saveLocal();
      showToast('Leave request submitted to manager!');
      goBackStaff();
    } catch (e) {
      showToast('Network error submitting leave request.');
    } finally {
      _leaveBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Submit Request'; }
    }
  });

  document.querySelectorAll('.sh-tab[data-st]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.st || 'Current';
      st.shiftTab = t;
      document.querySelectorAll('.sh-tab').forEach(b => b.classList.toggle('active', b.dataset.st === t));
      renderAll();
    });
  });

  document.getElementById('btn-ps-share')?.addEventListener('click', async () => {
    const txt = `FitLite.Pro Payslip — ${st.user?.name || 'Staff'} (${st.user?.empId || ''}) — Net Payable: ${document.getElementById('ps-net')?.textContent}`;
    if (navigator.share) { try { await navigator.share({ title: 'Payslip', text: txt }); return; } catch (e) {} }
    try { await navigator.clipboard?.writeText(txt); } catch (e) {}
    showToast('Payslip summary copied!');
  });

  document.getElementById('btn-ps-download')?.addEventListener('click', () => {
    const content = document.getElementById('payslip-sheet')?.innerHTML || '';
    const blob = new Blob([`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payslip</title></head><body style="font-family:Inter,Arial,sans-serif;max-width:460px;margin:20px auto;">${content}</body></html>`], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Payslip-${st.user?.empId || 'Staff'}.html`;
    a.click();
  });

  function openProfileSub(kind) {
    const u = st.user || {};
    const bodyEl = document.getElementById('prof-sub-body');
    if (!bodyEl) return;
    let title = 'Details';
    if (kind === 'personal') {
      title = 'Personal Details';
      bodyEl.innerHTML = `<div style="line-height:2.1;"><div>Name: <strong>${escHtml(u.name || '--')}</strong></div><div>Mobile: <strong class="mono">${escHtml(u.mobile || '--')}</strong></div><div>Email: <strong>${escHtml(u.email || '--')}</strong></div><div>Address: <strong>${escHtml(u.address || '--')}</strong></div></div>`;
    } else if (kind === 'employment') {
      title = 'Employment Details';
      bodyEl.innerHTML = `<div style="line-height:2.1;"><div>Emp ID: <strong class="mono">${escHtml(u.empId || u.id || '--')}</strong></div><div>Role: <strong>${escHtml(u.role || '--')}</strong></div><div>Department: <strong>${escHtml(u.department || 'Operations')}</strong></div><div>Outlet: <strong>${escHtml(st.restaurantName || '--')}</strong></div><div>Shift: <strong>${escHtml(u.shift || 'Morning Shift')}</strong></div></div>`;
    } else if (kind === 'bank') {
      title = 'Bank Details';
      bodyEl.innerHTML = `<div style="line-height:2.1;"><div>Account Holder: <strong>${escHtml(u.bankHolder || u.name || '--')}</strong></div><div>Bank: <strong>${escHtml(u.bankName || 'Set by Owner')}</strong></div><div>A/C: <strong class="mono">${escHtml(u.bankAcc || '--')}</strong></div><div>IFSC: <strong class="mono">${escHtml(u.ifsc || '--')}</strong></div><div>UPI: <strong class="mono">${escHtml(u.upiId || '--')}</strong></div></div>`;
    } else if (kind === 'password') {
      title = 'Change Password / MPIN';
      bodyEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;"><input id="cp-old" type="password" class="std-input" placeholder="Current Password / MPIN" /><input id="cp-new" type="password" class="std-input" placeholder="New Password / MPIN (min 4 chars)" /><button id="btn-cp-submit" type="button" class="btn-purple">Update MPIN</button></div>`;
    }
    navigateStaff('prof-sub', title);
  }

  document.querySelectorAll('.prof-row[data-prof]').forEach(btn => {
    btn.addEventListener('click', () => openProfileSub(btn.dataset.prof));
  });

  document.getElementById('prof-sub-body')?.addEventListener('click', async (e) => {
    const submitBtn = e.target.closest('#btn-cp-submit');
    if (!submitBtn || _mpinBusy) return;
    const oldPin = (document.getElementById('cp-old')?.value || '').trim();
    const newPin = (document.getElementById('cp-new')?.value || '').trim();
    if (!oldPin || newPin.length < 4) { showToast('Enter current and new 4+ character MPIN.'); return; }
    if (!st.token) { forceStaffLogout('Please log in again.'); return; }
    _mpinBusy = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating...';
    try {
      const r = await fetch('/api/staff/change-mpin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.token },
        body: JSON.stringify({ oldPin, newPin })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(d.error || 'Failed to update MPIN.'); return; }
      showToast('MPIN updated successfully!');
      goBackStaff();
    } catch (err) {
      showToast('Network error updating MPIN.');
    } finally {
      _mpinBusy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update MPIN';
    }
  });

  document.getElementById('btn-staff-logout')?.addEventListener('click', () => {
    forceStaffLogout('Logged out');
  });

  document.getElementById('btn-cal-prev')?.addEventListener('click', () => {
    st.calMonth--;
    if (st.calMonth < 0) { st.calMonth = 11; st.calYear--; }
    renderAll();
  });
  document.getElementById('btn-cal-next')?.addEventListener('click', () => {
    st.calMonth++;
    if (st.calMonth > 11) { st.calMonth = 0; st.calYear++; }
    renderAll();
  });

  function computeClientHoursPayroll() {
    const p = st.payroll || {};
    const monthlyBasic = Math.max(0, Number(p.monthlyBasic ?? p.basic ?? st.user?.salary ?? 0));
    const basis = Math.max(1, Number(p.salaryDaysBasis || 30));
    const dutyH = Math.max(1, Number(p.dutyHoursPerDay || st.shiftWindow?.dutyHours || 8));
    const hourlyRate = (monthlyBasic / basis) / dutyH;
    const ym = todayKey().slice(0, 7);
    const tKey = todayKey();
    let workedHrs = 0;
    let creditedHrs = 0;
    let lateDays = 0;
    let totalLateMins = 0;

    for (const [k, r] of Object.entries(st.logs || {})) {
      if (!k.startsWith(ym) || !r) continue;
      const status = String(r.status || '');
      const liveMs = (k === tKey && st.punchedIn && (st.punchInTs || r.inTs))
        ? (Number(r.totalMs || 0) + Math.max(0, nowSyncedMs() - Number(st.punchInTs || r.inTs)))
        : Number(r.totalMs || 0);
      let dWork = liveMs > 0 ? (liveMs / 3600000) : 0;
      let dCred = 0;
      if (status === 'Absent' || status === 'Unpaid Leave') {
        dCred = 0;
      } else if (status === 'Paid Leave' || status === 'Weekly Off' || status === 'Holiday') {
        dCred = dutyH;
        if (dWork <= 0) dWork = dutyH;
      } else if (liveMs > 0) {
        dCred = Math.min(dutyH, dWork);
      } else if (status === 'Half Day') {
        dCred = dutyH * 0.5;
        dWork = dCred;
      } else if (status === 'Present') {
        dCred = dutyH;
        dWork = dCred;
      }
      if (Number(r.lateMins || 0) > 0) {
        lateDays += 1;
        totalLateMins += Number(r.lateMins || 0);
      }
      workedHrs += dWork;
      creditedHrs += dCred;
    }

    const earnedBasic = Math.round(creditedHrs * hourlyRate);
    const overtime = Math.max(0, Number(p.overtime || 0));
    const allow = Math.max(0, Number(p.allowance || 0));
    const statPct = Math.max(0, Number(p.statutoryPct || 0));
    const statDed = statPct > 0 ? Math.round((earnedBasic + overtime) * (statPct / 100)) : Math.max(0, Number(p.statutoryDed || 0));
    const leaveDed = Math.max(0, Number(p.leaveDed || 0));
    const advDed = Math.max(0, Number(p.advanceDed || 0));
    const net = Math.max(0, earnedBasic + allow + overtime - leaveDed - statDed - advDed);
    const expectedMonthHrs = Math.round(basis * dutyH);

    return {
      monthlyBasic,
      hourlyRate: +hourlyRate.toFixed(2),
      dutyH,
      expectedMonthHrs,
      workedHrs: +workedHrs.toFixed(2),
      creditedHrs: +creditedHrs.toFixed(2),
      lateDays,
      totalLateMins,
      earnedBasic,
      allow,
      overtime,
      otherDed: leaveDed + statDed,
      advDed,
      net
    };
  }

  function updateLiveWorkedDisplay() {
    const tRec = st.logs[todayKey()];
    const activeMs = (st.punchedIn && (st.punchInTs || tRec?.inTs))
      ? Math.max(0, nowSyncedMs() - Number(st.punchInTs || tRec.inTs)) + Number(tRec?.totalMs || 0)
      : Number(tRec?.totalMs || 0);
    const hrsEl = document.getElementById('hm-hrs');
    if (hrsEl) hrsEl.textContent = fmtDur(activeMs, st.punchedIn);

    const ym = todayKey().slice(0, 7);
    const mRecs = Object.entries(st.logs).filter(([k]) => k.startsWith(ym)).map(([, v]) => v);
    const activeSessionMs = (st.punchedIn && (st.punchInTs || tRec?.inTs)) ? Math.max(0, nowSyncedMs() - Number(st.punchInTs || tRec.inTs)) : 0;
    const totalMonthMs = mRecs.reduce((s, r) => s + Number(r.totalMs || 0), 0) + activeSessionMs;
    const hrsFloat = (totalMonthMs / 3600000);
    const hrsTxt = hrsFloat >= 10 ? Math.round(hrsFloat) + 'h' : (hrsFloat > 0 ? hrsFloat.toFixed(1) + 'h' : '0h');
    const kHrs = document.getElementById('kpi-hours');
    const attHrs = document.getElementById('att-month-hrs');
    if (kHrs) kHrs.textContent = hrsTxt;
    if (attHrs) attHrs.textContent = hrsTxt;

    const sal = computeClientHoursPayroll();
    const setSal = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setSal('sal-net', '₹' + sal.net.toLocaleString('en-IN'));
    setSal('sal-basic', '₹' + sal.earnedBasic.toLocaleString('en-IN'));
    setSal('sal-hours', `${sal.creditedHrs.toFixed(1)}h / ${sal.expectedMonthHrs}h`);
    setSal('sal-rate-pill', `₹${sal.hourlyRate}/hr`);
    setSal('ps-net', '₹' + sal.net.toLocaleString('en-IN'));
    const lrEl = document.getElementById('hm-live-rate');
    if (lrEl) lrEl.textContent = sal.hourlyRate > 0 ? `₹${sal.hourlyRate}/hr` : '';
  }

  function renderAll() {
    const u = st.user;
    if (u) {
      const init = (u.name || 'ST').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
      const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setTxt('hm-avatar', init);
      setTxt('pf-avatar', init);
      setTxt('hm-hello', `Hello, ${u.name}`);
      setTxt('hm-sub', `${u.role} • ${u.empId || u.id}`);
      setTxt('pf-name', u.name);
      setTxt('pf-sub', `${u.role} • ${u.empId || u.id}`);
      setTxt('hm-shift-txt', u.shift || 'Morning Shift (09:00 AM – 05:00 PM)');
    }

    const canPunch = !(st.allowedMethods && st.allowedMethods.punch === false);
    const punchHero = document.getElementById('btn-hm-punch-card');
    if (punchHero) punchHero.classList.toggle('is-out', st.punchedIn);
    const ptEl = document.getElementById('hm-punch-title');
    const psEl = document.getElementById('hm-punch-sub');
    if (ptEl) ptEl.textContent = !canPunch ? 'Attendance Punch Locked' : (st.punchedIn ? 'Punch Out Now' : 'Punch In Now');
    if (psEl) psEl.textContent = !canPunch ? 'Disabled by manager' : (st.punchedIn ? 'Shift active — tap to punch out' : 'Mark your attendance (Selfie / Table QR / GPS)');

    const tRec = st.logs[todayKey()];
    const inEl = document.getElementById('hm-in');
    const outEl = document.getElementById('hm-out');
    const statEl = document.getElementById('hm-today-status');
    const lateEl = document.getElementById('hm-late-pill');
    const dutyEl = document.getElementById('hm-duty-info');
    if (inEl) inEl.textContent = tRec?.inTime || (st.punchedIn ? (u?.inTime || '--:--') : '--:--');
    if (outEl) outEl.textContent = st.punchedIn ? 'Live' : (tRec?.outTime || '--:--');
    if (statEl) statEl.textContent = st.punchedIn ? 'Active Shift' : (tRec?.status || 'Not Punched');
    if (lateEl) {
      const lm = Number(tRec?.lateMins || 0);
      if (!tRec || tRec.status === 'Absent') {
        lateEl.classList.add('hidden');
      } else if (lm > 0) {
        lateEl.textContent = `Late +${lm}m`;
        lateEl.style.background = 'var(--amber-soft)';
        lateEl.style.color = 'var(--amber)';
        lateEl.classList.remove('hidden');
      } else if (tRec.inTime && tRec.inTime !== '--:--' && tRec.inTime !== '—' && tRec.inTime !== 'Paid Off') {
        lateEl.textContent = 'On Time';
        lateEl.style.background = 'var(--green-soft)';
        lateEl.style.color = 'var(--green)';
        lateEl.classList.remove('hidden');
      } else {
        lateEl.classList.add('hidden');
      }
    }
    if (dutyEl && dutyEl.firstElementChild) {
      const sw = st.shiftWindow || { startStr: '09:00 am', endStr: '05:00 pm', dutyHours: 8 };
      dutyEl.firstElementChild.textContent = `Duty: ${sw.startStr} – ${sw.endStr} (${sw.dutyHours}h)`;
    }
    updateLiveWorkedDisplay();

    const ym = todayKey().slice(0, 7);
    const mRecs = Object.entries(st.logs).filter(([k]) => k.startsWith(ym)).map(([, v]) => v);
    const pres = mRecs.filter(r => ['Present', 'Half Day', 'Paid Leave', 'Weekly Off', 'Holiday'].includes(r.status)).length;
    const abs = mRecs.filter(r => r.status === 'Absent' || r.status === 'Unpaid Leave').length;
    const kTotal = document.getElementById('kpi-total');
    const kPres = document.getElementById('kpi-present');
    const kAbs = document.getElementById('kpi-absent');
    if (kTotal) kTotal.textContent = new Date(st.calYear, st.calMonth + 1, 0).getDate();
    if (kPres) kPres.textContent = pres;
    if (kAbs) kAbs.textContent = abs;

    const grid = document.getElementById('cal-grid');
    const lbl = document.getElementById('cal-month-lbl');
    if (grid && lbl) {
      lbl.textContent = new Date(st.calYear, st.calMonth, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
      const fd = new Date(st.calYear, st.calMonth, 1).getDay();
      const dim = new Date(st.calYear, st.calMonth + 1, 0).getDate();
      let ch = '';
      for (let i = 0; i < fd; i++) ch += '<div></div>';
      for (let d = 1; d <= dim; d++) {
        const k = `${st.calYear}-${String(st.calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const r = st.logs[k];
        const cls = k === todayKey() ? 'today' : (r?.status === 'Present' ? 'present' : r?.status === 'Absent' ? 'absent' : r?.status === 'Half Day' ? 'half' : ['Leave', 'Paid Leave', 'Weekly Off', 'Holiday'].includes(r?.status) ? 'leave' : '');
        ch += `<div class="cal-day ${cls}">${d}</div>`;
      }
      grid.innerHTML = ch;
    }

    const histEl = document.getElementById('att-history-list');
    if (histEl) {
      const entries = Object.entries(st.logs).sort((a, b) => b[0].localeCompare(a[0]));
      histEl.innerHTML = entries.length
        ? entries.map(([k, v]) => {
            const lateTag = Number(v.lateMins || 0) > 0 ? ` • <span style="color:var(--amber);font-weight:700;">Late +${Number(v.lateMins)}m</span>` : '';
            const durTag = v.totalMs ? ` • ${fmtDur(v.totalMs)}` : '';
            return `<div class="card" style="display:flex;justify-content:space-between;align-items:center;"><div><strong>${escHtml(k)}</strong> <span style="color:var(--text-muted);">(${escHtml(v.method || 'POS')})</span><div style="font-size:10px;color:var(--text-muted);">${escHtml(v.status || 'Present')}${durTag}${lateTag}</div></div><div class="mono">${escHtml(v.inTime || '--:--')} – ${escHtml(v.outTime || '--:--')}</div></div>`;
          }).join('')
        : '<div class="card" style="color:var(--text-muted);text-align:center;">No check-in history yet.</div>';
    }

    const filteredLv = st.leaves.filter(l => st.leaveFilter === 'ALL' || l.status === st.leaveFilter);
    const lvEl = document.getElementById('lv-history-list');
    if (lvEl) {
      lvEl.innerHTML = filteredLv.length
        ? filteredLv.map(l => `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;"><div><strong>${escHtml(l.type)}</strong><div style="font-size:11px;color:var(--text-muted);">${escHtml(l.fromDate || l.date)} to ${escHtml(l.toDate || l.fromDate || l.date)} • ${escHtml(l.reason)}</div></div><span style="font-size:10px;font-weight:800;padding:3px 8px;border-radius:999px;background:${l.status === 'Approved' ? 'var(--green-soft)' : l.status === 'Rejected' ? 'var(--red-soft)' : 'var(--amber-soft)'};color:${l.status === 'Approved' ? 'var(--green)' : l.status === 'Rejected' ? 'var(--red)' : 'var(--amber)'};">${escHtml(l.status)}</span></div>`).join('')
        : '<div class="card" style="text-align:center;color:var(--text-muted);font-size:12px;">No leave records yet.</div>';
    }

    const p = st.payroll;
    const sal = computeClientHoursPayroll();
    const setSal = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setSal('sal-net', '₹' + sal.net.toLocaleString('en-IN'));
    setSal('sal-rate-pill', `₹${sal.hourlyRate}/hr`);
    setSal('sal-monthly', '₹' + sal.monthlyBasic.toLocaleString('en-IN'));
    setSal('sal-hours', `${sal.creditedHrs.toFixed(1)}h / ${sal.expectedMonthHrs}h`);
    setSal('sal-basic', '₹' + sal.earnedBasic.toLocaleString('en-IN'));
    setSal('sal-late', sal.lateDays > 0 ? `${sal.lateDays}d (+${sal.totalLateMins}m)` : '0 days (On Time)');
    setSal('sal-allow', '₹' + sal.allow.toLocaleString('en-IN'));
    setSal('sal-ot', '₹' + sal.overtime.toLocaleString('en-IN'));
    setSal('sal-lded', '- ₹' + sal.otherDed.toLocaleString('en-IN'));
    setSal('sal-aded', '- ₹' + sal.advDed.toLocaleString('en-IN'));
    setSal('ps-name', u?.name || '--');
    setSal('ps-id', u?.empId || u?.id || '--');
    setSal('ps-role', u?.role || '--');
    setSal('ps-net', '₹' + sal.net.toLocaleString('en-IN'));
    const psRows = document.getElementById('ps-rows');
    if (psRows) {
      psRows.innerHTML = `<div style="display:flex;justify-content:space-between;"><span>Monthly Base (${sal.dutyH}h/day @ ₹${sal.hourlyRate}/hr)</span><strong class="mono">₹${sal.monthlyBasic.toLocaleString('en-IN')}</strong></div><div style="display:flex;justify-content:space-between;"><span>Worked Hours (${sal.creditedHrs.toFixed(1)}h / ${sal.expectedMonthHrs}h)</span><strong class="mono">₹${sal.earnedBasic.toLocaleString('en-IN')}</strong></div><div style="display:flex;justify-content:space-between;"><span>Late Punches</span><strong class="mono">${sal.lateDays}d (+${sal.totalLateMins}m)</strong></div><div style="display:flex;justify-content:space-between;"><span>Overtime &amp; Incentives</span><strong class="mono">₹${sal.overtime.toLocaleString('en-IN')}</strong></div><div style="display:flex;justify-content:space-between;color:var(--red);"><span>Deductions</span><strong class="mono">- ₹${(sal.otherDed + sal.advDed).toLocaleString('en-IN')}</strong></div>`;
    }

    const salHistEl = document.getElementById('sal-history-list');
    if (salHistEl) {
      const recs = Array.isArray(p.records) ? p.records : [];
      salHistEl.innerHTML = recs.length
        ? recs.map(rc => `<div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border);text-align:left;"><div><div style="font-weight:700;color:var(--text-main);">${escHtml(rc.kind)}</div><div style="font-size:11px;color:var(--text-muted);">${escHtml(rc.title)} ${rc.date ? '• ' + escHtml(String(rc.date).slice(0, 10)) : ''}</div></div><strong class="mono" style="color:${rc.amount < 0 ? 'var(--red)' : 'var(--green)'};">${rc.amount < 0 ? '- ₹' + Math.abs(rc.amount) : '+ ₹' + rc.amount}</strong></div>`).join('')
        : 'No advance or payout records yet.';
    }

    const shEl = document.getElementById('shifts-list');
    if (shEl) {
      const list = st.shifts.length ? st.shifts : [{ tab: 'Current', title: u?.shift || 'Morning Shift (09:00 AM – 05:00 PM)', mgr: st.restaurantName || 'Manager' }];
      const fSh = list.filter(s => !s.tab || s.tab === st.shiftTab);
      shEl.innerHTML = fSh.length
        ? fSh.map(s => `<div class="card" style="font-size:12px;"><strong>${escHtml(s.title)}</strong><div style="font-size:11px;color:var(--text-muted);margin-top:3px;">Manager: ${escHtml(s.mgr || 'Owner')}</div></div>`).join('')
        : '<div class="card" style="text-align:center;color:var(--text-muted);font-size:12px;">No shifts here.</div>';
    }

    const nEl = document.getElementById('notifs-list');
    if (nEl) {
      nEl.innerHTML = st.notifications.length
        ? st.notifications.map(n => `<div class="card" style="font-size:12px;"><strong>${escHtml(n.title)}</strong><div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escHtml(n.body)}</div></div>`).join('')
        : '<div class="card" style="text-align:center;color:var(--text-muted);font-size:12px;">No notifications yet.</div>';
    }
    document.getElementById('hm-notif-dot')?.classList.toggle('hidden', st.notifications.length === 0);
  }

  setInterval(() => {
    const now = new Date();
    const d = document.getElementById('hm-date');
    const c = document.getElementById('hm-clock');
    if (d) d.textContent = now.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    if (c) c.textContent = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
    if (st.punchedIn) updateLiveWorkedDisplay();
  }, 1000);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    _deferredInstallPrompt = e;
    document.getElementById('btn-staff-install')?.classList.remove('hidden');
  });
  document.getElementById('btn-staff-install')?.addEventListener('click', async () => {
    if (_deferredInstallPrompt) {
      _deferredInstallPrompt.prompt();
      await _deferredInstallPrompt.userChoice;
      _deferredInstallPrompt = null;
    } else {
      showToast('Chrome Menu (⋮) -> Install App');
    }
  });

  loadLocal();
  if (st.user && st.token) {
    document.getElementById('staff-login-gate')?.classList.add('hidden');
    connectStaffSocket();
    refreshStaffFromBackend(true);
  } else {
    st.user = null;
    st.token = '';
    document.getElementById('staff-login-gate')?.classList.remove('hidden');
  }
  renderAll();

  window.addEventListener('focus', () => {
    if (st.token && st.user) refreshStaffFromBackend(true);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && st.token && st.user) {
      refreshStaffFromBackend(true);
    }
  }, 15000);

  document.addEventListener('keydown', (e) => {
    const gate = document.getElementById('staff-login-gate');
    const gateVisible = gate && !gate.classList.contains('hidden') && getComputedStyle(gate).display !== 'none';
    if (e.key === 'Enter' && gateVisible && e.target?.tagName !== 'BUTTON') {
      e.preventDefault();
      if (e.target?.id === 'sl-ident' && !(document.getElementById('sl-mpin')?.value || '').trim()) {
        document.getElementById('sl-mpin')?.focus();
        return;
      }
      document.getElementById('btn-sl-login')?.click();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && st.view === 'apply-leave') {
      document.getElementById('btn-lv-submit')?.click();
      return;
    }
    if (e.key === 'Escape' && st.user) {
      navigateStaff('home');
    }
  });
})();
