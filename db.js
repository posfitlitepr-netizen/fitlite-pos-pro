const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
let createClient = null;
try { ({ createClient } = require('@supabase/supabase-js')); } catch (e) {}

const SUPABASE_STATE_ID = 'main';
let _supabaseAdmin = null;
let _supabaseConfiguredKey = '';
let _memDb = null;
let _syncInFlight = false;
let _syncPending = false;
let _syncWaiters = [];
let _lastSyncedAt = null;
let _lastSyncError = null;

function getSupabaseAdmin() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key || !createClient) return null;
  const cacheKey = `${url}::${key}`;
  if (!_supabaseAdmin || _supabaseConfiguredKey !== cacheKey) {
    _supabaseAdmin = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    _supabaseConfiguredKey = cacheKey;
  }
  return _supabaseAdmin;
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
    paymentMethods: {
      cod: true,
      payAtCounter: true,
      upi: false,
      onlineGateway: false
    }
  };
}

function createInitialData() {
  const saEmail = process.env.SUPERADMIN_EMAIL || 'admin@getfood.store';
  const saMobile = process.env.SUPERADMIN_MOBILE || '9999999999';
  const saSecret = process.env.SUPERADMIN_PASSWORD || process.env.SUPERADMIN_MPIN || '562000';
  const saPinHash = bcrypt.hashSync(String(saSecret), 10);

  return {
    globalFeatures: {
      cashfree: true,
      razorpay: false,
      whatsappAutomation: false
    },
    companyPayment: {
      upiId: process.env.COMPANY_UPI_ID || '',
      name: 'FitLite.Pro',
      note: 'Scan & Pay via any UPI App, then submit UTR below'
    },
    planOverrides: {},
    onlineOrderSeq: 1001,
    releases: [
      {
        version: 'v2.0.0',
        title: 'FitLite.Pro v2.0.0 (Production)',
        notes: 'Production release: Counter POS, Table QR, Online Store Builder, Customer Accounts, Cashfree Billing, Support & Company Team Management.',
        publishedAt: new Date().toISOString(),
        channel: 'latest',
        deprecated: false,
        bundlePath: '/versions/v2.0.0/index.html'
      }
    ],
    restaurants: [],
    customers: [],
    staff: [
      {
        id: 'sa1',
        restId: 'PLATFORM',
        name: 'FitLite.Pro Superadmin',
        email: saEmail,
        mobile: saMobile,
        mpinHash: saPinHash,
        role: 'Superadmin',
        salary: 0,
        daysPresent: 0,
        leaves: 0,
        inTime: '—',
        outTime: '—',
        onDuty: true,
        status: 'Active'
      }
    ],
    paymentRequests: [],
    receipts: [],
    notifications: [],
    legalSettings: {
      brandName: 'FitLite.Pro',
      poweredBy: 'Powered by GetFood.store',
      officialUrl: 'https://pos.getfood.store',
      parentUrl: 'https://getfood.store',
      ceoName: 'Md Shabab Anwar',
      customerEmail: 'Smartadstech.digital@gmail.com',
      partnerEmail: 'Smartadstech.digital@gmail.com',
      supportPhone: '+916287554686',
      address: 'Ground Floor 05, Sasar Market, Chande Village, Nande-Chande Road, Mulshi Taluka, District Pune, Maharashtra – 412115, India.',
      registeredEntity: 'FitLite.Pro / GetFood.store',
      gstin: '',
      grievanceOfficer: 'Md Shabab Anwar',
      policyStatus: 'Active',
      effectiveDate: new Date().toISOString().slice(0, 10),
      policyVersion: 'v1.0',
      policyHistory: []
    },
    supportSubmissions: [],
    grievances: [],
    maintenanceSchedules: [],
    emailCampaigns: [],
    offers: [],
    auditLogs: []
  };
}

function writeLocalFile(data) {
  const dbPath = getDbPath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${dbPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);
}

function normalizeDb(parsed) {
  if (!parsed || typeof parsed !== 'object') parsed = createInitialData();
  if (!Array.isArray(parsed.restaurants)) parsed.restaurants = [];
  if (!Array.isArray(parsed.customers)) parsed.customers = [];
  if (!Array.isArray(parsed.staff)) parsed.staff = createInitialData().staff;
  if (!parsed.onlineOrderSeq) parsed.onlineOrderSeq = 1001;
  if (!Array.isArray(parsed.releases) || !parsed.releases.length) parsed.releases = createInitialData().releases;
  if (!Array.isArray(parsed.maintenanceSchedules)) parsed.maintenanceSchedules = [];
  if (!Array.isArray(parsed.supportSubmissions)) parsed.supportSubmissions = [];
  if (!Array.isArray(parsed.grievances)) parsed.grievances = [];
  if (!Array.isArray(parsed.paymentRequests)) parsed.paymentRequests = [];
  if (!Array.isArray(parsed.emailCampaigns)) parsed.emailCampaigns = [];
  if (!Array.isArray(parsed.offers)) parsed.offers = [];
  if (!Array.isArray(parsed.auditLogs)) parsed.auditLogs = [];

  // Ensure configured Superadmin credentials override placeholder defaults
  const sa = parsed.staff.find(s => s.id === 'sa1' || s.role === 'Superadmin');
  if (sa && sa.email === 'admin@getfood.store' && process.env.SUPERADMIN_EMAIL) {
    sa.email = process.env.SUPERADMIN_EMAIL;
    if (process.env.SUPERADMIN_MOBILE) sa.mobile = process.env.SUPERADMIN_MOBILE;
    const sec = process.env.SUPERADMIN_PASSWORD || process.env.SUPERADMIN_MPIN;
    if (sec) sa.mpinHash = bcrypt.hashSync(String(sec), 10);
  }

  parsed.restaurants.forEach(r => {
    if (!r.slug) r.slug = String(r.name || r.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || r.id.toLowerCase();
    if (!r.activeVersion) r.activeVersion = 'v2.0.0';
    if (!r.storeConfig) r.storeConfig = defaultStoreConfig(r);
    if (!Array.isArray(r.onlineOrders)) r.onlineOrders = [];
    if (!Array.isArray(r.inventory)) r.inventory = [];
    (r.menu || []).forEach(m => {
      if (m.available === undefined) m.available = true;
      if (m.imageUrl === undefined) m.imageUrl = '';
    });
  });
  return parsed;
}

async function runSupabaseSyncLoop() {
  if (_syncInFlight) return;
  const client = getSupabaseAdmin();
  if (!client) return;
  _syncInFlight = true;
  try {
    while (_syncPending) {
      _syncPending = false;
      const snapshot = _memDb;
      if (!snapshot) continue;
      const { error } = await client
        .from('fitlite_state')
        .upsert(
          { id: SUPABASE_STATE_ID, state: snapshot, updated_at: new Date().toISOString() },
          { onConflict: 'id' }
        );
      if (error) {
        _lastSyncError = error.message;
        console.error('[db.js] Supabase state sync error:', error.message);
      } else {
        _lastSyncedAt = new Date().toISOString();
        _lastSyncError = null;
      }
    }
  } catch (err) {
    _lastSyncError = err.message;
    console.error('[db.js] Supabase state sync exception:', err.message);
  } finally {
    _syncInFlight = false;
    const waiters = _syncWaiters.splice(0, _syncWaiters.length);
    waiters.forEach(resolve => resolve());
    if (_syncPending) runSupabaseSyncLoop();
  }
}

function scheduleSupabaseSync() {
  if (!getSupabaseAdmin()) return;
  _syncPending = true;
  runSupabaseSyncLoop();
}

async function flushPersistence() {
  if (!getSupabaseAdmin()) return;
  if (!_syncInFlight && !_syncPending) return;
  return new Promise(resolve => {
    _syncWaiters.push(resolve);
    if (!_syncInFlight && _syncPending) runSupabaseSyncLoop();
  });
}

async function initPersistence() {
  const client = getSupabaseAdmin();
  if (!client) {
    return readDb();
  }
  try {
    const { data, error } = await client
      .from('fitlite_state')
      .select('state, updated_at')
      .eq('id', SUPABASE_STATE_ID)
      .maybeSingle();

    if (error) {
      _lastSyncError = error.message;
      console.error('[db.js] Failed to read fitlite_state from Supabase, using local fallback:', error.message);
      return readDb();
    }

    if (data && data.state && typeof data.state === 'object') {
      const normalized = normalizeDb(data.state);
      _memDb = normalized;
      writeLocalFile(normalized);
      _lastSyncedAt = data.updated_at || new Date().toISOString();
      _lastSyncError = null;
      console.log('[db.js] Hydrated state from Supabase fitlite_state.');
      return normalized;
    }

    // First run on fresh Supabase DB: seed fitlite_state from local/initial state
    const initial = readDb();
    _memDb = initial;
    const { error: upsertErr } = await client
      .from('fitlite_state')
      .upsert(
        { id: SUPABASE_STATE_ID, state: initial, updated_at: new Date().toISOString() },
        { onConflict: 'id' }
      );
    if (upsertErr) {
      _lastSyncError = upsertErr.message;
      console.error('[db.js] Failed to seed fitlite_state:', upsertErr.message);
    } else {
      _lastSyncedAt = new Date().toISOString();
      _lastSyncError = null;
      console.log('[db.js] Seeded initial state into Supabase fitlite_state.');
    }
    return initial;
  } catch (err) {
    _lastSyncError = err.message;
    console.error('[db.js] Supabase initPersistence error, using local fallback:', err.message);
    return readDb();
  }
}

function getPersistenceStatus() {
  return {
    mode: getSupabaseAdmin() ? 'supabase' : 'local_json',
    lastSyncedAt: _lastSyncedAt,
    lastSyncError: _lastSyncError
  };
}

function writeDb(data) {
  _memDb = data;
  writeLocalFile(data);
  scheduleSupabaseSync();
}

function readDb() {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    if (_memDb) {
      writeLocalFile(_memDb);
      return _memDb;
    }
    const init = createInitialData();
    _memDb = init;
    writeLocalFile(init);
    scheduleSupabaseSync();
    return init;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (err) {
    console.error('[db.js] Failed to parse data.json, recovering clean initial schema:', err.message);
    parsed = createInitialData();
    writeLocalFile(parsed);
  }
  const normalized = normalizeDb(parsed);
  _memDb = normalized;
  return normalized;
}

module.exports = {
  readDb,
  writeDb,
  makeFourSeats,
  defaultStoreConfig,
  initPersistence,
  flushPersistence,
  getPersistenceStatus
};
