const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

let _supabase = null;
function getSupabaseClient() {
  if ((process.env.NODE_ENV === 'test' && process.env.FITLITE_DB_PATH) || process.env.FITLITE_DISABLE_SUPABASE === '1') {
    return false;
  }
  if (_supabase !== null) return _supabase;
  const url = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !key) {
    _supabase = false;
    return false;
  }
  try {
    const { createClient } = require('@supabase/supabase-js');
    const opts = { auth: { persistSession: false } };
    if (typeof globalThis.WebSocket === 'undefined') {
      try {
        opts.realtime = { transport: require('ws') };
      } catch (_) {}
    }
    _supabase = createClient(url, key, opts);
    return _supabase;
  } catch (err) {
    const msg = err?.message || String(err);
    _lastSyncError = msg;
    console.error('[db.js] Supabase client init failed:', msg);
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
  const saEmail = process.env.SUPERADMIN_EMAIL || 'posfitlite.pr@gmail.com';
  const saMobile = process.env.SUPERADMIN_MOBILE || '9999999999';
  const saSecret = process.env.SUPERADMIN_PASSWORD || process.env.SUPERADMIN_MPIN || '562000';
  const saPinHash = bcrypt.hashSync(String(saSecret), 10);

  return {
    globalFeatures: { cashfree: true, razorpay: false, whatsappAutomation: false, fitlyAi: true },
    companyPayment: { upiId: process.env.COMPANY_UPI_ID || 'sn.tyres@ptaxis', name: 'FitLite.Pro', note: 'Scan & Pay via any UPI App, then submit UTR below' },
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
    fitlyAiSessions: [],
    supportTeamOnline: {},
    legalSettings: {
      brandName: 'FitLite.Pro',
      poweredBy: 'Powered by GetFood.store',
      officialUrl: 'https://pos.getfood.store',
      parentUrl: 'https://getfood.store',
      ceoName: 'Md Shabab Anwar',
      customerEmail: 'posfitlite.pr@gmail.com',
      partnerEmail: 'posfitlite.pr@gmail.com',
      supportPhone: '+91 7821960307',
      address: 'Ground Floor 05, Sasar Market, Chande Village, Nande-Chande Road, Mulshi Taluka, District Pune, Maharashtra – 412115, India.',
      registeredEntity: 'FitLite.Pro (Smart Ads Tech / GetFood.store)',
      gstin: '',
      grievanceOfficer: 'Md Shabab Anwar (CEO & Grievance Officer)',
      policyStatus: 'Active • Production Verified',
      effectiveDate: getIstDateStr(),
      policyVersion: 'v2.0',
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
    waSessions: {},
    deletedRestaurantTombstones: {},
    auditLogs: []
  };
}

function getIstDateStr(d = new Date()) {
  return new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

const INSTANCE_ID = process.env.RENDER_INSTANCE_ID || process.env.RAILWAY_REPLICA_ID || `${require('os').hostname()}_${process.pid}`;
const _localLocks = new Map();
const _activeLockTokens = new Map();

function getLockFilePath(lockKey) {
  const safe = String(lockKey).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return `${getDbPath()}.${safe}.lock`;
}

/**
 * Acquires a distributed mutex across Render / Railway & same-process coroutines
 * via Migration 004 atomic SQL RPC (`fitlite_acquire_lock`), table PK fallback,
 * `fitlite_state` PK row fallback, or atomic O_EXCL lockfile in local JSON mode.
 */
async function acquireDistributedLock(lockKey, ttlMs = 120000, metadata = {}) {
  const now = Date.now();
  const expiresAtIso = new Date(now + ttlMs).toISOString();
  const lockToken = `${INSTANCE_ID}:${crypto.randomUUID()}`;
  const payload = { ownerId: lockToken, instanceId: INSTANCE_ID, acquiredAt: new Date(now).toISOString(), expiresAt: expiresAtIso, metadata };
  const sb = getSupabaseClient();
  if (sb) {
    // 1. Try Migration-004 atomic single-statement RPC first
    try {
      const { data: rpcRes, error: rpcErr } = await sb.rpc('fitlite_acquire_lock', {
        p_lock_key: lockKey,
        p_owner_id: lockToken,
        p_ttl_ms: ttlMs,
        p_metadata: metadata
      });
      if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
        if (rpcRes.acquired) {
          _activeLockTokens.set(lockKey, lockToken);
          return { acquired: true, mode: 'supabase_rpc', lockToken };
        }
        return { acquired: false, reason: rpcRes.reason || 'LOCK_HELD' };
      }
    } catch (e) {}

    // 2. Try dedicated migration-004 table directly if RPC not yet exposed
    try {
      await sb.from('fitlite_distributed_locks').delete().eq('lock_key', lockKey).lt('expires_at', new Date(now).toISOString());
      const { error } = await sb.from('fitlite_distributed_locks').insert({
        lock_key: lockKey,
        owner_id: lockToken,
        acquired_at: payload.acquiredAt,
        expires_at: expiresAtIso,
        metadata
      });
      if (!error) {
        _activeLockTokens.set(lockKey, lockToken);
        return { acquired: true, mode: 'supabase_table', lockToken };
      }
      if (!/relation|does not exist|schema cache/i.test(error.message || '')) {
        return { acquired: false, reason: 'LOCK_HELD' };
      }
    } catch (e) {}

    // 3. Fallback atomic lock using existing fitlite_state PRIMARY KEY (no schema change needed)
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
      if (!insErr) {
        _activeLockTokens.set(lockKey, lockToken);
        return { acquired: true, mode: 'supabase_pk', lockToken };
      }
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
    _activeLockTokens.set(lockKey, lockToken);
    return { acquired: true, mode: 'local_file', lockToken };
  } catch (e) {
    return { acquired: false, reason: 'LOCK_HELD' };
  }
}

async function releaseDistributedLock(lockKey, lockToken) {
  const token = lockToken || _activeLockTokens.get(lockKey);
  if (!lockToken || _activeLockTokens.get(lockKey) === lockToken) {
    _activeLockTokens.delete(lockKey);
  }
  const sb = getSupabaseClient();
  if (sb) {
    if (!token) return;
    try {
      await sb.from('fitlite_distributed_locks').delete().eq('lock_key', lockKey).eq('owner_id', token);
    } catch (e) {}
    try {
      const { data } = await sb.from('fitlite_state').select('state').eq('id', `lock:${lockKey}`).maybeSingle();
      if (data?.state?.ownerId === token) {
        await sb.from('fitlite_state').delete().eq('id', `lock:${lockKey}`);
      }
    } catch (e) {}
    return;
  }
  const lp = _localLocks.get(lockKey) || getLockFilePath(lockKey);
  try {
    if (fs.existsSync(lp)) {
      const cur = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if (!token || cur?.ownerId === token) {
        fs.unlinkSync(lp);
        _localLocks.delete(lockKey);
      }
    } else {
      _localLocks.delete(lockKey);
    }
  } catch (e) {}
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
      const { data: rpcClaimed, error: rpcErr } = await sb.rpc('fitlite_claim_email_dedupe', {
        p_dedupe_key: dedupeKey,
        p_template_id: templateId,
        p_recipient: recipient,
        p_ttl_ms: ttlMs
      });
      if (!rpcErr && typeof rpcClaimed === 'boolean') return rpcClaimed;
    } catch (e) {}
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

/**
 * Releases a previously claimed dedupe key when SMTP delivery fails so scheduled retries can re-attempt safely.
 */
async function releaseEmailDedupeKey(dedupeKey) {
  if (!dedupeKey) return;
  const sb = getSupabaseClient();
  if (sb) {
    try {
      await sb.from('fitlite_email_dedupe').delete().eq('dedupe_key', dedupeKey);
    } catch (e) {}
  }
  const db = readDb();
  if (db.emailDedupeLog && db.emailDedupeLog[dedupeKey]) {
    delete db.emailDedupeLog[dedupeKey];
    writeDb(db);
  }
}

let _lastSyncedAt = null;
let _lastSyncError = null;
let _remoteVersion = null;
let _casConflictCount = 0;
let _syncInFlight = false;
let _syncPending = false;
let _syncWaiters = [];
let _memDb = null;

function mergeById(remoteArr = [], localArr = [], keyField = 'id') {
  const map = new Map();
  for (const item of remoteArr) {
    if (item && item[keyField] != null) map.set(String(item[keyField]), item);
  }
  for (const item of localArr) {
    if (!item || item[keyField] == null) continue;
    const k = String(item[keyField]);
    const prev = map.get(k);
    if (!prev) {
      map.set(k, item);
      continue;
    }
    const prevSv = Number(prev.syncVersion || 0);
    const curSv = Number(item.syncVersion || 0);
    if (curSv !== prevSv) {
      map.set(k, curSv > prevSv ? item : prev);
      continue;
    }
    const prevTs = Date.parse(prev.updatedAt || prev.sentAt || prev.createdAt || 0) || 0;
    const curTs = Date.parse(item.updatedAt || item.sentAt || item.createdAt || 0) || 0;
    map.set(k, curTs >= prevTs ? item : prev);
  }
  return Array.from(map.values());
}

function mergeTombstones(remoteMap, localMap) {
  const out = {};
  const cutoff = Date.now() - 90 * 86400000;
  for (const src of [remoteMap, localMap]) {
    if (!src || typeof src !== 'object') continue;
    for (const [rid, ts] of Object.entries(src)) {
      if (!rid) continue;
      const ms = Date.parse(ts || 0) || Date.now();
      if (ms < cutoff) continue;
      const prevMs = out[rid] ? (Date.parse(out[rid]) || 0) : 0;
      if (ms >= prevMs) out[rid] = new Date(ms).toISOString();
    }
  }
  return out;
}

function purgeRestaurantData(db, restId) {
  const id = String(restId || '').trim();
  const restaurants = Array.isArray(db?.restaurants) ? db.restaurants : [];
  const target = restaurants.find(r => r && r.id === id);
  if (!target) return null;

  const staffList = Array.isArray(db.staff) ? db.staff : [];
  const restStaff = staffList.filter(s => s && s.restId === id);
  const freedEmails = new Set();
  const freedMobiles = new Set();
  const addEmail = (v) => {
    const clean = String(v || '').trim().toLowerCase();
    if (clean && clean.includes('@')) freedEmails.add(clean);
  };
  const addMobile = (v) => {
    const clean = String(v || '').replace(/\D/g, '').slice(-10);
    if (clean.length === 10) freedMobiles.add(clean);
  };

  addEmail(target.email);
  addEmail(target.storeConfig?.contactEmail);
  addMobile(target.mobile || target.ownerMobile);
  restStaff.forEach(s => { addEmail(s.email); addMobile(s.mobile); });

  const nowIso = new Date().toISOString();
  db.deletedRestaurantTombstones = db.deletedRestaurantTombstones && typeof db.deletedRestaurantTombstones === 'object' ? db.deletedRestaurantTombstones : {};
  db.deletedRestaurantTombstones[id] = nowIso;

  const before = {
    staff: staffList.length,
    linkedDevices: (db.linkedDevices || []).length,
    leaveRequests: (db.leaveRequests || []).length,
    paymentRequests: (db.paymentRequests || []).length,
    receipts: (db.receipts || []).length,
    notifications: (db.notifications || []).length,
    supportTickets: (db.supportTickets || []).length,
    supportSubmissions: (db.supportSubmissions || []).length,
    grievances: (db.grievances || []).length
  };

  db.restaurants = restaurants.filter(r => !r || r.id !== id);
  db.staff = staffList.filter(s => !s || s.restId !== id);
  db.linkedDevices = (db.linkedDevices || []).filter(d => !d || d.restId !== id);
  db.leaveRequests = (db.leaveRequests || []).filter(l => !l || l.restId !== id);
  db.paymentRequests = (db.paymentRequests || []).filter(p => !p || p.restId !== id);
  db.receipts = (db.receipts || []).filter(rc => !rc || rc.restId !== id);
  db.notifications = (db.notifications || []).filter(n => !n || n.restId !== id);
  db.supportTickets = (db.supportTickets || []).filter(t => !t || t.restId !== id);
  db.supportSubmissions = (db.supportSubmissions || []).filter(s => !s || s.restId !== id);
  db.grievances = (db.grievances || []).filter(g => !g || g.restId !== id);
  db.fitlyAiSessions = (db.fitlyAiSessions || []).filter(s => !s || s.restId !== id);
  if (db.waSessions && typeof db.waSessions === 'object' && db.waSessions[id]) delete db.waSessions[id];

  // Only remove emails/mobiles from marketing lists if no active remaining account uses them
  const remainingEmails = new Set([
    ...db.restaurants.map(r => String(r?.email || '').trim().toLowerCase()),
    ...db.staff.map(s => String(s?.email || '').trim().toLowerCase())
  ].filter(Boolean));
  const uniqueFreedEmails = Array.from(freedEmails).filter(e => !remainingEmails.has(e));
  const uniqueEmailSet = new Set(uniqueFreedEmails);

  if (Array.isArray(db.offers)) {
    db.offers.forEach(o => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o.redeemedByRestIds)) o.redeemedByRestIds = o.redeemedByRestIds.filter(rid => rid !== id);
      if (Array.isArray(o.targetRestIds)) o.targetRestIds = o.targetRestIds.filter(rid => rid !== id);
      if (Array.isArray(o.targetEmails) && uniqueEmailSet.size) {
        o.targetEmails = o.targetEmails.filter(e => !uniqueEmailSet.has(String(e || '').trim().toLowerCase()));
      }
    });
  }
  if (Array.isArray(db.customers)) {
    db.customers.forEach(c => {
      if (c && c.lastRestId === id) delete c.lastRestId;
    });
  }
  if (db.emailDedupeLog && typeof db.emailDedupeLog === 'object') {
    for (const k of Object.keys(db.emailDedupeLog)) {
      const low = k.toLowerCase();
      if (low.includes(`:${id.toLowerCase()}`) || (uniqueFreedEmails.some(em => low.endsWith(`:${em}`)))) {
        delete db.emailDedupeLog[k];
      }
    }
  }

  return {
    deletedRestaurant: { id: target.id, name: target.name, email: target.email || '', mobile: target.mobile || '' },
    freedEmails: uniqueFreedEmails,
    freedMobiles: Array.from(freedMobiles),
    counts: {
      staff: before.staff - db.staff.length,
      linkedDevices: before.linkedDevices - db.linkedDevices.length,
      leaveRequests: before.leaveRequests - db.leaveRequests.length,
      paymentRequests: before.paymentRequests - db.paymentRequests.length,
      receipts: before.receipts - db.receipts.length,
      notifications: before.notifications - db.notifications.length,
      supportTickets: before.supportTickets - db.supportTickets.length,
      supportSubmissions: before.supportSubmissions - db.supportSubmissions.length,
      grievances: before.grievances - db.grievances.length
    }
  };
}

/**
 * Deterministic merge used only on an optimistic CAS version conflict between concurrent replicas
 * so neither Render nor Railway loses newly committed orders, payments, or email jobs.
 */
function mergeSnapshotStates(remoteState, localState) {
  const r = normalizeSchema({ ...(remoteState || {}) });
  const l = normalizeSchema({ ...(localState || {}) });
  const tombstones = mergeTombstones(r.deletedRestaurantTombstones, l.deletedRestaurantTombstones);
  const notTombstonedId = (x) => !x || !tombstones[x.id];
  const notTombstonedRest = (x) => !x || !x.restId || !tombstones[x.restId];
  return normalizeSchema({
    ...r,
    ...l,
    deletedRestaurantTombstones: tombstones,
    globalFeatures: { ...(r.globalFeatures || {}), ...(l.globalFeatures || {}) },
    companyPayment: l.companyPayment || r.companyPayment,
    planOverrides: { ...(r.planOverrides || {}), ...(l.planOverrides || {}) },
    onlineOrderSeq: Math.max(Number(r.onlineOrderSeq || 1001), Number(l.onlineOrderSeq || 1001)),
    restaurants: mergeById(r.restaurants, l.restaurants, 'id').filter(notTombstonedId),
    customers: mergeById(r.customers, l.customers, 'id'),
    staff: mergeById(r.staff, l.staff, 'id').filter(notTombstonedRest),
    paymentRequests: mergeById(r.paymentRequests, l.paymentRequests, 'id').filter(notTombstonedRest),
    receipts: mergeById(r.receipts, l.receipts, 'id').filter(notTombstonedRest),
    notifications: mergeById(r.notifications, l.notifications, 'id').filter(notTombstonedRest),
    supportTickets: mergeById(r.supportTickets, l.supportTickets, 'id').filter(notTombstonedRest),
    fitlyAiSessions: mergeById(r.fitlyAiSessions, l.fitlyAiSessions, 'id').filter(notTombstonedRest),
    supportTeamOnline: { ...(r.supportTeamOnline || {}), ...(l.supportTeamOnline || {}) },
    supportSubmissions: mergeById(r.supportSubmissions, l.supportSubmissions, 'id').filter(notTombstonedRest),
    grievances: mergeById(r.grievances, l.grievances, 'id').filter(notTombstonedRest),
    maintenanceSchedules: mergeById(r.maintenanceSchedules, l.maintenanceSchedules, 'id'),
    emailCampaigns: mergeById(r.emailCampaigns, l.emailCampaigns, 'id'),
    scheduledEmailCampaigns: mergeById(r.scheduledEmailCampaigns, l.scheduledEmailCampaigns, 'id'),
    offers: mergeById(r.offers, l.offers, 'id'),
    linkedDevices: mergeById(r.linkedDevices, l.linkedDevices, 'id').filter(notTombstonedRest),
    leaveRequests: mergeById(r.leaveRequests, l.leaveRequests, 'id').filter(notTombstonedRest),
    auditLogs: mergeById(r.auditLogs, l.auditLogs, 'id').slice(-500),
    unsubscribedEmails: Array.from(new Set([...(r.unsubscribedEmails || []), ...(l.unsubscribedEmails || [])])),
    emailTemplates: { ...(r.emailTemplates || {}), ...(l.emailTemplates || {}) },
    emailDedupeLog: { ...(r.emailDedupeLog || {}), ...(l.emailDedupeLog || {}) },
    waSessions: Object.fromEntries(
      Object.entries({ ...(r.waSessions || {}), ...(l.waSessions || {}) }).filter(([k]) => !tombstones[k])
    )
  });
}

let _readCacheDb = null;
let _readCachePath = '';
let _readCacheMtimeMs = -1;
let _readCacheSize = -1;

function cloneDbObj(obj) {
  return typeof structuredClone === 'function' ? structuredClone(obj) : JSON.parse(JSON.stringify(obj));
}

function updateReadCache(dbPath, data) {
  try {
    const st = fs.statSync(dbPath);
    _readCacheDb = data;
    _readCachePath = dbPath;
    _readCacheMtimeMs = st.mtimeMs;
    _readCacheSize = st.size;
  } catch {
    _readCacheDb = null;
    _readCachePath = '';
    _readCacheMtimeMs = -1;
    _readCacheSize = -1;
  }
}

async function runSupabaseSyncLoop() {
  if (_syncInFlight) return;
  const sb = getSupabaseClient();
  if (!sb) return;
  _syncInFlight = true;
  try {
    let casRetries = 0;
    while (_syncPending) {
      _syncPending = false;
      const snapshot = _memDb;
      if (!snapshot) continue;

      let casHandled = false;
      if (_remoteVersion !== null) {
        const { data: casRes, error: casErr } = await sb.rpc('fitlite_cas_save_state', {
          p_state: snapshot,
          p_expected_version: _remoteVersion
        });
        if (!casErr && casRes && typeof casRes === 'object') {
          casHandled = true;
          if (casRes.ok) {
            _remoteVersion = Number(casRes.new_version);
            _lastSyncedAt = new Date().toISOString();
            _lastSyncError = null;
            casRetries = 0;
          } else if (casRes.error === 'CAS_VERSION_CONFLICT' || casRes.error === 'VERSION_REQUIRED') {
            _casConflictCount += 1;
            _lastSyncError = `CAS_VERSION_CONFLICT (expected ${_remoteVersion}, server ${casRes.current_version})`;
            _remoteVersion = Number(casRes.current_version || _remoteVersion || 1);
            if (casRes.server_state && casRetries < 3) {
              casRetries += 1;
              const merged = mergeSnapshotStates(casRes.server_state, snapshot);
              _memDb = merged;
              const dbPath = getDbPath();
              const tmpPath = `${dbPath}.tmp.${process.pid}`;
              fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
              fs.renameSync(tmpPath, dbPath);
              updateReadCache(dbPath, merged);
              _syncPending = true;
            }
          } else {
            _lastSyncError = casRes.error || 'CAS_SAVE_FAILED';
          }
        } else if (casErr && !/could not find the function|does not exist|schema cache/i.test(casErr.message || '')) {
          casHandled = true;
          _lastSyncError = casErr.message;
          console.error('[db.js] Supabase CAS sync warning:', casErr.message);
        }
      }

      if (!casHandled) {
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
    remoteVersion: _remoteVersion,
    casConflictCount: _casConflictCount,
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
    let { data, error } = await sb.from('fitlite_state').select('state, updated_at, version').eq('id', 'main').maybeSingle();
    if (error && /column .*version|schema cache/i.test(error.message || '')) {
      const fb = await sb.from('fitlite_state').select('state, updated_at').eq('id', 'main').maybeSingle();
      data = fb.data;
      error = fb.error;
    }
    if (!error && data && data.state && typeof data.state === 'object') {
      const normalized = normalizeSchema(data.state);
      _memDb = normalized;
      _remoteVersion = data.version != null ? Number(data.version) : null;
      const dbPath = getDbPath();
      const dir = path.dirname(dbPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${dbPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
      fs.renameSync(tmpPath, dbPath);
      updateReadCache(dbPath, normalized);
      _lastSyncedAt = data.updated_at || new Date().toISOString();
      _lastSyncError = null;
      console.log(`[db.js] Hydrated persistent state from Supabase Postgres (fitlite_state, version=${_remoteVersion ?? 'legacy'}).`);
    } else if (error) {
      _lastSyncError = error.message;
      console.error('[db.js] Supabase boot read warning, using local:', error.message);
    } else {
      const init = readDb();
      _memDb = init;
      const { data: casRes, error: casErr } = await sb.rpc('fitlite_cas_save_state', { p_state: init, p_expected_version: 1 });
      if (!casErr && casRes?.ok) {
        _remoteVersion = Number(casRes.new_version || 1);
        _lastSyncedAt = new Date().toISOString();
        _lastSyncError = null;
        console.log('[db.js] Seeded initial clean schema to Supabase Postgres via CAS.');
      } else {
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
  const cachedCopy = normalizeSchema(cloneDbObj(data));
  updateReadCache(dbPath, cachedCopy);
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
  if (!Array.isArray(parsed.fitlyAiSessions)) parsed.fitlyAiSessions = [];
  if (!parsed.supportTeamOnline || typeof parsed.supportTeamOnline !== 'object') parsed.supportTeamOnline = {};
  if (!Array.isArray(parsed.grievances)) parsed.grievances = [];
  if (!Array.isArray(parsed.paymentRequests)) parsed.paymentRequests = [];
  if (!Array.isArray(parsed.emailCampaigns)) parsed.emailCampaigns = [];
  if (!Array.isArray(parsed.offers)) parsed.offers = [];
  if (!Array.isArray(parsed.linkedDevices)) parsed.linkedDevices = [];
  if (!Array.isArray(parsed.leaveRequests)) parsed.leaveRequests = [];
  if (!parsed.waSessions || typeof parsed.waSessions !== 'object') parsed.waSessions = {};
  parsed.deletedRestaurantTombstones = mergeTombstones(parsed.deletedRestaurantTombstones, {});
  if (!Array.isArray(parsed.auditLogs)) parsed.auditLogs = [];
  if (!parsed.emailTemplates || typeof parsed.emailTemplates !== 'object') parsed.emailTemplates = {};
  if (!Array.isArray(parsed.scheduledEmailCampaigns)) parsed.scheduledEmailCampaigns = [];
  if (!Array.isArray(parsed.unsubscribedEmails)) parsed.unsubscribedEmails = [];
  else {
    parsed.unsubscribedEmails = Array.from(new Set(
      parsed.unsubscribedEmails.map(e => String(e || '').trim().toLowerCase()).filter(e => e.includes('@'))
    ));
  }
  if (!parsed.emailDedupeLog || typeof parsed.emailDedupeLog !== 'object') parsed.emailDedupeLog = {};
  if (parsed.emailTemplates && typeof parsed.emailTemplates === 'object') {
    for (const tplOv of Object.values(parsed.emailTemplates)) {
      if (!tplOv || typeof tplOv !== 'object') continue;
      for (const k of ['subject', 'heading', 'greeting', 'bodyHtml', 'ctaText', 'ctaUrl']) {
        if (typeof tplOv[k] === 'string') {
          tplOv[k] = tplOv[k].replace(/(?:customer|patner|partner|admin|you)@getfood\.store/gi, 'posfitlite.pr@gmail.com');
        }
      }
    }
  }
  if (parsed.legalSettings && parsed.legalSettings.supportPhone === '+916287554686') {
    parsed.legalSettings.supportPhone = '+91 7821960307';
  }
  if (parsed.legalSettings) {
    if (!parsed.legalSettings.customerEmail || /^(customer|patner|partner)@getfood\.store$/i.test(String(parsed.legalSettings.customerEmail).trim())) {
      parsed.legalSettings.customerEmail = 'posfitlite.pr@gmail.com';
    }
    if (!parsed.legalSettings.partnerEmail || /^(customer|patner|partner)@getfood\.store$/i.test(String(parsed.legalSettings.partnerEmail).trim())) {
      parsed.legalSettings.partnerEmail = 'posfitlite.pr@gmail.com';
    }
  }
  parsed.restaurants.forEach(r => {
    if (!r.slug) r.slug = String(r.name || r.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || r.id.toLowerCase();
    if (!r.activeVersion) r.activeVersion = 'v2.0.0';
    if (!r.storeConfig) r.storeConfig = defaultStoreConfig(r);
    if (!Array.isArray(r.onlineOrders)) r.onlineOrders = [];
    if (!Array.isArray(r.billHistory)) r.billHistory = [];
    if (!Array.isArray(r.inventory)) r.inventory = [];
    if (!Number.isFinite(Number(r.syncVersion))) r.syncVersion = 1;
    if (!r.setupStatus) r.setupStatus = 'Setup Completed';
    if (!r.verificationStatus) r.verificationStatus = r.email ? 'Verified' : 'Pending Verification';
    (r.menu || []).forEach(m => {
      if (m.available === undefined) m.available = true;
      if (m.imageUrl === undefined) m.imageUrl = '';
    });
  });
  return parsed;
}

function loadCachedNormalizedDb() {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    const init = createInitialData();
    writeDb(init);
    return _readCacheDb || init;
  }
  try {
    const st = fs.statSync(dbPath);
    if (_readCacheDb && _readCachePath === dbPath && st.mtimeMs === _readCacheMtimeMs && st.size === _readCacheSize) {
      return _readCacheDb;
    }
    const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    const normalized = normalizeSchema(parsed);
    _readCacheDb = normalized;
    _readCachePath = dbPath;
    _readCacheMtimeMs = st.mtimeMs;
    _readCacheSize = st.size;
    return normalized;
  } catch (err) {
    const init = createInitialData();
    writeDb(init);
    return _readCacheDb || init;
  }
}

function readDb() {
  return cloneDbObj(loadCachedNormalizedDb());
}

/**
 * Fast zero-disk-read lookup for authMiddleware to verify restaurant existence and tombstone status.
 */
function isRestaurantActive(restId) {
  const id = String(restId || '').trim();
  if (!id || id === 'PLATFORM') return true;
  const db = loadCachedNormalizedDb();
  if (db.deletedRestaurantTombstones && db.deletedRestaurantTombstones[id]) return false;
  return Array.isArray(db.restaurants) && db.restaurants.some(r => r && r.id === id);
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
  claimEmailDedupeKey,
  releaseEmailDedupeKey,
  mergeSnapshotStates,
  purgeRestaurantData,
  isRestaurantActive
};
