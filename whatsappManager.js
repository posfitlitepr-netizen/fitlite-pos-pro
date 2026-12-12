const QRCode = require('qrcode');
const { readDb, writeDb, flushPersistence } = require('./db');
const { renderBillReceiptPng, buildWhatsAppBillCaption } = require('./billImage');

const waLogger = {
  level: 'warn',
  trace() {},
  debug() {},
  info() {},
  warn(obj, msg) {
    const detail = typeof obj === 'string' ? obj : (msg || obj?.msg || obj?.err?.message || '');
    if (detail) console.warn('[wa:warn]', detail);
  },
  error(obj, msg) {
    const detail = typeof obj === 'string' ? obj : (msg || obj?.msg || obj?.err?.message || '');
    console.error('[wa:error]', detail, obj?.err?.stack ? '' : (obj?.trace || ''));
  },
  fatal(obj, msg) {
    console.error('[wa:fatal]', msg || obj);
  },
  child() { return waLogger; }
};

let _baileysMod = null;
async function getBaileys() {
  if (!_baileysMod) {
    _baileysMod = await import('@whiskeysockets/baileys');
  }
  return _baileysMod;
}

const _activeSockets = new Map(); // restId -> { sock, status, qrDataUrl, phone, pushName, connectedAt, lastError, retries }
const _saveTimers = new Map();

function normalizeWhatsAppDigits(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) d = '91' + d;
  if (d.length < 11 || d.length > 15) return '';
  return d;
}

function isPairedCreds(creds) {
  return Boolean(creds && (creds.registered || (creds.me?.id && creds.account)));
}

function createDbAuthState(restId, BufferJSON, initAuthCreds, proto, opts = {}) {
  const serialize = (val) => JSON.parse(JSON.stringify(val, BufferJSON.replacer));
  const deserialize = (val) => val ? JSON.parse(JSON.stringify(val), BufferJSON.reviver) : null;

  const db = readDb();
  const existing = db.waSessions?.[restId] || {};
  const canResume = Boolean(existing.creds && (isPairedCreds(existing.creds) || (opts.isRestart && existing.creds.me?.id)));
  let creds = canResume ? deserialize(existing.creds) : initAuthCreds();
  let keyStore = canResume && existing.keys ? deserialize(existing.keys) : {};

  function persistAuthNow(extraMeta = {}) {
    if (_saveTimers.has(restId)) {
      clearTimeout(_saveTimers.get(restId));
      _saveTimers.delete(restId);
    }
    try {
      const curDb = readDb();
      curDb.waSessions = curDb.waSessions || {};
      const prev = curDb.waSessions[restId] || {};
      curDb.waSessions[restId] = {
        ...prev,
        ...extraMeta,
        creds: serialize(creds),
        keys: serialize(keyStore),
        updatedAt: new Date().toISOString()
      };
      writeDb(curDb);
    } catch (err) {
      console.error('[wa] persistAuthNow error:', err.message);
    }
  }

  function schedulePersist() {
    if (_saveTimers.has(restId)) clearTimeout(_saveTimers.get(restId));
    _saveTimers.set(restId, setTimeout(() => {
      _saveTimers.delete(restId);
      persistAuthNow();
    }, 60));
  }

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          const bucket = keyStore[type] || {};
          for (const id of ids) {
            let value = bucket[id];
            if (value !== undefined && value !== null) {
              if (type === 'app-state-sync-key' && proto?.Message?.AppStateSyncKeyData) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            }
          }
          return data;
        },
        set: async (data) => {
          for (const category of Object.keys(data)) {
            keyStore[category] = keyStore[category] || {};
            for (const id of Object.keys(data[category])) {
              const value = data[category][id];
              if (value) keyStore[category][id] = value;
              else delete keyStore[category][id];
            }
          }
          schedulePersist();
        }
      }
    },
    saveCreds: async (extraMeta = {}) => {
      persistAuthNow(extraMeta);
      await flushPersistence().catch(() => {});
    },
    flushAuth: async (extraMeta = {}) => {
      persistAuthNow(extraMeta);
      await flushPersistence().catch(() => {});
    },
    persistAuthNow
  };
}

function getStatus(restId) {
  const db = readDb();
  const persisted = db.waSessions?.[restId] || {};
  const live = _activeSockets.get(restId);
  const logs = Array.isArray(persisted.logs) ? persisted.logs : [];
  if (live) {
    return {
      status: live.status || 'disconnected',
      connected: live.status === 'connected',
      qrDataUrl: live.status === 'qr_ready' ? (live.qrDataUrl || '') : '',
      pairingCode: live.pairingCode || '',
      pairingPhone: live.pairingPhone || '',
      phone: live.phone || persisted.phone || '',
      pushName: live.pushName || persisted.pushName || '',
      connectedAt: live.connectedAt || persisted.connectedAt || '',
      lastError: live.lastError || '',
      logs
    };
  }
  return {
    status: isPairedCreds(persisted?.creds) ? 'disconnected' : 'not_connected',
    connected: false,
    qrDataUrl: '',
    pairingCode: '',
    pairingPhone: '',
    phone: persisted.phone || '',
    pushName: persisted.pushName || '',
    connectedAt: persisted.connectedAt || '',
    lastError: '',
    logs
  };
}

function emitStatus(restId, io) {
  if (!io) return;
  try {
    io.to(`rest_${restId}`).emit('wa_status', { restId, ...getStatus(restId) });
  } catch (_) {}
}

async function connectRestaurantWhatsApp(restId, io, opts = {}) {
  const existingLive = _activeSockets.get(restId);
  if (opts.force && existingLive) {
    if (existingLive.sock) {
      try { existingLive.sock.end(undefined); } catch (_) {}
    }
    _activeSockets.delete(restId);
  } else if (existingLive && (existingLive.status === 'connected' || existingLive.status === 'connecting' || existingLive.status === 'qr_ready')) {
    return getStatus(restId);
  }

  // Test mock mode for automated CDP E2E tests without scanning a live handset camera
  if (process.env.FITLITE_WA_TEST_MOCK === '1') {
    const fakeQrPayload = `FITLITE-WA-MOCK:${restId}:${Date.now()}`;
    const qrDataUrl = await QRCode.toDataURL(fakeQrPayload, { width: 280, margin: 2 });
    const mockSock = {
      isMock: true,
      user: null,
      async sendMessage(jid, content) {
        return { key: { id: 'MOCK-MSG-' + Date.now(), remoteJid: jid }, content };
      },
      async requestPairingCode() {
        return 'ABCD1234';
      },
      async logout() {},
      end() {}
    };
    _activeSockets.set(restId, {
      sock: mockSock,
      status: 'qr_ready',
      qrDataUrl,
      pairingCode: '',
      pairingPhone: '',
      phone: '',
      pushName: '',
      connectedAt: '',
      lastError: '',
      retries: 0
    });
    emitStatus(restId, io);
    return getStatus(restId);
  }

  const entry = {
    sock: null,
    status: 'connecting',
    qrDataUrl: '',
    pairingCode: '',
    pairingPhone: '',
    phone: '',
    pushName: '',
    connectedAt: '',
    lastError: '',
    retries: opts.isRestart ? 0 : (opts.force ? 0 : (existingLive?.retries || 0))
  };
  _activeSockets.set(restId, entry);
  emitStatus(restId, io);

  try {
    const baileys = await getBaileys();
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const {
      DisconnectReason,
      BufferJSON,
      initAuthCreds,
      proto,
      Browsers,
      fetchLatestWaWebVersion,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore
    } = baileys;

    const { state: authState, saveCreds, flushAuth } = createDbAuthState(restId, BufferJSON, initAuthCreds, proto, {
      isRestart: Boolean(opts.isRestart)
    });

    let versionTuple;
    try {
      const timeoutP = new Promise((_, rej) => setTimeout(() => rej(new Error('version fetch timeout')), 4500));
      const vRes = await Promise.race([
        (typeof fetchLatestWaWebVersion === 'function' ? fetchLatestWaWebVersion() : fetchLatestBaileysVersion()),
        timeoutP
      ]);
      if (vRes?.version) versionTuple = vRes.version;
    } catch (_) {
      try {
        const fb = await fetchLatestBaileysVersion();
        if (fb?.version) versionTuple = fb.version;
      } catch (_) {}
    }

    const browserProfile = Browsers?.ubuntu ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4'];
    console.log(`[wa:${restId}] Starting Baileys socket (isRestart=${Boolean(opts.isRestart)}, registered=${Boolean(authState.creds?.registered)}, version=${JSON.stringify(versionTuple || 'default')}, browser=${JSON.stringify(browserProfile)})`);

    const sock = makeWASocket({
      ...(versionTuple ? { version: versionTuple } : {}),
      auth: {
        creds: authState.creds,
        keys: makeCacheableSignalKeyStore(authState.keys, waLogger)
      },
      logger: waLogger,
      printQRInTerminal: false,
      browser: browserProfile,
      countryCode: 'IN',
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      qrTimeout: 45000
    });
    entry.sock = sock;

    sock.ev.on('creds.update', async () => {
      await saveCreds();
    });

    sock.ev.on('connection.update', async (update) => {
      const curEntry = _activeSockets.get(restId);
      if (!curEntry || curEntry.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          curEntry.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          curEntry.status = 'qr_ready';
          curEntry.lastError = '';
          emitStatus(restId, io);
          console.log(`[wa:${restId}] QR code ready for scan`);
        } catch (err) {
          curEntry.lastError = err.message || 'QR generation failed';
        }
      }
      if (connection === 'open') {
        const rawJid = String(sock.user?.id || '');
        const cleanPhone = rawJid.split(':')[0].split('@')[0];
        const pushName = String(sock.user?.name || '');
        const connectedAt = new Date().toISOString();
        curEntry.status = 'connected';
        curEntry.qrDataUrl = '';
        curEntry.pairingCode = '';
        curEntry.phone = cleanPhone;
        curEntry.pushName = pushName;
        curEntry.connectedAt = connectedAt;
        curEntry.lastError = '';
        curEntry.retries = 0;
        if (authState?.creds) authState.creds.registered = true;
        await saveCreds({ phone: cleanPhone, pushName, connectedAt });
        emitStatus(restId, io);
        console.log(`[wa:${restId}] WhatsApp connected cleanly (+${cleanPhone} / ${pushName})`);
      } else if (connection === 'close') {
        const errObj = lastDisconnect?.error;
        const statusCode = errObj?.output?.statusCode || errObj?.statusCode || 0;
        const errMsg = errObj?.message || '';
        const isRestartReq = statusCode === DisconnectReason.restartRequired || statusCode === 515;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401 || statusCode === 403 || statusCode === 405;
        console.warn(`[wa:${restId}] Connection closed: statusCode=${statusCode} restartReq=${isRestartReq} loggedOut=${isLoggedOut} err=${errMsg}`);
        curEntry.qrDataUrl = '';

        if (isRestartReq) {
          curEntry.retries = 0;
          curEntry.status = 'connecting';
          curEntry.lastError = 'Completing WhatsApp handshake...';
          emitStatus(restId, io);
          await flushAuth().catch(() => {});
          setTimeout(() => {
            const latest = _activeSockets.get(restId);
            if (latest === curEntry) {
              _activeSockets.delete(restId);
              connectRestaurantWhatsApp(restId, io, { isRestart: true }).catch(() => {});
            }
          }, 150);
        } else if (isLoggedOut) {
          curEntry.status = 'not_connected';
          curEntry.phone = '';
          curEntry.pushName = '';
          curEntry.pairingCode = '';
          curEntry.lastError = statusCode === 405
            ? 'WhatsApp declined browser session (405). Click Generate QR Code or try 8-Digit Pairing Code.'
            : 'WhatsApp session logged out from phone. Please link again.';
          const curDb = readDb();
          if (curDb.waSessions && curDb.waSessions[restId]) {
            const logs = Array.isArray(curDb.waSessions[restId].logs) ? curDb.waSessions[restId].logs : [];
            curDb.waSessions[restId] = { logs, updatedAt: new Date().toISOString() };
            writeDb(curDb);
          }
          _activeSockets.delete(restId);
          emitStatus(restId, io);
        } else if (curEntry.retries < 6) {
          curEntry.retries += 1;
          curEntry.status = 'connecting';
          curEntry.lastError = statusCode === 408
            ? 'QR expired before scan. Generating fresh QR...'
            : `Reconnecting WhatsApp session (${statusCode || 'retry'})...`;
          emitStatus(restId, io);
          await flushAuth().catch(() => {});
          const wasPaired = Boolean(authState.creds?.registered || authState.creds?.me?.id);
          setTimeout(() => {
            const latest = _activeSockets.get(restId);
            if (latest === curEntry) {
              _activeSockets.delete(restId);
              connectRestaurantWhatsApp(restId, io, { isRestart: wasPaired }).catch(() => {});
            }
          }, 1200);
        } else {
          curEntry.status = 'disconnected';
          curEntry.lastError = `Link timed out (${statusCode || 'closed'}). Click Generate QR Code or use 8-Digit Pairing Code.`;
          _activeSockets.delete(restId);
          emitStatus(restId, io);
        }
      }
    });
  } catch (err) {
    console.error(`[wa:${restId}] Init error:`, err?.message || err);
    entry.status = 'disconnected';
    entry.lastError = err.message || 'Could not initialize WhatsApp connection';
    _activeSockets.delete(restId);
    emitStatus(restId, io);
  }
  return getStatus(restId);
}

async function requestPairingCodeForRestaurant(restId, rawPhone, io) {
  const digits = normalizeWhatsAppDigits(rawPhone);
  if (!digits) {
    return { ok: false, error: 'Enter a valid 10-digit WhatsApp mobile number (e.g. 9876543210).' };
  }
  await connectRestaurantWhatsApp(restId, io, { force: true });
  const deadline = Date.now() + 12000;
  let entry = _activeSockets.get(restId);
  while (Date.now() < deadline) {
    entry = _activeSockets.get(restId);
    if (!entry) break;
    if (entry.status === 'connected') {
      return { ok: true, alreadyConnected: true, ...getStatus(restId) };
    }
    if (entry.sock && (entry.status === 'qr_ready' || entry.sock.isMock)) {
      break;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  entry = _activeSockets.get(restId);
  if (!entry || !entry.sock) {
    return { ok: false, error: 'WhatsApp socket could not initialize. Please try again.' };
  }
  try {
    if (entry.sock.authState?.creds?.registered) {
      return { ok: true, alreadyConnected: true, ...getStatus(restId) };
    }
    const code = await entry.sock.requestPairingCode(digits);
    const formatted = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const displayCode = formatted.length === 8 ? `${formatted.slice(0, 4)}-${formatted.slice(4)}` : formatted;
    entry.pairingCode = displayCode;
    entry.pairingPhone = digits;
    entry.lastError = '';
    emitStatus(restId, io);
    console.log(`[wa:${restId}] Generated pairing code for +${digits}`);
    return { ok: true, pairingCode: displayCode, pairingPhone: digits, ...getStatus(restId) };
  } catch (err) {
    console.error(`[wa:${restId}] requestPairingCode error:`, err?.message || err);
    return { ok: false, error: err?.message || 'Could not generate pairing code for this number.' };
  }
}

async function disconnectRestaurantWhatsApp(restId, io) {
  const entry = _activeSockets.get(restId);
  if (entry?.sock) {
    try { await entry.sock.logout(); } catch (_) {}
    try { entry.sock.end(undefined); } catch (_) {}
  }
  _activeSockets.delete(restId);
  const db = readDb();
  if (db.waSessions && db.waSessions[restId]) {
    const logs = Array.isArray(db.waSessions[restId].logs) ? db.waSessions[restId].logs : [];
    db.waSessions[restId] = { logs, updatedAt: new Date().toISOString() };
    writeDb(db);
    await flushPersistence().catch(() => {});
  }
  emitStatus(restId, io);
  return getStatus(restId);
}

function mockSimulateScan(restId, phone, pushName, io) {
  if (process.env.FITLITE_WA_TEST_MOCK !== '1') return { ok: false, error: 'Mock mode disabled' };
  const entry = _activeSockets.get(restId);
  if (!entry) return { ok: false, error: 'Start QR connection first' };
  const cleanPhone = normalizeWhatsAppDigits(phone || '9876543210') || '919876543210';
  entry.status = 'connected';
  entry.qrDataUrl = '';
  entry.phone = cleanPhone;
  entry.pushName = String(pushName || 'Restaurant Business WhatsApp');
  entry.connectedAt = new Date().toISOString();
  entry.lastError = '';
  const db = readDb();
  db.waSessions = db.waSessions || {};
  db.waSessions[restId] = {
    ...(db.waSessions[restId] || {}),
    phone: entry.phone,
    pushName: entry.pushName,
    connectedAt: entry.connectedAt,
    creds: { registered: true },
    updatedAt: new Date().toISOString()
  };
  writeDb(db);
  emitStatus(restId, io);
  return { ok: true, status: getStatus(restId) };
}

async function sendBillViaWhatsApp(restId, { toPhone, customerName, message, billId, amount, billData }, io) {
  const digits = normalizeWhatsAppDigits(toPhone);
  if (!digits) {
    return { ok: false, code: 'INVALID_PHONE', error: 'Enter a valid 10-digit WhatsApp mobile number.' };
  }
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg && !billData) {
    return { ok: false, code: 'EMPTY_MESSAGE', error: 'Bill details or message content is required.' };
  }

  let entry = _activeSockets.get(restId);
  if (!entry || entry.status !== 'connected' || !entry.sock) {
    return {
      ok: false,
      code: 'WA_NOT_CONNECTED',
      error: 'Restaurant WhatsApp is not connected. Link QR in WhatsApp Connect menu.'
    };
  }

  const jid = `${digits}@s.whatsapp.net`;
  let sentPreview = cleanMsg.slice(0, 140);
  try {
    if (billData && typeof billData === 'object') {
      const caption = buildWhatsAppBillCaption(billData);
      const pngBuffer = await renderBillReceiptPng(billData);
      await entry.sock.sendMessage(jid, {
        image: pngBuffer,
        mimetype: 'image/png',
        fileName: `Bill-${String(billData.id || billId || 'INV').replace(/[^A-Za-z0-9_-]/g, '')}.png`,
        caption
      });
      sentPreview = `[Image Bill] ${caption.slice(0, 120)}`;
    } else {
      await entry.sock.sendMessage(jid, { text: cleanMsg });
    }
  } catch (err) {
    console.error(`[wa:${restId}] sendBillViaWhatsApp error:`, err?.message || err);
    return { ok: false, code: 'SEND_FAILED', error: err.message || 'Failed to send WhatsApp message.' };
  }

  const db = readDb();
  db.waSessions = db.waSessions || {};
  const prev = db.waSessions[restId] || {};
  const logs = Array.isArray(prev.logs) ? prev.logs.slice(0, 59) : [];
  const logItem = {
    id: 'WAMSG-' + Date.now().toString(36).toUpperCase(),
    toPhone: `+${digits}`,
    customerName: String(customerName || billData?.customerName || '').trim(),
    billId: String(billId || billData?.id || 'LIVE'),
    amount: Number(amount ?? billData?.total ?? billData?.grandTotal ?? 0),
    preview: sentPreview,
    status: 'Sent (Image)',
    sentAt: new Date().toISOString()
  };
  logs.unshift(logItem);
  db.waSessions[restId] = { ...prev, logs, updatedAt: new Date().toISOString() };
  writeDb(db);
  emitStatus(restId, io);
  return { ok: true, log: logItem, fromPhone: entry.phone || prev.phone || '' };
}

function restoreRegisteredSessions(io) {
  if (process.env.FITLITE_WA_TEST_MOCK === '1') return;
  try {
    const db = readDb();
    const entries = Object.entries(db.waSessions || {}).filter(([, v]) => v && isPairedCreds(v.creds));
    entries.slice(0, 25).forEach(([restId], idx) => {
      setTimeout(() => {
        connectRestaurantWhatsApp(restId, io, { isRestart: true }).catch(() => {});
      }, 2500 + idx * 900);
    });
  } catch (_) {}
}

module.exports = {
  getStatus,
  connectRestaurantWhatsApp,
  requestPairingCodeForRestaurant,
  disconnectRestaurantWhatsApp,
  sendBillViaWhatsApp,
  restoreRegisteredSessions,
  mockSimulateScan,
  normalizeWhatsAppDigits
};
