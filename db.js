const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

let _supabase = null;
function getSupabaseClient() {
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
    linkedDevices: [],
    leaveRequests: [],
    auditLogs: []
  };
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

module.exports = { readDb, writeDb, initDbFromSupabase, flushPersistence, getPersistenceStatus, makeFourSeats, defaultStoreConfig };
