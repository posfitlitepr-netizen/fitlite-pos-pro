const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');

const STATE_ROW_ID = 'main';
let _supabaseClient = null;
let _supabaseChecked = false;
let _memCache = null;
let _lastDbPath = null;
let _syncQueue = Promise.resolve();
let _lastSyncedAt = null;
let _lastSyncError = null;

function getDbPath() {
  return process.env.FITLITE_DB_PATH || path.join(__dirname, 'data.json');
}

function getSupabaseClient() {
  if (process.env.NODE_ENV === 'test') return null;
  if (_supabaseChecked) return _supabaseClient;
  _supabaseChecked = true;
  const url = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (url && serviceKey) {
    _supabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
  }
  return _supabaseClient;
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

function normalizeDb(parsed) {
  if (!parsed || typeof parsed !== 'object') parsed = createInitialData();
  if (!Array.isArray(parsed.restaurants)) parsed.restaurants = [];
  if (!Array.isArray(parsed.customers)) parsed.customers = [];
  if (!Array.isArray(parsed.staff) || !parsed.staff.length) parsed.staff = createInitialData().staff;
  if (!parsed.onlineOrderSeq) parsed.onlineOrderSeq = 1001;
  if (!Array.isArray(parsed.releases) || !parsed.releases.length) parsed.releases = createInitialData().releases;
  if (!Array.isArray(parsed.maintenanceSchedules)) parsed.maintenanceSchedules = [];
  if (!Array.isArray(parsed.supportSubmissions)) parsed.supportSubmissions = [];
  if (!Array.isArray(parsed.grievances)) parsed.grievances = [];
  if (!Array.isArray(parsed.paymentRequests)) parsed.paymentRequests = [];
  if (!Array.isArray(parsed.emailCampaigns)) parsed.emailCampaigns = [];
  if (!Array.isArray(parsed.offers)) parsed.offers = [];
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

function writeDiskSnapshot(data) {
  const dbPath = getDbPath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${dbPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);
}

function enqueueSupabaseUpsert(data) {
  const sb = getSupabaseClient();
  if (!sb) return Promise.resolve(false);
  const snapshot = JSON.parse(JSON.stringify(data));
  _syncQueue = _syncQueue.then(async () => {
    const now = new Date().toISOString();
    const { error } = await sb
      .from('fitlite_state')
      .upsert({ id: STATE_ROW_ID, state: snapshot, updated_at: now }, { onConflict: 'id' });
    if (error) {
      _lastSyncError = error.message;
      console.error('[db.js] Supabase state sync error:', error.message);
      return false;
    }
    _lastSyncedAt = now;
    _lastSyncError = null;
    return true;
  }).catch(err => {
    _lastSyncError = err.message;
    console.error('[db.js] Supabase state sync exception:', err.message);
    return false;
  });
  return _syncQueue;
}

async function initDb() {
  const sb = getSupabaseClient();
  const dbPath = getDbPath();
  _lastDbPath = dbPath;

  if (!sb) {
    const local = readDb();
    return { source: 'disk', data: local };
  }

  try {
    const { data: row, error } = await sb
      .from('fitlite_state')
      .select('state, updated_at')
      .eq('id', STATE_ROW_ID)
      .maybeSingle();

    if (error) {
      console.error('[db.js] Supabase initDb read failed, falling back to disk:', error.message);
      _lastSyncError = error.message;
      const local = readDb();
      return { source: 'disk_fallback', data: local };
    }

    if (row && row.state) {
      const normalized = normalizeDb(row.state);
      _memCache = normalized;
      _lastSyncedAt = row.updated_at || new Date().toISOString();
      _lastSyncError = null;
      writeDiskSnapshot(normalized);
      console.log(`[db.js] Restored FitLite.Pro state from Supabase (${normalized.restaurants.length} restaurants).`);
      return { source: 'supabase', data: normalized };
    }

    // No state row in Supabase yet: seed from local disk if present, else fresh initial data
    const initial = fs.existsSync(dbPath)
      ? normalizeDb(JSON.parse(fs.readFileSync(dbPath, 'utf8')))
      : createInitialData();
    _memCache = initial;
    writeDiskSnapshot(initial);
    await enqueueSupabaseUpsert(initial);
    console.log('[db.js] Seeded initial FitLite.Pro state into Supabase.');
    return { source: 'supabase_seeded', data: initial };
  } catch (err) {
    _lastSyncError = err.message;
    console.error('[db.js] initDb exception, using local disk:', err.message);
    const local = readDb();
    return { source: 'disk_fallback', data: local };
  }
}

async function flushDbToSupabase() {
  if (_memCache) {
    await enqueueSupabaseUpsert(_memCache);
  } else {
    await _syncQueue;
  }
}

function getPersistenceStatus() {
  const sb = getSupabaseClient();
  return {
    mode: sb ? 'supabase+disk' : 'disk',
    supabaseConfigured: Boolean(sb),
    lastSyncedAt: _lastSyncedAt,
    lastSyncError: _lastSyncError
  };
}

function writeDb(data) {
  const normalized = normalizeDb(data);
  _lastDbPath = getDbPath();
  _memCache = normalized;
  writeDiskSnapshot(normalized);
  if (getSupabaseClient()) {
    enqueueSupabaseUpsert(normalized);
  }
}

function readDb() {
  const dbPath = getDbPath();
  if (process.env.NODE_ENV !== 'test' && _memCache && _lastDbPath === dbPath) {
    return _memCache;
  }
  _lastDbPath = dbPath;
  if (!fs.existsSync(dbPath)) {
    const init = createInitialData();
    _memCache = init;
    writeDiskSnapshot(init);
    return init;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (err) {
    console.error('[db.js] Failed to parse data.json, recovering clean initial schema:', err.message);
    parsed = createInitialData();
    writeDiskSnapshot(parsed);
  }
  const normalized = normalizeDb(parsed);
  _memCache = normalized;
  return normalized;
}

module.exports = {
  readDb,
  writeDb,
  initDb,
  flushDbToSupabase,
  getPersistenceStatus,
  makeFourSeats,
  defaultStoreConfig
};
