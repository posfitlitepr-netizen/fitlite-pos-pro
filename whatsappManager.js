const QRCode = require('qrcode');
const { readDb, writeDb, flushPersistence } = require('./db');

const silentLogger = {
  level: 'silent',
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child() { return silentLogger; }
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

function createDbAuthState(restId, BufferJSON, initAuthCreds, proto) {
  const serialize = (val) => JSON.parse(JSON.stringify(val, BufferJSON.replacer));
  const deserialize = (val) => val ? JSON.parse(JSON.stringify(val), BufferJSON.reviver) : null;

  const db = readDb();
  const existing = db.waSessions?.[restId] || {};
  let creds = existing.creds ? deserialize(existing.creds) : initAuthCreds();
  let keyStore = existing.keys ? deserialize(existing.keys) : {};

  function persistAuthNow(extraMeta = {}) {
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
    }, 350));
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
      phone: live.phone || persisted.phone || '',
      pushName: live.pushName || persisted.pushName || '',
      connectedAt: live.connectedAt || persisted.connectedAt || '',
      lastError: live.lastError || '',
      logs
    };
  }
  return {
    status: persisted?.creds?.registered ? 'disconnected' : 'not_connected',
    connected: false,
    qrDataUrl: '',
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

async function connectRestaurantWhatsApp(restId, io) {
  const existingLive = _activeSockets.get(restId);
  if (existingLive && (existingLive.status === 'connected' || existingLive.status === 'connecting' || existingLive.status === 'qr_ready')) {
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
      async logout() {},
      end() {}
    };
    _activeSockets.set(restId, {
      sock: mockSock,
      status: 'qr_ready',
      qrDataUrl,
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
    phone: '',
    pushName: '',
    connectedAt: '',
    lastError: '',
    retries: existingLive?.retries || 0
  };
  _activeSockets.set(restId, entry);
  emitStatus(restId, io);

  try {
    const baileys = await getBaileys();
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const { DisconnectReason, BufferJSON, initAuthCreds, proto, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = baileys;

    const { state: authState, saveCreds } = createDbAuthState(restId, BufferJSON, initAuthCreds, proto);
    let versionTuple;
    try {
      const vRes = await fetchLatestBaileysVersion();
      if (vRes?.version) versionTuple = vRes.version;
    } catch (_) {}

    const sock = makeWASocket({
      ...(versionTuple ? { version: versionTuple } : {}),
      auth: {
        creds: authState.creds,
        keys: makeCacheableSignalKeyStore(authState.keys, silentLogger)
      },
      logger: silentLogger,
      printQRInTerminal: false,
      browser: ['FitLite.Pos', 'Chrome', '120.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 45000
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
          curEntry.qrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
          curEntry.status = 'qr_ready';
          curEntry.lastError = '';
          emitStatus(restId, io);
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
        curEntry.phone = cleanPhone;
        curEntry.pushName = pushName;
        curEntry.connectedAt = connectedAt;
        curEntry.lastError = '';
        curEntry.retries = 0;
        await saveCreds({ phone: cleanPhone, pushName, connectedAt });
        emitStatus(restId, io);
      } else if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.statusCode || 0;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
        curEntry.qrDataUrl = '';
        if (isLoggedOut) {
          curEntry.status = 'not_connected';
          curEntry.phone = '';
          curEntry.pushName = '';
          curEntry.lastError = 'WhatsApp session logged out from phone. Please scan QR again.';
          const curDb = readDb();
          if (curDb.waSessions && curDb.waSessions[restId]) {
            const logs = Array.isArray(curDb.waSessions[restId].logs) ? curDb.waSessions[restId].logs : [];
            curDb.waSessions[restId] = { logs, updatedAt: new Date().toISOString() };
            writeDb(curDb);
          }
          _activeSockets.delete(restId);
          emitStatus(restId, io);
        } else if (curEntry.retries < 3) {
          curEntry.retries += 1;
          curEntry.status = 'connecting';
          curEntry.lastError = 'Reconnecting WhatsApp session...';
          emitStatus(restId, io);
          setTimeout(() => {
            const latest = _activeSockets.get(restId);
            if (latest === curEntry) {
              _activeSockets.delete(restId);
              connectRestaurantWhatsApp(restId, io).catch(() => {});
            }
          }, 2500);
        } else {
          curEntry.status = 'disconnected';
          curEntry.lastError = 'Connection paused. Click Reconnect to generate a fresh QR.';
          _activeSockets.delete(restId);
          emitStatus(restId, io);
        }
      }
    });
  } catch (err) {
    entry.status = 'disconnected';
    entry.lastError = err.message || 'Could not initialize WhatsApp connection';
    _activeSockets.delete(restId);
    emitStatus(restId, io);
  }
  return getStatus(restId);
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

async function sendBillViaWhatsApp(restId, { toPhone, customerName, message, billId, amount }, io) {
  const digits = normalizeWhatsAppDigits(toPhone);
  if (!digits) {
    return { ok: false, code: 'INVALID_PHONE', error: 'Enter a valid 10-digit WhatsApp mobile number.' };
  }
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) {
    return { ok: false, code: 'EMPTY_MESSAGE', error: 'Message content is required.' };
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
  try {
    await entry.sock.sendMessage(jid, { text: cleanMsg });
  } catch (err) {
    return { ok: false, code: 'SEND_FAILED', error: err.message || 'Failed to send WhatsApp message.' };
  }

  const db = readDb();
  db.waSessions = db.waSessions || {};
  const prev = db.waSessions[restId] || {};
  const logs = Array.isArray(prev.logs) ? prev.logs.slice(0, 59) : [];
  const logItem = {
    id: 'WAMSG-' + Date.now().toString(36).toUpperCase(),
    toPhone: `+${digits}`,
    customerName: String(customerName || '').trim(),
    billId: String(billId || 'LIVE'),
    amount: Number(amount || 0),
    preview: cleanMsg.slice(0, 140),
    status: 'Sent',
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
    const entries = Object.entries(db.waSessions || {}).filter(([, v]) => v && v.creds && v.creds.registered);
    entries.slice(0, 25).forEach(([restId], idx) => {
      setTimeout(() => {
        connectRestaurantWhatsApp(restId, io).catch(() => {});
      }, 2500 + idx * 900);
    });
  } catch (_) {}
}

module.exports = {
  getStatus,
  connectRestaurantWhatsApp,
  disconnectRestaurantWhatsApp,
  sendBillViaWhatsApp,
  restoreRegisteredSessions,
  mockSimulateScan,
  normalizeWhatsAppDigits
};
