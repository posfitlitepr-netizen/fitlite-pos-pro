const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

let _supabase = null;
function getSupabaseClient() {
  if ((process.env.NODE_ENV === 'test' && process.env.FITLITE_DB_PATH) || process.env.FITLITE_DISABLE_SUPABASE === '1') {
    return false;
  }
  if (_supabase !== null) return _supabase;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
  if (!url || !key) {
    _supabase = false;
    return false;
  }
  try {
    const { createClient } = require('@supabase/supabase-js');
    _supabase = createClient(url, key, { auth: { persistSession: false } });
    return _supabase;
  } catch (err) {
    _supabase = false;
    return false;
  }
}

function getDbPath() {
  return process.env.FITLITE_DB_PATH || path.join(__dirname, 'data.json');
}

function makeFourSeats() {
  return [
    { seatNo: 1, guest: 'Seat 1', items: [], discount: 0, visitReserved: false, visitCompleted: false },
    { seatNo: 2, guest: 'Seat 2', items: [], discount: 0, visitReserved: false, visitCompleted: false },
    { seatNo: 3, guest: 'Seat 3', items: [], discount: 0, visitReserved: false, visitCompleted: false },
    { seatNo: 4, guest: 'Seat 4', items: [], discount: 0, visitReserved: false, visitCompleted: false }
  ];
}

function defaultStoreConfig(rest) {
  return {
    published: false,
    temporaryPaused: false,
    storeName: rest.name || 'Restaurant Store',
    description: 'Freshly prepared dishes delivered hot or ready for quick pickup.',
    logoUrl: rest.logoDataUrl || '',
    coverImageUrl: '',
    openTime: '09:00',
    closeTime: '23:00',
    deliveryEnabled: true,
    takeawayEnabled: true,
    deliveryRadiusKm: 6,
    deliveryCharge: 30,
    freeDeliveryAbove: 499,
    minOrderAmount: 149,
    prepTimeMins: 25,
    contactPhone: rest.mobile || '',
    contactEmail: rest.email || '',
    address: rest.address || '',
    paymentMethods: { cod: true, payAtCounter: true, upi: false, onlineGateway: false }
  };
}

function createInitialData() {
  const saEmail = process.env.SUPERADMIN_EMAIL || 'admin@getfood.store';
  const saMobile = process.env.SUPERADMIN_MOBILE || '9999999999';
  const saSecret = process.env.SUPERADMIN_PASSWORD || process.env.SUPERADMIN_MPIN || '562000';
  const saPinHash = bcrypt.hashSync(String(saSecret), 10);

  return {
    globalFeatures: { cashfree: true, razorpay: false, whatsappAutomation: false },
    companyPayment: { upiId: process.env.COMPANY_UPI_ID || '', name: 'FitLite.Pro', note: 'Scan & Pay via any UPI App, then submit UTR below' },
    planOverrides: {},
    onlineOrderSeq: 1001,
    releases: [{
      version: 'v2.0.0',
      title: 'FitLite.Pro v2.0.0 (Production)',
      notes: 'Production release: Counter POS, Table QR, Online Store Builder, Customer Accounts, Cashfree Billing, Support, Staff App & Email Marketing.',
      publishedAt: new Date().toISOString(),
      channel: 'latest',
      deprecated: false,
      bundlePath: '/versions/v2.0.0/index.html'
    }],
    restaurants: [],
    customers: [],
    staff: [{
      id: 'sa1', restId: 'PLATFORM', name: 'FitLite.Pro Superadmin', email: saEmail, mobile: saMobile,
      mpinHash: saPinHash, role: 'Superadmin', salary: 0, daysPresent: 0, leaves: 0,
      inTime: '—', outTime: '—', onDuty: true, status: 'Active'
    }],
    paymentRequests: [],
    receipts: [],
    notifications: [],
    supportTickets: [],
    legalSettings: {
      brandName: 'FitLite.Pro',
      poweredBy: 'Powered by GetFood.store',
      officialUrl: 'https://pos.getfood.store',
      parentUrl: 'https://getfood.store',
      ceoName: 'Md Shabab Anwar',
      customerEmail: 'customer@getfood.store',
      partnerEmail: 'patner@getfood.store',
      supportPhone: '+91 7821960307',
      address: 'Ground Floor 05, Sasar Market, Chande Village, Nande-Chande Road, Mulshi Taluka, District Pune, Maharashtra – 412115, India.',
      registeredEntity: 'Pending Owner Confirmation (Draft)',
      gstin: '',
      grievanceOfficer: 'Pending Owner Confirmation (Draft)',
      policyStatus: 'Draft — Pending Legal Review',
      effectiveDate: getIstDateStr(),
      policyVersion: 'v1.0-draft',
      policyHistory: []
    },
    supportSubmissions: [],
    grievances: [],
    maintenanceSchedules: [],
    emailCampaigns: [],
    emailTemplates: {},
    scheduledEmailCampaigns: [],
    unsubscribedEmails: [],
    emailDedupeLog: {},
    offers: [],
    linkedDevices: [],
    leaveRequests: [],
    auditLogs: []
  };
}

function getIstDateStr(d = new Date()) {
  return new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

const INSTANCE_ID = process.env.RENDER_INSTANCE_ID || process.env.RAILWAY_REPLICA_ID || `${require('os').hostname()}_${process.pid}`;
const _localLocks = new Map();

function getLockFilePath(lockKey) {
  const safe = String(lockKey).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return `${getDbPath()}.${safe}.lock`;
}

/**
 * Acquires a distributed mutex across Render / Railway via Supabase primary-key row
 * (fitlite_distributed_locks after migration 004, or fitlite_state 'lock:<key>' row fallback),
 * or atomic O_EXCL lockfile in local JSON mode.
 */
async function acquireDistributedLock(lockKey, ttlMs = 120000, metadata = {}) {
  const now = Date.now();
  const expiresAtIso = new Date(now + ttlMs).toISOString();
  const payload = { ownerId: INSTANCE_ID, acquiredAt: new Date(now).toISOString(), expiresAt: expiresAtIso, metadata };
  const sb = getSupabaseClient();
  if (sb) {
    // 1. Try dedicated migration-004 table first if available
    try {
      await sb.from('fitlite_distributed_locks').delete().eq('lock_key', lockKey).lt('expires_at', new Date(now).toISOString());
      const { error } = await sb.from('fitlite_distributed_locks').insert({
        lock_key: lockKey,
        owner_id: INSTANCE_ID,
        acquired_at: payload.acquiredAt,
        expires_at: expiresAtIso,
        metadata
      });
      if (!error) return { acquired: true, mode: 'supabase_table' };
      if (!/relation|does not exist|schema cache/i.test(error.message || '')) {
        return { acquired: false, reason: 'LOCK_HELD' };
      }
    } catch (e) {}

    // 2. Fallback atomic lock using existing fitlite_state PRIMARY KEY (no schema change needed)
    const pkId = `lock:${lockKey}`;
    try {
      const { data: existing } = await sb.from('fitlite_state').select('state').eq('id', pkId).maybeSingle();
      if (existing?.state?.expiresAt && Date.parse(existing.state.expiresAt) < now) {
        await sb.from('fitlite_state').delete().eq('id', pkId).eq('updated_at', existing.state.acquiredAt || '');
      }
      const { error: insErr } = await sb.from('fitlite_state').insert({
        id: pkId,
        state: payload,
        updated_at: payload.acquiredAt
      });
      if (!insErr) return { acquired: true, mode: 'supabase_pk' };
      return { acquired: false, reason: 'LOCK_HELD' };
    } catch (e) {
      return { acquired: false, reason: e.message };
    }
  }

  // Local file-system exclusive O_EXCL lock (enforces mutual exclusion across multiple local processes)
  const lp = getLockFilePath(lockKey);
  try {
    const dir = path.dirname(lp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(lp)) {
      try {
        const cur = JSON.parse(fs.readFileSync(lp, 'utf8'));
        if (cur && cur.expiresAt && Date.parse(cur.expiresAt) < now) fs.unlinkSync(lp);
      } catch (e) {}
    }
    const fd = fs.openSync(lp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(payload), 'utf8');
    fs.closeSync(fd);
    _localLocks.set(lockKey, lp);
    return { acquired: true, mode: 'local_file' };
  } catch (e) {
    return { acquired: false, reason: 'LOCK_HELD' };
  }
}

async function releaseDistributedLock(lockKey) {
  const sb = getSupabaseClient();
  if (sb) {
    try {
      await sb.from('fitlite_distributed_locks').delete().eq('lock_key', lockKey).eq('owner_id', INSTANCE_ID);
    } catch (e) {}
    try {
      const { data } = await sb.from('fitlite_state').select('state').eq('id', `lock:${lockKey}`).maybeSingle();
      if (data?.state?.ownerId === INSTANCE_ID) {
        await sb.from('fitlite_state').delete().eq('id', `lock:${lockKey}`);
      }
    } catch (e) {}
    return;
  }
  const lp = _localLocks.get(lockKey) || getLockFilePath(lockKey);
  _localLocks.delete(lockKey);
  try { if (fs.existsSync(lp)) fs.unlinkSync(lp); } catch (e) {}
}

/**
 * Durable event-based email idempotency ledger (survives restarts + shared across Render/Railway).
 */
async function claimEmailDedupeKey(dedupeKey, { templateId = '', recipient = '', ttlMs = 30 * 86400000 } = {}) {
  if (!dedupeKey) return true;
  const now = Date.now();
  const expIso = new Date(now + ttlMs).toISOString();
  const sb = getSupabaseClient();
  if (sb) {
    try {
      await sb.from('fitlite_email_dedupe').delete().eq('dedupe_key', dedupeKey).lt('expires_at', new Date(now).toISOString());
      const { error } = await sb.from('fitlite_email_dedupe').insert({
        dedupe_key: dedupeKey,
        template_id: templateId,
        recipient,
        created_at: new Date(now).toISOString(),
        expires_at: expIso
      });
      if (!error) return true;
      if (!/relation|does not exist|schema cache/i.test(error.message || '')) {
        return false;
      }
    } catch (e) {}
  }

  const db = readDb();
  db.emailDedupeLog = db.emailDedupeLog && typeof db.emailDedupeLog === 'object' ? db.emailDedupeLog : {};
  const existing = db.emailDedupeLog[dedupeKey];
  if (existing && (!existing.expiresAt || Date.parse(existing.expiresAt) > now)) {
    return false;
  }
  db.emailDedupeLog[dedupeKey] = { templateId, recipient, createdAt: new Date(now).toISOString(), expiresAt: expIso };
  const keys = Object.keys(db.emailDedupeLog);
  if (keys.length > 5000) {
    keys.sort((a, b) => String(db.emailDedupeLog[a]?.createdAt || '').localeCompare(String(db.emailDedupeLog[b]?.createdAt || '')));
    for (let i = 0; i < keys.length - 5000; i++) delete db.emailDedupeLog[keys[i]];
  }
  writeDb(db);
  return true;
}

let _lastSyncedAt = null;
let _lastSyncError = null;
let _syncInFlight = false;
let _syncPending = false;
let _syncWaiters = [];
let _memDb = null;

async function runSupabaseSyncLoop() {
  if (_syncInFlight) return;
  const sb = getSupabaseClient();
  if (!sb) return;
  _syncInFlight = true;
  try {
    while (_syncPending) {
      _syncPending = false;
      const snapshot = _memDb;
      if (!snapshot) continue;
      const { error } = await sb.from('fitlite_state').upsert(
        { id: 'main', state: snapshot, updated_at: new Date().toISOString() },
        { onConflict: 'id' }
      );
      if (error) {
        _lastSyncError = error.message;
        console.error('[db.js] Supabase cloud sync warning:', error.message);
      } else {
        _lastSyncedAt = new Date().toISOString();
        _lastSyncError = null;
      }
    }
  } catch (err) {
    _lastSyncError = err.message;
    console.error('[db.js] Supabase cloud sync warning:', err.message);
  } finally {
    _syncInFlight = false;
    const waiters = _syncWaiters.splice(0, _syncWaiters.length);
    waiters.forEach(resolve => resolve());
    if (_syncPending) runSupabaseSyncLoop();
  }
}

function syncToSupabaseAsync(data) {
  _memDb = data;
  if (!getSupabaseClient()) return;
  _syncPending = true;
  runSupabaseSyncLoop();
}

async function flushPersistence() {
  if (!getSupabaseClient()) return;
  if (!_syncInFlight && !_syncPending) return;
  return new Promise(resolve => {
    _syncWaiters.push(resolve);
    if (!_syncInFlight && _syncPending) runSupabaseSyncLoop();
  });
}

function getPersistenceStatus() {
  return {
    mode: getSupabaseClient() ? 'supabase' : 'local_json',
    lastSyncedAt: _lastSyncedAt,
    lastSyncError: _lastSyncError
  };
}

async function initDbFromSupabase() {
  const sb = getSupabaseClient();
  if (!sb) {
    console.log('[db.js] Local JSON mode (Set SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY for zero-data-loss cloud persistence).');
    return;
  }
  try {
    const { data, error } = await sb.from('fitlite_state').select('state, updated_at').eq('id', 'main').maybeSingle();
    if (!error && data && data.state && typeof data.state === 'object') {
      const normalized = normalizeSchema(data.state);
      _memDb = normalized;
      const dbPath = getDbPath();
      const dir = path.dirname(dbPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${dbPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
      fs.renameSync(tmpPath, dbPath);
      _lastSyncedAt = data.updated_at || new Date().toISOString();
      _lastSyncError = null;
      console.log('[db.js] Hydrated persistent state from Supabase Postgres (fitlite_state).');
    } else if (error) {
      _lastSyncError = error.message;
      console.error('[db.js] Supabase boot read warning, using local:', error.message);
    } else {
      const init = readDb();
      _memDb = init;
      const { error: upsertErr } = await sb.from('fitlite_state').upsert(
        { id: 'main', state: init, updated_at: new Date().toISOString() },
        { onConflict: 'id' }
      );
      if (upsertErr) _lastSyncError = upsertErr.message;
      else {
        _lastSyncedAt = new Date().toISOString();
        _lastSyncError = null;
        console.log('[db.js] Seeded initial clean schema to Supabase Postgres (fitlite_state).');
      }
    }
  } catch (err) {
    _lastSyncError = err.message;
    console.error('[db.js] Supabase boot hydration fallback to local:', err.message);
  }
}

function writeDb(data) {
  const dbPath = getDbPath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${dbPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);
  syncToSupabaseAsync(data);
}

function normalizeSchema(parsed) {
  if (!Array.isArray(parsed.restaurants)) parsed.restaurants = [];
  if (!Array.isArray(parsed.customers)) parsed.customers = [];
  if (!Array.isArray(parsed.staff)) parsed.staff = createInitialData().staff;
  if (!parsed.onlineOrderSeq) parsed.onlineOrderSeq = 1001;
  if (!Array.isArray(parsed.releases) || !parsed.releases.length) parsed.releases = createInitialData().releases;
  if (!Array.isArray(parsed.maintenanceSchedules)) parsed.maintenanceSchedules = [];
  if (!Array.isArray(parsed.supportSubmissions)) parsed.supportSubmissions = [];
  if (!Array.isArray(parsed.supportTickets)) parsed.supportTickets = [];
  if (!Array.isArray(parsed.grievances)) parsed.grievances = [];
  if (!Array.isArray(parsed.paymentRequests)) parsed.paymentRequests = [];
  if (!Array.isArray(parsed.emailCampaigns)) parsed.emailCampaigns = [];
  if (!Array.isArray(parsed.offers)) parsed.offers = [];
  if (!Array.isArray(parsed.linkedDevices)) parsed.linkedDevices = [];
  if (!Array.isArray(parsed.leaveRequests)) parsed.leaveRequests = [];
  if (!Array.isArray(parsed.auditLogs)) parsed.auditLogs = [];
  if (!parsed.emailTemplates || typeof parsed.emailTemplates !== 'object') parsed.emailTemplates = {};
  if (!Array.isArray(parsed.scheduledEmailCampaigns)) parsed.scheduledEmailCampaigns = [];
  if (!Array.isArray(parsed.unsubscribedEmails)) parsed.unsubscribedEmails = [];
  if (!parsed.emailDedupeLog || typeof parsed.emailDedupeLog !== 'object') parsed.emailDedupeLog = {};
  if (parsed.legalSettings && parsed.legalSettings.supportPhone === '+916287554686') {
    parsed.legalSettings.supportPhone = '+91 7821960307';
  }
  parsed.restaurants.forEach(r => {
    if (!r.slug) r.slug = String(r.name || r.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || r.id.toLowerCase();
    if (!r.activeVersion) r.activeVersion = 'v2.0.0';
    if (!r.storeConfig) r.storeConfig = defaultStoreConfig(r);
    if (!Array.isArray(r.onlineOrders)) r.onlineOrders = [];
    if (!Array.isArray(r.inventory)) r.inventory = [];
    if (!Number.isFinite(Number(r.syncVersion))) r.syncVersion = 1;
    (r.menu || []).forEach(m => {
      if (m.available === undefined) m.available = true;
      if (m.imageUrl === undefined) m.imageUrl = '';
    });
  });
  return parsed;
}

function readDb() {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    const init = createInitialData();
    writeDb(init);
    return init;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (err) {
    parsed = createInitialData();
    writeDb(parsed);
  }
  return normalizeSchema(parsed);
}

module.exports = {
  readDb,
  writeDb,
  initDbFromSupabase,
  flushPersistence,
  getPersistenceStatus,
  makeFourSeats,
  defaultStoreConfig,
  getIstDateStr,
  acquireDistributedLock,
  releaseDistributedLock,
  claimEmailDedupeKey
};
