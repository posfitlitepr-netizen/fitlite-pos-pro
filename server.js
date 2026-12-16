const fs = require('fs');
require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { readDb, writeDb, initDbFromSupabase, flushPersistence, getPersistenceStatus, makeFourSeats, defaultStoreConfig, getIstDateStr, acquireDistributedLock, releaseDistributedLock, claimEmailDedupeKey, releaseEmailDedupeKey, purgeRestaurantData, isRestaurantActive } = require('./db');
const ent = require('./entitlements');
const emailTpl = require('./email_templates');
const waManager = require('./whatsappManager');
const QRCode = require('qrcode');
const { parseImportedMenuBuffer } = require('./menuImporter');
const compression = require('compression');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(compression({ threshold: 512 }));
const server = http.createServer(app);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || false;
const EXTRA_ALLOWED_ORIGINS = new Set(
  String(ALLOWED_ORIGIN || '')
    .split(',')
    .map(s => s.trim().toLowerCase().replace(/\/+$/, ''))
    .filter(Boolean)
);
function isAllowedOrigin(origin) {
  if (!origin) return true; // Same-origin, native Android app/curl/mobile WebViews
  const norm = String(origin).trim().toLowerCase().replace(/\/+$/, '');
  if (EXTRA_ALLOWED_ORIGINS.has(norm)) return true;
  if (norm === 'https://pos.getfood.store' || norm === 'https://getfood.store' || norm === 'https://www.getfood.store') return true;
  if (/^https:\/\/[a-z0-9-]+\.pos\.getfood\.store$/i.test(norm)) return true;
  if (/^https:\/\/[a-z0-9-]+\.getfood\.store$/i.test(norm)) return true;
  if (norm === 'capacitor://localhost' || norm === 'https://localhost' || norm === 'http://localhost' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(norm)) return true;
  return false;
}
const io = new Server(server, {
  cors: {
    origin: (origin, cb) => isAllowedOrigin(origin) ? cb(null, true) : cb(new Error('CORS_NOT_ALLOWED')),
    credentials: true
  }
});

const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
if (IS_PROD && (!process.env.JWT_SECRET || String(process.env.JWT_SECRET).length < 32)) {
  console.warn('[FitLite.Pro Security] JWT_SECRET should be set to >= 32 random chars in production.');
}
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex');
const UNSUBSCRIBE_SECRET = crypto.createHmac('sha256', (process.env.UNSUBSCRIBE_SECRET || JWT_SECRET)).update('fitlite_unsubscribe_hmac_v1').digest('hex');
const consumedForceResetJtis = new Map();
const revokedSessionJtis = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of consumedForceResetJtis.entries()) {
    if (now > exp) consumedForceResetJtis.delete(k);
  }
  for (const [k, exp] of revokedSessionJtis.entries()) {
    if (now > exp) revokedSessionJtis.delete(k);
  }
}, 60000).unref();

function parseCookieVal(cookieHeader, key) {
  const parts = String(cookieHeader || '').split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === key) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch { return ''; }
    }
  }
  return '';
}

function signUnsubscribeToken(email) {
  const clean = String(email || '').trim().toLowerCase();
  const payload = Buffer.from(JSON.stringify({ e: clean }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', UNSUBSCRIBE_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyUnsubscribeToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expectedSig = crypto.createHmac('sha256', UNSUBSCRIBE_SECRET).update(parts[0]).digest('base64url');
  const sigBuf = Buffer.from(parts[1]);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const clean = String(parsed?.e || '').trim().toLowerCase();
    return clean.includes('@') ? clean : null;
  } catch (e) {
    return null;
  }
}

// Security Headers (Clickjacking, MIME-sniffing, Referrer, HSTS & Practical Report-Only CSP)
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase();
  if (IS_PROD || proto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://sdk.cashfree.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com wss: ws:; frame-src 'self' https://sdk.cashfree.com https://payments.cashfree.com; object-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; upgrade-insecure-requests"
  );
  next();
});

app.use(cors({
  origin: (origin, cb) => isAllowedOrigin(origin) ? cb(null, true) : cb(null, false),
  credentials: true
}));
const jsonParserDefault = express.json({ limit: '5mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } });
const jsonParserMenuImport = express.json({ limit: '14mb' });
const jsonParserKycSubmit = express.json({ limit: '18mb' });
app.use((req, res, next) => (
  req.path === '/api/menu/parse-import' ? jsonParserMenuImport :
  (req.path === '/api/restaurant/kyc/submit' || /^\/api\/support\/tickets\/[^/]+\/reply$/.test(req.path)) ? jsonParserKycSubmit :
  jsonParserDefault
)(req, res, next));

// Brute-Force Lockout for MPIN Login (5 failed attempts -> 15 min lockout)
const loginAttempts = new Map();
const MAX_LOGIN_FAILS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
function checkLoginLock(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return { locked: false };
  if (rec.lockedUntil && Date.now() < rec.lockedUntil) {
    return { locked: true, retryAfterSec: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
    loginAttempts.delete(key);
  }
  return { locked: false };
}
function recordLoginFail(key) {
  const rec = loginAttempts.get(key) || { count: 0, lockedUntil: null };
  rec.count += 1;
  if (rec.count >= MAX_LOGIN_FAILS) rec.lockedUntil = Date.now() + LOCKOUT_MS;
  loginAttempts.set(key, rec);
}
function clearLoginFail(key) {
  loginAttempts.delete(key);
}
app.use('/downloads', express.static(path.join(__dirname, 'public', 'downloads'), {
  setHeaders: (res, filePath) => {
    if (String(filePath).toLowerCase().endsWith('.apk')) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="FitLite-POS-Android.apk"');
    }
  }
}));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    const low = String(filePath).toLowerCase();
    if (low.endsWith('index.html') || low.endsWith('sw.js') || low.includes('/js/') || low.includes('\\js\\')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    } else if (low.includes('/vendor/') || low.includes('\\vendor\\') || low.endsWith('jsqr.min.js')) {
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    }
  }
}));
app.get('/superadmin', (req, res, next) => {
  const storeSub = extractSubdomainSlug(req);
  if (storeSub && !RESERVED_STORE_SLUGS.has(storeSub)) {
    return res.status(404).send('Not Found');
  }
  return next();
});
app.get([
  '/superadmin', '/about', '/privacy-policy', '/refund-policy', '/terms-and-conditions',
  '/cookie-policy', '/data-policy', '/delivery-policy', '/contact', '/grievance',
  '/partner-support', '/faq', '/pricing', '/android-app', '/app',
  '/store/:slug', '/qr', '/qr/:slug', '/qr/:slug/:tableKey'
], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function extractAuthCredential(req) {
  const header = String(req.headers.authorization || '');
  if (header.startsWith('Bearer ') && header.slice(7).trim()) {
    return { token: header.slice(7).trim(), viaCookie: false };
  }
  const saCookie = parseCookieVal(req.headers.cookie, 'fitlite_sa_auth_token');
  const userCookie = parseCookieVal(req.headers.cookie, 'fitlite_auth_token');
  const isSaPath = String(req.originalUrl || req.path || '').toLowerCase().includes('/superadmin');
  const cookieTok = isSaPath ? (saCookie || userCookie) : (userCookie || saCookie);
  return { token: cookieTok || null, viaCookie: Boolean(cookieTok) };
}

function issueSessionCookies(req, res, token, isSa) {
  if (!token || !res) return;
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').toLowerCase();
  const isHttps = IS_PROD || proto === 'https';
  const cookieName = isSa ? 'fitlite_sa_auth_token' : 'fitlite_auth_token';
  const csrfTok = crypto.randomBytes(24).toString('base64url');
  const attrs = `; Path=/; Max-Age=${7 * 86400}; SameSite=Lax${isHttps ? '; Secure' : ''}`;
  const prev = res.getHeader('Set-Cookie');
  const existing = Array.isArray(prev) ? prev : (prev ? [String(prev)] : []);
  res.setHeader('Set-Cookie', [
    ...existing,
    `${cookieName}=${encodeURIComponent(token)}; HttpOnly${attrs}`,
    `fitlite_csrf=${encodeURIComponent(csrfTok)}${attrs}`
  ]);
}

function clearSessionCookies(req, res) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').toLowerCase();
  const isHttps = IS_PROD || proto === 'https';
  const attrs = `; Path=/; Max-Age=0; SameSite=Lax${isHttps ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', [
    `fitlite_auth_token=; HttpOnly${attrs}`,
    `fitlite_sa_auth_token=; HttpOnly${attrs}`,
    `fitlite_sa_gate=; HttpOnly${attrs}`,
    `fitlite_csrf=${attrs}`
  ]);
}

const DEFAULT_SA_GATE_BCRYPT = '$2a$10$FYOhap7ctqEueG0lbZY25OxVIjuoMai5TLPKh/57kZDPdq75n//OC';

function verifySaGateCode(rawCode) {
  const clean = String(rawCode || '').trim();
  if (!/^\d{6}$/.test(clean)) return false;
  const envHash = String(process.env.SA_GATE_PIN_HASH || '').trim();
  if (envHash) {
    try { return bcrypt.compareSync(clean, envHash); } catch { return false; }
  }
  const envPin = String(process.env.SA_GATE_PIN || '').trim();
  if (envPin) {
    const a = Buffer.from(clean);
    const b = Buffer.from(envPin);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return bcrypt.compareSync(clean, DEFAULT_SA_GATE_BCRYPT);
}

function getSaGateClientIp(req) {
  const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return (xff || req?.ip || '').replace(/^::ffff:/i, '').trim().slice(0, 64);
}

function issueSaGateProof(req, res) {
  const ipHash = crypto.createHmac('sha256', JWT_SECRET).update(getSaGateClientIp(req)).digest('hex').slice(0, 24);
  const gateToken = jwt.sign(
    { tokenScope: 'SA_GATE', jti: crypto.randomUUID(), ipHash },
    JWT_SECRET,
    { expiresIn: '2h' }
  );
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').toLowerCase();
  const isHttps = IS_PROD || proto === 'https';
  const attrs = `; Path=/; Max-Age=${2 * 3600}; SameSite=Lax${isHttps ? '; Secure' : ''}`;
  const prev = res.getHeader('Set-Cookie');
  const existing = Array.isArray(prev) ? prev : (prev ? [String(prev)] : []);
  res.setHeader('Set-Cookie', [
    ...existing,
    `fitlite_sa_gate=${encodeURIComponent(gateToken)}; HttpOnly${attrs}`
  ]);
  return gateToken;
}

function hasValidSaGateProof(req) {
  const hdrTok = String(req?.headers?.['x-sa-gate-token'] || '').trim();
  const cookieTok = parseCookieVal(req?.headers?.cookie, 'fitlite_sa_gate');
  const raw = hdrTok || cookieTok;
  if (!raw) return false;
  try {
    const dec = jwt.verify(raw, JWT_SECRET);
    if (!dec || dec.tokenScope !== 'SA_GATE' || !dec.jti || revokedSessionJtis.has(dec.jti)) return false;
    const expectedIpHash = crypto.createHmac('sha256', JWT_SECRET).update(getSaGateClientIp(req)).digest('hex').slice(0, 24);
    if (dec.ipHash && dec.ipHash !== expectedIpHash) return false;
    return true;
  } catch {
    return false;
  }
}

app.get('/api/superadmin/gate/status', (req, res) => {
  res.json({ ok: true, unlocked: hasValidSaGateProof(req) });
});

app.post('/api/superadmin/gate/verify', (req, res) => {
  const ipRl = checkIpRateLimit('sa_gate_ip', req, 15, 15 * 60 * 1000);
  if (!ipRl.ok) {
    return res.status(429).json({ error: `Too many security attempts. Try again in ${ipRl.retryAfterSec}s.` });
  }
  const lockKey = `sa_gate:${getSaGateClientIp(req) || req.ip}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Security gate locked due to failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  const code = String(req.body?.code || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter a valid 6-digit security access code.' });
  }
  if (!verifySaGateCode(code)) {
    recordLoginFail(lockKey);
    return res.status(401).json({ error: 'Incorrect 6-digit security code.' });
  }
  clearLoginFail(lockKey);
  const gateToken = issueSaGateProof(req, res);
  res.json({ ok: true, unlocked: true, gateToken });
});

function validateUserSessionState(decoded) {
  if (!decoded || typeof decoded !== 'object') return { ok: false, status: 401, error: 'Invalid or expired token' };
  if (decoded.jti && revokedSessionJtis.has(decoded.jti)) {
    return { ok: false, status: 401, error: 'Session has been logged out. Please sign in again.', code: 'SESSION_LOGGED_OUT' };
  }
  if (decoded.forceReset || decoded.tokenScope === 'FORCE_RESET' || decoded.purpose) {
    return { ok: false, status: 401, error: 'Password reset required before accessing session.', code: 'FORCE_RESET_REQUIRED' };
  }
  if (decoded.tokenScope === 'CUSTOMER') {
    return { ok: false, status: 403, error: 'Customer accounts cannot access restaurant or admin endpoints.' };
  }
  const db = readDb();
  if (decoded.restId && decoded.restId !== 'PLATFORM') {
    const mappedRestId = resolveCanonicalRestId(db, decoded.restId);
    if (mappedRestId && mappedRestId !== decoded.restId) {
      decoded.restId = mappedRestId;
    }
    if (!isRestaurantActive(decoded.restId)) {
      return { ok: false, status: 401, error: 'This restaurant account has been deleted. You can sign up again anytime.', code: 'ACCOUNT_DELETED' };
    }
  }
  if (decoded.deviceId) {
    const dev = (db.linkedDevices || []).find(d => d && d.id === decoded.deviceId);
    if (dev && dev.status !== 'Active') {
      return { ok: false, status: 401, error: 'This device session has been revoked. Please sign in again.', code: 'DEVICE_REVOKED' };
    }
  }
  if (decoded.id) {
    const staffRec = (db.staff || []).find(u => u && u.id === decoded.id);
    if (staffRec) {
      if (['On Hold', 'Inactive', 'Suspended', 'Banned', 'Removed'].includes(staffRec.status || staffRec.accountStatus)) {
        return { ok: false, status: 403, error: `Account is currently ${staffRec.status || staffRec.accountStatus}. Contact administrator.` };
      }
      if (staffRec.passwordChangedAt && decoded.iat) {
        const pwdChgMs = Date.parse(staffRec.passwordChangedAt);
        if (Number.isFinite(pwdChgMs) && (decoded.iat * 1000) < (pwdChgMs - 2000)) {
          return { ok: false, status: 401, error: 'Session invalidated after password change. Please log in again.', code: 'PASSWORD_CHANGED' };
        }
      }
      // Keep role & restId authoritative from persisted DB record
      if (staffRec.restId && staffRec.restId !== 'PLATFORM') {
        decoded.restId = staffRec.restId;
      }
      if (staffRec.role === 'PlatformTeam') {
        const tm = findPlatformTeamMember(db, staffRec);
        if (!tm || tm.status === 'Inactive') {
          return { ok: false, status: 403, error: 'Your company team account is inactive or removed.' };
        }
      }
    }
  }
  return { ok: true };
}

function authMiddleware(req, res, next) {
  const { token, viaCookie } = extractAuthCredential(req);
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  if (viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || 'GET').toUpperCase())) {
    const csrfHeader = String(req.headers['x-fitlite-csrf'] || '');
    const csrfCookie = parseCookieVal(req.headers.cookie, 'fitlite_csrf');
    if (!csrfHeader || !csrfCookie || csrfHeader !== csrfCookie) {
      return res.status(403).json({ error: 'CSRF validation failed', code: 'CSRF_INVALID' });
    }
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const check = validateUserSessionState(decoded);
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error, ...(check.code ? { code: check.code } : {}) });
    }
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function customerAuthMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Customer login required' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.tokenScope !== 'CUSTOMER' || !decoded.customerId) {
      return res.status(403).json({ error: 'Invalid customer session' });
    }
    req.customer = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired customer token' });
  }
}

const SA_MODULE_LABELS = {
  superadmin: 'Platform Overview',
  sa_restaurants: 'Restaurants & KYC',
  sa_action_taker: 'Action Taker & KYC',
  sa_transactions: 'Payments & Billing',
  sa_plans: 'Plans & Offers',
  sa_help: 'Support & Help Inbox',
  sa_support: 'Support Tickets Chat',
  sa_company_team: 'Company Team & HR',
  sa_email_marketing: 'Email Marketing',
  sa_features: 'Settings & Controls',
  sa_versions: 'App Releases',
  sa_maintenance: 'Maintenance & Banners',
  sa_storage: 'Storage & Database',
  sa_logs: 'Reports & Audit Logs',
  sa_legal: 'Legal Policies'
};

const DEFAULT_COMPANY_ROLE_PERMS = {
  CEO: { superadmin: true, sa_restaurants: true, sa_action_taker: true, sa_transactions: true, sa_plans: true, sa_help: true, sa_support: true, sa_company_team: true, sa_email_marketing: true, sa_features: true, sa_versions: true, sa_maintenance: true, sa_storage: true, sa_logs: true, sa_legal: true },
  Admin: { superadmin: true, sa_restaurants: true, sa_action_taker: true, sa_transactions: true, sa_plans: true, sa_help: true, sa_support: true, sa_company_team: false, sa_email_marketing: true, sa_features: true, sa_versions: true, sa_maintenance: true, sa_storage: false, sa_logs: true, sa_legal: true },
  'Team Lead': { superadmin: true, sa_restaurants: true, sa_action_taker: true, sa_help: true, sa_support: true, sa_logs: true },
  Support: { sa_help: true, sa_support: true },
  Developer: { sa_features: true, sa_versions: true, sa_maintenance: true, sa_logs: true }
};

function normalizeCompanyPermissions(role, rawPerms) {
  const base = { ...(DEFAULT_COMPANY_ROLE_PERMS[role] || DEFAULT_COMPANY_ROLE_PERMS.Support) };
  const out = {};
  Object.keys(SA_MODULE_LABELS).forEach(k => {
    out[k] = (rawPerms && typeof rawPerms === 'object' && Object.prototype.hasOwnProperty.call(rawPerms, k))
      ? Boolean(rawPerms[k])
      : Boolean(base[k]);
  });
  return out;
}

function ensureCompanyTeamDb(db) {
  if (!db.companyTeam || typeof db.companyTeam !== 'object') {
    db.companyTeam = { members: [], tasks: [], activities: [], selectedRole: 'Admin' };
  }
  if (!Array.isArray(db.companyTeam.members)) db.companyTeam.members = [];
  if (!Array.isArray(db.companyTeam.tasks)) db.companyTeam.tasks = [];
  if (!Array.isArray(db.companyTeam.activities)) db.companyTeam.activities = [];
  if (!Array.isArray(db.companyTeam.roles)) {
    db.companyTeam.roles = [
      { name: 'CEO', desc: 'Full executive access across company', locked: true, perms: ['Outlets Control', 'Billing & Payouts', 'Support Desk', 'Team HR & Payroll', 'Platform Settings', 'System & Logs'] },
      { name: 'Admin', desc: 'Manage operations & internal teams', locked: false, perms: ['Outlets Control', 'Billing & Payouts', 'Support Desk', 'Team HR & Payroll', 'Platform Settings'] },
      { name: 'Team Lead', desc: 'Manage sales & onboarding targets', locked: false, perms: ['Outlets Control', 'Support Desk'] },
      { name: 'Support', desc: 'Handle outlet tickets & FAQs', locked: false, perms: ['Support Desk'] },
      { name: 'Developer', desc: 'Platform engineering & logs', locked: false, perms: ['Platform Settings', 'System & Logs'] }
    ];
  }
  return db.companyTeam;
}

function findPlatformTeamMember(db, user) {
  const sct = ensureCompanyTeamDb(db);
  return sct.members.find(m =>
    (user.teamMemberId && m.id === user.teamMemberId) ||
    (m.staffId && m.staffId === user.id) ||
    (user.email && String(m.email || '').toLowerCase() === String(user.email).toLowerCase())
  ) || null;
}

function hasSaPortalAccess(user, db, permKey) {
  if (!user) return false;
  if (user.role === 'Superadmin') return true;
  if (user.role !== 'PlatformTeam') return false;
  const checkPerm = (pMap) => {
    if (!permKey) return false;
    if (Array.isArray(permKey)) return permKey.some(k => Boolean(pMap && pMap[k]));
    return Boolean(pMap && pMap[permKey]);
  };
  const member = db ? findPlatformTeamMember(db, user) : null;
  if (member) {
    if (member.status === 'Inactive') return false;
    return checkPerm(member.permissions);
  }
  return checkPerm(user.permissions);
}

function resolveSaRoutePermKey(urlPath) {
  const p = String(urlPath || '').toLowerCase();
  if (p.includes('/api/superadmin/smtp-settings')) return '__SUPERADMIN_ONLY__';
  if (p.includes('/api/superadmin/company-team')) return 'sa_company_team';
  if (p.includes('/api/superadmin/action-taker')) return 'sa_action_taker';
  if (p.includes('/api/superadmin/restaurants')) return 'sa_restaurants';
  if (p.includes('/api/superadmin/payments') || p.includes('/api/superadmin/cashfree') || p.includes('/api/superadmin/company-payment')) return 'sa_transactions';
  if (p.includes('/api/superadmin/pricing')) return 'sa_plans';
  if (p.includes('/api/superadmin/tickets') || p.includes('/api/superadmin/grievance')) return ['sa_support', 'sa_help'];
  if (p.includes('/api/superadmin/email-')) return 'sa_email_marketing';
  if (p.includes('/api/superadmin/global-features')) return 'sa_features';
  if (p.includes('/api/superadmin/releases')) return 'sa_versions';
  if (p.includes('/api/superadmin/maintenance')) return 'sa_maintenance';
  if (p.includes('/api/superadmin/storage')) return 'sa_storage';
  if (p.includes('/api/superadmin/legal')) return 'sa_legal';
  return null;
}

function requireSuperadmin(req, res, next) {
  if (req.user.role === 'Superadmin') return next();
  if (req.user.role === 'PlatformTeam') {
    const db = readDb();
    const permKey = resolveSaRoutePermKey(req.originalUrl || req.path);
    if (!permKey) {
      return res.status(403).json({ error: 'Superadmin access required for this platform route.' });
    }
    if (permKey === '__SUPERADMIN_ONLY__') {
      return res.status(403).json({ error: 'Only main Superadmin can configure platform SMTP / Email credentials.' });
    }
    if (hasSaPortalAccess(req.user, db, permKey)) return next();
    return res.status(403).json({ error: `Permission denied (${SA_MODULE_LABELS[permKey] || permKey || 'Platform Access'}). Ask Superadmin to enable this permission.` });
  }
  return res.status(403).json({ error: 'Superadmin access required' });
}

function requireFeature(featureKey) {
  return (req, res, next) => {
    const db = readDb();
    const rest = db.restaurants.find(r => r.id === req.user.restId);
    const check = ent.hasFeature(db, rest, featureKey);
    if (!check.allowed) {
      return res.status(403).json({
        error: 'FEATURE_LOCKED',
        featureKey,
        reason: check.reason,
        minPlan: check.minPlan || null,
        globallyDisabled: check.globallyDisabled
      });
    }
    req.db = db;
    req.rest = rest;
    next();
  };
}

// 1. Email Code Auth (Sender: posfitlite.pr@gmail.com)

// Email Verification Code Store (Sender: posfitlite.pr@gmail.com)
const emailOtpStore = new Map();
const LEGACY_EXPIRED_EMAIL_RE = /^(?:customer|patner|partner|admin|you)@getfood\.store$/i;
function pickActivePlatformEmail(...candidates) {
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && clean.includes('@') && !LEGACY_EXPIRED_EMAIL_RE.test(clean)) return clean;
  }
  return 'contactpos.pr@gmail.com';
}
const SMTP_FROM = pickActivePlatformEmail(process.env.BREVO_SENDER_EMAIL, process.env.SMTP_FROM);

function resolveCanonicalRestId(db, rawId) {
  let id = String(rawId || '').trim();
  if (!id || id === 'PLATFORM') return id;
  const map = db?.restIdMigrationMap;
  if (map && typeof map === 'object') {
    const visited = new Set();
    while (map[id] && !visited.has(id)) {
      visited.add(id);
      id = map[id];
    }
  }
  return id;
}

function generateUniqueRestaurantId(db) {
  const usedIds = new Set();
  const scanId = (val) => {
    const s = String(val || '').trim();
    if (!s) return;
    usedIds.add(s.toUpperCase());
  };
  (db.restaurants || []).forEach(r => scanId(r?.id));
  (db.paymentRequests || []).forEach(p => scanId(p?.restId));
  (db.supportTickets || []).forEach(t => scanId(t?.restId));
  Object.keys(db.deletedRestaurantTombstones || {}).forEach(scanId);
  Object.keys(db.restIdMigrationMap || {}).forEach(k => { scanId(k); scanId(db.restIdMigrationMap[k]); });
  (db.auditLogs || []).forEach(a => {
    const matches = String(a?.action || '').match(/FL-\d+/gi);
    if (matches) matches.forEach(scanId);
  });
  let candidate = '';
  for (let attempt = 0; attempt < 200; attempt++) {
    const digits = attempt < 150 ? crypto.randomInt(100000, 999999) : crypto.randomInt(1000000, 9999999);
    const tryId = `FL-${digits}`;
    if (!usedIds.has(tryId.toUpperCase())) {
      candidate = tryId;
      break;
    }
  }
  if (!candidate) {
    candidate = `FL-${String(Date.now()).slice(-7)}`;
  }
  return candidate;
}

function migrateShortRestaurantIds(db) {
  if (!db || !Array.isArray(db.restaurants)) return { migratedCount: 0, mappings: [] };
  const validLongRe = /^FL-\d{6,7}$/i;
  db.restIdMigrationMap = (db.restIdMigrationMap && typeof db.restIdMigrationMap === 'object') ? db.restIdMigrationMap : {};
  const mappings = [];
  const nowIso = new Date().toISOString();

  for (const r of db.restaurants) {
    if (!r || !r.id || r.id === 'PLATFORM') continue;
    const oldId = String(r.id).trim();
    if (validLongRe.test(oldId)) continue;

    const newId = generateUniqueRestaurantId(db);
    r.id = newId;
    r.legacyIds = Array.from(new Set([...(Array.isArray(r.legacyIds) ? r.legacyIds : []), oldId]));
    r.updatedAt = nowIso;
    db.restIdMigrationMap[oldId] = newId;
    for (const [k, v] of Object.entries(db.restIdMigrationMap)) {
      if (v === oldId) db.restIdMigrationMap[k] = newId;
    }
    if (db.deletedRestaurantTombstones) {
      delete db.deletedRestaurantTombstones[oldId];
      delete db.deletedRestaurantTombstones[newId];
    }

    (db.staff || []).forEach(s => { if (s && s.restId === oldId) s.restId = newId; });
    (db.linkedDevices || []).forEach(d => { if (d && d.restId === oldId) d.restId = newId; });
    (db.leaveRequests || []).forEach(l => { if (l && l.restId === oldId) l.restId = newId; });
    (db.paymentRequests || []).forEach(p => { if (p && p.restId === oldId) p.restId = newId; });
    (db.receipts || []).forEach(rc => { if (rc && rc.restId === oldId) rc.restId = newId; });
    (db.notifications || []).forEach(n => { if (n && n.restId === oldId) n.restId = newId; });
    (db.supportTickets || []).forEach(t => { if (t && t.restId === oldId) t.restId = newId; });
    (db.supportSubmissions || []).forEach(s => { if (s && s.restId === oldId) s.restId = newId; });
    (db.grievances || []).forEach(g => { if (g && g.restId === oldId) g.restId = newId; });
    if (db.cashfreeOrders && typeof db.cashfreeOrders === 'object') {
      Object.values(db.cashfreeOrders).forEach(o => { if (o && o.restId === oldId) o.restId = newId; });
    }
    if (db.waSessions && typeof db.waSessions === 'object' && db.waSessions[oldId]) {
      db.waSessions[newId] = db.waSessions[oldId];
      delete db.waSessions[oldId];
    }
    if (db.kycDocumentFiles && typeof db.kycDocumentFiles === 'object') {
      Object.keys(db.kycDocumentFiles).forEach(k => {
        if (k.startsWith(oldId + '__')) {
          const suffix = k.slice(oldId.length);
          const rec = db.kycDocumentFiles[k];
          if (rec) rec.restId = newId;
          db.kycDocumentFiles[newId + suffix] = rec;
          delete db.kycDocumentFiles[k];
        }
      });
    }
    if (db.planOverrides && typeof db.planOverrides === 'object' && db.planOverrides[oldId]) {
      db.planOverrides[newId] = db.planOverrides[oldId];
      delete db.planOverrides[oldId];
    }
    if (Array.isArray(db.offers)) {
      db.offers.forEach(o => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o.redeemedByRestIds)) o.redeemedByRestIds = o.redeemedByRestIds.map(x => x === oldId ? newId : x);
        if (Array.isArray(o.targetRestIds)) o.targetRestIds = o.targetRestIds.map(x => x === oldId ? newId : x);
      });
    }
    if (Array.isArray(db.customers)) {
      db.customers.forEach(c => {
        if (!c) return;
        if (c.lastRestId === oldId) c.lastRestId = newId;
        if (Array.isArray(c.orders)) c.orders.forEach(co => { if (co && co.restId === oldId) co.restId = newId; });
      });
    }
    if (Array.isArray(db.releases)) {
      db.releases.forEach(rel => {
        if (rel && Array.isArray(rel.allowedRestIds)) {
          rel.allowedRestIds = rel.allowedRestIds.map(x => x === oldId ? newId : x);
        }
      });
    }
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: nowIso,
      actor: 'System ID Migration',
      action: `Upgraded Restaurant ID ${oldId} -> ${newId} for ${r.name}`
    });
    mappings.push({ name: r.name, oldId, newId });
  }
  return { migratedCount: mappings.length, mappings };
}

function ensureLatestApkRelease(db) {
  if (!db) return false;
  db.releases = Array.isArray(db.releases) ? db.releases : [];
  const targetVer = 'v2.4.1';
  const diskApk = fs.existsSync(path.join(__dirname, 'public', 'downloads', 'fitlite-pos.apk')) ? '/downloads/fitlite-pos.apk' : '';
  const existing = db.releases.find(r => r && r.version === targetVer);
  if (existing && existing.forceUpdate === true && existing.apkUrl === diskApk) return false;
  db.releases.forEach(r => { if (r && r.channel === 'latest' && r.version !== targetVer) r.channel = 'previous'; });
  const nowIso = new Date().toISOString();
  const nextEntry = {
    version: targetVer,
    title: 'FitLite.Pro POS v2.4.1 — QR Camera Scanner, Action Taker KYC & Maintenance Mode',
    notes: 'Android App v2.4.1: Native Camera Permission for QR Desktop Login, Blurred Dashboard Loader, Cat Mascot Maintenance Screen, Action Taker KYC & 6-7 Digit Outlet IDs.',
    apkUrl: diskApk,
    forceUpdate: true,
    publishedAt: nowIso,
    channel: 'latest',
    audienceMode: 'PUBLIC_ALL',
    allowedRestIds: [],
    deprecated: false,
    bundlePath: `/versions/${targetVer}/index.html`
  };
  if (existing) {
    Object.assign(existing, nextEntry);
  } else {
    db.releases.unshift(nextEntry);
  }
  (db.restaurants || []).forEach(r => {
    if (!r) return;
    r.unseenReleaseVersion = targetVer;
  });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: 'System Release Publisher',
    action: `Published Android App & Platform Release ${targetVer} (Forced APK Upgrade)`
  });
  return true;
}

const _supportCrypto = require('crypto');
const SUPPORT_VAULT_SECRET = String(
  process.env.SUPPORT_VAULT_KEY ||
  process.env.JWT_SECRET ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  (IS_PROD ? crypto.createHash('sha256').update(JWT_SECRET).digest('hex') : 'fitlite_dev_support_vault')
);

function _getSupportVaultKey() {
  return _supportCrypto.createHash('sha256').update(SUPPORT_VAULT_SECRET).digest();
}

function encryptSupportPass(plain) {
  if (plain === undefined || plain === null) return '';
  const text = String(plain);
  if (!text) return '';
  const iv = _supportCrypto.randomBytes(12);
  const cipher = _supportCrypto.createCipheriv('aes-256-gcm', _getSupportVaultKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSupportPass(payload) {
  if (!payload || typeof payload !== 'string') return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const enc = Buffer.from(parts[2], 'hex');
    const decipher = _supportCrypto.createDecipheriv('aes-256-gcm', _getSupportVaultKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function clearOwnerSupportPassword(restObj) {
  if (!restObj) return;
  delete restObj.supportPasswordEnc;
  delete restObj.supportPasswordSource;
  delete restObj.supportPasswordUpdatedAt;
  delete restObj.lastTempPassword;
  delete restObj.tempPasswordUpdatedAt;
}

function recordOwnerSupportPassword(restObj, plainPass, sourceType = 'owner_updated') {
  if (!restObj) return;
  if (sourceType !== 'temp_reset') {
    clearOwnerSupportPassword(restObj);
    return;
  }
  const clean = String(plainPass || '');
  const nowIso = new Date().toISOString();
  restObj.supportPasswordEnc = clean ? encryptSupportPass(clean) : '';
  restObj.supportPasswordSource = 'temp_reset';
  restObj.supportPasswordUpdatedAt = nowIso;
  delete restObj.lastTempPassword;
  restObj.tempPasswordUpdatedAt = nowIso;
}

function getSafeRestaurantPayload(r, db, includeAdminReset = false) {
  if (!r) return null;
  const owner = (db?.staff || []).find(s => s.restId === r.id && s.role === 'Restaurant Owner');
  const {
    ownerMpin,
    lastTempPassword,
    tempPasswordUpdatedAt,
    supportPasswordEnc,
    supportPasswordSource,
    supportPasswordUpdatedAt,
    ...restSafe
  } = r;
  let resolvedAdminPass = null;
  let resolvedSource = null;
  let resolvedUpdatedAt = null;
  if (includeAdminReset) {
    const decrypted = decryptSupportPass(supportPasswordEnc);
    if (decrypted) {
      resolvedAdminPass = decrypted;
      resolvedSource = supportPasswordSource || (lastTempPassword ? 'temp_reset' : 'owner_updated');
      resolvedUpdatedAt = supportPasswordUpdatedAt || tempPasswordUpdatedAt || null;
    } else if (lastTempPassword) {
      resolvedAdminPass = lastTempPassword;
      resolvedSource = 'temp_reset';
      resolvedUpdatedAt = tempPasswordUpdatedAt || null;
    }
  }
  return {
    ...restSafe,
    ...(includeAdminReset ? {
      lastTempPassword: resolvedAdminPass,
      passwordSource: resolvedSource,
      tempPasswordUpdatedAt: resolvedUpdatedAt
    } : {}),
    ownerName: r.ownerName || owner?.name || `${r.name} Owner`,
    verificationStatus: r.verificationStatus || (r.email ? 'Verified' : 'Pending Verification'),
    setupStatus: r.setupStatus || 'Setup Completed'
  };
}

function buildDefaultTables() {
  return {
    T1: { label: 'Table 1', seats: makeFourSeats() },
    T2: { label: 'Table 2', seats: makeFourSeats() },
    T3: { label: 'Table 3', seats: makeFourSeats() }
  };
}

app.post('/api/auth/send-code', async (req, res) => {
  const rl = checkIpRateLimit('auth_send_code', req, 20, 15 * 60 * 1000);
  if (!rl.ok) {
    return res.status(429).json({ error: `Too many OTP requests. Please wait ${rl.retryAfterSec}s.` });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const purpose = ['signup', 'profile_email_change', 'login'].includes(String(req.body?.purpose || '').trim())
    ? String(req.body.purpose).trim()
    : 'login';
  const nameHint = String(req.body?.name || '').trim().slice(0, 120);
  const mobileHint = String(req.body?.mobile || '').replace(/\D/g, '');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid email address is required' });
  }
  const db = readDb();
  if (purpose === 'signup') {
    if ((db.staff || []).some(u => String(u.email || '').toLowerCase() === email)) {
      return res.status(409).json({ error: 'An account with this email is already registered. Please log in.' });
    }
    if (mobileHint) {
      if (!/^\d{10}$/.test(mobileHint)) {
        return res.status(400).json({ error: 'Enter a valid 10-digit mobile number or leave it blank.' });
      }
      if ((db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === mobileHint && u.restId !== 'PLATFORM')) {
        return res.status(409).json({ error: 'This mobile number is already registered with another outlet.' });
      }
    }
  } else if (purpose === 'profile_email_change') {
    const authHeader = String(req.headers.authorization || '');
    const rawTok = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!rawTok) return res.status(401).json({ error: 'Authentication required to change registered email.' });
    try {
      const dec = jwt.verify(rawTok, JWT_SECRET);
      if (!dec || dec.tokenScope === 'CUSTOMER' || dec.role === 'Superadmin') {
        return res.status(403).json({ error: 'Invalid session for restaurant profile email change.' });
      }
      if ((db.staff || []).some(u => String(u.email || '').toLowerCase() === email && u.restId !== dec.restId)) {
        return res.status(409).json({ error: 'This email address is already in use by another account.' });
      }
    } catch {
      return res.status(401).json({ error: 'Session expired. Please login again.' });
    }
  }

  const otpKey = `${purpose}:${email}`;
  const existing = emailOtpStore.get(otpKey);
  const now = Date.now();
  if (existing && existing.sentAt && (now - existing.sentAt) < 30000) {
    const retryAfterSec = Math.ceil((30000 - (now - existing.sentAt)) / 1000);
    return res.status(429).json({
      error: `Please wait ${retryAfterSec}s before requesting another verification code.`,
      retryAfterSec
    });
  }

  const code = String(crypto.randomInt(100000, 999999));
  emailOtpStore.set(otpKey, { code, sentAt: now, expiresAt: now + 10 * 60 * 1000, purpose });
  if (purpose === 'login') {
    emailOtpStore.set(email, { code, sentAt: now, expiresAt: now + 10 * 60 * 1000, purpose: 'login' });
  }
  const slot = Math.floor(now / 30000);
  if (getMailTransporter('partner')) {
    const sent = await sendOfficialTemplateEmail(db, 'acc_email_verify', {
      to: email,
      channel: 'partner',
      dedupeKey: `otp:${purpose}:${email}:${slot}`,
      dedupeTtlMs: 30000,
      essentialFallback: true,
      vars: { otp_code: code, user_name: nameHint || 'Partner', restaurant_name: 'FitLite.Pro' },
      extra: {
        details: [['Verification Email', email], ['Purpose', purpose === 'signup' ? 'New Account Signup' : purpose === 'profile_email_change' ? 'Email Change Verification' : 'Account Login'], ['Valid For', '10 minutes']],
        footerNote: 'Never share this OTP with anyone — FitLite.Pro support never asks for OTPs.'
      }
    });
    if (!sent.sent && sent.reason !== 'DEDUPLICATED') {
      emailOtpStore.delete(otpKey);
      return res.status(500).json({ error: `Failed to send verification email: ${sent.reason}` });
    }
  } else if (process.env.NODE_ENV !== 'production') {
    console.log(`[FitLite Dev OTP] Code generated for ${email} (${purpose})`);
  }
  res.json({
    ok: true,
    from: SMTP_FROM,
    purpose,
    expiresInSec: 600,
    cooldownSec: 30,
    ...(process.env.NODE_ENV === 'test' && process.env.FITLITE_TEST_RETURN_OTP === '1' ? { testOtp: code } : {})
  });
});

app.post('/api/auth/verify-code', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const purpose = ['signup', 'profile_email_change', 'login'].includes(String(req.body?.purpose || '').trim())
    ? String(req.body.purpose).trim()
    : 'login';
  if (!email || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Valid email and 6-digit verification code are required.' });
  }
  const lockKey = `${req.ip}:${purpose}:${email}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  const otpKey = `${purpose}:${email}`;
  const rec = emailOtpStore.get(otpKey) || (purpose === 'login' ? emailOtpStore.get(email) : null);
  if (!rec || Date.now() > rec.expiresAt || rec.code !== code) {
    recordLoginFail(lockKey);
    return res.status(401).json({ error: 'Invalid or expired verification code' });
  }
  emailOtpStore.delete(otpKey);
  if (purpose === 'login') emailOtpStore.delete(email);
  clearLoginFail(lockKey);

  const db = readDb();
  if (purpose === 'login') {
    const failedOtpUser = (db.staff || []).find(u => u && String(u.email || '').toLowerCase() === email);
    if (failedOtpUser && failedOtpUser.restId && failedOtpUser.restId !== 'PLATFORM') {
      const restFail = (db.restaurants || []).find(r => r.id === failedOtpUser.restId);
      if (restFail && (!rec || Date.now() > rec.expiresAt || rec.code !== code)) {
        evaluateLoginSecurityRisk(db, restFail, req, 'failed_otp', { email });
      }
    }
  }
  if (purpose === 'signup' || purpose === 'profile_email_change') {
    const verifiedAt = new Date().toISOString();
    const verificationToken = jwt.sign(
      { purpose: `${purpose}_verified`, email, jti: crypto.randomUUID(), verifiedAt },
      JWT_SECRET,
      { expiresIn: '30m' }
    );
    sendOfficialTemplateEmail(db, 'acc_email_verified', {
      to: email,
      dedupeKey: `email_verified:${purpose}:${email}:${getIstDateStr()}`,
      dedupeTtlMs: 86400000,
      vars: { user_name: 'Partner', restaurant_name: 'FitLite.Pro' }
    }).catch(() => {});
    return res.json({ ok: true, verified: true, purpose, email, verifiedAt, verificationToken });
  }

  const user = (db.staff || []).find(u => u && String(u.email || '').toLowerCase() === email);
  if (!user) {
    return res.status(401).json({ error: 'No registered account found for this email. Please sign up first.' });
  }
  if (user.role === 'Superadmin' || user.role === 'PlatformTeam' || user.restId === 'PLATFORM') {
    return res.status(403).json({ error: 'Admin portal accounts must sign in with password.' });
  }
  if (['On Hold', 'Inactive', 'Suspended', 'Banned', 'Removed'].includes(user.status || user.accountStatus)) {
    return res.status(403).json({ error: `Account is currently ${user.status || user.accountStatus}. Contact administrator.` });
  }
  if (user.restId && !isRestaurantActive(user.restId)) {
    return res.status(401).json({ error: 'This restaurant account has been deleted. You can sign up again anytime.', code: 'ACCOUNT_DELETED' });
  }
  const restObj = (db.restaurants || []).find(r => r.id === user.restId);
  if (!restObj) return res.status(404).json({ error: 'Restaurant not found for this account.' });
  evaluateLoginSecurityRisk(db, restObj, req, 'login_success', { method: 'otp', email });
  sendOfficialTemplateEmail(db, 'acc_email_verified', {
    to: email,
    dedupeKey: `email_verified:${email}:${getIstDateStr()}`,
    dedupeTtlMs: 86400000,
    vars: { user_name: user.name || 'Partner', restaurant_name: restObj?.name || 'Your Restaurant' }
  }).catch(() => {});
  const token = jwt.sign({ id: user.id, restId: user.restId, email, role: user.role, name: user.name, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: '7d' });
  issueSessionCookies(req, res, token, false);
  res.json({ token, user: { id: user.id, restId: user.restId, name: user.name, email, role: user.role } });
});


app.post('/api/auth/signup', async (req, res) => {
  const signupRl = checkIpRateLimit('auth_signup', req, 10, 15 * 60 * 1000);
  if (!signupRl.ok) {
    return res.status(429).json({ error: `Too many signup attempts. Try again in ${signupRl.retryAfterSec}s.` });
  }
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 140);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 140);
  const password = String(b.password || '').trim();
  const cleanMobile = String(b.mobile || '').replace(/\D/g, '');
  const city = String(b.city || 'Pune').trim().slice(0, 80) || 'Pune';
  const address = String(b.address || '').trim().slice(0, 300);
  const gstin = String(b.gstin || '').trim().slice(0, 40);
  const upiId = String(b.upiId || '').trim().slice(0, 120);
  const taxMode = SAFE_TAX_MODES.has(String(b.taxMode || '')) ? String(b.taxMode) : 'GST_5';
  const customGstRate = Number.isFinite(Number(b.customGstRate)) ? Math.min(40, Math.max(0, Number(b.customGstRate))) : 5;
  const clientRequestId = String(b.clientRequestId || '').trim().slice(0, 100);
  const verificationToken = String(b.verificationToken || '').trim();
  const termsAccepted = b.termsAccepted !== false;

  if (!termsAccepted) {
    return res.status(400).json({ error: 'Please agree to the Terms & Conditions and Privacy Policy.' });
  }
  if (!name || name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 6 || password.length > 128) {
    return res.status(400).json({ error: 'Restaurant name (min 2 chars), valid email, and password (min 6 chars) are required.' });
  }
  if (cleanMobile && !/^\d{10}$/.test(cleanMobile)) {
    return res.status(400).json({ error: 'Contact mobile must be 10 digits or left blank.' });
  }
  if (upiId && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(upiId)) {
    return res.status(400).json({ error: 'Enter a valid UPI ID (e.g., outlet@okaxis) or leave it blank.' });
  }

  let verifiedAt = null;
  if (!verificationToken) {
    return res.status(403).json({ error: 'Email verification is required before creating your restaurant account.' });
  }
  try {
    const vDec = jwt.verify(verificationToken, JWT_SECRET);
    if (!vDec || vDec.purpose !== 'signup_verified' || String(vDec.email || '').toLowerCase() !== email) {
      return res.status(403).json({ error: 'Email verification token does not match this registration email.' });
    }
    verifiedAt = vDec.verifiedAt || new Date().toISOString();
  } catch {
    return res.status(403).json({ error: 'Email verification expired or invalid. Please verify your email code again.' });
  }

  const lockKey = 'signup_provision';
  let lock = await acquireDistributedLock(lockKey, 20000, { email, clientRequestId });
  if (!lock?.acquired) {
    await new Promise(r => setTimeout(r, 350));
    lock = await acquireDistributedLock(lockKey, 20000, { email, clientRequestId });
  }
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Another registration is finishing right now. Please click Retry.', retryable: true });
  }

  const steps = [
    { key: 'account_verification', label: 'Account verification', status: 'Pending' },
    { key: 'restaurant_id', label: 'Restaurant ID generation', status: 'Pending' },
    { key: 'profile_creation', label: 'Restaurant profile creation', status: 'Pending' },
    { key: 'workspace_init', label: 'Workspace initialization', status: 'Pending' },
    { key: 'subscription_config', label: 'Existing subscription configuration', status: 'Pending' },
    { key: 'dashboard_prep', label: 'Dashboard preparation', status: 'Pending' }
  ];
  const markStep = (key, status, detail = '') => {
    const s = steps.find(x => x.key === key);
    if (s) { s.status = status; if (detail) s.detail = detail; }
  };

  try {
    const db = readDb();

    // Idempotent resume if user retried/refreshed with same clientRequestId & email
    if (clientRequestId) {
      const existingRest = (db.restaurants || []).find(r => r.signupRequestId === clientRequestId && String(r.email || '').toLowerCase() === email);
      if (existingRest) {
        const existingOwner = (db.staff || []).find(u => u.restId === existingRest.id && u.role === 'Restaurant Owner');
        if (existingOwner) {
          steps.forEach(s => { s.status = 'Completed'; });
          const token = jwt.sign(
            { id: existingOwner.id, restId: existingRest.id, email, mobile: existingOwner.mobile || '', role: existingOwner.role, name: existingOwner.name, plan: existingRest.subscription?.planId || 'FREE' },
            JWT_SECRET,
            { expiresIn: '7d' }
          );
          return res.json({
            ok: true,
            idempotent: true,
            token,
            user: { id: existingOwner.id, restId: existingRest.id, name: existingOwner.name, email, mobile: existingOwner.mobile || '', role: existingOwner.role },
            restaurant: getSafeRestaurantPayload(existingRest, db),
            steps
          });
        }
      }
    }

    if ((db.staff || []).some(u => String(u.email || '').toLowerCase() === email)) {
      markStep('account_verification', 'Failed', 'Email already registered');
      return res.status(409).json({ error: 'Email already registered.', steps });
    }
    if (cleanMobile && (db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === cleanMobile && u.restId !== 'PLATFORM')) {
      markStep('account_verification', 'Failed', 'Mobile already registered');
      return res.status(409).json({ error: 'This mobile number is already registered with another outlet.', steps });
    }
    markStep('account_verification', 'Completed', 'Email OTP verified');

    const restId = generateUniqueRestaurantId(db);
    markStep('restaurant_id', 'Completed', restId);

    const now = new Date().toISOString();
    const istToday = getIstDateStr();
    const newRest = {
      id: restId,
      name,
      city,
      address,
      mapsLink: '',
      mobile: cleanMobile,
      email,
      gstin,
      upiId,
      logoDataUrl: '',
      kycStatus: gstin ? 'Pending' : 'Pending',
      verificationStatus: 'Verified',
      emailVerifiedAt: verifiedAt,
      setupStatus: 'Setup Completed',
      signupRequestId: clientRequestId || undefined,
      status: 'Active',
      billingType: 'Prepaid',
      payStatus: 'Free',
      dueAmount: 0,
      plan: 'FREE',
      syncVersion: 1,
      createdAt: now,
      updatedAt: now,
      subscription: {
        planId: 'FREE',
        status: 'ACTIVE',
        billingCycle: 'monthly',
        activatedAt: now,
        expiresAt: null,
        graceUntil: null,
        trialStartedAt: now,
        trialExpiresAt: new Date(Date.now() + ent.TRIAL_DURATION_MS).toISOString()
      },
      usage: { completedVisits: 0, reservedVisits: 0, cycleStart: istToday, monthKey: istToday.slice(0, 7) },
      customLimits: {},
      restrictions: {},
      overrides: {},
      activeAddons: [],
      taxMode,
      customGstRate,
      billTheme: 'minimal',
      menu: [],
      tables: buildDefaultTables(),
      waitlist: [],
      billHistory: [],
      onlineOrders: [],
      inventory: [],
      onboardingCompleted: false
    };
    newRest.storeConfig = defaultStoreConfig(newRest);
    clearOwnerSupportPassword(newRest);
    const owner = {
      id: 'u-' + Date.now() + '-' + crypto.randomInt(100, 999),
      restId,
      name: `${name} Owner`,
      email,
      mobile: cleanMobile,
      mpinHash: bcrypt.hashSync(password, 10),
      role: 'Restaurant Owner',
      salary: 0,
      daysPresent: 0,
      leaves: 0,
      inTime: '—',
      outTime: '—',
      onDuty: false,
      status: 'Active',
      createdAt: now
    };
    markStep('profile_creation', 'Completed', name);
    markStep('workspace_init', 'Completed', 'Tables & POS initialized');
    markStep('subscription_config', 'Completed', '7-Day Free Trial (₹0)');

    db.restaurants.unshift(newRest);
    db.staff.push(owner);
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: now,
      actor: email,
      action: `Self-registered outlet ${name} (${restId}) · Verified & Setup Completed`
    });
    writeDb(db);
    await flushPersistence();
    markStep('dashboard_prep', 'Completed', 'Workspace persisted & ready');

    io.to('superadmin').emit('restaurant_updated', {
      restId,
      action: 'registered',
      name,
      planId: 'FREE',
      setupStatus: 'Setup Completed',
      verificationStatus: 'Verified',
      updatedAt: now,
      source: 'self_signup'
    });

    sendOfficialTemplateEmail(db, 'acc_welcome', {
      to: email,
      channel: 'customer',
      dedupeKey: `welcome:${restId}:${email}`,
      vars: { user_name: owner.name, restaurant_name: name, restaurant_id: restId },
      extra: {
        details: [
          ['Restaurant', name],
          ['Outlet ID', restId],
          ['Registered Email', email],
          ['Current Plan', '7-Day Free Trial (₹0 — Upgrade before 7 days to keep data)'],
          ['POS Portal', (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '')],
          ['Staff App Link', `${(process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '')}/staff`]
        ]
      }
    }).catch(() => {});

    const token = jwt.sign(
      { id: owner.id, restId, email, mobile: cleanMobile, role: owner.role, name: owner.name, plan: 'FREE' },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    issueSessionCookies(req, res, token, false);
    res.json({
      ok: true,
      token,
      user: { id: owner.id, restId, name: owner.name, email, mobile: cleanMobile, role: owner.role },
      restaurant: getSafeRestaurantPayload(newRest, db),
      steps
    });
  } finally {
    await releaseDistributedLock(lockKey, lock.lockToken);
  }
});

function findStaffCandidatesByIdentifier(staffList, rawIdent, restaurantsList) {
  const cleanLower = String(rawIdent || '').trim().toLowerCase();
  const cleanDigits = cleanLower.replace(/\D/g, '');
  if (!cleanLower && !cleanDigits) return [];
  let matchedRestIdByAccount = '';
  if (Array.isArray(restaurantsList) && /^(?:fl-)?\d{6,7}$/i.test(cleanLower)) {
    const digitsOnly = cleanLower.replace(/^fl-/i, '');
    const rMatch = restaurantsList.find(r =>
      r && (
        String(r.id || '').toLowerCase() === `fl-${digitsOnly}` ||
        String(r.id || '').toLowerCase() === cleanLower ||
        (Array.isArray(r.legacyIds) && r.legacyIds.some(lid => String(lid || '').toLowerCase() === cleanLower))
      )
    );
    if (rMatch) matchedRestIdByAccount = rMatch.id;
  }
  return (staffList || []).filter(u => {
    const emailMatch = String(u.email || '').trim().toLowerCase() === cleanLower && cleanLower.length > 0;
    const mobDigits = String(u.mobile || '').replace(/\D/g, '');
    const mobileMatch = cleanDigits.length >= 10 && mobDigits === cleanDigits;
    const empIdMatch = cleanLower.length > 0 && (
      String(u.empId || '').trim().toLowerCase() === cleanLower ||
      String(u.id || '').trim().toLowerCase() === cleanLower
    );
    const restAccountMatch = Boolean(matchedRestIdByAccount && u.restId === matchedRestIdByAccount && u.role === 'Restaurant Owner');
    return emailMatch || mobileMatch || empIdMatch || restAccountMatch;
  });
}

function verifyStaffCredential(u, cleanPin) {
  if (!u || !cleanPin) return false;
  if (u.mpinHash) {
    if (!bcrypt.compareSync(cleanPin, u.mpinHash)) return false;
    if (u.mpin !== undefined) {
      delete u.mpin;
      u._credentialMigrated = true;
    }
    return true;
  }
  if (u.mpin && String(u.mpin) === cleanPin) {
    u.mpinHash = bcrypt.hashSync(cleanPin, 10);
    delete u.mpin;
    u._credentialMigrated = true;
    return true;
  }
  return false;
}

app.post('/api/auth/login', (req, res) => {
  const cleanMob = String(req.body?.identifier || req.body?.email || req.body?.mobile || req.body?.staffId || '').trim().toLowerCase();
  const cleanPin = String(req.body?.password || req.body?.mpin || '').trim();
  const isEmailLogin = Boolean(cleanMob.includes('@') || req.body?.email !== undefined);
  const lockKey = `${req.ip}:${cleanMob}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  if (!cleanMob || cleanPin.length < 4) {
    recordLoginFail(lockKey);
    return res.status(400).json({
      error: !cleanMob ? 'Please enter your email or ID.' : 'Password must be at least 4 characters.',
      field: !cleanMob ? 'email' : 'password'
    });
  }
  const db = readDb();
  const candidates = findStaffCandidatesByIdentifier(db.staff, cleanMob, db.restaurants);
  if (!candidates.length) {
    recordLoginFail(lockKey);
    return res.status(401).json({
      error: isEmailLogin ? 'No account found with this email address. Please check your email or Sign Up.' : 'Account not found. Please check your login details.',
      field: 'email'
    });
  }
  if (candidates.some(c => c.role === 'Superadmin' || c.role === 'PlatformTeam' || c.restId === 'PLATFORM') && !hasValidSaGateProof(req)) {
    return res.status(403).json({
      error: 'Enter the 6-digit Superadmin security access code before signing in.',
      code: 'SA_GATE_REQUIRED',
      field: 'gate'
    });
  }
  const user = candidates.find(c => verifyStaffCredential(c, cleanPin)) || candidates[0];
  if (!verifyStaffCredential(user, cleanPin)) {
    recordLoginFail(lockKey);
    if (user && user.restId && user.restId !== 'PLATFORM') {
      const restFail = (db.restaurants || []).find(r => r.id === user.restId);
      if (restFail) evaluateLoginSecurityRisk(db, restFail, req, 'failed_password', { identifier: cleanMob });
    }
    return res.status(401).json({
      error: 'Incorrect password. Please try again or click Forgot Password.',
      field: 'password'
    });
  }
  if (user.status === 'On Hold' || user.status === 'Inactive') return res.status(403).json({ accountStatus: 'SUSPENDED', error: `Account is currently ${user.status}. Contact administrator.` });
  let teamMemberRec = null;
  if (user.role === 'PlatformTeam') {
    teamMemberRec = findPlatformTeamMember(db, user);
    if (!teamMemberRec || teamMemberRec.status === 'Inactive') {
      return res.status(403).json({ error: 'Your company team account is inactive or removed. Contact Superadmin.' });
    }
  }
  clearLoginFail(lockKey);

  if (user.mustChangePassword) {
    const tempToken = jwt.sign(
      { id: user.id, restId: user.restId, role: user.role, tokenScope: 'FORCE_RESET', forceReset: true, jti: crypto.randomUUID() },
      JWT_SECRET,
      { expiresIn: '15m' }
    );
    const restObj = (db.restaurants || []).find(r => r.id === user.restId);
    return res.json({
      ok: true,
      mustChangePassword: true,
      isPlatformTeam: user.role === 'PlatformTeam',
      companyRole: teamMemberRec?.role || user.companyRole || '',
      tempToken,
      email: user.email || '',
      name: user.name || '',
      restaurantName: restObj?.name || 'FitLite.Pro Internal Team'
    });
  }

  let activePlanId = 'FREE';
  if (user.restId !== 'PLATFORM') {
    const rest = db.restaurants.find(r => r.id === user.restId);
    if (rest) {
      ent.ensureTrialMetadata(rest);
      if (ent.isFreeTrialExpired(rest)) {
        const expReason = 'Your 7-day Free Trial expired without upgrading and your trial account & data have been permanently erased from the system. You can create a new account anytime.';
        purgeRestaurantData(db, rest.id);
        db.auditLogs = db.auditLogs || [];
        db.auditLogs.unshift({
          time: new Date().toISOString(),
          actor: 'System Trial Expiry',
          action: `Permanently erased expired 7-day trial outlet ${rest.name} (${rest.id}) on login attempt`
        });
        writeDb(db);
        flushPersistence().catch(() => {});
        io.to('superadmin').emit('restaurant_updated', { restId: rest.id, action: 'deleted', name: rest.name, source: 'trial_expired_purge' });
        return res.status(401).json({ error: expReason, code: 'TRIAL_EXPIRED_DELETED' });
      }
      rest.lastLoginAt = new Date().toISOString();
      evaluateLoginSecurityRisk(db, rest, req, 'login_success', { method: 'password', actorId: user.id });
      const sub = ent.resolveActiveSubscription(rest);
      activePlanId = sub.planId || 'FREE';
      if (user.role === 'CA' && !ent.hasFeature(db, rest, 'caAccess').allowed) {
        return res.status(403).json({ error: 'CA login requires Growth, Pro Hotel, or Enterprise plan.' });
      }
      if (['Counter Manager', 'Waiter', 'Staff'].includes(user.role) && !ent.hasFeature(db, rest, 'staffManagement').allowed) {
        return res.status(403).json({ error: 'Staff login requires Starter plan or higher.' });
      }
      writeDb(db);
      io.to('superadmin').emit('state:updated', {
        restId: rest.id,
        action: 'user_login',
        actor: user.name || user.role,
        updatedAt: rest.lastLoginAt
      });
    }
  } else if (teamMemberRec) {
    teamMemberRec.lastActive = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) + ' Today';
    delete user._credentialMigrated;
    writeDb(db);
  } else if (user._credentialMigrated) {
    delete user._credentialMigrated;
    writeDb(db);
  }
  const tokenPayload = {
    id: user.id,
    restId: user.restId,
    email: user.email || '',
    mobile: user.mobile || '',
    role: user.role,
    name: user.name,
    plan: activePlanId,
    jti: crypto.randomUUID()
  };
  if (req.body?.deviceId) {
    tokenPayload.deviceId = String(req.body.deviceId).trim().slice(0, 80);
  }
  if (teamMemberRec) {
    tokenPayload.teamMemberId = teamMemberRec.id;
    tokenPayload.companyRole = teamMemberRec.role;
    tokenPayload.permissions = teamMemberRec.permissions || {};
  }
  const token = jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '7d' });
  issueSessionCookies(req, res, token, user.role === 'Superadmin' || user.role === 'PlatformTeam');
  const restObj = user.restId !== 'PLATFORM' ? (db.restaurants || []).find(r => r.id === user.restId) : null;
  res.json({
    token,
    user: {
      id: user.id,
      empId: user.empId || user.id,
      restId: user.restId,
      name: user.name,
      email: user.email || '',
      mobile: user.mobile || '',
      role: user.role,
      department: user.department || '',
      shift: user.shift || '',
      salary: Number(user.salary || 0),
      salaryType: user.salaryType || 'Monthly',
      joiningDate: user.joiningDate || '',
      bankHolder: user.bankHolder || '',
      bankName: user.bankName || '',
      bankAcc: user.bankAcc || '',
      ifsc: user.ifsc || '',
      upiId: user.upiId || '',
      address: user.address || '',
      onDuty: Boolean(user.onDuty),
      inTime: user.inTime || '—',
      outTime: user.outTime || '—',
      daysPresent: Number(user.daysPresent || 0),
      attendanceLogs: user.attendanceLogs || {},
      companyRole: teamMemberRec?.role || undefined,
      teamMemberId: teamMemberRec?.id || undefined,
      permissions: teamMemberRec?.permissions || user.customPerms || user.permissions || undefined
    },
    restaurant: restObj ? {
      id: restObj.id,
      name: restObj.name,
      status: restObj.status || 'Active',
      email: restObj.email || '',
      mobile: restObj.mobile || '',
      plan: activePlanId,
      subscription: restObj.subscription,
      overrides: restObj.overrides || {},
      restrictions: restObj.restrictions || {},
      customLimits: restObj.customLimits || {},
      activeVersion: restObj.activeVersion || 'v2.0.0'
    } : null
  });
});

function disconnectRevokedSockets(restId, predicate, payload) {
  try {
    if (!io?.sockets?.sockets) return;
    for (const [, s] of io.sockets.sockets) {
      try {
        if (!s || !s.user) continue;
        if (restId && s.user.restId !== restId) continue;
        if (predicate(s.user)) {
          try { s.emit('device_revoked', payload || { restId, reason: 'Session revoked' }); } catch (_) {}
          setTimeout(() => { try { s.disconnect(true); } catch (_) {} }, 120);
        }
      } catch (_) {}
    }
  } catch (_) {}
}

app.post('/api/auth/logout', async (req, res) => {
  try {
    const { token } = extractAuthCredential(req);
    if (token) {
      const dec = jwt.verify(token, JWT_SECRET);
      if (dec?.jti) {
        revokedSessionJtis.set(dec.jti, dec.exp ? dec.exp * 1000 : Date.now() + 7 * 86400000);
      }
      if (dec?.deviceId) {
        const db = readDb();
        const dev = (db.linkedDevices || []).find(d => d && d.id === dec.deviceId && d.restId === dec.restId);
        if (dev && dev.status === 'Active') {
          dev.status = 'Revoked';
          dev.revokedAt = new Date().toISOString();
          writeDb(db);
          await flushPersistence().catch(() => {});
        }
        const revPayload = { deviceId: dec.deviceId, restId: dec.restId, reason: 'Device signed out' };
        io.to(`rest_${dec.restId}`).emit('device_revoked', revPayload);
        io.to(`rest_${dec.restId}`).emit('linked_devices_updated', { restId: dec.restId });
        disconnectRevokedSockets(dec.restId, (u) => u?.deviceId === dec.deviceId, revPayload);
      } else if (dec?.id && dec?.restId) {
        // Primary mobile/web session logged out -> immediately revoke all QR-linked desktop sessions
        const db = readDb();
        const nowIso = new Date().toISOString();
        const revokedIds = [];
        for (const d of (db.linkedDevices || [])) {
          if (d && d.restId === dec.restId && d.status === 'Active' && (!d.userId || d.userId === dec.id)) {
            d.status = 'Revoked';
            d.revokedAt = nowIso;
            d.revokedBy = 'primary_logout';
            revokedIds.push(d.id);
          }
        }
        if (revokedIds.length) {
          writeDb(db);
          await flushPersistence().catch(() => {});
          const revPayload = {
            revokeUserId: dec.id,
            revokedIds,
            restId: dec.restId,
            reason: 'Primary mobile/web account logged out'
          };
          io.to(`rest_${dec.restId}`).emit('device_revoked', revPayload);
          io.to(`rest_${dec.restId}`).emit('linked_devices_updated', { restId: dec.restId });
          disconnectRevokedSockets(
            dec.restId,
            (u) => Boolean(u?.deviceId && (revokedIds.includes(u.deviceId) || u.id === dec.id)),
            revPayload
          );
        }
      }
    }
  } catch (_) {}
  clearSessionCookies(req, res);
  res.json({ ok: true });
});

// 2. Tenant State + Computed Entitlements
app.get('/api/state', authMiddleware, (req, res) => {
  const db = readDb();
  if (hasSaPortalAccess(req.user, db, Object.keys(SA_MODULE_LABELS))) {
    const isMainSa = req.user.role === 'Superadmin';
    const teamMemberRec = !isMainSa ? findPlatformTeamMember(db, req.user) : null;
    const tPerms = teamMemberRec ? (teamMemberRec.permissions || {}) : {};
    const canOutlets = isMainSa || Boolean(tPerms.sa_restaurants || tPerms.superadmin);
    const canBilling = isMainSa || Boolean(tPerms.sa_transactions || tPerms.sa_plans);
    const canTickets = isMainSa || Boolean(tPerms.sa_support || tPerms.sa_help);
    const canTeam = isMainSa || Boolean(tPerms.sa_company_team);
    const mergedTkt = canTickets ? getCombinedSupportTickets(db) : [];
    const cfOrdersObj = canBilling && db.cashfreeOrders && typeof db.cashfreeOrders === 'object' ? db.cashfreeOrders : {};
    const restMap = new Map((db.restaurants || []).map(r => [r.id, r]));
    const cashfreeOrdersList = Object.values(cfOrdersObj)
      .filter(Boolean)
      .map(o => {
        const rr = restMap.get(o.restId);
        return {
          ...o,
          restName: o.restName || rr?.name || o.restId || 'Outlet'
        };
      })
      .sort((a, b) => new Date(b.paidAt || b.failedAt || b.createdAt || 0).getTime() - new Date(a.paidAt || a.failedAt || a.createdAt || 0).getTime());
    return res.json({
      restaurants: canOutlets ? (db.restaurants || []).map(r => getSafeRestaurantPayload(r, db, isMainSa || Boolean(tPerms.sa_restaurants))) : [],
      plansCatalog: ent.getPlanCatalog(db),
      addonsCatalog: ent.ADDONS,
      globalFeatures: db.globalFeatures,
      companyPayment: canBilling ? { name: db.companyPayment?.name || 'FitLite.Pro', upiId: (db.companyPayment?.upiId || '').trim() || 'sn.tyres@ptaxis', note: db.companyPayment?.note || '' } : {},
      legalSettings: db.legalSettings,
      paymentRequests: canBilling ? db.paymentRequests : [],
      cashfreeOrders: cashfreeOrdersList,
      receipts: canBilling ? db.receipts : [],
      auditLogs: (isMainSa || tPerms.sa_logs) ? db.auditLogs : [],
      supportTickets: mergedTkt,
      companyTeam: canTeam ? ensureCompanyTeamDb(db) : { members: [], tasks: [], activities: [] },
      smtpSettings: isMainSa ? getSafeSmtpSettings(db) : null,
      userPermissions: teamMemberRec ? tPerms : null,
      companyRole: teamMemberRec ? teamMemberRec.role : null
    });
  }
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found for this account' });
  const prevSubSnap = JSON.stringify({ p: rest.plan || null, s: rest.subscription || null });
  ent.resolveActiveSubscription(rest);
  if (ent.isFreeTrialExpired(rest)) {
    const expReason = '7-Day Free Trial expired without upgrade. Account & data permanently erased from the system.';
    purgeRestaurantData(db, rest.id);
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: new Date().toISOString(),
      actor: 'System Trial Expiry',
      action: `Permanently erased expired 7-day trial outlet ${rest.name} (${rest.id})`
    });
    writeDb(db);
    flushPersistence().catch(() => {});
    io.to(`rest_${rest.id}`).emit('restaurant_deleted', { restId: rest.id, name: rest.name, reason: expReason });
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, action: 'deleted', name: rest.name, source: 'trial_expired_purge' });
    return res.status(401).json({ error: expReason, code: 'TRIAL_EXPIRED_DELETED' });
  }
  if (JSON.stringify({ p: rest.plan || null, s: rest.subscription || null }) !== prevSubSnap) {
    writeDb(db);
  }
  const limits = ent.getEffectiveLimits(db, rest);
  const catalog = ent.getPlanCatalog(db);
  const todayIst = getIstDateStr();
  const visibleOffers = (db.offers || []).filter(o => {
    if (!o || o.active === false) return false;
    if (isOfferExpired(o, todayIst)) return false;
    if (o.maxUses && Number(o.claimsCount || 0) >= Number(o.maxUses)) return false;
    if (Array.isArray(o.redeemedByRestIds) && o.redeemedByRestIds.includes(rest.id)) return false;
    if (rest.pendingOfferCode && String(o.code || '').toUpperCase() === String(rest.pendingOfferCode || '').toUpperCase()) return true;
    const oAud = String(o.audience || 'ALL').toUpperCase();
    const restEmailLow = String(rest.email || '').trim().toLowerCase();
    if (oAud === 'CUSTOM') {
      const tEmails = Array.isArray(o.targetEmails) ? o.targetEmails.map(e => String(e).trim().toLowerCase()) : [];
      const tIds = Array.isArray(o.targetRestIds) ? o.targetRestIds : [];
      if (tIds.includes(rest.id) || (restEmailLow && tEmails.includes(restEmailLow))) return true;
      return false;
    }
    const rPlan = String(rest.subscription?.planId || rest.plan || 'FREE').toUpperCase();
    if (oAud === 'FREE' && rPlan !== 'FREE') return false;
    if (oAud === 'PAID' && rPlan === 'FREE') return false;
    return true;
  });
  res.json({
    serverNowMs: Date.now(),
    restaurant: getSafeRestaurantPayload(rest, db),
    syncVersion: Number(rest.syncVersion || 1),
    staff: (db.staff || []).filter(s => s.restId === rest.id).map(s => {
      const { mpinHash, passwordHash, mpin, ...safe } = s;
      return safe;
    }),
    limits,
    plansCatalog: catalog,
    addonsCatalog: ent.ADDONS,
    globalFeatures: db.globalFeatures,
    companyPayment: { name: db.companyPayment?.name || 'FitLite.Pro', upiId: (db.companyPayment?.upiId || '').trim() || 'sn.tyres@ptaxis', note: db.companyPayment?.note || '' },
    legalSettings: db.legalSettings,
    paymentRequests: db.paymentRequests.filter(p => p.restId === rest.id),
    receipts: db.receipts.filter(r => r.restId === rest.id),
    notifications: db.notifications.filter(n => n.restId === rest.id),
    activeOffers: visibleOffers,
    pendingOfferCode: rest.pendingOfferCode || null,
    leaveRequests: (db.leaveRequests || []).filter(l => l.restId === rest.id),
    supportTickets: (db.supportTickets || []).filter(t => t.restId === rest.id),
    linkedDevices: (db.linkedDevices || []).filter(d => d.restId === rest.id && d.status === 'Active'),
    waStatus: waManager.getStatus(rest.id),
    maintenanceAlerts: (db.maintenanceSchedules || []).filter(m => m.status === 'Active' || (m.dashboardBanner && m.status === 'Upcoming'))
  });
});

// 2b. Secured Real-Time Restaurant State Sync (Strict Allowlist + Optimistic Concurrency + Staff Attendance Isolation)
const SAFE_SYNC_STAFF_ROLES = new Set(['Manager', 'Counter Manager', 'Waiter', 'Chef', 'Cashier', 'Kitchen Staff', 'Cleaner', 'Custom Role', 'Staff', 'CA']);
const SAFE_TAX_MODES = new Set(['GST_5', 'GST_12', 'GST_18', 'NON_GST', 'CUSTOM']);
const OWNER_MANAGER_ROLES = new Set(['Restaurant Owner', 'Owner', 'Co-Founder', 'Counter Manager', 'Manager', 'Admin']);

const _ipRateMap = new Map();
function checkIpRateLimit(bucket, req, maxHits, windowMs) {
  const ip = String(req.ip || req.socket?.remoteAddress || 'anon').slice(0, 64);
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  let rec = _ipRateMap.get(key);
  if (!rec || now >= rec.resetAt) {
    rec = { count: 0, resetAt: now + windowMs };
  }
  rec.count += 1;
  _ipRateMap.set(key, rec);
  if (rec.count > maxHits) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
  }
  return { ok: true };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _ipRateMap.entries()) {
    if (now >= v.resetAt) _ipRateMap.delete(k);
  }
}, 60000).unref();

function escapeCsvCell(val) {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
  return `"${str.replace(/"/g, '""')}"`;
}

app.put('/api/restaurant/sync', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.role === 'PlatformTeam' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  const restLockKey = `rest_sync:${req.user.restId}`;
  const lock = await acquireDistributedLock(restLockKey, 15000, { op: 'sync' });
  if (!lock?.acquired) {
    return res.status(409).json({
      error: 'SYNC_LOCKED',
      message: 'Another save is currently in progress. Please retry shortly.'
    });
  }
  try {
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
    if (rest.status === 'Banned' || rest.status === 'Suspended') {
      return res.status(403).json({ accountStatus: rest.status === 'Banned' ? 'BLOCKED' : 'SUSPENDED', error: 'Restaurant account is suspended' });
    }
    const actorRec = (db.staff || []).find(s => s.id === req.user.id && s.restId === rest.id);
    const actorPerms = actorRec?.customPerms || actorRec?.permissions || {};
    const isOwnerOrMgr = OWNER_MANAGER_ROLES.has(req.user.role) && !(req.user.role === 'Co-Founder' && actorPerms.settings === false);
    const canTablesSync = isOwnerOrMgr || Boolean(actorPerms.pos_counter || actorPerms.pos_tables || actorPerms.pos_manual || actorPerms.pos_orders || actorPerms.pos_pay);
    const canMenuSync = isOwnerOrMgr || Boolean(actorPerms.pos_menu_view || actorPerms.pos_menu_avail);
    const canBillsSync = isOwnerOrMgr || Boolean(actorPerms.pos_bills || actorPerms.pos_pay);

    const b = req.body || {};
    const curVer = Number(rest.syncVersion || 1);
    if (b.baseSyncVersion !== undefined && Number.isFinite(Number(b.baseSyncVersion))) {
      if (Number(b.baseSyncVersion) < curVer) {
        return res.status(409).json({
          error: 'STALE_SYNC_CONFLICT',
          message: 'Newer server state exists. Merging latest changes before syncing.',
          syncVersion: curVer,
          updatedAt: rest.updatedAt || null,
          restaurant: getSafeRestaurantPayload(rest, db)
        });
      }
    } else if (b.baseUpdatedAt && rest.updatedAt) {
      const baseTs = Date.parse(String(b.baseUpdatedAt));
      const curTs = Date.parse(String(rest.updatedAt));
      if (Number.isFinite(baseTs) && Number.isFinite(curTs) && baseTs < curTs) {
        return res.status(409).json({
          error: 'STALE_SYNC_CONFLICT',
          message: 'Concurrent update detected from another session.',
          syncVersion: curVer,
          updatedAt: rest.updatedAt,
          restaurant: getSafeRestaurantPayload(rest, db)
        });
      }
    }

    if (Array.isArray(b.menu) && canMenuSync) {
      rest.menu = b.menu.slice(0, 2000).map((m, idx) => ({
        id: String(m?.id || ('m_' + idx)).slice(0, 80),
        name: String(m?.name || 'Item').trim().slice(0, 140),
        cat: String(m?.cat || 'Main').trim().slice(0, 60),
        price: Math.max(0, Number(m?.price || 0)),
        veg: m?.veg !== false,
        available: m?.available !== false,
        desc: String(m?.desc || '').slice(0, 300),
        imageUrl: typeof m?.imageUrl === 'string' ? m.imageUrl.slice(0, 200000) : ''
      }));
    }
    if (Array.isArray(b.menuCategories) && canMenuSync) {
      rest.menuCategories = b.menuCategories.slice(0, 100).map(c => String(c || '').trim().slice(0, 60)).filter(Boolean);
    }
    if (b.tables && typeof b.tables === 'object' && !Array.isArray(b.tables) && Object.keys(b.tables).length > 0 && Object.keys(b.tables).length <= 200 && canTablesSync) {
      rest.tables = b.tables;
    }
    if (Array.isArray(b.billHistory) && canBillsSync) {
      const existingBills = Array.isArray(rest.billHistory) ? rest.billHistory : [];
      const incomingIds = new Set(b.billHistory.map(x => x?.id).filter(Boolean));
      const merged = isOwnerOrMgr
        ? [
            ...b.billHistory.slice(0, 2000),
            ...existingBills.filter(eb => eb?.id && !incomingIds.has(eb.id))
          ].slice(0, 2000)
        : [
            ...existingBills,
            ...b.billHistory.slice(0, 50).filter(nb => nb?.id && !existingBills.some(eb => eb?.id === nb.id))
          ].slice(0, 2000);
      rest.billHistory = merged;
    }
    if (Array.isArray(b.waitlist) && canTablesSync) rest.waitlist = b.waitlist.slice(0, 300);
    if (b.staffModule && typeof b.staffModule === 'object' && !Array.isArray(b.staffModule) && isOwnerOrMgr) {
      rest.staffModule = { ...(rest.staffModule || {}), ...b.staffModule };
    }
    if (Array.isArray(b.cashfreeLogs) && isOwnerOrMgr) rest.cashfreeLogs = b.cashfreeLogs.slice(0, 500);

    if (b.profile && typeof b.profile === 'object' && !Array.isArray(b.profile) && isOwnerOrMgr) {
      if (b.profile.restaurantName) rest.name = String(b.profile.restaurantName).trim().slice(0, 140);
      if (b.profile.city !== undefined) rest.city = String(b.profile.city || '').trim().slice(0, 80);
      if (b.profile.gstin !== undefined) rest.gstin = String(b.profile.gstin || '').trim().slice(0, 40);
      if (b.profile.address !== undefined) rest.address = String(b.profile.address || '').trim().slice(0, 300);
      if (b.profile.mapsLink !== undefined) rest.mapsLink = String(b.profile.mapsLink || '').trim().slice(0, 500);
      if (b.profile.upiId !== undefined) rest.upiId = String(b.profile.upiId || '').trim().slice(0, 120);
      if (b.profile.logoDataUrl !== undefined) rest.logoDataUrl = String(b.profile.logoDataUrl || '').slice(0, 350000);
      if (rest.storeConfig && typeof rest.storeConfig === 'object') {
        rest.storeConfig.storeName = rest.name;
        if (b.profile.address !== undefined) rest.storeConfig.address = rest.address;
        if (b.profile.logoDataUrl !== undefined) rest.storeConfig.logoUrl = rest.logoDataUrl;
      }
    }
    if (b.taxMode !== undefined && SAFE_TAX_MODES.has(String(b.taxMode)) && isOwnerOrMgr) rest.taxMode = String(b.taxMode);
    if (b.customGstRate !== undefined && Number.isFinite(Number(b.customGstRate)) && isOwnerOrMgr) {
      rest.customGstRate = Math.min(100, Math.max(0, Number(b.customGstRate)));
    }
    if (b.billTheme !== undefined && isOwnerOrMgr) rest.billTheme = String(b.billTheme).trim().slice(0, 40);

    // Strictly isolate /staff attendanceLogs & credential hashes from POS cloud sync; only managers/owners sync staff roster
    if (Array.isArray(b.staff) && ['Restaurant Owner', 'Manager', 'Counter Manager'].includes(req.user.role)) {
      const existingById = new Map((db.staff || []).filter(s => s.restId === rest.id).map(s => [s.id, s]));
      const otherStaff = (db.staff || []).filter(s => s.restId !== rest.id);
      const updatedRestStaff = b.staff.slice(0, 300).map((s, idx) => {
        const sid = String(s?.id || ('st_' + rest.id + '_' + idx)).slice(0, 80);
        const prev = existingById.get(sid);
        const requestedRole = String(s?.role || 'Staff').trim();
        const safeRole = prev?.role === 'Restaurant Owner'
          ? 'Restaurant Owner'
          : (SAFE_SYNC_STAFF_ROLES.has(requestedRole) ? requestedRole : (prev?.role || 'Staff'));
        const rawSecret = String(s?.newMpin || s?.mpin || s?.password || '').trim();
        const safePin = (!prev && rawSecret.length >= 4 && rawSecret.length <= 64)
          ? bcrypt.hashSync(rawSecret, 10)
          : (prev && (s?.newMpin || s?.password) && rawSecret.length >= 4 && rawSecret.length <= 64 ? bcrypt.hashSync(rawSecret, 10) : null);
        return {
          ...(prev || {}),
          id: sid,
          empId: String(s?.empId || prev?.empId || '').trim().slice(0, 40),
          restId: rest.id,
          name: String(s?.name || prev?.name || 'Staff Member').trim().slice(0, 120),
          mobile: String(s?.mobile ?? prev?.mobile ?? '').trim().slice(0, 20),
          email: String(s?.email ?? prev?.email ?? '').trim().toLowerCase().slice(0, 140),
          salary: Math.max(0, Number(s?.salary ?? prev?.salary ?? 0)),
          status: ['Active', 'On Hold', 'Inactive'].includes(String(s?.status || prev?.status || 'Active')) ? String(s?.status || prev?.status || 'Active') : 'Active',
          role: safeRole,
          daysPresent: prev ? prev.daysPresent : 0,
          leaves: prev ? prev.leaves : 0,
          inTime: prev ? prev.inTime : '—',
          outTime: prev ? prev.outTime : '—',
          onDuty: prev ? !!prev.onDuty : false,
          attendanceLogs: prev?.attendanceLogs || {},
          permissions: (s?.permissions && typeof s.permissions === 'object') ? s.permissions : prev?.permissions,
          customPerms: (s?.customPerms && typeof s.customPerms === 'object') ? s.customPerms : ((s?.permissions && typeof s.permissions === 'object') ? s.permissions : prev?.customPerms),
          department: s?.department ? String(s.department).slice(0, 80) : prev?.department,
          joiningDate: s?.joiningDate ? String(s.joiningDate).slice(0, 30) : prev?.joiningDate,
          employmentType: s?.employmentType ? String(s.employmentType).slice(0, 40) : prev?.employmentType,
          salaryType: s?.salaryType ? String(s.salaryType).slice(0, 30) : prev?.salaryType,
          bankHolder: s?.bankHolder !== undefined ? String(s.bankHolder).slice(0, 120) : prev?.bankHolder,
          bankName: s?.bankName !== undefined ? String(s.bankName).slice(0, 120) : prev?.bankName,
          bankAcc: s?.bankAcc !== undefined ? String(s.bankAcc).slice(0, 60) : prev?.bankAcc,
          ifsc: s?.ifsc !== undefined ? String(s.ifsc).slice(0, 30) : prev?.ifsc,
          upiId: s?.upiId !== undefined ? String(s.upiId).slice(0, 120) : prev?.upiId,
          address: s?.address !== undefined ? String(s.address).slice(0, 240) : prev?.address,
          dob: s?.dob !== undefined ? String(s.dob).slice(0, 30) : prev?.dob,
          shift: s?.shift ? String(s.shift).slice(0, 120) : prev?.shift,
          mpinHash: safePin || prev?.mpinHash || bcrypt.hashSync(String(crypto.randomInt(100000, 999999)), 10)
        };
      });
      // Always preserve the Restaurant Owner login record if not listed in b.staff
      for (const [id, prev] of existingById.entries()) {
        if (prev.role === 'Restaurant Owner' && !updatedRestStaff.some(u => u.id === id)) {
          updatedRestStaff.unshift(prev);
        }
      }
      db.staff = [...otherStaff, ...updatedRestStaff];
    }
    if (Array.isArray(b.leaveRequests) && ['Restaurant Owner', 'Manager', 'Counter Manager'].includes(req.user.role)) {
      const otherLeaves = (db.leaveRequests || []).filter(l => l && l.restId !== rest.id);
      const validStatuses = new Set(['Pending', 'Approved', 'Rejected']);
      const cleanLeaves = b.leaveRequests.slice(0, 300).map((l, idx) => ({
        id: String(l?.id || ('lv_' + rest.id + '_' + idx)).slice(0, 80),
        restId: rest.id,
        staffId: String(l?.staffId || '').slice(0, 80),
        empId: String(l?.empId || '').slice(0, 40),
        staffName: String(l?.staffName || 'Staff').slice(0, 120),
        type: String(l?.type || 'Casual Leave').slice(0, 60),
        date: String(l?.date || l?.fromDate || '').slice(0, 20),
        fromDate: String(l?.fromDate || l?.date || '').slice(0, 20),
        toDate: String(l?.toDate || l?.fromDate || l?.date || '').slice(0, 20),
        reason: String(l?.reason || '').slice(0, 300),
        status: validStatuses.has(String(l?.status || 'Pending')) ? String(l.status) : 'Pending',
        appliedAt: l?.appliedAt || new Date().toISOString()
      }));
      db.leaveRequests = [...otherLeaves, ...cleanLeaves];
    }

    rest.syncVersion = curVer + 1;
    rest.updatedAt = new Date().toISOString();
    writeDb(db);
    io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', {
      restId: rest.id,
      updatedAt: rest.updatedAt,
      syncVersion: rest.syncVersion,
      sourceClientId: b.clientId ? String(b.clientId).slice(0, 80) : null
    });
    res.json({ ok: true, updatedAt: rest.updatedAt, syncVersion: rest.syncVersion });
  } finally {
    if (lock?.acquired) await releaseDistributedLock(restLockKey, lock.lockToken);
  }
});

// Send staff welcome / login credentials email & sync login identity immediately
app.post('/api/restaurant/staff/send-welcome', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.role === 'PlatformTeam' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  if (!OWNER_MANAGER_ROLES.has(req.user.role)) {
    return res.status(403).json({ error: 'Only authorized restaurant managers can create or invite staff accounts.' });
  }
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  const name = String(b.name || 'Staff Member').trim().slice(0, 120);
  const empId = String(b.empId || '').trim().slice(0, 40);
  const staffId = String(b.staffId || ('st_' + Date.now())).trim().slice(0, 80);
  const mobile = String(b.mobile || '').replace(/\D/g, '').slice(0, 20);
  const role = SAFE_SYNC_STAFF_ROLES.has(String(b.role || '').trim()) ? String(b.role).trim() : 'Staff';
  const shift = String(b.shift || 'Morning Shift').trim().slice(0, 120);
  const secret = String(b.mpinOrPassword || b.mpin || b.password || '').trim();
  const isUpdate = Boolean(b.isUpdate);

  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });

  db.staff = db.staff || [];
  let rec = db.staff.find(u => u.restId === rest.id && (u.id === staffId || (empId && u.empId === empId)));
  const defaultHrOnlyPerms = { att_punch: true, att_selfie: true, att_qr: true, att_gps: true, att_correct: true, att_history: true, lv_apply: true, lv_cancel: true, lv_history: true, lv_balance: true, sal_view: true, sal_ot: true, sal_adv_view: true, sal_adv_req: true, sal_hist: true, sal_dl: true, sal_share: true, pf_photo: true, pf_personal: true, pf_bank: true, pf_upi: true, pf_mpin: true };
  const incomingPerms = (b.permissions && typeof b.permissions === 'object') ? b.permissions : undefined;
  if (!rec) {
    rec = {
      id: staffId,
      empId: empId || staffId,
      restId: rest.id,
      name,
      mobile,
      email,
      role,
      shift,
      department: String(b.department || '').slice(0, 80),
      salary: Number(b.salary || 0),
      salaryType: String(b.salaryType || 'Monthly').slice(0, 30),
      joiningDate: String(b.joiningDate || '').slice(0, 30),
      bankHolder: String(b.bankHolder || '').slice(0, 120),
      bankName: String(b.bankName || '').slice(0, 120),
      bankAcc: String(b.bankAcc || '').slice(0, 60),
      ifsc: String(b.ifsc || '').slice(0, 30),
      upiId: String(b.upiId || '').slice(0, 120),
      address: String(b.address || '').slice(0, 240),
      permissions: incomingPerms || defaultHrOnlyPerms,
      customPerms: incomingPerms || defaultHrOnlyPerms,
      status: 'Active',
      daysPresent: 0,
      leaves: 0,
      inTime: '—',
      outTime: '—',
      onDuty: false,
      attendanceLogs: {},
      mpinHash: secret.length >= 4 ? bcrypt.hashSync(secret, 10) : bcrypt.hashSync(String(crypto.randomInt(100000, 999999)), 10)
    };
    db.staff.push(rec);
  } else {
    rec.name = name || rec.name;
    if (empId) rec.empId = empId;
    if (mobile) rec.mobile = mobile;
    if (email) rec.email = email;
    if (role) rec.role = role;
    if (shift) rec.shift = shift;
    if (b.department) rec.department = String(b.department).slice(0, 80);
    if (b.salary !== undefined) rec.salary = Number(b.salary || 0);
    if (b.salaryType) rec.salaryType = String(b.salaryType).slice(0, 30);
    if (b.joiningDate) rec.joiningDate = String(b.joiningDate).slice(0, 30);
    if (b.bankHolder !== undefined) rec.bankHolder = String(b.bankHolder).slice(0, 120);
    if (b.bankName !== undefined) rec.bankName = String(b.bankName).slice(0, 120);
    if (b.bankAcc !== undefined) rec.bankAcc = String(b.bankAcc).slice(0, 60);
    if (b.ifsc !== undefined) rec.ifsc = String(b.ifsc).slice(0, 30);
    if (b.upiId !== undefined) rec.upiId = String(b.upiId).slice(0, 120);
    if (b.address !== undefined) rec.address = String(b.address).slice(0, 240);
    if (incomingPerms) { rec.permissions = incomingPerms; rec.customPerms = incomingPerms; }
    if (secret.length >= 4) rec.mpinHash = bcrypt.hashSync(secret, 10);
  }
  writeDb(db);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.json({ ok: true, emailed: false, reason: 'No valid email provided.' });
  }

  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const html = buildFitLiteEmailHtml({
    badge: isUpdate ? 'LOGIN UPDATED' : 'TEAM WELCOME',
    title: isUpdate ? `Updated Login Details — ${rest.name}` : `Welcome to ${rest.name}!`,
    greeting: `Hi ${name},`,
    subtitle: isUpdate
      ? `Your FitLite.Pro account login details for ${rest.name} have been updated.`
      : `Your restaurant manager created your FitLite.Pro account for ${rest.name}. You can sign in using your Staff ID, Mobile Number, or Email along with the password below.`,
    codeLabel: secret ? 'YOUR LOGIN PASSWORD / MPIN' : 'YOUR STAFF ID',
    codeBox: secret || empId || mobile,
    details: [
      ['Restaurant', rest.name],
      ['Staff ID', empId || staffId],
      ['Email', email],
      ['Mobile', mobile ? `+91 ${mobile}` : 'Not added'],
      ['Role', role],
      ['Shift', shift],
      ['Login Portal', baseUrl],
      ['Staff Attendance App', `${baseUrl}/staff`]
    ],
    ctaText: 'Open FitLite.Pro →',
    ctaUrl: baseUrl,
    footerNote: 'Keep your password / MPIN private. You can log in with your Staff ID, Mobile Number, or Email.'
  });
  const text = `Hi ${name},\n\nWelcome to ${rest.name}!\nStaff ID: ${empId || staffId}\nEmail: ${email}\nMobile: ${mobile}\n${secret ? `Password / MPIN: ${secret}\n` : ''}Role: ${role}\nSign in at ${baseUrl} (or ${baseUrl}/staff) using your Staff ID, Mobile Number, or Email.\n`;

  try {
    const mailRes = await sendPlatformEmail({
      to: email,
      channel: 'customer',
      subject: isUpdate ? `${rest.name} — Updated FitLite.Pro Login Details` : `Welcome to ${rest.name} — Your FitLite.Pro Login Credentials`,
      html,
      text
    });
    return res.json({ ok: true, emailed: Boolean(mailRes?.sent), error: mailRes?.sent ? undefined : (mailRes?.reason || 'SMTP unavailable') });
  } catch (err) {
    return res.json({ ok: true, emailed: false, reason: err?.message || 'Email send failed' });
  }
});

// Instant Staff Permissions Persistence (Owner/Manager toggles sync immediately to Staff App)
app.put('/api/restaurant/staff/permissions', authMiddleware, (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  if (!['Restaurant Owner', 'Counter Manager', 'Manager', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only authorized restaurant managers can update staff permissions.' });
  }
  const b = req.body || {};
  const staffId = String(b.staffId || '').trim();
  const empId = String(b.empId || '').trim();
  const nextPerms = (b.permissions && typeof b.permissions === 'object' && !Array.isArray(b.permissions)) ? b.permissions : null;
  if (!nextPerms || (!staffId && !empId)) {
    return res.status(400).json({ error: 'staffId/empId and permissions object are required.' });
  }
  const db = readDb();
  const rec = (db.staff || []).find(u => u.restId === req.user.restId && ((staffId && u.id === staffId) || (empId && u.empId === empId)));
  if (!rec) return res.status(404).json({ error: 'Staff member not found.' });
  rec.permissions = nextPerms;
  rec.customPerms = nextPerms;
  writeDb(db);
  io.to(`rest_${req.user.restId}`).to('superadmin').emit('state:updated', { restId: req.user.restId, updatedAt: new Date().toISOString(), staffPermissionsUpdated: rec.id });
  res.json({ ok: true, staffId: rec.id, permissions: rec.permissions });
});

// 1-Click Multi-Date & Multi-Staff Bulk Attendance Endpoint
app.post('/api/restaurant/staff/attendance-bulk', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  if (!['Restaurant Owner', 'Co-Founder', 'Counter Manager', 'Manager', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only authorized restaurant managers can mark bulk attendance.' });
  }
  const b = req.body || {};
  const rawStaffIds = Array.isArray(b.staffIds) ? b.staffIds.map(x => String(x || '').trim()).filter(Boolean) : [];
  const rawDates = Array.isArray(b.dates) ? [...new Set(b.dates.map(x => String(x || '').trim()).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].slice(0, 62) : [];
  const ALLOWED_STATUSES = new Set(['Present', 'Half Day', 'Absent', 'Paid Leave', 'Weekly Off', 'Holiday']);
  const status = ALLOWED_STATUSES.has(String(b.status || '')) ? String(b.status) : 'Present';
  const customInRaw = String(b.inTime || '').trim();
  const customOutRaw = String(b.outTime || '').trim();
  const note = String(b.note || 'Manager 1-click attendance').trim().slice(0, 120);

  if (!rawStaffIds.length || !rawDates.length) {
    return res.status(400).json({ error: 'Select at least one staff member and one date.' });
  }

  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });

  const todayIst = getIstDateStr(new Date());
  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  const updatedStaff = [];

  for (const sId of rawStaffIds) {
    const member = (db.staff || []).find(s => s.restId === req.user.restId && (s.id === sId || (s.empId && s.empId === sId)));
    if (!member) continue;
    member.attendanceLogs = member.attendanceLogs || {};
    const shiftWin = resolveStaffShiftWindow(rest, member);
    const inMinsParsed = parseClockToMins(customInRaw);
    const outMinsParsed = parseClockToMins(customOutRaw);

    for (const dt of rawDates) {
      let inTime = '—';
      let outTime = '—';
      let totalMs = 0;
      let lateMins = 0;
      let isLate = false;

      if (status === 'Present' || status === 'Half Day') {
        const effInMins = inMinsParsed !== null ? inMinsParsed : shiftWin.startMins;
        const defaultSpanMins = status === 'Half Day' ? Math.round((shiftWin.dutyHours * 60) / 2) : Math.round(shiftWin.dutyHours * 60);
        const effOutMins = outMinsParsed !== null ? outMinsParsed : ((effInMins + defaultSpanMins) % 1440);
        const spanMins = effOutMins > effInMins ? (effOutMins - effInMins) : (1440 - effInMins + effOutMins);
        totalMs = Math.max(0, spanMins * 60000);
        inTime = formatMinsTo12h(effInMins);
        outTime = formatMinsTo12h(effOutMins);
        let delay = effInMins - shiftWin.startMins;
        if (delay < -720) delay += 1440;
        if (delay > shiftWin.graceMins) {
          isLate = true;
          lateMins = delay;
        }
      } else if (status === 'Paid Leave' || status === 'Weekly Off' || status === 'Holiday') {
        totalMs = Math.round(shiftWin.dutyHours * 3600000);
        inTime = 'Paid Off';
        outTime = `${shiftWin.dutyHours}h`;
      } else {
        totalMs = 0;
        inTime = '—';
        outTime = '—';
      }

      member.attendanceLogs[dt] = {
        status,
        inTime,
        outTime,
        totalMs,
        workedMs: totalMs,
        scheduledStart: shiftWin.startStr,
        scheduledEnd: shiftWin.endStr,
        dutyHours: shiftWin.dutyHours,
        graceMins: shiftWin.graceMins,
        lateMins,
        isLate,
        method: rawDates.length > 1 ? 'Owner Multi-Date' : 'Owner Manual',
        note,
        markedBy: req.user.name || req.user.role || 'Manager',
        markedAt: nowIso
      };
      if (dt === todayIst) {
        member.onDuty = false;
        member.inTime = inTime;
        member.outTime = outTime;
      }
      updatedCount++;
    }

    recomputeMemberPresentCount(member, shiftWin);
    const { mpinHash, passwordHash, mpin, ...safe } = member;
    updatedStaff.push(safe);
  }

  if (updatedCount === 0) {
    return res.status(404).json({ error: 'No matching staff members found for this restaurant.' });
  }

  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = nowIso;
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${req.user.restId}`).emit('staff_attendance_updated', {
    restId: req.user.restId,
    bulk: true,
    dates: rawDates,
    staffIds: updatedStaff.map(x => x.id),
    status
  });
  io.to(`rest_${req.user.restId}`).emit('state:updated', { restId: req.user.restId, updatedAt: nowIso, syncVersion: rest.syncVersion });
  return res.json({ ok: true, updatedCount, dates: rawDates, status, staff: updatedStaff, syncVersion: rest.syncVersion });
});

// Dedicated Authorized Restaurant Profile Edit & Verified Contact Change
app.put('/api/restaurant/profile', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  if (!['Restaurant Owner', 'Co-Founder', 'Admin', 'Manager'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only authorized restaurant administrators can edit the restaurant profile.' });
  }
  const restLockKey = `rest_sync:${req.user.restId}`;
  const lock = await acquireDistributedLock(restLockKey, 15000, { op: 'profile_edit' });
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Another profile save is in progress. Please retry.' });
  }
  try {
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
    if (rest.status === 'Banned' || rest.status === 'Suspended') {
      return res.status(403).json({ accountStatus: rest.status === 'Banned' ? 'BLOCKED' : 'SUSPENDED', error: 'Restaurant account is suspended' });
    }
    const b = req.body || {};
    const nextName = String(b.restaurantName ?? b.name ?? '').trim().slice(0, 140);
    if (!nextName || nextName.length < 2) {
      return res.status(400).json({ error: 'Restaurant Name (minimum 2 characters) is required.' });
    }
    const nextCity = String(b.city ?? rest.city ?? 'Pune').trim().slice(0, 80) || 'Pune';
    const nextAddress = String(b.address ?? rest.address ?? '').trim().slice(0, 300);
    const nextGstin = String(b.gstin ?? rest.gstin ?? '').trim().toUpperCase().slice(0, 40);
    const nextMaps = String(b.mapsLink ?? rest.mapsLink ?? '').trim().slice(0, 500);
    const nextUpi = String(b.upiId ?? rest.upiId ?? '').trim().slice(0, 120);
    const nextMobileRaw = b.mobile !== undefined ? String(b.mobile).replace(/\D/g, '') : null;

    if (nextMaps && !/^https?:\/\/.+/i.test(nextMaps)) {
      return res.status(400).json({ error: 'Google Maps Link must start with http:// or https://.' });
    }
    if (nextUpi && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(nextUpi)) {
      return res.status(400).json({ error: 'Enter a valid UPI ID (e.g., outlet@okaxis) or leave blank.' });
    }
    if (nextMobileRaw !== null && nextMobileRaw !== '') {
      if (!/^\d{10}$/.test(nextMobileRaw)) {
        return res.status(400).json({ error: 'Contact mobile must be a valid 10-digit number.' });
      }
      if ((db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === nextMobileRaw && u.restId !== rest.id && u.restId !== 'PLATFORM')) {
        return res.status(409).json({ error: 'This mobile number is already registered with another restaurant.' });
      }
      rest.mobile = nextMobileRaw;
      const ownerStaff = (db.staff || []).find(s => s.restId === rest.id && s.role === 'Restaurant Owner');
      if (ownerStaff) ownerStaff.mobile = nextMobileRaw;
    }

    rest.name = nextName;
    rest.city = nextCity;
    rest.address = nextAddress;
    rest.gstin = nextGstin;
    rest.mapsLink = nextMaps;
    rest.upiId = nextUpi;
    if (b.logoDataUrl !== undefined) {
      rest.logoDataUrl = String(b.logoDataUrl || '').slice(0, 350000);
    }
    if (b.taxMode !== undefined && SAFE_TAX_MODES.has(String(b.taxMode))) {
      rest.taxMode = String(b.taxMode);
    }
    if (b.customGstRate !== undefined && Number.isFinite(Number(b.customGstRate))) {
      rest.customGstRate = Math.min(40, Math.max(0, Number(b.customGstRate)));
    }
    if (rest.storeConfig && typeof rest.storeConfig === 'object') {
      rest.storeConfig.storeName = rest.name;
      rest.storeConfig.address = rest.address;
      rest.storeConfig.logoUrl = rest.logoDataUrl;
      if (rest.mobile) rest.storeConfig.contactPhone = rest.mobile;
    }

    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = new Date().toISOString();
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: rest.updatedAt,
      actor: req.user?.email || req.user?.name || rest.id,
      action: `Updated restaurant profile: ${rest.name} (${rest.id})`
    });
    writeDb(db);
    await flushPersistence();
    io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', {
      restId: rest.id,
      action: 'profile_updated',
      name: rest.name,
      updatedAt: rest.updatedAt,
      syncVersion: rest.syncVersion,
      source: 'owner_profile'
    });
    res.json({
      ok: true,
      restaurant: getSafeRestaurantPayload(rest, db),
      syncVersion: rest.syncVersion,
      updatedAt: rest.updatedAt
    });
  } finally {
    if (lock?.acquired) await releaseDistributedLock(restLockKey, lock.lockToken);
  }
});

app.post('/api/restaurant/profile/change-email', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use appropriate restaurant session' });
  }
  if (!['Restaurant Owner', 'Co-Founder', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only the Restaurant Owner or Admin can update the verified login email.' });
  }
  const newEmail = String(req.body?.newEmail || '').trim().toLowerCase();
  const verificationToken = String(req.body?.verificationToken || '').trim();
  if (!newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || !verificationToken) {
    return res.status(400).json({ error: 'Valid new email and OTP verification token are required.' });
  }
  try {
    const vDec = jwt.verify(verificationToken, JWT_SECRET);
    if (!vDec || vDec.purpose !== 'profile_email_change_verified' || String(vDec.email || '').toLowerCase() !== newEmail) {
      return res.status(403).json({ error: 'Verification token does not match the requested email address.' });
    }
  } catch {
    return res.status(403).json({ error: 'Verification token expired or invalid. Please request a fresh OTP.' });
  }

  const restLockKey = `rest_sync:${req.user.restId}`;
  const lock = await acquireDistributedLock(restLockKey, 15000, { op: 'profile_email_change' });
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Please retry email update shortly.' });
  }
  try {
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
    if ((db.staff || []).some(u => String(u.email || '').toLowerCase() === newEmail && u.restId !== rest.id)) {
      return res.status(409).json({ error: 'Email address is already in use by another account.' });
    }
    const prevEmail = rest.email || '';
    const now = new Date().toISOString();
    rest.email = newEmail;
    rest.verificationStatus = 'Verified';
    rest.emailVerifiedAt = now;
    if (rest.storeConfig && typeof rest.storeConfig === 'object') rest.storeConfig.contactEmail = newEmail;
    const ownerStaff = (db.staff || []).find(s => s.restId === rest.id && s.role === 'Restaurant Owner');
    if (ownerStaff) ownerStaff.email = newEmail;
    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = now;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({ time: now, actor: req.user?.email || rest.id, action: `Verified & updated email for ${rest.id} (${prevEmail || 'none'} -> ${newEmail})` });
    writeDb(db);
    await flushPersistence();
    const refreshedToken = jwt.sign(
      { id: req.user.id, restId: rest.id, email: newEmail, mobile: rest.mobile || '', role: req.user.role, name: req.user.name, plan: rest.subscription?.planId || rest.plan || 'FREE' },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', {
      restId: rest.id,
      action: 'profile_updated',
      email: newEmail,
      verificationStatus: 'Verified',
      updatedAt: now,
      source: 'owner_email_change'
    });
    res.json({ ok: true, token: refreshedToken, email: newEmail, restaurant: getSafeRestaurantPayload(rest, db) });
  } finally {
    if (lock?.acquired) await releaseDistributedLock(restLockKey, lock.lockToken);
  }
});

app.get('/api/restaurant/email-preferences', authMiddleware, (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use restaurant session' });
  }
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  const email = String(rest?.email || req.user.email || '').trim().toLowerCase();
  const unsubSet = new Set((db.unsubscribedEmails || []).map(e => String(e).trim().toLowerCase()));
  res.json({
    ok: true,
    email,
    marketingSubscribed: email ? !unsubSet.has(email) : true
  });
});

app.put('/api/restaurant/email-preferences', authMiddleware, async (req, res) => {
  if (req.user.role === 'Superadmin' || req.user.tokenScope === 'CUSTOMER') {
    return res.status(403).json({ error: 'Use restaurant session' });
  }
  const subscribed = req.body?.marketingSubscribed !== false;
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  const emails = Array.from(new Set([
    String(rest?.email || '').trim().toLowerCase(),
    String(req.user.email || '').trim().toLowerCase()
  ].filter(e => e.includes('@'))));
  if (!emails.length) return res.status(400).json({ error: 'No verified email found on this restaurant account.' });

  const set = new Set((db.unsubscribedEmails || []).map(e => String(e).trim().toLowerCase()).filter(Boolean));
  for (const em of emails) {
    if (subscribed) set.delete(em);
    else set.add(em);
  }
  db.unsubscribedEmails = Array.from(set);
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, email: emails[0], marketingSubscribed: subscribed });
});

// 3. Protected Orders & Visit Reservation
app.post('/api/orders/add', authMiddleware, requireFeature('counterPos'), (req, res) => {
  const { tableKey, seatIdx, item, source } = req.body;
  const db = req.db;
  const rest = req.rest;
  if (rest && (rest.status === 'Banned' || rest.status === 'Suspended')) {
    return res.status(403).json({ accountStatus: rest.status === 'Banned' ? 'BLOCKED' : 'SUSPENDED', error: 'Account is suspended. Please contact support.' });
  }
  if (source === 'QR') {
    const qrCheck = ent.hasFeature(db, rest, 'staticTableQr');
    if (!qrCheck.allowed) return res.status(403).json({ error: 'FEATURE_LOCKED', featureKey: 'staticTableQr', minPlan: qrCheck.minPlan });
  }
  const tbl = rest.tables[tableKey];
  const seat = tbl?.seats?.[seatIdx];
  if (!seat) return res.status(404).json({ error: 'Table or seat not found' });

  const visitCheck = ent.checkAndReserveVisit(db, rest, seat);
  if (!visitCheck.ok) return res.status(402).json(visitCheck);

  const existing = seat.items.find(i => i.id === item.id && i.source === source);
  if (existing) existing.qty += (item.qty || 1);
  else seat.items.push({ ...item, qty: item.qty || 1, source });

  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  writeDb(db);
  io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, tableKey, seatIdx, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
  res.json({ ok: true, seat, warningLevel: visitCheck.warningLevel, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
});

// 4. Settle Bill (Cash & Counter UPI only; never interrupts active sessions)
app.post('/api/bills/settle', authMiddleware, (req, res) => {
  const { tableKey, seatIdx, method, grandTotal, taxLabel, duration } = req.body;
  if (!['Cash', 'Counter UPI', 'Cashfree'].includes(method)) {
    return res.status(400).json({ error: 'Allowed methods: Cash, Counter UPI, Cashfree.' });
  }
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (rest && (rest.status === 'Banned' || rest.status === 'Suspended')) {
    return res.status(403).json({ accountStatus: rest.status === 'Banned' ? 'BLOCKED' : 'SUSPENDED', error: 'Account is suspended. Please contact support.' });
  }
  const tbl = rest?.tables?.[tableKey];
  const seat = tbl?.seats?.[seatIdx];
  if (!seat || seat.items.length === 0) return res.status(400).json({ error: 'No items to settle' });

  const itemsSub = (seat.items || []).reduce((acc, it) => acc + Math.max(0, Number(it?.price || 0)) * Math.max(1, Number(it?.qty || 1)), 0);
  const seatDiscount = Math.max(0, Math.min(itemsSub, Number(seat.discount || 0)));
  const taxPct = getTaxRateFromRest(rest);
  const serverExpected = Number((Math.max(0, itemsSub - seatDiscount) * (1 + taxPct / 100)).toFixed(2));
  const rawTotal = Number(grandTotal);
  const minAllowed = Math.max(0, Number((itemsSub - seatDiscount - 1).toFixed(2)));
  const safeTotal = (Number.isFinite(rawTotal) && rawTotal >= minAllowed && rawTotal <= (itemsSub * 2 + 50000))
    ? Number(rawTotal.toFixed(2))
    : serverExpected;

  ent.completeVisit(rest, seat);
  const now = new Date();
  const billLabel = tableKey === 'ONLINE'
    ? `${tbl.label} • ${seat.guest}`
    : `${tbl.label} • Seat ${seat.seatNo || (seatIdx + 1)}${seat.guest && !/^Seat\s*\d+$/i.test(seat.guest) ? ' (' + seat.guest + ')' : ''}`;
  const bill = {
    id: 'INV-' + (1049 + rest.billHistory.length),
    date: getIstDateStr(now),
    time: now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
    table: billLabel,
    duration: duration || '30 min',
    method,
    taxLabel,
    total: safeTotal,
    items: seat.items,
    customerQrDeviceId: seat.qrDeviceId || null,
    customerQrIp: seat.qrIp || null,
    customerQrUa: seat.qrUa || null,
    customerPhone: seat.guestPhone || null
  };
  rest.billHistory.unshift(bill);
  seat.items = [];
  seat.discount = 0;
  seat.booked = false;
  delete seat.bookedAt;
  delete seat.qrDeviceId;
  delete seat.qrIp;
  delete seat.qrUa;
  delete seat.guestPhone;
  if (tableKey !== 'ONLINE') seat.guest = `Seat ${seat.seatNo}`;
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  writeDb(db);
  io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, tableKey, seatIdx, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt, billSettled: bill.id });
  res.json({ ok: true, bill, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
});

// 5. CSV Export (Growth+ Feature)
app.get('/api/history/export.csv', authMiddleware, requireFeature('csvExport'), (req, res) => {
  const rest = req.rest;
  const header = 'Bill ID,Date,Time,Table/Seat,Duration,Payment Method,Tax,Total (INR)\n';
  const csv = header + (rest.billHistory || []).map(r =>
    `${escapeCsvCell(r.id)},${escapeCsvCell(r.date)},${escapeCsvCell(r.time)},${escapeCsvCell(r.table)},${escapeCsvCell(r.duration)},${escapeCsvCell(r.method)},${escapeCsvCell(r.taxLabel)},${Number(r.total || 0).toFixed(2)}`
  ).join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="fitlite-sales.csv"');
  res.send(csv);
});

function markPendingPlanWelcome(rest, nextPlanId, prevPlanId, source) {
  if (!rest) return;
  const nextP = String(nextPlanId || rest.subscription?.planId || rest.plan || 'FREE').toUpperCase();
  const prevP = String(prevPlanId || 'FREE').toUpperCase();
  rest.pendingPlanWelcome = {
    id: 'PW-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).slice(2, 5).toUpperCase(),
    planId: nextP,
    prevPlanId: prevP,
    source: source || 'plan_switch',
    activatedAt: new Date().toISOString()
  };
}

// Scheduled 3-Day Free Downgrade Worker (auto-executes when effectiveAt <= now)
async function processScheduledPlanDowngrades() {
  try {
    const db = readDb();
    let changed = false;
    const now = new Date();
    const nowIso = now.toISOString();
    for (const rest of (db.restaurants || [])) {
      const sd = rest.subscription?.scheduledDowngrade;
      if (sd && sd.status === 'PENDING' && sd.effectiveAt && Date.parse(sd.effectiveAt) <= now.getTime()) {
        const fromPlan = rest.subscription.planId || rest.plan || 'FREE';
        ent.resolveActiveSubscription(rest, nowIso);
        rest.syncVersion = Number(rest.syncVersion || 1) + 1;
        rest.updatedAt = nowIso;
        db.notifications = db.notifications || [];
        db.notifications.unshift({
          id: 'N-' + Date.now() + '-' + rest.id,
          restId: rest.id,
          title: 'Downgraded to 7-Day Free Trial',
          message: `Your 3-day grace timer ended. Plan switched from ${fromPlan} to 7-Day Free Trial. Upgrade within 7 days to avoid permanent data deletion.`,
          createdAt: nowIso,
          read: false
        });
        db.auditLogs = db.auditLogs || [];
        db.auditLogs.unshift({
          time: nowIso,
          actor: 'System Scheduler',
          action: `3-day scheduled downgrade completed for ${rest.name} (${rest.id}): ${fromPlan} -> FREE`
        });
        changed = true;
        io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: 'FREE', source: 'scheduled_downgrade_completed' });
        io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: 'FREE', source: 'scheduled_downgrade_completed' });
      }
    }
    if (changed) {
      writeDb(db);
      await flushPersistence();
    }
  } catch (e) {}
}
// Scheduled 7-Day Free Trial Auto-Erase Worker (permanently deletes unupgraded accounts after 7 days)
async function processExpiredFreeTrials() {
  try {
    const db = readDb();
    let changed = false;
    const nowIso = new Date().toISOString();
    const expiredList = [];
    for (const rest of (db.restaurants || [])) {
      ent.ensureTrialMetadata(rest, nowIso);
      if (ent.isFreeTrialExpired(rest, nowIso)) {
        expiredList.push({ id: rest.id, name: rest.name || 'Restaurant' });
      }
    }
    for (const item of expiredList) {
      const reason = '7-Day Free Trial expired without upgrade — account & data permanently erased from the system.';
      purgeRestaurantData(db, item.id);
      db.auditLogs = db.auditLogs || [];
      db.auditLogs.unshift({
        time: nowIso,
        actor: 'System Trial Expiry',
        action: `Auto-erased expired 7-day trial outlet ${item.name} (${item.id})`
      });
      changed = true;
      io.to(`rest_${item.id}`).emit('restaurant_deleted', { restId: item.id, name: item.name, reason });
      io.to('superadmin').emit('restaurant_updated', { restId: item.id, action: 'deleted', name: item.name, source: 'trial_expired_purge' });
    }
    if (changed) {
      writeDb(db);
      await flushPersistence();
    }
  } catch (e) {}
}
const _downgradeSchedulerTimer = setInterval(() => {
  processScheduledPlanDowngrades();
  processExpiredFreeTrials();
}, 60000);
if (_downgradeSchedulerTimer.unref) _downgradeSchedulerTimer.unref();

// 6b. 3-Day Scheduled Free Downgrade + Cancel + Plan Welcome / Setup Tour Acknowledgements
app.post('/api/restaurant/plan/request-downgrade', authMiddleware, async (req, res) => {
  if (!['Restaurant Owner', 'Counter Manager'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only Restaurant Owner or Counter Manager can request plan downgrade.' });
  }
  const acceptedTerms = Boolean(req.body?.acceptedTerms);
  if (!acceptedTerms) {
    return res.status(400).json({ error: 'Please read and accept the Terms & Conditions (No Refund & Subscription Loss warning) before scheduling downgrade.' });
  }
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  ent.resolveActiveSubscription(rest);
  const curPlan = String(rest.subscription?.planId || rest.plan || 'FREE').toUpperCase();
  if (curPlan === 'FREE') {
    return res.status(400).json({ error: 'You are already on the 7-Day Free Trial.' });
  }
  const now = new Date();
  const effectiveAt = new Date(now.getTime() + 3 * 86400000).toISOString();
  rest.subscription = rest.subscription || {};
  rest.subscription.scheduledDowngrade = {
    targetPlanId: 'FREE',
    fromPlanId: curPlan,
    requestedAt: now.toISOString(),
    effectiveAt,
    acceptedTermsAt: now.toISOString(),
    acceptedBy: req.user.email || req.user.name || 'Owner',
    noRefundAcknowledged: true,
    status: 'PENDING'
  };
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = now.toISOString();
  db.notifications = db.notifications || [];
  db.notifications.unshift({
    id: 'N-' + Date.now(),
    restId: rest.id,
    title: 'Free Trial Downgrade Scheduled (3-Day Timer)',
    message: `Downgrade from ${curPlan} to 7-Day Free Trial is scheduled for ${getIstDateStr(effectiveAt)}. Cancel anytime before the 3-day timer ends.`,
    createdAt: now.toISOString(),
    read: false
  });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: now.toISOString(),
    actor: req.user.email || req.user.name || 'Owner',
    action: `Scheduled 3-day Free downgrade for ${rest.name} (${rest.id}) from ${curPlan} (effective ${effectiveAt})`
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: curPlan, source: 'downgrade_scheduled' });
  io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: curPlan, source: 'downgrade_scheduled' });
  res.json({ ok: true, subscription: rest.subscription, effectiveAt });
});

app.post('/api/restaurant/plan/cancel-downgrade', authMiddleware, async (req, res) => {
  if (!['Restaurant Owner', 'Counter Manager'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only Restaurant Owner or Counter Manager can cancel plan downgrade.' });
  }
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  if (!rest.subscription?.scheduledDowngrade || rest.subscription.scheduledDowngrade.status !== 'PENDING') {
    return res.status(400).json({ error: 'No pending 3-day downgrade found to cancel.' });
  }
  const prevFrom = rest.subscription.scheduledDowngrade.fromPlanId || rest.subscription.planId;
  rest.subscription.scheduledDowngrade = null;
  rest.subscription.status = 'ACTIVE';
  const nowIso = new Date().toISOString();
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = nowIso;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: req.user.email || req.user.name || 'Owner',
    action: `Cancelled scheduled 3-day downgrade for ${rest.name} (${rest.id}); kept ${prevFrom}`
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: rest.subscription.planId, source: 'downgrade_cancelled' });
  io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: rest.subscription.planId, source: 'downgrade_cancelled' });
  res.json({ ok: true, subscription: rest.subscription });
});

app.post('/api/restaurant/welcome-ack', authMiddleware, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (rest) {
    rest.pendingPlanWelcome = null;
    writeDb(db);
  }
  res.json({ ok: true });
});

app.post('/api/restaurant/onboarding-ack', authMiddleware, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (rest) {
    rest.onboardingCompleted = true;
    rest.updatedAt = new Date().toISOString();
    writeDb(db);
    await flushPersistence();
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, action: 'onboarding_completed', updatedAt: rest.updatedAt, source: 'onboarding_ack' });
  }
  res.json({ ok: true });
});

// 6. Manual Subscription Payment Submission (Pending Verification — Server-Priced)
app.post('/api/subscriptions/pay', authMiddleware, (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });
  const b = req.body || {};
  const type = String(b.type || 'PLAN').toUpperCase();
  const targetId = String(b.targetId || b.planId || 'STARTER').toUpperCase();
  const billingCycle = String(b.billingCycle || b.cycle || 'monthly').toLowerCase();
  const offerCode = String(b.offerCode || '').trim().toUpperCase();
  const priced = validateAndPriceCheckout(db, rest, { type, planId: targetId, addonId: targetId, billingCycle, offerCode });
  if (!priced.ok) {
    return res.status(400).json({ ok: false, error: priced.error || 'Invalid plan or pricing selection.' });
  }
  if (b.amount !== undefined && Number.isFinite(Number(b.amount)) && Number(b.amount) + 1 < Number(priced.finalAmount)) {
    return res.status(400).json({ ok: false, error: `Submitted amount (₹${Number(b.amount)}) is below required ₹${priced.finalAmount}.` });
  }
  const result = ent.submitPaymentRequest(db, req.user.restId, {
    ...b,
    type: priced.type,
    targetId: priced.targetId,
    billingCycle: priced.billingCycle || billingCycle,
    amount: priced.finalAmount,
    expectedAmount: priced.finalAmount,
    offerCode: priced.appliedOffer ? priced.appliedOffer.code : ''
  });
  if (!result.ok) return res.status(400).json(result);
  writeDb(db);
  io.to('superadmin').emit('restaurant_updated', {
    restId: req.user.restId,
    action: 'payment_requested',
    requestId: result.request?.id || '',
    amount: result.request?.amount || 0,
    targetId: result.request?.targetId || '',
    name: rest?.name || req.user.restId,
    source: 'manual_payment_request'
  });
  if (rest && rest.email && rest.email.includes('@')) {
    sendOfficialTemplateEmail(db, 'pay_pending', {
      to: rest.email,
      channel: 'partner',
      dedupeKey: `pay_pending:${result.request.id}`,
      vars: {
        user_name: rest.name + ' Partner',
        restaurant_name: rest.name,
        amount: String(result.request.amount || 0),
        transaction_id: result.request.utr || result.request.id,
        plan_name: String(result.request.targetId || 'GROWTH')
      },
      extra: {
        details: [
          ['Reference ID', result.request.id],
          ['UTR', result.request.utr || '—'],
          ['Amount', `₹${result.request.amount}`]
        ]
      }
    }).catch(() => {});
  }
  res.json(result);
});

// 6B. Customer UPI ID Collect Request Initiation (Server-Priced + Logs request + opens UPI app intent)
app.post('/api/subscriptions/upi-request', authMiddleware, async (req, res) => {
  const db = readDb();
  const b = req.body || {};
  const customerUpiId = String(b.customerUpiId || '').trim().toLowerCase();
  if (!/^[a-z0-9.\-_]{2,}@[a-z0-9]{2,}$/i.test(customerUpiId)) {
    return res.status(400).json({ ok: false, error: 'Enter a valid UPI ID (e.g., name@okaxis or 9876543210@ybl).' });
  }
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });
  const type = String(b.type || 'PLAN').toUpperCase();
  const targetId = String(b.targetId || b.planId || 'STARTER').toUpperCase();
  const billingCycle = String(b.billingCycle || b.cycle || 'monthly').toLowerCase();
  const offerCode = String(b.offerCode || '').trim().toUpperCase();
  const priced = validateAndPriceCheckout(db, rest, { type, planId: targetId, addonId: targetId, billingCycle, offerCode });
  if (!priced.ok) {
    return res.status(400).json({ ok: false, error: priced.error || 'Invalid plan or pricing selection.' });
  }
  if (b.amount !== undefined && Number.isFinite(Number(b.amount)) && Number(b.amount) + 1 < Number(priced.finalAmount)) {
    return res.status(400).json({ ok: false, error: `Tampered payment amount rejected. Expected ₹${priced.finalAmount}.` });
  }
  const amount = Number(priced.finalAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ ok: false, error: 'Invalid payable amount.' });
  }
  const companyUpi = (db.companyPayment?.upiId || '').trim() || 'sn.tyres@ptaxis';
  const companyName = (db.companyPayment?.name || 'FitLite.Pro').trim();
  const reqId = 'UPIREQ-' + (1001 + (db.paymentRequests || []).length) + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  const refUtr = 'REQ-' + Date.now().toString().slice(-8);

  db.paymentRequests = db.paymentRequests || [];
  const reqObj = {
    id: reqId,
    restId: req.user.restId,
    restName: rest?.name || req.user.restId,
    type: priced.type,
    targetId: priced.targetId,
    billingCycle: priced.billingCycle || billingCycle,
    amount,
    expectedAmount: amount,
    offerCode: priced.appliedOffer ? priced.appliedOffer.code : '',
    utr: refUtr,
    customerUpiId,
    upiId: companyUpi,
    gateway: 'UPI Payment Request',
    status: 'Pending Verification',
    adminNote: `Customer initiated UPI payment request from ${customerUpiId}`,
    createdAt: new Date().toISOString()
  };
  db.paymentRequests.unshift(reqObj);
  writeDb(db);
  await flushPersistence().catch(() => {});

  io.to('superadmin').emit('restaurant_updated', {
    restId: req.user.restId,
    action: 'payment_requested',
    requestId: reqObj.id,
    amount,
    targetId,
    customerUpiId,
    name: rest?.name || req.user.restId,
    source: 'upi_collect_request'
  });

  const upiUri = `upi://pay?pa=${encodeURIComponent(companyUpi)}&pn=${encodeURIComponent(companyName)}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`${targetId} ${billingCycle} (${customerUpiId})`)}`;
  res.json({ ok: true, request: reqObj, companyUpi, companyName, upiUri });
});

// 7. Super Admin Controls (Verify Payments, Global Features, Overrides, Limits)
app.post('/api/superadmin/payments/:id/approve', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const result = ent.approvePaymentRequest(db, req.params.id, req.body.note);
  if (!result.ok) return res.status(400).json(result);
  const reqObj = result.request;
  const rest = reqObj ? (db.restaurants || []).find(r => r.id === reqObj.restId) : null;
  if (rest && rest.subscription?.planId) rest.plan = rest.subscription.planId;
  writeDb(db);
  if (rest) {
    io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'payment_approved' });
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'payment_approved' });
  }
  if (rest && rest.email && rest.email.includes('@')) {
    const expStr = rest.subscription?.expiresAt ? getIstDateStr(rest.subscription.expiresAt) : 'Lifetime';
    const tplId = reqObj.type === 'ADDON' ? 'sub_addon_purchased' : 'sub_activated';
    sendOfficialTemplateEmail(db, tplId, {
      to: rest.email,
      channel: 'partner',
      dedupeKey: `pay_approved:${reqObj.id}`,
      vars: {
        user_name: rest.name + ' Partner',
        restaurant_name: rest.name,
        plan_name: reqObj.targetId,
        addon_name: reqObj.targetId,
        billing_cycle: reqObj.billingCycle || 'monthly',
        expiry_date: expStr,
        amount: String(reqObj.amount || 0),
        transaction_id: reqObj.utr || reqObj.id
      },
      extra: {
        details: [
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['Activated Plan', `${reqObj.targetId} (${reqObj.billingCycle || 'monthly'})`],
          ['Amount Paid', `₹${reqObj.amount}`],
          ['UTR Reference', reqObj.utr || '—']
        ]
      }
    }).catch(() => {});
  }
  res.json(result);
});

app.post('/api/superadmin/payments/:id/reject', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const result = ent.rejectPaymentRequest(db, req.params.id, req.body.reason);
  if (!result.ok) return res.status(400).json(result);
  writeDb(db);
  const reqObj = result.request;
  const rejRest = reqObj ? (db.restaurants || []).find(r => r.id === reqObj.restId) : null;
  if (rejRest) {
    io.to(`rest_${rejRest.id}`).emit('restaurant_updated', { restId: rejRest.id, source: 'payment_rejected' });
    io.to('superadmin').emit('restaurant_updated', { restId: rejRest.id, source: 'payment_rejected' });
  }
  if (rejRest && rejRest.email && rejRest.email.includes('@')) {
    sendOfficialTemplateEmail(db, 'pay_failed', {
      to: rejRest.email,
      channel: 'partner',
      dedupeKey: `pay_rejected:${reqObj.id}`,
      vars: {
        user_name: rejRest.name + ' Partner',
        restaurant_name: rejRest.name,
        amount: String(reqObj.amount || 0),
        transaction_id: reqObj.utr || reqObj.id,
        reason: reqObj.adminNote || 'UTR not matched in bank statement'
      },
      extra: {
        details: [
          ['Restaurant', `${rejRest.name} (${rejRest.id})`],
          ['Amount', `₹${reqObj.amount}`],
          ['UTR Submitted', reqObj.utr || '—'],
          ['Reason', reqObj.adminNote || 'UTR not matched in bank statement']
        ]
      }
    }).catch(() => {});
  }
  res.json(result);
});

app.post('/api/superadmin/payments/record', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === String(b.restId || '').trim());
  if (!rest) return res.status(404).json({ error: 'Selected restaurant not found.' });

  const type = String(b.type || 'PLAN').toUpperCase() === 'ADDON' ? 'ADDON' : 'PLAN';
  const targetId = String(b.targetId || b.planId || 'GROWTH').trim();
  const billingCycle = String(b.billingCycle || 'monthly').toLowerCase() === 'yearly' ? 'yearly' : 'monthly';
  const statusRaw = String(b.status || 'Approved').trim();
  const status = ['Approved', 'Pending Verification', 'Failed'].includes(statusRaw) ? statusRaw : 'Approved';
  const gateway = String(b.gateway || 'Superadmin Manual').trim() || 'Superadmin Manual';
  const note = String(b.note || '').trim();

  const catalog = ent.getPlanCatalog(db);
  if (type === 'PLAN' && !catalog[targetId]) {
    return res.status(400).json({ error: `Invalid plan: ${targetId}` });
  }
  if (type === 'ADDON' && !ent.ADDONS[targetId]) {
    return res.status(400).json({ error: `Invalid add-on: ${targetId}` });
  }

  let defaultAmt = 0;
  if (type === 'PLAN') {
    const pObj = catalog[targetId];
    defaultAmt = billingCycle === 'yearly' ? Number(pObj.yearlyPrice ?? (Number(pObj.monthlyPrice || 0) * 12)) : Number(pObj.monthlyPrice || 0);
  } else {
    defaultAmt = Number(ent.ADDONS[targetId]?.monthlyPrice || 0);
  }
  const amount = b.amount !== undefined && b.amount !== '' && Number.isFinite(Number(b.amount))
    ? Math.max(0, Number(b.amount))
    : defaultAmt;

  const now = new Date();
  const parsedPurchase = b.purchasedAt ? new Date(b.purchasedAt) : now;
  const purchasedAtIso = Number.isNaN(parsedPurchase.getTime()) ? now.toISOString() : parsedPurchase.toISOString();
  const refPrefix = gateway.toLowerCase().includes('cashfree') ? 'CF-MAN' : (gateway.toLowerCase().includes('upi') ? 'UPI' : 'SA-PAY');
  const utr = String(b.utr || `${refPrefix}-${Date.now().toString().slice(-6)}`).trim().toUpperCase();

  db.paymentRequests = db.paymentRequests || [];
  db.receipts = db.receipts || [];
  db.notifications = db.notifications || [];
  db.auditLogs = db.auditLogs || [];

  const reqObj = {
    id: 'PAYREQ-' + (1001 + db.paymentRequests.length) + '-' + Math.random().toString(36).slice(2, 5).toUpperCase(),
    restId: rest.id,
    restName: rest.name,
    restaurant: rest.name,
    type,
    targetId,
    plan: targetId,
    billingCycle,
    amount,
    gateway,
    utr,
    status,
    source: 'superadmin_manual',
    createdAt: purchasedAtIso,
    verifiedAt: status === 'Pending Verification' ? null : now.toISOString(),
    adminNote: note || (status === 'Approved' ? `Recorded & activated by ${req.user?.email || 'Superadmin'}` : status === 'Failed' ? 'Recorded as failed payment attempt' : 'Queued for verification')
  };

  let receipt = null;
  if (status === 'Approved') {
    const actDate = new Date(purchasedAtIso);
    const expDate = new Date(actDate);
    if (type === 'PLAN') {
      const prevPlanId = (rest.subscription && rest.subscription.planId) || rest.plan || 'FREE';
      if (billingCycle === 'yearly') expDate.setFullYear(expDate.getFullYear() + 1);
      else expDate.setMonth(expDate.getMonth() + 1);
      rest.subscription = {
        planId: targetId,
        status: 'ACTIVE',
        billingCycle,
        activatedAt: purchasedAtIso,
        expiresAt: targetId === 'FREE' ? null : expDate.toISOString(),
        graceUntil: null,
        scheduledDowngrade: null,
        paymentGateway: gateway
      };
      if (targetId === 'FREE') {
        const tStart = new Date(purchasedAtIso);
        rest.trialStartedAt = tStart.toISOString();
        rest.trialExpiresAt = new Date(tStart.getTime() + ent.TRIAL_DURATION_MS).toISOString();
        rest.subscription.trialStartedAt = rest.trialStartedAt;
        rest.subscription.trialExpiresAt = rest.trialExpiresAt;
      } else {
        delete rest.trialStartedAt;
        delete rest.trialExpiresAt;
        if (rest.restrictions) {
          delete rest.restrictions.themeGallery;
          delete rest.restrictions.whatsappConnect;
        }
      }
      rest.plan = targetId;
      markPendingPlanWelcome(rest, targetId, prevPlanId, 'superadmin_approval');
      reqObj.activatedAt = purchasedAtIso;
      reqObj.expiresAt = rest.subscription.expiresAt;
    } else {
      expDate.setMonth(expDate.getMonth() + 1);
      rest.activeAddons = rest.activeAddons || [];
      rest.activeAddons.push({ ...ent.ADDONS[targetId], activatedAt: purchasedAtIso, expiresAt: expDate.toISOString() });
      reqObj.activatedAt = purchasedAtIso;
      reqObj.expiresAt = expDate.toISOString();
    }
    receipt = {
      id: 'RCPT-' + (5001 + db.receipts.length),
      restId: rest.id,
      restName: rest.name,
      type,
      targetId,
      billingCycle,
      amount,
      utr,
      gateway,
      issuedAt: purchasedAtIso
    };
    db.receipts.unshift(receipt);
    db.notifications.unshift({
      id: 'N-' + Date.now(),
      restId: rest.id,
      title: 'Software Plan Activated',
      message: `${targetId} (${billingCycle}) activated via ${gateway} (Ref: ${utr}).`,
      createdAt: now.toISOString(),
      read: false
    });
  }

  db.paymentRequests.unshift(reqObj);
  db.auditLogs.unshift({
    time: now.toISOString(),
    actor: req.user?.email || 'Superadmin',
    action: `Recorded ${status} software purchase: ${rest.name} (${rest.id}) • ${targetId} (${billingCycle}) • ₹${amount} • ${gateway}`
  });
  writeDb(db);
  await flushPersistence();

  io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'sa_record_payment' });
  io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'sa_record_payment' });

  res.json({ ok: true, request: reqObj, receipt, restaurant: getSafeRestaurantPayload(rest, db, true) });
});

app.post('/api/superadmin/payments/:id/refund', authMiddleware, requireSuperadmin, async (req, res) => {
  const id = String(req.params.id || '').trim();
  const reason = String(req.body?.reason || 'Refunded by Superadmin').trim();
  const downgradeToFree = Boolean(req.body?.downgradeToFree);
  const db = readDb();
  const nowIso = new Date().toISOString();

  let target = (db.paymentRequests || []).find(p => p.id === id);
  let isCashfree = false;
  if (!target && db.cashfreeOrders && db.cashfreeOrders[id]) {
    target = db.cashfreeOrders[id];
    isCashfree = true;
  }
  if (!target) return res.status(404).json({ error: 'Transaction not found.' });

  const curStatus = String(target.status || '');
  if (!['Approved', 'PAID'].includes(curStatus)) {
    return res.status(400).json({ error: 'Only Approved / Paid purchases can be refunded.' });
  }

  target.status = 'Refunded';
  target.refundedAt = nowIso;
  target.adminNote = reason;

  const rest = (db.restaurants || []).find(r => r.id === target.restId);
  if (rest && downgradeToFree && target.type !== 'ADDON') {
    rest.plan = 'FREE';
    rest.subscription = {
      ...(rest.subscription || {}),
      planId: 'FREE',
      status: 'ACTIVE',
      billingCycle: 'monthly',
      expiresAt: null,
      graceUntil: null
    };
  }
  const refKey = isCashfree ? target.orderId : target.utr;
  const rcpt = (db.receipts || []).find(rc => rc.utr === refKey && rc.restId === target.restId);
  if (rcpt) {
    rcpt.status = 'Refunded';
    rcpt.refundedAt = nowIso;
  }
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: req.user?.email || 'Superadmin',
    action: `Refunded software payment ${id} (${rest?.name || target.restId}) • ₹${target.paidAmount ?? target.expectedAmount ?? target.amount ?? 0} • ${reason}`
  });
  writeDb(db);
  await flushPersistence();

  if (rest) {
    io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'payment_refunded' });
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'payment_refunded' });
  }
  res.json({ ok: true, id, status: 'Refunded', refundedAt: nowIso });
});

app.post('/api/superadmin/cashfree/:orderId/sync', authMiddleware, requireSuperadmin, async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  const dbCheck = readDb();
  const intent = dbCheck.cashfreeOrders?.[orderId];
  if (!intent) return res.status(404).json({ error: 'Cashfree order not found.' });

  if (req.body?.markStatus === 'FAILED') {
    intent.status = 'FAILED';
    intent.failureReason = String(req.body?.reason || 'Marked failed by Superadmin').trim();
    intent.failedAt = new Date().toISOString();
    writeDb(dbCheck);
    await flushPersistence();
    io.to('superadmin').emit('restaurant_updated', { restId: intent.restId, source: 'cashfree_marked_failed' });
    return res.json({ ok: true, order: intent });
  }

  const cf = getCashfreeConfig();
  if (!cf.appId || !cf.secretKey || orderId.startsWith('cf_ord_stub_')) {
    return res.status(400).json({ error: 'Live Cashfree credentials not active or stub order; use Mark Failed if abandoned.' });
  }

  try {
    const r = await fetch(`${cf.baseUrl}/orders/${encodeURIComponent(orderId)}`, {
      method: 'GET',
      headers: {
        'x-api-version': cf.apiVersion,
        'x-client-id': cf.appId,
        'x-client-secret': cf.secretKey
      }
    });
    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data.message || 'Cashfree sync failed' });

    if (data.order_status === 'PAID') {
      const tags = data.order_tags || {};
      const act = await activateCashfreeOrderPayment({
        orderId,
        restId: intent.restId,
        planId: tags.planId || intent.planId,
        billingCycle: tags.billingCycle || intent.billingCycle || 'monthly',
        type: tags.type || intent.type || 'PLAN',
        targetId: tags.targetId || intent.targetId || intent.planId,
        offerCode: tags.offerCode || intent.offerCode || '',
        paidAmount: Number(data.order_amount ?? intent.expectedAmount ?? 0),
        currency: data.order_currency || 'INR',
        actor: req.user?.email || 'Superadmin Sync',
        source: 'superadmin_cf_sync'
      });
      return res.json({ ok: act.ok, status: 'PAID', act });
    }

    const dbUpd = readDb();
    if (dbUpd.cashfreeOrders?.[orderId]) {
      const normalized = ['FAILED', 'EXPIRED', 'TERMINATED', 'CANCELLED', 'USER_DROPPED'].includes(data.order_status) ? 'FAILED' : data.order_status;
      dbUpd.cashfreeOrders[orderId].status = normalized;
      dbUpd.cashfreeOrders[orderId].gatewayRawStatus = data.order_status;
      if (normalized === 'FAILED') {
        dbUpd.cashfreeOrders[orderId].failedAt = new Date().toISOString();
        dbUpd.cashfreeOrders[orderId].failureReason = `Cashfree status: ${data.order_status}`;
      }
      writeDb(dbUpd);
      await flushPersistence();
    }
    io.to('superadmin').emit('restaurant_updated', { restId: intent.restId, source: 'cashfree_sync' });
    res.json({ ok: true, status: data.order_status, order: dbUpd.cashfreeOrders?.[orderId] });
  } catch (err) {
    res.status(500).json({ error: 'Cashfree gateway unreachable' });
  }
});

app.post('/api/superadmin/restaurants', authMiddleware, requireSuperadmin, async (req, res) => {
  const { name, city, mobile, email, gstin, planId, plan, password, mpin, tempPassword, status, overrides, restrictions } = req.body;
  const cleanName = String(name || '').trim();
  const cleanMobile = String(mobile || '').replace(/\D/g, '');
  if (!cleanName || !/^\d{10}$/.test(cleanMobile)) {
    return res.status(400).json({ error: 'Restaurant name and 10-digit owner mobile are required.' });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid owner email address.' });
  }
  const cleanMpin = String(password || tempPassword || mpin || ('Fit@' + Math.floor(100000 + Math.random() * 900000))).trim();
  if (cleanMpin.length < 4 || cleanMpin.length > 64) {
    return res.status(400).json({ error: 'Password / MPIN must be 4 to 64 characters.' });
  }
  const lockKey = 'signup_provision';
  const lock = await acquireDistributedLock(lockKey, 15000, { op: 'sa_create', cleanName });
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Another outlet creation is in progress. Please retry.' });
  }
  try {
    const db = readDb();
    if (cleanEmail && (db.staff || []).some(u => String(u.email || '').toLowerCase() === cleanEmail)) {
      return res.status(409).json({ error: 'An account with this owner email already exists.' });
    }
    if ((db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === cleanMobile)) {
      return res.status(409).json({ error: 'An account with this owner mobile already exists.' });
    }
    const restId = generateUniqueRestaurantId(db);
    const reqPlan = String(planId || plan || 'FREE').toUpperCase();
    const chosenPlan = ent.PLANS[reqPlan] ? reqPlan : 'FREE';
    const now = new Date();
    const nowIso = now.toISOString();
    const exp = new Date(now);
    exp.setMonth(exp.getMonth() + 1);
    const newRest = {
      id: restId,
      name: cleanName,
      city: String(city || 'Pune').trim(),
      address: '',
      mapsLink: '',
      mobile: cleanMobile,
      email: cleanEmail,
      gstin: String(gstin || '').trim(),
      upiId: '',
      logoDataUrl: '',
      kycStatus: gstin && gstin !== 'KYC-PENDING' ? 'Verified' : 'Pending',
      verificationStatus: cleanEmail ? 'Pending Verification' : 'Verified',
      setupStatus: 'Setup Completed',
      status: status || 'Active',
      billingType: 'Prepaid',
      payStatus: chosenPlan === 'FREE' ? 'Free' : 'Paid',
      dueAmount: 0,
      plan: chosenPlan,
      createdAt: nowIso,
      updatedAt: nowIso,
      subscription: {
        planId: chosenPlan,
        status: 'ACTIVE',
        billingCycle: 'monthly',
        activatedAt: nowIso,
        expiresAt: chosenPlan === 'FREE' ? null : exp.toISOString(),
        graceUntil: null
      },
      usage: { completedVisits: 0, reservedVisits: 0, cycleStart: getIstDateStr(now), monthKey: getIstDateStr(now).slice(0, 7) },
      customLimits: {},
      restrictions: restrictions && typeof restrictions === 'object' ? restrictions : {},
      overrides: overrides && typeof overrides === 'object' ? overrides : {},
      activeAddons: [],
      taxMode: 'GST_5',
      customGstRate: 5,
      billTheme: 'minimal',
      menu: [],
      tables: {
        ...buildDefaultTables(),
        ONLINE: { label: 'Online Orders', seats: [{ seatNo: 1, guest: 'Order #101', items: [], discount: 0, visitReserved: false, visitCompleted: false }] }
      },
      waitlist: [],
      billHistory: [],
      onlineOrders: [],
      inventory: []
    };
    newRest.storeConfig = defaultStoreConfig(newRest);
    recordOwnerSupportPassword(newRest, cleanMpin, 'temp_reset');
    newRest.syncVersion = 1;
    db.restaurants.unshift(newRest);
    db.staff.push({
      id: 'u-' + Date.now() + '-' + crypto.randomInt(100, 999),
      restId,
      name: `${newRest.name} Owner`,
      email: cleanEmail,
      mobile: newRest.mobile,
      mpinHash: bcrypt.hashSync(cleanMpin, 10),
      mustChangePassword: Boolean(req.body?.mustChangePassword),
      role: 'Restaurant Owner',
      salary: 0,
      daysPresent: 0,
      leaves: 0,
      inTime: '—',
      outTime: '—',
      onDuty: false,
      status: 'Active',
      createdAt: nowIso
    });
    db.auditLogs.unshift({ time: nowIso, actor: req.user?.email || 'Superadmin', action: `Created outlet ${newRest.name} (${restId}) on ${chosenPlan}` });
    writeDb(db);
    await flushPersistence();
    io.to('superadmin').emit('restaurant_updated', {
      restId,
      action: 'registered',
      name: newRest.name,
      planId: chosenPlan,
      setupStatus: 'Setup Completed',
      updatedAt: nowIso,
      source: 'superadmin_create'
    });
    if (cleanEmail) {
      sendOfficialTemplateEmail(db, 'rest_new_outlet', {
        to: cleanEmail,
        channel: 'partner',
        dedupeKey: `outlet_created:${restId}:${cleanEmail}`,
        vars: { user_name: newRest.name + ' Owner', restaurant_name: newRest.name, restaurant_id: restId, plan_name: chosenPlan },
        extra: {
          details: [
            ['Outlet Name', `${newRest.name} (${restId})`],
            ['Active Plan', chosenPlan],
            ['Login Email', cleanEmail],
            ['Registered Mobile', `+91 ${newRest.mobile}`],
            ['POS Portal', (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '')],
            ['Staff App Link', `${(process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '')}/staff`]
          ],
          footerNote: 'For security, passwords are never emailed. Sign in using OTP verification or credentials provided securely by your onboarding administrator.'
        }
      }).catch(() => {});
    }
    res.json({ ok: true, restaurant: getSafeRestaurantPayload(newRest, db, true), credentials: { email: cleanEmail, mobile: newRest.mobile, password: cleanMpin } });
  } finally {
    await releaseDistributedLock(lockKey, lock.lockToken);
  }
});

app.put('/api/superadmin/global-features', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  db.globalFeatures = { ...db.globalFeatures, ...req.body };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: req.user?.email || 'Superadmin', action: `Updated global features: ${JSON.stringify(db.globalFeatures)}` });
  writeDb(db);
  await flushPersistence();
  io.emit('restaurant_updated', { restId: 'ALL', action: 'global_features_updated' });
  res.json({ ok: true, globalFeatures: db.globalFeatures });
});

app.put('/api/superadmin/pricing', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const freeLimit = Number(b.freeLimit);
  const growthPrice = Number(b.growthPrice);
  const proPrice = Number(b.proPrice);
  if (!Number.isFinite(freeLimit) || freeLimit < 10 || !Number.isFinite(growthPrice) || growthPrice < 0 || !Number.isFinite(proPrice) || proPrice < 0) {
    return res.status(400).json({ error: 'Valid positive values required for Free visit limit (>=10), Growth price, and Pro price.' });
  }
  const db = readDb();
  db.planOverrides = db.planOverrides && typeof db.planOverrides === 'object' ? db.planOverrides : {};
  db.planOverrides.FREE = { ...(db.planOverrides.FREE || {}), limits: { ...((db.planOverrides.FREE && db.planOverrides.FREE.limits) || {}), monthlyVisits: Math.round(freeLimit) } };
  db.planOverrides.GROWTH = { ...(db.planOverrides.GROWTH || {}), monthlyPrice: Math.round(growthPrice), yearlyPrice: Math.round(growthPrice * 10) };
  db.planOverrides.PRO = { ...(db.planOverrides.PRO || {}), monthlyPrice: Math.round(proPrice), yearlyPrice: Math.round(proPrice * 10) };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: new Date().toISOString(),
    actor: req.user?.email || 'Superadmin',
    action: `Updated Global Pricing (Free: ${Math.round(freeLimit)} visits, Growth: ₹${Math.round(growthPrice)}, Pro: ₹${Math.round(proPrice)})`
  });
  writeDb(db);
  await flushPersistence();
  io.emit('restaurant_updated', { restId: 'ALL', action: 'pricing_updated' });
  res.json({ ok: true, plansCatalog: ent.getPlanCatalog(db), planOverrides: db.planOverrides });
});

app.put('/api/superadmin/company-payment', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const b = req.body || {};
  const nextUpi = String(b.upiId ?? db.companyPayment?.upiId ?? '').trim();
  if (!nextUpi || !/^[a-z0-9.\-_]{2,}@[a-z0-9.\-_]{2,}$/i.test(nextUpi)) {
    return res.status(400).json({ ok: false, error: 'Enter a valid Company UPI ID (e.g., sn.tyres@ptaxis).' });
  }
  db.companyPayment = {
    name: String(b.name || db.companyPayment?.name || 'FitLite.Pro').trim(),
    upiId: nextUpi
  };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: req.user?.email || 'Superadmin', action: `Updated Company UPI (${db.companyPayment.upiId})` });
  writeDb(db);
  await flushPersistence().catch(() => {});
  io.emit('company_payment_updated', { companyPayment: db.companyPayment });
  io.emit('restaurant_updated', { restId: 'ALL', action: 'company_payment_updated' });
  res.json({ ok: true, companyPayment: db.companyPayment });
});


// 8. Public Legal, Support & Grievance Endpoints
app.get('/api/public/legal', (req, res) => {
  const db = readDb();
  res.json({ ok: true, legalSettings: db.legalSettings || {} });
});

app.post('/api/public/support', (req, res) => {
  const rl = checkIpRateLimit('pub_support', req, 10, 10 * 60 * 1000);
  if (!rl.ok) return res.status(429).json({ ok: false, error: `Too many requests. Try again in ${rl.retryAfterSec}s.` });
  const { kind, name, mobile, email, restaurantName, category, subject, message, privacyAccepted } = req.body || {};
  if (!name || !email || !message || !privacyAccepted) {
    return res.status(400).json({ ok: false, error: 'Name, email, message, and privacy acknowledgement are required.' });
  }
  const db = readDb();
  if (!Array.isArray(db.supportSubmissions)) db.supportSubmissions = [];
  if (!Array.isArray(db.grievances)) db.grievances = [];
  const isGrievance = kind === 'grievance' || category === 'Complaint or Grievance';
  const refId = (isGrievance ? 'GRV-' : 'SUP-') + getIstDateStr().replace(/-/g, '') + '-' + Math.floor(1000 + Math.random() * 9000);
  const entry = {
    refId,
    kind: kind || 'contact',
    name: String(name).trim(),
    mobile: String(mobile || '').trim(),
    email: String(email).trim(),
    restaurantName: String(restaurantName || '').trim(),
    category: String(category || 'General Enquiry').trim(),
    subject: String(subject || '').trim(),
    message: String(message).trim(),
    status: isGrievance ? 'Acknowledged (48h SLA)' : 'Open',
    createdAt: new Date().toISOString()
  };
  if (isGrievance) db.grievances.unshift(entry);
  else db.supportSubmissions.unshift(entry);
  writeDb(db);
  io.to('superadmin').emit('support_ticket_updated', { action: 'created', actorRole: 'Restaurant', ticketId: entry.refId });
  if (email && email.includes('@')) {
    sendOfficialTemplateEmail(db, 'sup_ticket_created', {
      to: email,
      channel: 'customer',
      dedupeKey: `pub_sup:${entry.refId}:${email}`,
      vars: {
        user_name: entry.name,
        restaurant_name: entry.restaurantName || entry.name,
        ticket_id: entry.refId,
        ticket_subject: entry.subject || entry.category
      },
      extra: {
        codeLabel: 'REFERENCE ID',
        codeBox: entry.refId,
        details: [
          ['Category', entry.category],
          ['Subject', entry.subject || entry.category],
          ['Restaurant', entry.restaurantName || entry.name],
          ['Status', entry.status]
        ]
      }
    }).catch(() => {});
  }
  const saAlertEmail = (process.env.SUPERADMIN_EMAIL || '').trim();
  if (saAlertEmail && saAlertEmail.includes('@')) {
    sendPlatformEmail({
      to: saAlertEmail,
      channel: 'partner',
      subject: `[Admin Alert] New ${isGrievance ? 'Grievance' : 'Support'} ${entry.refId}`,
      html: buildFitLiteEmailHtml({
        badge: 'NEW SUPPORT / GRIEVANCE',
        accent: '#ea580c',
        title: `${entry.subject || entry.category} (${entry.refId})`,
        subtitle: `Submitted by ${entry.name} (${entry.email}${entry.mobile ? ' • ' + entry.mobile : ''})`,
        bodyHtml: escapeHtmlEmail(entry.message),
        details: [
          ['Reference ID', entry.refId],
          ['Restaurant', entry.restaurantName || 'Public Web'],
          ['Category', entry.category]
        ]
      }),
      text: `New ${entry.refId} from ${entry.name}: ${entry.message}`
    }).catch(() => {});
  }
  io.to('superadmin').emit('support_ticket_updated', { type: 'public_support', refId: entry.refId });
  res.json({ ok: true, refId, entry });
});

function getCombinedSupportTickets(db) {
  const base = Array.isArray(db.supportTickets) ? [...db.supportTickets] : [];
  const pubItems = [...(db.supportSubmissions || []), ...(db.grievances || [])];
  pubItems.forEach((p) => {
    if (!base.some(t => t.id === p.refId)) {
      const rawSt = String(p.status || 'Open');
      const normSt = (rawSt === 'Closed' || rawSt === 'Resolved') ? 'Closed' : (rawSt === 'In Progress' ? 'In Progress' : 'Open');
      base.push({
        id: p.refId,
        restId: 'PUBLIC',
        restaurant: p.restaurantName || p.name || 'Public / Website',
        mobile: p.mobile || '',
        email: p.email || '',
        subject: p.subject || p.category || 'Support Request',
        category: p.category || 'General Enquiry',
        priority: 'Normal',
        status: normSt,
        handlerMode: p.handlerMode || 'HUMAN',
        time: p.createdAt ? new Date(p.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : 'Just now',
        createdAt: p.createdAt || new Date().toISOString(),
        updatedAt: p.updatedAt || p.createdAt || new Date().toISOString(),
        messages: [
          { sender: 'Restaurant', text: p.message || '', time: p.createdAt ? new Date(p.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '' },
          ...((p.timeline || []).map(tl => ({
            sender: tl.actor || 'System',
            text: tl.note || tl.status,
            time: tl.time ? new Date(tl.time).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : ''
          })))
        ]
      });
    }
  });
  return base.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
}

function detectSupportLanguage(rawText) {
  const txt = String(rawText || '').trim();
  if (/[\u0900-\u097F]/.test(txt)) return 'hi';
  const low = ' ' + txt.toLowerCase().replace(/[^a-z0-9\s]/g, ' ') + ' ';
  const hinglishWords = ['kya', 'kaise', 'mera', 'meri', 'mere', 'nahi', 'nhi', 'bhai', 'chalu', 'batao', 'bataiye', 'kab', 'paisa', 'paise', 'karna', 'karu', 'kare', 'raha', 'rahi', 'hoga', 'hogi', 'chahiye', 'madad', 'baat', 'karwao', 'insaan', 'admi', 'samjha', 'thik', 'theek', 'kal', 'aaj', 'abhi', 'pehle', 'baad', 'kyu', 'kyon', 'kuch', 'sab', 'walon', 'wale', 'wala', 'kiya', 'hua', 'hui', 'hai', 'hain', 'ho', 'se', 'ko', 'me', 'mai', 'pe', 'par', 'bhi', 'jaldi', 'plz', 'yaar', 'krdo', 'kardo', 'bhejo'];
  let hits = 0;
  for (const w of hinglishWords) {
    if (low.includes(' ' + w + ' ')) hits++;
    if (hits >= 2) return 'hinglish';
  }
  return 'en';
}

function isHumanTransferRequestText(rawText) {
  const low = String(rawText || '').toLowerCase();
  return /\b(human|live agent|real person|support agent|executive|manager|customer care|call me|talk to team|transfer|connect team|insaan|admi|baat karni|baat karwao|agent se|team se|person se)\b/i.test(low);
}

function buildHumanTransferNotice(lang) {
  if (lang === 'hi') {
    return 'लाइव सपोर्ट टीम जुड़ गई है • सहायता: +91 7821960307';
  }
  return 'Connected to Live Support Team • Urgent: +91 7821960307';
}

function sanitizeSupportAttachment(rawAtt) {
  if (!rawAtt || typeof rawAtt !== 'object') return null;
  const dataUrl = String(rawAtt.dataUrl || '').trim();
  const mime = String(rawAtt.mime || rawAtt.type || '').trim().toLowerCase();
  const name = String(rawAtt.name || 'attachment').replace(/[^\w.\-\s()]/g, '_').slice(0, 80) || 'attachment';
  if (!dataUrl || !mime) return null;
  const isImage = /^image\/(png|jpeg|jpg|webp|gif)$/.test(mime);
  const isVideo = /^video\/(mp4|webm|quicktime)$/.test(mime);
  if (!isImage && !isVideo) {
    throw new Error('Only PNG, JPG, WEBP, GIF images or MP4/WEBM/MOV videos are supported.');
  }
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif)|video\/(?:mp4|webm|quicktime));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    throw new Error('Invalid image or video format.');
  }
  if (dataUrl.length > 13 * 1024 * 1024) {
    throw new Error('Attachment too large (max ~9MB).');
  }
  return {
    kind: isVideo ? 'video' : 'image',
    mime: m[1].toLowerCase(),
    name,
    size: Number(rawAtt.size) || Math.round((m[2].length * 3) / 4),
    dataUrl
  };
}

function generateSmartSupportReply(rawText, ticket, db) {
  const msgClean = String(rawText || '').trim();
  const msgLow = msgClean.toLowerCase();
  const msgs = Array.isArray(ticket?.messages) ? ticket.messages : [];
  const prevAiTexts = msgs
    .filter(m => m && (m.senderRole === 'AI' || m.sender === 'FitLite Smart Assistant'))
    .map(m => String(m.text || '').trim());
  const isFirstAiTurn = prevAiTexts.length === 0;
  const subjLow = `${ticket?.subject || ''} ${ticket?.category || ''}`.toLowerCase();
  const topicSrc = isFirstAiTurn ? `${subjLow} ${msgLow}` : msgLow;
  const lang = detectSupportLanguage(msgClean || ticket?.subject || '');
  const companyUpi = String(db?.companyPayment?.upiId || 'sn.tyres@ptaxis').trim();

  const pickUnique = (candidates) => {
    for (const c of candidates) {
      if (c && !prevAiTexts.includes(c.trim())) return c;
    }
    return candidates[candidates.length - 1];
  };

  // Media-only message with no text
  if (!msgClean) {
    return pickUnique([
      lang === 'hi'
        ? 'फ़ाइल मिल गई है। कृपया अपनी समस्या संक्षेप में लिखें, या हमारी टीम से तुरंत जांच कराने के लिए "Talk to Live Human" दबाएं।'
        : (lang === 'hinglish'
            ? 'File / Photo mil gayi hai! Kripya batayein isme kya check karwana hai, ya team se live verify karwane ke liye "Talk to Live Human" click karein.'
            : 'Attachment received! Please describe what you need help with, or click "Talk to Live Human" so our team can review it live.'),
      lang === 'hi'
        ? 'हमने आपका अटैचमेंट सेव कर लिया है। लाइव सपोर्ट के लिए ऊपर "Talk to Live Human" बटन दबाएं।'
        : (lang === 'hinglish'
            ? 'Aapka attachment save ho gaya hai — live verification ke liye upar "Talk to Live Human" click karein.'
            : 'Your attachment is saved. Tap "Talk to Live Human" above for live team review.')
    ]);
  }

  // Short greetings or thanks with no specific question
  const wordCount = msgLow.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean).length;
  if (wordCount <= 4 && (/\b(thanks|thank you|thx|shukriya|dhanyawad)\b/i.test(msgLow) || /^(hi|hii+|hello+|hey+|hlw|hlo|namaste|sir|bhai|bro|ok|okay|thik|theek|thik hai|theek hai|hm+|hmm+|yes|ji|ha|haan|done|good morning|good afternoon|good evening)$/i.test(msgLow))) {
    if (/\b(thanks|thank you|thx|shukriya|dhanyawad|done)\b/i.test(msgLow)) {
      return pickUnique([
        lang === 'hi'
          ? 'बहुत-बहुत धन्यवाद! कोई और मदद चाहिए तो बेझिझक यहीं पूछें।'
          : (lang === 'hinglish'
              ? 'Shukriya! Agar koi aur help chahiye to yahin likhein, hum 24x7 ready hain.'
              : 'You are welcome! Feel free to message anytime if you need anything else.'),
        lang === 'hi'
          ? 'आपका दिन शुभ हो! ज़रूरत होने पर दोबारा मैसेज करें।'
          : (lang === 'hinglish'
              ? 'Bilkul, kabhi bhi madad chahiye ho to bas message kar dijiyega!'
              : 'Happy to help! Reach out anytime.')
      ]);
    }
    if (/^(ok|okay|thik|theek|thik hai|theek hai|hm+|hmm+|yes|ji|ha|haan)$/i.test(msgLow)) {
      return pickUnique([
        lang === 'hi'
          ? 'जी बताइए, क्या आपकी समस्या हल हो गई या अभी भी सहायता चाहिए? (लाइव टीम के लिए "Talk to Live Human" दबाएं)'
          : (lang === 'hinglish'
              ? 'Ji batayein, kya aapka kaam ho gaya ya koi aur detail check karni hai? Team se baat karne ke liye "Talk to Live Human" bhi daba sakte hain.'
              : 'Got it! Did that resolve your issue, or would you like another step / live team help?'),
        lang === 'hi'
          ? 'कृपया अपना अगला सवाल लिखें या "+" बटन से स्क्रीनशॉट भेजें।'
          : (lang === 'hinglish'
              ? 'Aap "+" button se screenshot bhi bhej sakte hain ya apna next question likh sakte hain.'
              : 'Feel free to share more details or attach a screenshot using the "+" button.')
      ]);
    }
    if (!isFirstAiTurn) {
      return pickUnique([
        lang === 'hi'
          ? 'जी बोलिए, बताइए आज क्या दिक्कत आ रही है?'
          : (lang === 'hinglish'
              ? 'Haan ji boliyega! Kya dikkat aa rahi hai — WhatsApp, Billing/UTR, Printer, Table QR ya Staff App me?'
              : 'Hello again! Tell me which feature you need help with (WhatsApp, Billing/UTR, Printer, Table QR, or Staff App).'),
        lang === 'hi'
          ? 'कृपया अपनी समस्या लिखें या स्क्रीनशॉट अपलोड करें ताकि हम सही मदद दे सकें।'
          : (lang === 'hinglish'
              ? 'Apni problem thoda detail me likhein ya "+" button se photo bhej dein — ya seedha "Talk to Live Human" dabayein.'
              : 'Please share the exact issue or upload a photo with "+", or click "Talk to Live Human" to chat with our team.')
      ]);
    }
  }

  // Follow-up troubleshooting when user reports error / still not working
  if (/\b(nahi hua|nahi ho rha|nhi ho rha|not working|still|same issue|error|fail|failed|problem|dikkat|issue aa rha|kuch nhi|kuch nahi|kaam nahi|galat|nahi aa rha|nhi aa rha)\b/i.test(msgLow) && !isFirstAiTurn) {
    if (/(whatsapp|qr|link|pair)/i.test(subjLow + ' ' + msgs.map(m => m.text || '').join(' '))) {
      return pickUnique([
        lang === 'hi'
          ? 'अगर WhatsApp अभी भी लिंक नहीं हो रहा है: 1) फोन में WhatsApp -> Linked Devices से पुराने डिवाइस हटाएं, 2) फोन का इंटरनेट और WhatsApp अपडेट चेक करें, 3) नया 8-अंक का कोड जनरेट करें। फिर भी न हो तो "Talk to Live Human" दबाएं।'
          : (lang === 'hinglish'
              ? 'Agar WhatsApp abhi bhi link nahi ho raha hai: 1) Apne phone me WhatsApp -> Linked Devices se purani links hatayein, 2) Phone ka internet aur WhatsApp app latest version par check karein, 3) Naya 8-digit pairing code generate karein. Na ho to error photo "+" se bhejkar "Talk to Live Human" dabayein!'
              : 'If WhatsApp still fails to link: 1) Clear old sessions in WhatsApp -> Linked Devices on your phone, 2) Ensure WhatsApp is updated & phone has strong internet, 3) Generate a fresh 8-digit code. Still stuck? Upload an error screenshot via "+" and tap "Talk to Live Human".')
      ]);
    }
    if (/(utr|payment|pay|upi|plan|billing|activate)/i.test(subjLow + ' ' + msgs.map(m => m.text || '').join(' '))) {
      return pickUnique([
        lang === 'hi'
          ? 'कृपया अपने पेमेंट का स्क्रीनशॉट नीचे "+" बटन से भेजें और "Talk to Live Human" पर क्लिक करें — हमारी बिलिंग टीम आपका UTR तुरंत मैनुअली वेरिफाई करेगी।'
          : (lang === 'hinglish'
              ? 'Kripya apne UPI payment ka screenshot neeche "+" button se upload karein aur upar "Talk to Live Human" click karein — billing team aapka UTR turant verify kar degi!'
              : 'Please upload your UPI payment screenshot using "+" below and click "Talk to Live Human" — our billing team will verify your UTR right away.')
      ]);
    }
    return pickUnique([
      lang === 'hi'
        ? 'असुविधा के लिए खेद है! कृपया स्क्रीनशॉट/वीडियो "+" बटन से भेजें और "Talk to Live Human" पर क्लिक करें ताकि हमारी टीम तुरंत इसे ठीक कर सके।'
        : (lang === 'hinglish'
            ? 'Sorry problem abhi tak solve nahi hui! Aap "+" button se ek screenshot ya short screen recording video bhej dein aur "Talk to Live Human" click karein — team live check karke fix kar degi.'
            : 'Sorry that did not resolve it yet! Please attach a screenshot/video with "+" and tap "Talk to Live Human" so our team can inspect and fix it live.')
    ]);
  }

  // Topic: Payment / UTR / Plan
  if (/\b(utr|payment|pay|upi|refund|billing|plan|upgrade|activate|activation|renewal|paisa|paise|trial)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? `पेमेंट और प्लान एक्टिवेशन के लिए Plans & Billing से कंपनी UPI (${companyUpi}) पर भुगतान करें और 12-अंक का UTR नंबर सबमिट करें। वेरिफिकेशन के तुरंत बाद आपका प्लान सक्रिय हो जाएगा।`
        : (lang === 'hinglish'
            ? `Payment / Plan upgrade ke liye Plans & Billing me jaakar Company UPI (${companyUpi}) par pay karein aur apna 12-digit UTR number submit karein. Verification ke baad aapka plan turant active ho jayega.`
            : `For plan upgrades or payment checks, pay via Company UPI (${companyUpi}) in Plans & Billing and submit your 12-digit UTR (with optional screenshot).`),
      lang === 'hi'
        ? 'अगर आपने UTR पहले ही सबमिट कर दिया है, तो कृपया भुगतान का स्क्रीनशॉट "+" से भेजें और "Talk to Live Human" दबाएं।'
        : (lang === 'hinglish'
            ? 'Agar aapne UTR pehle hi submit kar diya hai aur approval pending hai, to "+" se payment screenshot bhejkar "Talk to Live Human" par click karein — hum turant verify kar denge.'
            : 'If you already submitted your UTR and are waiting for activation, attach the receipt screenshot via "+" and click "Talk to Live Human" for priority approval.')
    ]);
  }

  // Topic: WhatsApp Connect / QR Link
  if (/\b(whatsapp|wa|image bill|pair|pairing|qr link|link device)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'WhatsApp Connect पेड प्लान में उपलब्ध है। साइड मेनू से "WhatsApp Automation" खोलें और QR कोड या 8-अंक के पेयरिंग कोड से अपना नंबर लिंक करें।'
        : (lang === 'hinglish'
            ? 'WhatsApp Connect paid plans (Starter aur upar) me active hota hai. Left menu me "WhatsApp Connect" kholkar QR scan ya 8-digit pairing code se apna number link karein.'
            : 'WhatsApp Connect is available on paid plans. Open "WhatsApp Connect" from the sidebar and link using QR scan or the 8-digit pairing code.'),
      lang === 'hi'
        ? 'लिंक करने में दिक्कत आ रही हो तो फोन में पुराना Linked Device हटाएं और 8-अंक का नया पेयरिंग कोड ट्राई करें — या "+" से एरर फोटो भेजें।'
        : (lang === 'hinglish'
            ? 'Agar device link hone me dikkat aa rahi hai to phone ke WhatsApp Linked Devices me purane sessions clear karke naya 8-digit pairing code dalein, ya error screenshot "+" se bhejein.'
            : 'Having trouble pairing? Remove stale sessions in WhatsApp -> Linked Devices on your phone, generate a fresh 8-digit pairing code, or send a screenshot via "+".')
    ]);
  }

  // Topic: Thermal Printer / GST / Bill Templates
  if (/\b(printer|thermal|58mm|80mm|print|bill|invoice|gst|tax)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'प्रिंटर और बिल सेटिंग्स के लिए Counter POS या Settings में अपने थर्मल प्रिंटर का साइज़ (58mm/80mm) और Bill Theme चुनें। टेस्ट प्रिंट के बाद पेज रीफ़्रेश करें।'
        : (lang === 'hinglish'
            ? 'Printer aur Bill setup ke liye Counter POS me Bill Theme / Tax Mode check karein aur browser Print Dialog me 58mm ya 80mm paper size + Margins "None/Minimum" rakhein.'
            : 'For thermal printing, match your paper size (58mm/80mm) and set Margins to Minimum/None in the print dialog, and pick your preferred Bill Theme in Counter POS.'),
      lang === 'hi'
        ? 'यदि प्रिंट में अक्षर कट रहे हैं, तो कृपया बिल की फोटो "+" बटन से भेजें — हमारी टेक टीम सही मार्जिन सेट करा देगी।'
        : (lang === 'hinglish'
            ? 'Agar bill cut ho raha hai ya font issue hai, to ek printed bill photo "+" se bhej dein aur "Talk to Live Human" click karein.'
            : 'If bill margins are still clipping, share a quick photo using "+" and click "Talk to Live Human" so our tech team can calibrate it.')
    ]);
  }

  // Topic: Menu Upload / Smart AI Import / Dishes
  if (/\b(menu|dish|excel|pdf|import|price|item)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'नया मेन्यू जोड़ने के लिए "Menu & Pricing" खोलें — आप Excel, PDF या मेन्यू फोटो सीधे Smart AI Import से अपलोड करके एडिट और सेव कर सकते हैं।'
        : (lang === 'hinglish'
            ? 'Menu fast upload karne ke liye "Menu & Pricing" -> Smart AI Import kholein. Aap apne menu ki Photo, Excel ya PDF upload karke rate edit karke ek click me save kar sakte hain!'
            : 'Open "Menu & Pricing" -> Smart AI Import to upload your menu from a Photo, Excel, or PDF, then review prices and save cleanly.')
    ]);
  }

  // Topic: Table QR / Online Store / Subdomain
  if (/\b(qr|table|standee|online order|store|subdomain|domain|website)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'Table QR और Online Store लिंक के लिए "Table QRs & Online" खोलें — वहाँ से आप 4x6 QR स्टैंडी डाउनलोड और स्टोर ऑर्डर मैनेज कर सकते हैं।'
        : (lang === 'hinglish'
            ? '"Table QRs & Online" section me jaakar aap apne har table ke 4x6 QR standees download kar sakte hain aur Online Store subdomain orders real-time track kar sakte hain.'
            : 'Go to "Table QRs & Online" in the sidebar to download print-ready 4x6 Table QR standees and manage your subdomain Online Store.')
    ]);
  }

  // Topic: Staff / Attendance / MPIN / Salary
  if (/\b(staff|mpin|attendance|punch|salary|leave|employee)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'स्टाफ लॉगिन के लिए pos.getfood.store/staff खोलें और Emp ID व MPIN से लॉगिन करें। सैलरी ड्यूटी घंटों (Hours-Based) के हिसाब से अपने-आप कैलकुलेट होती है।'
        : (lang === 'hinglish'
            ? 'Staff portal (pos.getfood.store/staff) par staff apni Emp ID aur MPIN se login karke Selfie, Table QR ya GPS se Punch In/Out kar sakte hain. Salary working hours ke hisaab se auto-calculate hoti hai.'
            : 'Staff can sign in at pos.getfood.store/staff using Emp ID & MPIN to punch via Selfie, Table QR, or GPS, with automatic hours-based salary calculation.')
    ]);
  }

  // Topic: Account / Login / KYC / Security
  if (/\b(login|password|otp|suspended|ban|restrict|kyc|verification|account)\b/.test(topicSrc)) {
    return pickUnique([
      lang === 'hi'
        ? 'लॉगिन, OTP या KYC वेरिफिकेशन के लिए कृपया अपना Restaurant ID (FL-...) बताएं, या लाइव टीम से जांच के लिए "Talk to Live Human" दबाएं।'
        : (lang === 'hinglish'
            ? 'Login, OTP ya KYC restriction se judi help ke liye apna Restaurant ID confirm karein ya neeche "Talk to Live Human" click karein — team turant verify karegi.'
            : 'For login, OTP, or KYC checks, share your Restaurant ID or click "Talk to Live Human" for immediate review.')
    ]);
  }

  // Dynamic non-repeating general responses
  return pickUnique([
    lang === 'hi'
      ? 'जी, कृपया अपनी समस्या थोड़ा और स्पष्ट लिखें (जैसे WhatsApp, पेमेंट/UTR, बिल प्रिंटर, Table QR या स्टाफ ऐप), या लाइव एजेंट से बात करने के लिए "Talk to Live Human" दबाएं।'
      : (lang === 'hinglish'
          ? `Aapka message "${msgClean.slice(0, 45)}" mil gaya hai! Kripya batayein kya yeh WhatsApp Connect, Billing/UTR, Printer/POS, Menu ya Staff App se juda hai — ya turant team se baat karne ke liye "Talk to Live Human" click karein.`
          : `I received your message about "${msgClean.slice(0, 45)}". Could you tell me which module it relates to (WhatsApp, Billing/UTR, POS/Printer, Table QR, or Staff App), or click "Talk to Live Human" anytime?`),
    lang === 'hi'
      ? 'कृपया अपनी स्क्रीन की फोटो/वीडियो "+" बटन से साझा करें और "Talk to Live Human" चुनें ताकि हमारी टीम लाइव मदद कर सके।'
      : (lang === 'hinglish'
          ? 'Isse aur behtar samajhne ke liye aap "+" button se photo/screen video bhej sakte hain, ya upar "Talk to Live Human" dabakar seedha hamari team se live chat kar sakte hain.'
          : 'You can attach a photo or short video with the "+" button to help us diagnose this faster, or tap "Talk to Live Human" to connect directly with support.'),
    lang === 'hi'
      ? 'हमारी सपोर्ट टीम आपकी सहायता के लिए उपलब्ध है — लाइव जुड़ने के लिए ऊपर "Talk to Live Human" पर क्लिक करें (आपातकाल: +91 7821960307)।'
      : (lang === 'hinglish'
          ? 'Live team se direct baat karne ke liye upar "Talk to Live Human" par click karein, ya urgent madad ke liye +91 7821960307 par call karein.'
          : 'Tap "Talk to Live Human" above to connect directly with our support team right in this chat (Urgent: +91 7821960307).')
  ]);
}

// Authenticated Restaurant <-> Superadmin Support Tickets
app.get('/api/support/tickets', authMiddleware, (req, res) => {
  const db = readDb();
  if (hasSaPortalAccess(req.user, db, ['sa_support', 'sa_help'])) {
    return res.json({ ok: true, tickets: getCombinedSupportTickets(db) });
  }
  const restTickets = (db.supportTickets || [])
    .filter(t => t.restId === req.user.restId)
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  res.json({ ok: true, tickets: restTickets });
});

app.post('/api/support/tickets', authMiddleware, async (req, res) => {
  const b = req.body || {};
  const subject = String(b.subject || '').trim();
  const message = String(b.message || b.msg || '').trim();
  if (!subject || !message) {
    return res.status(400).json({ ok: false, error: 'Subject and message are required.' });
  }
  const db = readDb();
  db.supportTickets = db.supportTickets || [];
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  const nowIso = new Date().toISOString();
  const timeStr = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const id = 'TKT-' + (1001 + db.supportTickets.length + Math.floor(Math.random() * 90));
  const detectedLang = detectSupportLanguage(`${subject} ${message}`);
  const wantsHuman = Boolean(b.requestHuman) || isHumanTransferRequestText(`${subject} ${message}`);
  const initialMsgs = [{ sender: 'Restaurant', text: message, time: timeStr, lang: detectedLang }];
  if (wantsHuman) {
    initialMsgs.push({ sender: 'System Transfer', senderRole: 'SYSTEM', text: buildHumanTransferNotice(detectedLang), time: timeStr, lang: detectedLang });
  } else {
    initialMsgs.push({ sender: 'FitLite Smart Assistant', senderRole: 'AI', text: generateSmartSupportReply(`${subject} ${message}`, { subject, category: b.category }, db), time: timeStr, lang: detectedLang });
  }
  const ticket = {
    id,
    restId: req.user.restId || rest?.id || 'PLATFORM',
    restaurant: String(b.restaurant || rest?.name || req.user.name || 'Restaurant').trim(),
    mobile: String(b.mobile || rest?.mobile || req.user.mobile || '').trim(),
    email: String(rest?.email || req.user.email || '').trim(),
    subject,
    category: String(b.category || 'Technical Issue').trim(),
    priority: wantsHuman ? 'High' : String(b.priority || 'Normal').trim(),
    status: 'Open',
    handlerMode: wantsHuman ? 'HUMAN' : 'AI',
    lastDetectedLang: detectedLang,
    time: timeStr,
    createdAt: nowIso,
    updatedAt: nowIso,
    messages: initialMsgs
  };
  db.supportTickets.unshift(ticket);
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: nowIso, actor: ticket.restaurant, action: `Raised Support Ticket ${ticket.id}: ${ticket.subject}` });
  writeDb(db);
  flushPersistence().catch(() => {});
  io.to('superadmin').to(`rest_${ticket.restId}`).emit('support_ticket_updated', { action: 'created', actorRole: req.user.role, ticket });

  const ownerEmail = ticket.email;
  if (ownerEmail && ownerEmail.includes('@')) {
    sendOfficialTemplateEmail(db, 'sup_ticket_created', {
      to: ownerEmail,
      channel: 'partner',
      dedupeKey: `tkt_created:${ticket.id}`,
      vars: {
        user_name: ticket.restaurant,
        restaurant_name: ticket.restaurant,
        ticket_id: ticket.id,
        ticket_subject: ticket.subject
      },
      extra: {
        codeLabel: 'TICKET ID',
        codeBox: ticket.id,
        details: [
          ['Subject', ticket.subject],
          ['Category', ticket.category],
          ['Priority', ticket.priority],
          ['Status', 'Open']
        ]
      }
    }).catch(() => {});
  }
  const saEmail = (process.env.SUPERADMIN_EMAIL || '').trim();
  if (saEmail && saEmail.includes('@')) {
    sendPlatformEmail({
      to: saEmail,
      channel: 'partner',
      subject: `[Superadmin Alert] New Ticket ${ticket.id} from ${ticket.restaurant}`,
      html: buildFitLiteEmailHtml({
        badge: 'RESTAURANT TICKET',
        accent: '#2563eb',
        title: `${ticket.subject} (${ticket.id})`,
        subtitle: `Raised by ${ticket.restaurant} (${ticket.restId}) • Priority: ${ticket.priority}`,
        bodyHtml: escapeHtmlEmail(message),
        details: [
          ['Outlet', `${ticket.restaurant} (${ticket.restId})`],
          ['Category', ticket.category],
          ['Contact', `${ownerEmail || '—'} • ${ticket.mobile || '—'}`]
        ]
      }),
      text: `New ticket ${ticket.id} from ${ticket.restaurant}: ${ticket.subject} - ${message}`
    }).catch(() => {});
  }
  res.status(201).json({ ok: true, ticket });
});

app.post('/api/support/tickets/:id/reply', authMiddleware, async (req, res) => {
  const txt = String(req.body?.text || req.body?.message || '').trim();
  const clientMsgId = String(req.body?.clientMsgId || '').trim().slice(0, 64);
  let attachment = null;
  try {
    attachment = req.body?.attachment ? sanitizeSupportAttachment(req.body.attachment) : null;
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message || 'Invalid attachment.' });
  }
  if (!txt && !attachment) return res.status(400).json({ ok: false, error: 'Reply message or attachment is required.' });
  const db = readDb();
  const tid = String(req.params.id || '').trim();
  const ticket = (db.supportTickets || []).find(t => t.id === tid);
  const isSa = hasSaPortalAccess(req.user, db, ['sa_support', 'sa_help']);
  if (!ticket) {
    // Also support replying to GRV-/SUP- public submissions
    const pub = (db.grievances || []).find(g => g.refId === tid) || (db.supportSubmissions || []).find(s => s.refId === tid);
    if (!pub) return res.status(404).json({ ok: false, error: 'Support ticket not found.' });
    if (!isSa) return res.status(403).json({ ok: false, error: 'Forbidden' });
    pub.updatedAt = new Date().toISOString();
    if (!pub.status || pub.status === 'Open' || pub.status === 'Closed' || pub.status === 'Resolved') pub.status = 'In Progress';
    if (!Array.isArray(pub.timeline)) pub.timeline = [];
    pub.timeline.push({ time: pub.updatedAt, actor: 'Superadmin', status: pub.status, note: txt || `[${attachment.kind}] ${attachment.name}` });
    writeDb(db);
    flushPersistence().catch(() => {});
    const combinedTicket = getCombinedSupportTickets(db).find(x => x.id === tid) || null;
    io.to('superadmin').emit('support_ticket_updated', { action: 'replied', actorRole: 'Superadmin', ticketId: tid, ticket: combinedTicket });
    if (pub.email && pub.email.includes('@')) {
      sendOfficialTemplateEmail(db, 'sup_team_reply', {
        to: pub.email,
        channel: 'customer',
        dedupeKey: `tkt_reply:${tid}:${pub.timeline.length}`,
        vars: {
          user_name: pub.name || 'Partner',
          restaurant_name: pub.restaurantName || pub.name || 'Partner',
          ticket_id: tid,
          reply_message: txt || `Attachment: ${attachment.name}`
        }
      }).catch(() => {});
    }
    return res.json({ ok: true, ticketId: tid, ticket: combinedTicket });
  }
  if (!isSa && ticket.restId !== req.user.restId) {
    return res.status(403).json({ ok: false, error: 'Cannot reply to another restaurant ticket.' });
  }
  ticket.messages = ticket.messages || [];
  if (clientMsgId && ticket.messages.some(m => m.clientMsgId === clientMsgId)) {
    return res.json({ ok: true, ticket, deduplicated: true });
  }
  // Rapid duplicate-tap guard (same text & senderRole within 4 seconds without a new attachment)
  if (!attachment && txt) {
    const expectedRole = isSa ? 'HUMAN' : 'RESTAURANT';
    const lastUserLike = [...ticket.messages].reverse().find(m => m && m.senderRole !== 'AI' && m.senderRole !== 'SYSTEM');
    const ageMs = ticket.updatedAt ? (Date.now() - new Date(ticket.updatedAt).getTime()) : 999999;
    const sameRole = isSa ? (lastUserLike?.senderRole === 'HUMAN') : (lastUserLike?.sender === 'Restaurant' || lastUserLike?.senderRole === 'RESTAURANT');
    if (lastUserLike && sameRole && String(lastUserLike.text || '').trim() === txt && ageMs >= 0 && ageMs < 4000) {
      return res.json({ ok: true, ticket, deduplicated: true });
    }
  }
  const timeStr = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const msgLang = detectSupportLanguage(txt || ticket.subject || '');
  if (isSa) {
    const teamSender = req.user.role === 'PlatformTeam' ? (req.user.name || 'Support Team') : 'Superadmin';
    const teamMsg = { sender: teamSender, senderRole: 'HUMAN', text: txt, time: timeStr, lang: msgLang };
    if (clientMsgId) teamMsg.clientMsgId = clientMsgId;
    if (attachment) teamMsg.attachment = attachment;
    ticket.messages.push(teamMsg);
    ticket.handlerMode = 'HUMAN';
    ticket.humanAgentName = teamSender;
    if (ticket.status === 'Closed' || ticket.status === 'Open') ticket.status = 'In Progress';
  } else {
    ticket.lastDetectedLang = msgLang;
    const custMsg = { sender: 'Restaurant', text: txt, time: timeStr, lang: msgLang };
    if (clientMsgId) custMsg.clientMsgId = clientMsgId;
    if (attachment) custMsg.attachment = attachment;
    ticket.messages.push(custMsg);
    if (ticket.status === 'Closed') ticket.status = 'Open';
    if (txt && isHumanTransferRequestText(txt)) {
      if (ticket.handlerMode !== 'HUMAN') {
        ticket.handlerMode = 'HUMAN';
        ticket.priority = ticket.priority === 'Normal' ? 'High' : ticket.priority;
        ticket.messages.push({ sender: 'System Transfer', senderRole: 'SYSTEM', text: buildHumanTransferNotice(msgLang), time: timeStr, lang: msgLang });
      }
    } else if (txt && ticket.handlerMode !== 'HUMAN') {
      ticket.handlerMode = 'AI';
      ticket.messages.push({ sender: 'FitLite Smart Assistant', senderRole: 'AI', text: generateSmartSupportReply(txt, ticket, db), time: timeStr, lang: msgLang });
    }
  }
  ticket.updatedAt = new Date().toISOString();
  writeDb(db);
  flushPersistence().catch(() => {});
  io.to('superadmin').to(`rest_${ticket.restId}`).emit('support_ticket_updated', { action: 'replied', actorRole: req.user.role, ticket });

  if (isSa && ticket.email && ticket.email.includes('@')) {
    sendOfficialTemplateEmail(db, 'sup_team_reply', {
      to: ticket.email,
      channel: 'partner',
      dedupeKey: `tkt_reply:${ticket.id}:${ticket.messages.length}`,
      vars: {
        user_name: ticket.restaurant,
        restaurant_name: ticket.restaurant,
        ticket_id: ticket.id,
        reply_message: txt || `Attachment: ${attachment?.name || 'Media file'}`
      },
      extra: { details: [['Ticket ID', ticket.id], ['Status', ticket.status]] }
    }).catch(() => {});
  }
  res.json({ ok: true, ticket });
});

async function handleTicketStatusChange(req, res) {
  const db = readDb();
  const tid = String(req.params.id || '').trim();
  const isSa = hasSaPortalAccess(req.user, db, ['sa_support', 'sa_help']);
  if (!isSa) {
    return res.status(403).json({ ok: false, error: 'Only FitLite Support Team can resolve or change ticket status.' });
  }
  const rawNext = String(req.body?.status || '').trim();
  const allowedStatuses = ['Open', 'In Progress', 'Closed'];
  const nextStatus = allowedStatuses.includes(rawNext) ? rawNext : 'Open';
  const ticket = (db.supportTickets || []).find(t => t.id === tid);
  if (!ticket) {
    const pub = (db.grievances || []).find(g => g.refId === tid) || (db.supportSubmissions || []).find(s => s.refId === tid);
    if (!pub) return res.status(404).json({ ok: false, error: 'Ticket not found.' });
    pub.status = nextStatus === 'Closed' ? 'Resolved' : nextStatus;
    pub.updatedAt = new Date().toISOString();
    writeDb(db);
    flushPersistence().catch(() => {});
    const combinedTicket = getCombinedSupportTickets(db).find(x => x.id === tid) || null;
    io.to('superadmin').emit('support_ticket_updated', { action: 'status', actorRole: req.user.role, ticketId: tid, status: nextStatus, ticket: combinedTicket });
    return res.json({ ok: true, status: nextStatus, ticket: combinedTicket });
  }
  const prevStatus = ticket.status;
  ticket.status = nextStatus;
  ticket.updatedAt = new Date().toISOString();
  writeDb(db);
  flushPersistence().catch(() => {});
  io.to('superadmin').to(`rest_${ticket.restId}`).emit('support_ticket_updated', { action: 'status', actorRole: req.user.role, ticket });
  if (ticket.email && ticket.email.includes('@') && prevStatus !== nextStatus && (nextStatus === 'Closed' || (prevStatus === 'Closed' && nextStatus === 'Open'))) {
    const tplId = nextStatus === 'Closed' ? 'sup_ticket_closed' : 'sup_ticket_reopened';
    sendOfficialTemplateEmail(db, tplId, {
      to: ticket.email,
      channel: 'partner',
      dedupeKey: `tkt_status:${ticket.id}:${nextStatus}:${ticket.updatedAt}`,
      vars: { user_name: ticket.restaurant, restaurant_name: ticket.restaurant, ticket_id: ticket.id, ticket_subject: ticket.subject }
    }).catch(() => {});
  }
  res.json({ ok: true, ticket });
}

app.patch('/api/superadmin/tickets/:id/status', authMiddleware, handleTicketStatusChange);
app.patch('/api/support/tickets/:id/status', authMiddleware, handleTicketStatusChange);

// Live Human Chat Handover / Mode Switch (AI <-> Live Human Team)
app.post('/api/support/tickets/:id/transfer', authMiddleware, async (req, res) => {
  const db = readDb();
  const tid = String(req.params.id || '').trim();
  const isSa = hasSaPortalAccess(req.user, db, ['sa_support', 'sa_help']);
  const requestedMode = String(req.body?.mode || 'HUMAN').toUpperCase() === 'AI' ? 'AI' : 'HUMAN';
  if (requestedMode === 'AI' && !isSa) {
    return res.status(403).json({ ok: false, error: 'Only support team can switch back to automated assistant.' });
  }
  const ticket = (db.supportTickets || []).find(t => t.id === tid);
  if (!ticket) {
    if (!isSa) return res.status(404).json({ ok: false, error: 'Ticket not found.' });
    const pub = (db.grievances || []).find(g => g.refId === tid) || (db.supportSubmissions || []).find(s => s.refId === tid);
    if (!pub) return res.status(404).json({ ok: false, error: 'Ticket not found.' });
    pub.handlerMode = requestedMode;
    pub.updatedAt = new Date().toISOString();
    writeDb(db);
    flushPersistence().catch(() => {});
    const combinedTicket = getCombinedSupportTickets(db).find(x => x.id === tid) || null;
    io.to('superadmin').emit('support_ticket_updated', { action: 'transferred', actorRole: req.user.role, ticketId: tid, ticket: combinedTicket });
    return res.json({ ok: true, handlerMode: requestedMode, ticket: combinedTicket });
  }
  if (!isSa && ticket.restId !== req.user.restId) {
    return res.status(403).json({ ok: false, error: 'Cannot transfer another restaurant ticket.' });
  }
  const timeStr = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const lang = ticket.lastDetectedLang || detectSupportLanguage((ticket.messages || [])[0]?.text || ticket.subject || '');
  ticket.handlerMode = requestedMode;
  ticket.messages = ticket.messages || [];
  if (requestedMode === 'HUMAN') {
    if (ticket.status === 'Closed') ticket.status = 'Open';
    if (ticket.priority === 'Normal') ticket.priority = 'High';
    const note = isSa
      ? `${req.user.role === 'PlatformTeam' ? (req.user.name || 'Support Executive') : 'Live Support Team'} joined this chat.`
      : buildHumanTransferNotice(lang);
    ticket.messages.push({ sender: 'System Transfer', senderRole: 'SYSTEM', text: note, time: timeStr, lang });
    if (isSa) ticket.humanAgentName = req.user.name || 'Support Team';
  } else {
    ticket.messages.push({ sender: 'System Transfer', senderRole: 'SYSTEM', text: 'Automated FitLite Assistant resumed for instant FAQ replies.', time: timeStr, lang });
  }
  ticket.updatedAt = new Date().toISOString();
  writeDb(db);
  flushPersistence().catch(() => {});
  io.to('superadmin').to(`rest_${ticket.restId}`).emit('support_ticket_updated', { action: 'transferred', actorRole: req.user.role, ticket });
  return res.json({ ok: true, handlerMode: ticket.handlerMode, ticket });
});

app.get('/api/public/grievance/:refId', (req, res) => {
  const db = readDb();
  const ref = String(req.params.refId || '').trim().toUpperCase();
  const found = (db.grievances || []).find(g => g.refId === ref) || (db.supportSubmissions || []).find(s => s.refId === ref);
  if (!found) return res.status(404).json({ ok: false, error: 'Reference number not found.' });
  res.json({
    ok: true,
    record: {
      refId: found.refId,
      category: found.category,
      status: found.status,
      resolutionNote: found.resolutionNote || 'Received & queued for review.',
      timeline: found.timeline || [{ time: found.createdAt, actor: 'System', status: found.status, note: 'Complaint registered' }],
      createdAt: found.createdAt
    }
  });
});

app.get('/api/superadmin/grievances', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({ ok: true, items: [...(db.grievances || []), ...(db.supportSubmissions || [])] });
});

app.put('/api/superadmin/grievance/:refId', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const ref = String(req.params.refId || '').trim().toUpperCase();
  const item = (db.grievances || []).find(g => g.refId === ref) || (db.supportSubmissions || []).find(s => s.refId === ref);
  if (!item) return res.status(404).json({ ok: false, error: 'Ticket/Grievance not found.' });
  const newStatus = String(req.body?.status || item.status).trim();
  const note = String(req.body?.note || '').trim() || `Status updated to ${newStatus}`;
  item.status = newStatus;
  item.resolutionNote = note;
  item.updatedAt = new Date().toISOString();
  if (!Array.isArray(item.timeline)) item.timeline = [];
  item.timeline.unshift({ time: item.updatedAt, actor: 'Superadmin', status: newStatus, note });
  db.auditLogs.unshift({ time: item.updatedAt, actor: 'Superadmin', action: `Updated ${ref} -> ${newStatus}` });
  writeDb(db);
  res.json({ ok: true, item });
});


app.put('/api/superadmin/legal', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const prev = db.legalSettings || {};
  const next = { ...prev, ...(req.body || {}) };
  if (!Array.isArray(next.policyHistory)) next.policyHistory = prev.policyHistory || [];
  next.policyHistory.unshift({
    version: next.policyVersion || 'v2.0',
    date: getIstDateStr(),
    note: req.body?.changeNote || 'Updated legal & business settings by Superadmin'
  });
  db.legalSettings = next;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: req.user?.email || 'Superadmin', action: `Updated Legal & Business Settings (${next.policyVersion})` });
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, legalSettings: db.legalSettings });
});


// 9. Cashfree Payment Gateway (Orders, Verification & Webhook)
function getCashfreeConfig() {
  const appId = (process.env.CASHFREE_APP_ID || '').trim();
  const secretKey = (process.env.CASHFREE_SECRET_KEY || '').trim();
  const env = (process.env.CASHFREE_ENV || (secretKey.includes('_test_') ? 'sandbox' : 'production')).toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
  const apiVersion = process.env.CASHFREE_API_VERSION || '2025-01-01';
  const baseUrl = env === 'sandbox' ? 'https://sandbox.cashfree.com/pg' : 'https://api.cashfree.com/pg';
  return { appId, secretKey, env, apiVersion, baseUrl };
}

function normalizeDateIso(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]), m = Number(dmy[2]), y = Number(dmy[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) return getIstDateStr(parsed);
  return '';
}

function isOfferExpired(offer, todayIst = getIstDateStr()) {
  if (!offer) return true;
  if (offer.active === false) return true;
  if (offer.expiresAt) {
    const expDay = normalizeDateIso(offer.expiresAt) || getIstDateStr(offer.expiresAt);
    if (expDay && expDay < todayIst) return true;
  }
  const vu = String(offer.validUntil || '').trim();
  if (vu) {
    const vuIso = normalizeDateIso(vu);
    if (vuIso && vuIso < todayIst) return true;
  }
  return false;
}

function validateAndPriceCheckout(db, rest, { type = 'PLAN', planId, addonId, billingCycle = 'monthly', offerCode = '' } = {}) {
  const normType = String(type || 'PLAN').toUpperCase();
  const normCycle = billingCycle === 'yearly' ? 'yearly' : 'monthly';
  if (normType === 'ADDON' || (addonId && ent.ADDONS[addonId])) {
    const cleanAddonId = String(addonId || planId || '').trim();
    const addon = ent.ADDONS[cleanAddonId];
    if (!addon) return { ok: false, error: 'Invalid add-on package selected.' };
    if ((rest?.subscription?.planId || rest?.plan || 'FREE') === 'FREE') {
      return { ok: false, error: 'Add-ons require an active paid plan.' };
    }
    return {
      ok: true,
      type: 'ADDON',
      targetId: addon.id,
      planId: null,
      billingCycle: normCycle,
      baseAmount: Number(addon.price),
      finalAmount: Number(addon.price),
      appliedOffer: null
    };
  }

  const catalog = ent.getPlanCatalog(db);
  const normPlan = String(planId || '').toUpperCase().trim();
  const planObj = catalog[normPlan];
  if (!planObj || normPlan === 'FREE') {
    return { ok: false, error: 'Valid paid subscription plan required.' };
  }
  const baseAmount = Number(normCycle === 'yearly' ? planObj.yearlyPrice : planObj.monthlyPrice);
  if (!Number.isFinite(baseAmount) || baseAmount <= 0) {
    return { ok: false, error: 'Invalid plan pricing configuration.' };
  }

  let finalAmount = baseAmount;
  let appliedOffer = null;
  const cleanCode = String(offerCode || '').toUpperCase().trim();
  if (cleanCode) {
    const offer = (db.offers || []).find(o => String(o.code || '').toUpperCase() === cleanCode);
    if (!offer || isOfferExpired(offer)) {
      return { ok: false, error: 'Offer code is invalid or expired.' };
    }
    const targetPlan = String(offer.planId || '').toUpperCase();
    if (targetPlan && targetPlan !== 'ALL' && targetPlan !== normPlan) {
      return { ok: false, error: `Offer ${cleanCode} applies only to ${targetPlan} plan.` };
    }
    const targetCycle = String(offer.billingCycle || '').toLowerCase();
    if (targetCycle && targetCycle !== 'any' && targetCycle !== normCycle) {
      return { ok: false, error: `Offer ${cleanCode} applies only to ${targetCycle} billing cycle.` };
    }
    if (offer.maxUses && Number(offer.claimsCount || 0) >= Number(offer.maxUses)) {
      return { ok: false, error: `Offer ${cleanCode} redemption limit reached.` };
    }
    if (Array.isArray(offer.redeemedByRestIds) && rest && offer.redeemedByRestIds.includes(rest.id)) {
      return { ok: false, error: `Offer ${cleanCode} has already been redeemed by your restaurant.` };
    }
    if (Array.isArray(offer.targetRestIds) && offer.targetRestIds.length > 0 && rest && !offer.targetRestIds.includes(rest.id)) {
      return { ok: false, error: `Offer ${cleanCode} is not assigned to your restaurant.` };
    }
    if (Array.isArray(offer.targetEmails) && offer.targetEmails.length > 0) {
      const restEmail = String(rest?.email || '').trim().toLowerCase();
      const allowedEmails = offer.targetEmails.map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
      if (allowedEmails.length > 0 && (!restEmail || !allowedEmails.includes(restEmail))) {
        return { ok: false, error: `Offer ${cleanCode} is not assigned to this account email.` };
      }
    }
    const dv = Math.max(0, Number(offer.discountValue || 0));
    finalAmount = offer.discountType === 'flat'
      ? Math.max(1, Math.round(baseAmount - dv))
      : Math.max(1, Math.round(baseAmount * (1 - Math.min(90, dv) / 100)));
    appliedOffer = offer;
  }

  return {
    ok: true,
    type: 'PLAN',
    targetId: normPlan,
    planId: normPlan,
    billingCycle: normCycle,
    baseAmount,
    finalAmount,
    appliedOffer
  };
}

async function activateCashfreeOrderPayment({ orderId, restId, planId, billingCycle, type = 'PLAN', targetId, offerCode, expectedAmount, paidAmount, currency, actor, source }) {
  if (!orderId || !restId) return { ok: false, error: 'Missing orderId or restId' };
  const lockKey = `cf_ord:${orderId}`;
  const lock = await acquireDistributedLock(lockKey, 60000, { op: source || 'verify' });
  if (!lock.acquired) return { ok: false, error: 'Payment confirmation in progress, please retry shortly.' };
  try {
    const db = readDb();
    db.cashfreeOrders = db.cashfreeOrders && typeof db.cashfreeOrders === 'object' ? db.cashfreeOrders : {};
    const intent = db.cashfreeOrders[orderId];
    if (intent && intent.status === 'PAID') {
      return { ok: true, alreadyActivated: true, planId: intent.planId || planId || null };
    }
    if (intent && intent.restId && intent.restId !== restId) {
      return { ok: false, error: 'Order ownership mismatch.' };
    }
    const minReq = intent ? Number(intent.expectedAmount) : Number(expectedAmount || 0);
    if (paidAmount !== undefined && paidAmount !== null && minReq > 0 && Number(paidAmount) + 0.01 < minReq) {
      return { ok: false, error: `Paid amount ₹${paidAmount} does not match authoritative total ₹${minReq}.` };
    }
    if (currency && String(currency).toUpperCase() !== 'INR') {
      return { ok: false, error: 'Unsupported payment currency.' };
    }

    const rest = (db.restaurants || []).find(r => r.id === restId);
    if (!rest) return { ok: false, error: 'Restaurant not found.' };

    const effType = intent?.type || type || 'PLAN';
    const effPlan = intent?.planId || planId;
    const effTarget = intent?.targetId || targetId || effPlan;
    const effCycle = intent?.billingCycle || billingCycle || 'monthly';
    const effCode = String(intent?.offerCode || offerCode || '').toUpperCase().trim();
    const now = new Date();

    if (effType === 'ADDON' && ent.ADDONS[effTarget]) {
      const addon = ent.ADDONS[effTarget];
      const exp = new Date(now);
      exp.setMonth(exp.getMonth() + 1);
      rest.activeAddons = rest.activeAddons || [];
      rest.activeAddons.push({
        id: addon.id,
        name: addon.name,
        resource: addon.resource,
        amount: addon.amount,
        activatedAt: now.toISOString(),
        expiresAt: addon.recurring ? exp.toISOString() : null
      });
    } else if (effPlan && ent.PLANS[effPlan]) {
      const prevPlanId = (rest.subscription && rest.subscription.planId) || rest.plan || 'FREE';
      const exp = new Date(now);
      if (effCycle === 'yearly') exp.setFullYear(exp.getFullYear() + 1);
      else exp.setMonth(exp.getMonth() + 1);
      rest.plan = effPlan;
      rest.subscription = {
        planId: effPlan,
        status: 'ACTIVE',
        billingCycle: effCycle,
        activatedAt: now.toISOString(),
        expiresAt: effPlan === 'FREE' ? null : exp.toISOString(),
        graceUntil: null,
        scheduledDowngrade: null,
        paymentGateway: 'Cashfree',
        lastOrderId: orderId,
        appliedOfferCode: effCode || null
      };
      markPendingPlanWelcome(rest, effPlan, prevPlanId, 'cashfree_payment');
    }

    if (effCode) {
      const off = (db.offers || []).find(o => String(o.code || '').toUpperCase() === effCode);
      if (off) {
        off.redeemedByRestIds = Array.isArray(off.redeemedByRestIds) ? off.redeemedByRestIds : [];
        if (!off.redeemedByRestIds.includes(rest.id)) {
          off.redeemedByRestIds.push(rest.id);
          off.claimsCount = Number(off.claimsCount || 0) + 1;
        }
      }
      if (rest.pendingOfferCode && String(rest.pendingOfferCode).toUpperCase() === effCode) {
        rest.pendingOfferCode = null;
      }
    }

    db.cashfreeOrders[orderId] = {
      ...(intent || {}),
      orderId,
      restId: rest.id,
      type: effType,
      targetId: effTarget,
      planId: effPlan || null,
      billingCycle: effCycle,
      offerCode: effCode || '',
      expectedAmount: minReq || Number(paidAmount || 0),
      paidAmount: Number(paidAmount ?? minReq ?? 0),
      currency: 'INR',
      status: 'PAID',
      paidAt: now.toISOString()
    };

    const receiptAmt = Number(paidAmount ?? minReq ?? 0);
    db.receipts = db.receipts || [];
    db.receipts.unshift({
      id: 'RCPT-' + (1001 + db.receipts.length),
      restId: rest.id,
      type: effType,
      targetId: effTarget,
      amount: receiptAmt,
      utr: orderId,
      gateway: 'Cashfree',
      issuedAt: now.toISOString()
    });
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: now.toISOString(),
      actor: actor || 'Cashfree',
      action: `Cashfree verified ${effTarget} (${orderId}) • ₹${receiptAmt}${effCode ? ' • Offer ' + effCode : ''}`
    });
    writeDb(db);

    io.to(`rest_${rest.id}`).emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: source || 'cashfree_verify' });
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: source || 'cashfree_verify' });

    if (rest.email && rest.email.includes('@')) {
      sendOfficialTemplateEmail(db, 'pay_success', {
        to: rest.email,
        channel: 'partner',
        dedupeKey: `cf_paid:${orderId}`,
        vars: {
          user_name: rest.name + ' Partner',
          restaurant_name: rest.name,
          amount: String(receiptAmt),
          transaction_id: orderId,
          plan_name: String(effTarget || effPlan || 'GROWTH'),
          billing_cycle: effCycle
        },
        extra: {
          details: [
            ['Plan / Package', `${effTarget} (${effCycle})`],
            ['Amount Paid', `₹${receiptAmt}`],
            ['Cashfree Order ID', orderId],
            ...(effCode ? [['Offer Code', effCode]] : [])
          ]
        }
      }).catch(() => {});
    }
    return { ok: true, alreadyActivated: false, planId: rest.subscription?.planId || rest.plan || 'FREE', amount: receiptAmt };
  } finally {
    await releaseDistributedLock(lockKey, lock.lockToken);
  }
}

app.post('/api/payments/cashfree/order', authMiddleware, async (req, res) => {
  const { planId, addonId, type, targetId, billingCycle, offerCode, customerName, customerEmail, customerPhone } = req.body || {};
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });

  // Authoritative backend price & offer validation — NEVER trust frontend-submitted payment amounts
  const priced = validateAndPriceCheckout(db, rest, {
    type: type || (addonId ? 'ADDON' : 'PLAN'),
    planId: planId || targetId,
    addonId: addonId || (type === 'ADDON' ? targetId : null),
    billingCycle,
    offerCode
  });
  if (!priced.ok) return res.status(400).json({ error: priced.error });

  const amountInr = Number(priced.finalAmount);
  const cf = getCashfreeConfig();
  const orderId = 'cf_ord_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  db.cashfreeOrders = db.cashfreeOrders && typeof db.cashfreeOrders === 'object' ? db.cashfreeOrders : {};
  db.cashfreeOrders[orderId] = {
    orderId,
    restId: rest.id,
    type: priced.type,
    targetId: priced.targetId,
    planId: priced.planId,
    billingCycle: priced.billingCycle,
    baseAmount: priced.baseAmount,
    expectedAmount: amountInr,
    offerCode: priced.appliedOffer ? priced.appliedOffer.code : '',
    currency: 'INR',
    status: 'PENDING',
    createdAt: new Date().toISOString()
  };
  writeDb(db);

  if (!cf.appId || !cf.secretKey) {
    if (IS_PROD) {
      return res.status(503).json({ error: 'Online payment gateway is not configured on this server yet.' });
    }
    return res.json({
      ok: true,
      mode: 'test_stub',
      orderId,
      paymentSessionId: 'session_stub_' + Date.now(),
      amount: Number(amountInr.toFixed(2)),
      baseAmount: priced.baseAmount,
      offerCode: priced.appliedOffer ? priced.appliedOffer.code : '',
      currency: 'INR',
      env: cf.env
    });
  }

  try {
    const cleanPhone = String(customerPhone || rest?.mobile || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999';
    const cleanEmail = String(customerEmail || rest?.email || req.user.email || 'posfitlite.pr@gmail.com').trim();
    const cleanName = String(customerName || rest?.name || req.user.name || 'FitLite Merchant').trim();
    const custId = String(req.user.restId || 'cust_' + Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_');
    const fwdProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    const host = String(req.get('host') || 'pos.getfood.store').trim();
    const isLocalHost = host.includes('localhost') || host.startsWith('127.0.0.1');
    const publicEnvUrl = String(process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').trim().replace(/\/+$/, '');
    let origin = (publicEnvUrl && /^https:\/\//i.test(publicEnvUrl) && !isLocalHost)
      ? publicEnvUrl
      : `${(fwdProto === 'https' || !isLocalHost) ? 'https' : fwdProto}://${host}`;
    if (cf.env === 'production' && !origin.startsWith('https://')) {
      origin = /^https:\/\//i.test(publicEnvUrl) ? publicEnvUrl : 'https://pos.getfood.store';
    }

    const r = await fetch(`${cf.baseUrl}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-version': cf.apiVersion,
        'x-client-id': cf.appId,
        'x-client-secret': cf.secretKey
      },
      body: JSON.stringify({
        order_id: orderId,
        order_amount: Number(amountInr.toFixed(2)),
        order_currency: 'INR',
        customer_details: {
          customer_id: custId,
          customer_name: cleanName,
          customer_email: cleanEmail,
          customer_phone: cleanPhone
        },
        order_meta: {
          return_url: `${origin}/?cf_order_id={order_id}&planId=${encodeURIComponent(priced.targetId || '')}&billingCycle=${encodeURIComponent(priced.billingCycle)}`,
          notify_url: `${origin}/api/webhooks/cashfree`
        },
        order_note: `FitLite.Pro ${priced.targetId} (${priced.billingCycle})${priced.appliedOffer ? ' Offer ' + priced.appliedOffer.code : ''}`,
        order_tags: {
          restId: String(rest.id),
          type: String(priced.type),
          targetId: String(priced.targetId),
          planId: String(priced.planId || ''),
          billingCycle: String(priced.billingCycle),
          offerCode: String(priced.appliedOffer ? priced.appliedOffer.code : '')
        }
      })
    });

    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data.message || 'Cashfree order creation failed' });

    io.to('superadmin').emit('restaurant_updated', {
      restId: rest.id,
      action: 'cashfree_order_created',
      orderId: data.order_id,
      amount: data.order_amount,
      source: 'cashfree_order'
    });

    res.json({
      ok: true,
      orderId: data.order_id,
      cfOrderId: data.cf_order_id,
      paymentSessionId: data.payment_session_id,
      amount: data.order_amount,
      baseAmount: priced.baseAmount,
      offerCode: priced.appliedOffer ? priced.appliedOffer.code : '',
      currency: data.order_currency || 'INR',
      env: cf.env
    });
  } catch (err) {
    res.status(500).json({ error: 'Cashfree connection error' });
  }
});

app.post('/api/payments/cashfree/verify', authMiddleware, async (req, res) => {
  const { orderId, planId, billingCycle } = req.body || {};
  if (!orderId) return res.status(400).json({ error: 'orderId required' });
  if (IS_PROD && String(orderId).startsWith('cf_ord_stub_')) {
    return res.status(403).json({ error: 'Test payment orders cannot be verified in production.' });
  }

  const cf = getCashfreeConfig();
  let orderStatus = 'PAID';
  let paidAmount = null;
  let paidCurrency = 'INR';
  let orderTags = {};

  if ((IS_PROD || (cf.appId && cf.secretKey)) && (IS_PROD || !String(orderId).startsWith('cf_ord_stub_'))) {
    if (!cf.appId || !cf.secretKey) {
      return res.status(503).json({ error: 'Cashfree live merchant credentials are not configured on this server yet.' });
    }
    try {
      const r = await fetch(`${cf.baseUrl}/orders/${encodeURIComponent(orderId)}`, {
        method: 'GET',
        headers: {
          'x-api-version': cf.apiVersion,
          'x-client-id': cf.appId,
          'x-client-secret': cf.secretKey
        }
      });
      const data = await r.json();
      if (!r.ok) return res.status(400).json({ error: data.message || 'Cashfree verification failed' });
      orderStatus = data.order_status;
      paidAmount = Number(data.order_amount || 0);
      paidCurrency = data.order_currency || 'INR';
      orderTags = data.order_tags || {};
      if (orderStatus !== 'PAID') {
        const dbFail = readDb();
        if (dbFail.cashfreeOrders && dbFail.cashfreeOrders[orderId]) {
          const isTerminalFail = ['FAILED', 'EXPIRED', 'TERMINATED', 'CANCELLED', 'USER_DROPPED'].includes(orderStatus);
          dbFail.cashfreeOrders[orderId].status = isTerminalFail ? 'FAILED' : 'PENDING';
          dbFail.cashfreeOrders[orderId].gatewayRawStatus = orderStatus;
          if (isTerminalFail) {
            dbFail.cashfreeOrders[orderId].failedAt = new Date().toISOString();
            dbFail.cashfreeOrders[orderId].failureReason = `Payment ${orderStatus}`;
          }
          writeDb(dbFail);
        }
        io.to('superadmin').emit('restaurant_updated', { restId: req.user.restId, source: 'cashfree_not_paid' });
        return res.status(400).json({ error: `Payment not completed (status: ${orderStatus})`, orderStatus });
      }
      if (orderTags.restId && orderTags.restId !== req.user.restId) {
        return res.status(403).json({ error: 'Payment order does not belong to this restaurant.' });
      }
    } catch (err) {
      return res.status(500).json({ error: 'Cashfree verification connection error' });
    }
  } else {
    // Test stub / gateway unconfigured check
    const dbCheck = readDb();
    const existingIntent = dbCheck.cashfreeOrders?.[orderId];
    if (!existingIntent || existingIntent.restId !== req.user.restId) {
      return res.status(404).json({ error: 'Payment order reference not found for this restaurant.' });
    }
    if (!cf.appId || !cf.secretKey) {
      return res.status(503).json({ error: 'Cashfree live merchant credentials are not configured on this server yet.' });
    }
    paidAmount = existingIntent.expectedAmount;
  }

  const act = await activateCashfreeOrderPayment({
    orderId,
    restId: req.user.restId,
    planId: orderTags.planId || planId,
    billingCycle: orderTags.billingCycle || billingCycle,
    type: orderTags.type || 'PLAN',
    targetId: orderTags.targetId || orderTags.planId || planId,
    offerCode: orderTags.offerCode || '',
    paidAmount,
    currency: paidCurrency,
    actor: req.user.email || 'Owner',
    source: 'cashfree_verify'
  });
  if (!act.ok) return res.status(400).json({ error: act.error });

    return res.json({ ok: true, orderId, orderStatus, gateway: 'Cashfree', planId: act.planId, alreadyActivated: !!act.alreadyActivated });
});

app.post('/api/payments/cashfree/cancel', authMiddleware, (req, res) => {
  const { orderId, reason } = req.body || {};
  if (!orderId) return res.status(400).json({ error: 'orderId required' });
  const db = readDb();
  const intent = db.cashfreeOrders?.[orderId];
  if (!intent || intent.restId !== req.user.restId) {
    return res.status(404).json({ error: 'Order not found' });
  }
  if (intent.status !== 'PAID' && intent.status !== 'Refunded') {
    intent.status = 'FAILED';
    intent.failedAt = new Date().toISOString();
    intent.failureReason = String(reason || 'Payment cancelled or declined in checkout').slice(0, 200);
    writeDb(db);
    io.to('superadmin').emit('restaurant_updated', { restId: req.user.restId, source: 'cashfree_cancelled' });
  }
  res.json({ ok: true, orderId, status: intent.status });
});

app.post('/api/webhooks/cashfree', async (req, res) => {
  const cf = getCashfreeConfig();
  const whSecret = (process.env.CASHFREE_WEBHOOK_SECRET || cf.secretKey || '').trim();
  const sig = req.headers['x-webhook-signature'] || '';
  const ts = req.headers['x-webhook-timestamp'] || '';
  if (!whSecret) {
    if (IS_PROD || cf.env === 'production') {
      return res.status(503).json({ error: 'Cashfree webhook secret not configured.' });
    }
    return res.status(401).json({ error: 'Webhook verification secret required.' });
  }
  if (!sig || !ts) return res.status(401).json({ error: 'Missing Cashfree webhook signature' });
  const rawBody = req.rawBody || JSON.stringify(req.body || {});
  const expected = crypto.createHmac('sha256', whSecret).update(ts + rawBody).digest('base64');
  const sBuf = Buffer.from(String(sig));
  const eBuf = Buffer.from(expected);
  if (sBuf.length !== eBuf.length || !crypto.timingSafeEqual(sBuf, eBuf)) {
    return res.status(400).json({ error: 'Invalid Cashfree webhook signature' });
  }
  if (/^\d+$/.test(String(ts).trim())) {
    const rawNum = Number(String(ts).trim());
    const tsMs = rawNum < 1e12 ? rawNum * 1000 : rawNum;
    if (Math.abs(Date.now() - tsMs) > 15 * 60 * 1000) {
      return res.status(400).json({ error: 'Stale Cashfree webhook timestamp' });
    }
  }
  const eventType = req.body?.type || '';
  if (eventType === 'PAYMENT_SUCCESS_WEBHOOK') {
    const orderData = req.body?.data?.order || {};
    const tags = orderData.order_tags || {};
    if (orderData.order_id && tags.restId) {
      await activateCashfreeOrderPayment({
        orderId: orderData.order_id,
        restId: tags.restId,
        planId: tags.planId,
        billingCycle: tags.billingCycle || 'monthly',
        type: tags.type || 'PLAN',
        targetId: tags.targetId || tags.planId,
        offerCode: tags.offerCode || '',
        paidAmount: orderData.order_amount !== undefined ? Number(orderData.order_amount) : undefined,
        currency: orderData.order_currency || 'INR',
        actor: 'Cashfree Webhook',
        source: 'cashfree_webhook'
      });
    }
  } else if (eventType === 'PAYMENT_FAILED_WEBHOOK' || eventType === 'PAYMENT_USER_DROPPED_WEBHOOK') {
    const orderData = req.body?.data?.order || {};
    const errDetails = req.body?.data?.error_details || {};
    const orderId = orderData.order_id;
    const dbFail = readDb();
    if (orderId && dbFail.cashfreeOrders?.[orderId] && dbFail.cashfreeOrders[orderId].status !== 'PAID') {
      dbFail.cashfreeOrders[orderId].status = 'FAILED';
      dbFail.cashfreeOrders[orderId].gatewayRawStatus = eventType;
      dbFail.cashfreeOrders[orderId].failedAt = new Date().toISOString();
      dbFail.cashfreeOrders[orderId].failureReason = errDetails.error_description || errDetails.error_reason || (eventType === 'PAYMENT_USER_DROPPED_WEBHOOK' ? 'Customer dropped off' : 'Gateway payment failed');
      writeDb(dbFail);
      io.to('superadmin').emit('restaurant_updated', { restId: dbFail.cashfreeOrders[orderId].restId, source: 'cashfree_failed_webhook' });
    }
  }
  res.json({ ok: true });
});


// 10. RESTAURANT ONLINE STORE & CUSTOMER ACCOUNT SYSTEM (Multi-Tenant Subdomains)
const RESERVED_STORE_SLUGS = new Set([
  'www', 'pos', 'app', 'api', 'admin', 'superadmin', 'mail', 'smtp', 'imap', 'pop',
  'ftp', 'cdn', 'static', 'assets', 'blog', 'docs', 'help', 'support', 'status',
  'billing', 'pay', 'payments', 'auth', 'login', 'signup', 'getfood', 'fitlite',
  'test', 'staging', 'dev', 'sandbox', 'ns1', 'ns2', 'localhost', 'root'
]);

function normalizeSlug(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
}

function validateStoreSlug(rawSlug, db, excludeRestId) {
  const slug = normalizeSlug(rawSlug);
  if (!slug || slug.length < 3 || slug.length > 50) {
    return { ok: false, error: 'Store slug must be 3 to 50 characters (lowercase letters, numbers, hyphens).' };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/.test(slug) || slug.includes('--')) {
    return { ok: false, error: 'Invalid slug format. Use lowercase letters, numbers, and single hyphens.' };
  }
  if (RESERVED_STORE_SLUGS.has(slug)) {
    return { ok: false, error: `Subdomain "${slug}" is reserved and cannot be used.` };
  }
  const conflict = (db.restaurants || []).find(r => r.slug === slug && r.id !== excludeRestId);
  if (conflict) {
    return { ok: false, error: `Subdomain "${slug}.pos.getfood.store" is already taken.` };
  }
  return { ok: true, slug };
}

function extractSubdomainSlug(req) {
  const explicit = req.query?.slug || req.params?.slug || req.body?.storeSlug || req.headers['x-store-slug'];
  if (explicit) return normalizeSlug(explicit);
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].trim().toLowerCase();
  if (!rawHost) return '';
  if (rawHost.endsWith('.pos.getfood.store')) {
    const sub = rawHost.slice(0, -'.pos.getfood.store'.length);
    return sub && !sub.includes('.') ? sub : '';
  }
  if (rawHost.endsWith('.getfood.store')) {
    const sub = rawHost.slice(0, -'.getfood.store'.length);
    return sub && sub !== 'pos' && !sub.includes('.') ? sub : '';
  }
  if (rawHost.endsWith('.localhost')) {
    const sub = rawHost.slice(0, -'.localhost'.length);
    return sub && !sub.includes('.') ? sub : '';
  }
  return '';
}

function buildPublicStoreUrl(slug) {
  const clean = normalizeSlug(slug);
  return clean ? `https://${clean}.getfood.store` : 'https://pos.getfood.store';
}

function resolveStoreTenant(req, db) {
  const slug = extractSubdomainSlug(req);
  if (!slug) return { ok: false, status: 400, error: 'Store subdomain or slug is required.' };
  if (RESERVED_STORE_SLUGS.has(slug)) return { ok: false, status: 404, error: 'Reserved subdomain.' };
  const rest = (db.restaurants || []).find(r => r.slug === slug);
  if (!rest) return { ok: false, status: 404, error: 'Restaurant store not found.' };
  return { ok: true, slug, rest };
}

function normalizeCustomerMobile(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return '+91' + digits;
}

function hasSmsOtpProvider() {
  const provider = String(process.env.SMS_OTP_PROVIDER || '').trim().toLowerCase();
  if (provider === 'test_mock' && process.env.NODE_ENV === 'test') return true;
  if (provider === 'msg91' && process.env.MSG91_AUTH_KEY) return true;
  if (provider === 'twilio' && process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) return true;
  return false;
}

const customerOtpStore = new Map();
const customerLoginAttempts = new Map();

function getTaxRateFromRest(rest) {
  const m = rest.taxMode || 'GST_5';
  if (m === 'NON_GST') return 0;
  if (m === 'GST_12') return 12;
  if (m === 'GST_18') return 18;
  if (m === 'CUSTOM') return Number(rest.customGstRate || 0);
  return 5;
}

function sanitizePublicStore(db, rest) {
  ent.resolveActiveSubscription(rest);
  const feat = ent.hasFeature(db, rest, 'onlineOrdering');
  const limits = ent.getEffectiveLimits(db, rest);
  const used = Number(rest.usage?.completedVisits || 0);
  const withinLimit = limits.monthlyVisits === Infinity || used < limits.monthlyVisits;
  const sc = rest.storeConfig || {};
  const orderingAllowed = feat.allowed && withinLimit && !sc.temporaryPaused && rest.status === 'Active';
  let pauseReason = '';
  if (!feat.allowed) pauseReason = feat.reason === 'SUBSCRIPTION_EXPIRED' ? 'Store online ordering is temporarily unavailable (subscription expired).' : 'Online ordering is not active on this plan.';
  else if (!withinLimit) pauseReason = 'Monthly order limit reached for this restaurant.';
  else if (sc.temporaryPaused) pauseReason = 'Restaurant has temporarily paused online ordering.';

  return {
    restId: rest.id,
    slug: rest.slug,
    storeUrl: buildPublicStoreUrl(rest.slug),
    subdomainUrl: `https://${rest.slug}.pos.getfood.store`,
    name: sc.storeName || rest.name,
    description: sc.description || '',
    logoUrl: sc.logoUrl || rest.logoDataUrl || '',
    coverImageUrl: sc.coverImageUrl || '',
    address: sc.address || rest.address || '',
    mapsLink: rest.mapsLink || '',
    contactPhone: sc.contactPhone || rest.mobile || '',
    contactEmail: sc.contactEmail || rest.email || '',
    openTime: sc.openTime || '09:00',
    closeTime: sc.closeTime || '23:00',
    deliveryEnabled: sc.deliveryEnabled !== false,
    takeawayEnabled: sc.takeawayEnabled !== false,
    deliveryRadiusKm: Number(sc.deliveryRadiusKm ?? 6),
    deliveryCharge: Number(sc.deliveryCharge ?? 30),
    freeDeliveryAbove: Number(sc.freeDeliveryAbove ?? 499),
    minOrderAmount: Number(sc.minOrderAmount ?? 0),
    prepTimeMins: Number(sc.prepTimeMins ?? 25),
    taxRate: getTaxRateFromRest(rest),
    taxMode: rest.taxMode || 'GST_5',
    upiId: rest.upiId || '',
    paymentMethods: {
      cod: sc.paymentMethods?.cod !== false,
      payAtCounter: sc.paymentMethods?.payAtCounter !== false,
      upi: false,
      upiComingSoon: true,
      onlineGateway: false
    },
    orderingAllowed,
    pauseReason,
    menu: (rest.menu || []).filter(m => m.available !== false).map(m => ({
      id: m.id, name: m.name, desc: m.desc, price: Number(m.price), cat: m.cat, veg: !!m.veg, imageUrl: m.imageUrl || ''
    }))
  };
}

// Socket.IO authenticated connection & strict tenant room isolation
io.use((socket, next) => {
  const hdrTok = String(socket.handshake?.headers?.authorization || '').startsWith('Bearer ')
    ? String(socket.handshake.headers.authorization).slice(7).trim()
    : null;
  const cookieHeader = socket.handshake?.headers?.cookie || '';
  const cookieTok = parseCookieVal(cookieHeader, 'fitlite_sa_auth_token') || parseCookieVal(cookieHeader, 'fitlite_auth_token');
  const authTok = socket.handshake?.auth?.token || hdrTok || cookieTok;
  if (!authTok) return next(new Error('SOCKET_AUTH_REQUIRED'));
  try {
    const decoded = jwt.verify(authTok, JWT_SECRET);
    const check = validateUserSessionState(decoded);
    if (!check.ok) return next(new Error(check.code || 'SOCKET_FORBIDDEN'));
    socket.user = decoded;
    return next();
  } catch (err) {
    return next(new Error('SOCKET_INVALID_TOKEN'));
  }
});

io.on('connection', (socket) => {
  let joinHits = 0;
  let joinResetAt = Date.now() + 10000;
  const allowJoinEvent = () => {
    const now = Date.now();
    if (now >= joinResetAt) { joinHits = 0; joinResetAt = now + 10000; }
    joinHits += 1;
    return joinHits <= 20;
  };
  const db = readDb();
  if (hasSaPortalAccess(socket.user, db, Object.keys(SA_MODULE_LABELS))) {
    socket.join('superadmin');
  } else if (socket.user?.restId && socket.user.restId !== 'PLATFORM') {
    socket.join(`rest_${socket.user.restId}`);
  }
  socket.on('join_superadmin', () => {
    if (!allowJoinEvent()) return;
    if (hasSaPortalAccess(socket.user, readDb(), Object.keys(SA_MODULE_LABELS))) {
      socket.join('superadmin');
    } else {
      socket.emit('socket_error', { error: 'UNAUTHORIZED_SUPERADMIN_JOIN' });
    }
  });
  socket.on('join_restaurant', (restId) => {
    if (!allowJoinEvent()) return;
    if (!restId || typeof restId !== 'string' || restId.length > 80) return;
    const dbCur = readDb();
    const canonRestId = resolveCanonicalRestId(dbCur, restId);
    if (hasSaPortalAccess(socket.user, dbCur, Object.keys(SA_MODULE_LABELS)) || (socket.user?.restId === canonRestId && canonRestId !== 'PLATFORM')) {
      socket.join(`rest_${canonRestId}`);
    } else {
      socket.emit('socket_error', { error: 'UNAUTHORIZED_ROOM_JOIN' });
    }
  });
});

// Read-only public storefront status namespace (zero PII, strictly slug-scoped order status pushes)
const pubStoreNsp = typeof io?.of === 'function' ? io.of('/public-store') : null;
if (pubStoreNsp) {
  pubStoreNsp.on('connection', (socket) => {
    let pubJoinHits = 0;
    let pubResetAt = Date.now() + 10000;
    socket.on('join_store_feed', (payload) => {
      const now = Date.now();
      if (now >= pubResetAt) { pubJoinHits = 0; pubResetAt = now + 10000; }
      pubJoinHits += 1;
      if (pubJoinHits > 20) return;
      const slug = String(payload?.slug || payload || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!slug || slug.length > 80) return;
      const dbCur = readDb();
      const rest = (dbCur.restaurants || []).find(r => String(r.slug || '').toLowerCase() === slug);
      if (rest && rest.status === 'Active' && rest.storeConfig?.published) {
        socket.join(`pub_${rest.slug}`);
      }
    });
  });
}

function emitPublicStoreOrderEvent(rest, order) {
  if (!pubStoreNsp || !rest?.slug || !order?.id) return;
  pubStoreNsp.to(`pub_${rest.slug}`).emit('store_order_status', {
    storeSlug: rest.slug,
    orderId: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    updatedAt: order.updatedAt,
    billNo: order.billNo || ('INV-' + order.id)
  });
}

// Public Storefront Endpoint (Hostname or ?slug= tenant isolated)
app.get('/api/public/store', (req, res) => {
  const db = readDb();
  const resolved = resolveStoreTenant(req, db);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error });
  const rest = resolved.rest;
  if (rest.status === 'Banned' || rest.status === 'Suspended') {
    return res.status(403).json({ error: 'This restaurant store is currently suspended.' });
  }
  if (!rest.storeConfig?.published) {
    return res.status(404).json({ error: 'This restaurant store is not published yet.' });
  }
  return res.json({ ok: true, store: sanitizePublicStore(db, rest) });
});

// Lightweight public order status lookup for customer tracker fallback (zero PII returned)
app.get('/api/public/store/order-status', (req, res) => {
  const rl = checkIpRateLimit('pub_store_status', req, 120, 60 * 1000);
  if (!rl.ok) return res.status(429).json({ error: 'Too many status requests.' });
  const db = readDb();
  const resolved = resolveStoreTenant(req, db);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error });
  const rest = resolved.rest;
  const rawIds = String(req.query?.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 25);
  if (!rawIds.length) return res.json({ ok: true, statuses: [] });
  const idSet = new Set(rawIds);
  const statuses = (rest.onlineOrders || [])
    .filter(o => o && idSet.has(o.id))
    .map(o => ({
      id: o.id,
      status: o.status,
      paymentStatus: o.paymentStatus,
      updatedAt: o.updatedAt,
      billNo: o.billNo || ('INV-' + o.id)
    }));
  return res.json({ ok: true, statuses });
});

function getQrClientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = xff || req.ip || req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/i, '').trim().slice(0, 64);
}

function getQrUaSig(req) {
  return String(req.headers['user-agent'] || '').trim().toLowerCase().slice(0, 160);
}

function isSameQrPhoneSeat(seat, deviceId, cookieDid, reqIp, reqUa) {
  if (!seat) return false;
  if (deviceId && seat.qrDeviceId && seat.qrDeviceId === deviceId) return true;
  if (cookieDid && seat.qrDeviceId && seat.qrDeviceId === cookieDid) return true;
  // Catch repeated QR scans from in-app QR scanners / incognito on the exact same phone (same IP + same phone UA)
  if (!cookieDid && reqIp && reqUa && seat.qrIp === reqIp && seat.qrUa === reqUa) {
    if (seat.booked || (Array.isArray(seat.items) && seat.items.length > 0)) return true;
  }
  return false;
}

// Dine-In Table QR Menu Loader (No customer registration required, works even if delivery storefront is unpublished)
app.get('/api/public/qr-table', (req, res) => {
  const db = readDb();
  const rawSlug = req.query?.slug || '';
  const rawRestId = resolveCanonicalRestId(db, req.query?.restId || '');
  let rest = null;
  if (rawRestId) rest = (db.restaurants || []).find(r => r.id === rawRestId || (Array.isArray(r.legacyIds) && r.legacyIds.includes(req.query?.restId)));
  if (!rest && rawSlug) rest = (db.restaurants || []).find(r => r.slug === normalizeSlug(rawSlug));
  if (!rest) {
    const resolved = resolveStoreTenant(req, db);
    if (resolved.ok) rest = resolved.rest;
  }
  if (!rest) return res.status(404).json({ error: 'Restaurant not found for this QR code.' });
  if (rest.status === 'Banned' || rest.status === 'Suspended') {
    return res.status(403).json({ error: 'This restaurant is currently unavailable.' });
  }

  const reqTable = String(req.query?.table || 'T1').trim().toUpperCase();
  const cookieDid = parseCookieVal(req.headers.cookie, 'fitlite_qr_did').slice(0, 80);
  const queryDid = String(req.query?.deviceId || '').trim().slice(0, 80);
  const deviceId = cookieDid || queryDid;
  const reqIp = getQrClientIp(req);
  const reqUa = getQrUaSig(req);
  if (deviceId && !cookieDid) {
    const isHttps = IS_PROD || String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase() === 'https';
    res.setHeader('Set-Cookie', `fitlite_qr_did=${encodeURIComponent(deviceId)}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`);
  }
  const tables = rest.tables || {};
  const matchedKey = Object.keys(tables).find(k => k.toUpperCase() === reqTable) || reqTable;
  const tbl = tables[matchedKey] || (matchedKey === 'ONLINE' ? { label: 'Online / Takeaway', seats: [{ seatNo: 1, guest: 'Takeaway' }] } : null);
  const storePayload = sanitizePublicStore(db, rest);
  storePayload.orderingAllowed = rest.status === 'Active';
  storePayload.pauseReason = '';
  const rawSeats = (matchedKey === 'ONLINE'
    ? (Array.isArray(tbl?.seats) ? tbl.seats.slice(0, 1) : [{ seatNo: 1, guest: 'Takeaway', items: [], booked: false }])
    : (Array.isArray(tbl?.seats) ? tbl.seats.slice(0, 4) : [1, 2, 3, 4].map(n => ({ seatNo: n, guest: `Seat ${n}`, items: [], booked: false }))));
  while (matchedKey !== 'ONLINE' && rawSeats.length < 4) {
    const n = rawSeats.length + 1;
    rawSeats.push({ seatNo: n, guest: `Seat ${n}`, items: [], booked: false });
  }
  const mappedSeats = rawSeats.map((s, i) => {
    const items = Array.isArray(s.items) ? s.items : [];
    const itemCount = items.reduce((acc, it) => acc + Number(it.qty || 1), 0);
    const subtotal = items.reduce((acc, it) => acc + Number(it.price || 0) * Number(it.qty || 1), 0);
    const isMine = isSameQrPhoneSeat(s, deviceId, cookieDid, reqIp, reqUa);
    const isOccupied = Boolean(items.length > 0 || s.booked || (s.qrDeviceId && !isMine));
    return {
      seatNo: s.seatNo || (i + 1),
      guest: s.guest || `Seat ${i + 1}`,
      hasItems: items.length > 0,
      itemCount,
      subtotal,
      booked: !!s.booked,
      isMine,
      isOccupied,
      guestPhone: isMine ? (s.guestPhone || '') : undefined,
      myItems: isMine ? items.map(it => ({ id: it.id, name: it.name, qty: it.qty, price: Number(it.price || 0) })) : undefined
    };
  });
  let mySeatIdx = mappedSeats.findIndex(s => s.isMine);
  // Also prevent same phone from occupying multiple tables at once in the same restaurant
  let activeOtherTable = null;
  if (mySeatIdx < 0 && matchedKey !== 'ONLINE') {
    for (const [tKey, tVal] of Object.entries(tables)) {
      if (tKey === matchedKey || tKey === 'ONLINE' || !Array.isArray(tVal?.seats)) continue;
      const hitIdx = tVal.seats.findIndex(s => (s.booked || (Array.isArray(s.items) && s.items.length > 0)) && isSameQrPhoneSeat(s, deviceId, cookieDid, reqIp, reqUa));
      if (hitIdx >= 0) {
        activeOtherTable = { tableKey: tKey, tableLabel: tVal.label || tKey, seatNo: tVal.seats[hitIdx].seatNo || (hitIdx + 1) };
        break;
      }
    }
  }
  let recommendedSeatIdx = mySeatIdx;
  if (recommendedSeatIdx < 0) recommendedSeatIdx = mappedSeats.findIndex(s => !s.isOccupied);
  const tableFull = matchedKey !== 'ONLINE' && mySeatIdx < 0 && recommendedSeatIdx < 0;
  if (recommendedSeatIdx < 0 && matchedKey === 'ONLINE') recommendedSeatIdx = 0;

  // Fetch past settled bills ONLY belonging to this customer's IP + Phone/Device signature
  const pastBills = (rest.billHistory || [])
    .filter(b => {
      if (!b) return false;
      if (deviceId && b.customerQrDeviceId && b.customerQrDeviceId === deviceId) return true;
      if (reqIp && b.customerQrIp && b.customerQrIp === reqIp && (!b.customerQrUa || !reqUa || b.customerQrUa === reqUa)) return true;
      return false;
    })
    .slice(0, 15)
    .map(b => ({
      id: b.id,
      date: b.date,
      time: b.time,
      table: b.table,
      method: b.method,
      taxLabel: b.taxLabel,
      total: Number(b.total || 0),
      items: Array.isArray(b.items) ? b.items.map(it => ({ name: it.name, qty: it.qty, price: Number(it.price || 0) })) : []
    }));

  return res.json({
    ok: true,
    tableKey: matchedKey,
    tableLabel: tbl?.label || (matchedKey === 'ONLINE' ? 'Takeaway / Online' : `Table ${matchedKey.replace(/\D+/g, '') || matchedKey}`),
    recommendedSeatIdx,
    mySeatIdx,
    tableFull,
    activeLocked: mySeatIdx >= 0 || Boolean(activeOtherTable),
    activeOtherTable,
    resolvedDeviceId: (mySeatIdx >= 0 && rawSeats[mySeatIdx]?.qrDeviceId) ? rawSeats[mySeatIdx].qrDeviceId : deviceId,
    seats: mappedSeats,
    pastBills,
    store: storePayload
  });
});

// Strict Dine-In Table QR Ordering:
// 1) Busy seats belonging to another customer are STRICTLY blocked (no stranger can enter).
// 2) One phone (deviceId cookie OR IP+Phone signature) gets max 1 active unpaid seat until settled.
app.post('/api/public/qr-order', async (req, res) => {
  const rl = checkIpRateLimit('qr_order', req, 40, 60 * 1000);
  if (!rl.ok) return res.status(429).json({ error: `Too many requests. Please wait ${rl.retryAfterSec}s.` });
  const { restId, slug, tableKey, seatIdx, items, guestName, guestPhone, deviceId, explicitSeat } = req.body || {};
  const snapDb = readDb();
  const resolvedQrRestId = resolveCanonicalRestId(snapDb, restId || '');
  const snapRest = snapDb.restaurants.find(r => (resolvedQrRestId && r.id === resolvedQrRestId) || (restId && Array.isArray(r.legacyIds) && r.legacyIds.includes(restId)) || (slug && r.slug === normalizeSlug(slug)));
  if (!snapRest || snapRest.status !== 'Active') return res.status(404).json({ error: 'Restaurant not available' });

  const cookieDid = parseCookieVal(req.headers.cookie, 'fitlite_qr_did').slice(0, 80);
  const bodyDid = String(deviceId || '').trim().slice(0, 80);
  const effectiveDeviceId = cookieDid || bodyDid;
  const reqIp = getQrClientIp(req);
  const reqUa = getQrUaSig(req);

  const lockKey = `rest_sync:${snapRest.id}`;
  const lock = await acquireDistributedLock(lockKey, 10000, { op: 'qr_order' });
  if (!lock?.acquired) return res.status(409).json({ error: 'Please tap Send Order again.' });

  try {
    const db = readDb();
    const rest = db.restaurants.find(r => r.id === snapRest.id);
    if (!rest || rest.status !== 'Active') return res.status(404).json({ error: 'Restaurant not available' });
    const cleanTKey = String(tableKey || 'T1').trim().toUpperCase();
    const matchedTKey = Object.keys(rest.tables || {}).find(k => k.toUpperCase() === cleanTKey) || cleanTKey;
    const table = rest.tables?.[matchedTKey];
    if (!table || !Array.isArray(table.seats)) return res.status(400).json({ error: 'Invalid table' });

    const reqIdx = Math.max(0, Number(seatIdx || 0));
    let finalIdx = reqIdx;

    if (matchedTKey !== 'ONLINE') {
      // Strictly keep 4 seats max per table for Dine-In QR ordering
      if (table.seats.length > 4) table.seats = table.seats.slice(0, 4);
      while (table.seats.length < 4) {
        const nextNo = table.seats.length + 1;
        table.seats.push({ seatNo: nextNo, guest: `Seat ${nextNo}`, items: [], discount: 0, booked: false });
      }
      // Block if this phone already has an unpaid active seat at ANOTHER table in this restaurant
      for (const [tKey, tVal] of Object.entries(rest.tables || {})) {
        if (tKey === matchedTKey || tKey === 'ONLINE' || !Array.isArray(tVal?.seats)) continue;
        const otherHit = tVal.seats.slice(0, 4).find(s => (s.booked || (Array.isArray(s.items) && s.items.length > 0)) && isSameQrPhoneSeat(s, effectiveDeviceId, cookieDid, reqIp, reqUa));
        if (otherHit) {
          return res.status(409).json({
            ok: false,
            blocked: 'ONE_SEAT_PER_PHONE',
            error: `Your phone already has an active unpaid bill at ${tVal.label || tKey} (Seat ${otherHit.seatNo}). Please settle that bill first.`
          });
        }
      }

      const ownIdx = table.seats.slice(0, 4).findIndex(s => (s.booked || (Array.isArray(s.items) && s.items.length > 0)) && isSameQrPhoneSeat(s, effectiveDeviceId, cookieDid, reqIp, reqUa));
      if (ownIdx >= 0 && reqIdx !== ownIdx) {
        return res.status(409).json({
          ok: false,
          blocked: 'ONE_SEAT_PER_PHONE',
          activeSeatIdx: ownIdx,
          activeSeatNo: table.seats[ownIdx].seatNo || (ownIdx + 1),
          error: `One phone can only order on 1 active seat at a time. Your phone is active on Seat ${table.seats[ownIdx].seatNo || (ownIdx + 1)} until bill settlement.`
        });
      }

      if (finalIdx >= 4) {
        if (explicitSeat) {
          return res.status(409).json({ ok: false, blocked: 'TABLE_FULL', error: 'All 4 seats on this table are currently occupied. Please ask staff or scan another table.' });
        }
        finalIdx = 0;
      }

      const targetSeat = table.seats[finalIdx];
      const targetMine = isSameQrPhoneSeat(targetSeat, effectiveDeviceId, cookieDid, reqIp, reqUa);
      const targetOccupiedByOther = targetSeat && !targetMine && (
        Boolean(targetSeat.booked) ||
        Boolean(Array.isArray(targetSeat.items) && targetSeat.items.length > 0) ||
        Boolean(targetSeat.qrDeviceId)
      );

      if (targetOccupiedByOther) {
        if (explicitSeat) {
          return res.status(409).json({
            ok: false,
            blocked: 'SEAT_BUSY',
            error: `Seat ${targetSeat.seatNo || (finalIdx + 1)} is already occupied by another customer. Choose a free seat.`
          });
        }
        // Concurrent race protection across the 4 seats ONLY (strictly no 5th seat creation)
        const freeIdx = table.seats.slice(0, 4).findIndex(s => !s.booked && (!Array.isArray(s.items) || s.items.length === 0) && !s.qrDeviceId);
        if (freeIdx >= 0) {
          finalIdx = freeIdx;
        } else {
          return res.status(409).json({ ok: false, blocked: 'TABLE_FULL', error: 'All 4 seats on this table are currently occupied. Please ask staff or scan another table.' });
        }
      }
    }

    const seat = table.seats[finalIdx];
    if (!seat) return res.status(400).json({ error: 'Invalid seat' });
    seat.items = Array.isArray(seat.items) ? seat.items : [];

    const added = [];
    (Array.isArray(items) ? items : []).forEach(reqItem => {
      const m = (rest.menu || []).find(x => x.id === reqItem.id && x.available !== false);
      const qty = Math.max(1, Math.min(50, Number(reqItem.qty || 1)));
      if (m) {
        const existing = seat.items.find(i => i.id === m.id && i.source === 'QR');
        if (existing) existing.qty += qty;
        else seat.items.push({ id: m.id, name: m.name, price: Number(m.price), qty, source: 'QR' });
        added.push({ id: m.id, name: m.name, qty, price: Number(m.price) });
      }
    });
    if (!added.length) return res.status(400).json({ error: 'No valid available menu items selected' });

    const cleanGuest = String(guestName || '').trim().slice(0, 40);
    if (cleanGuest) seat.guest = cleanGuest;
    else if (!seat.guest || /^Seat\s*\d+$/i.test(String(seat.guest))) seat.guest = `Seat ${seat.seatNo || (finalIdx + 1)}`;

    const cleanPhone = String(guestPhone || '').replace(/\D/g, '').slice(-10);
    if (cleanPhone.length === 10) seat.guestPhone = cleanPhone;

    const boundDeviceId = seat.qrDeviceId || effectiveDeviceId || (`qrd_${Date.now().toString(36)}`);
    seat.qrDeviceId = boundDeviceId;
    if (reqIp) seat.qrIp = reqIp;
    if (reqUa) seat.qrUa = reqUa;
    seat.booked = true;
    seat.bookedAt = seat.bookedAt || new Date().toISOString();

    if (!cookieDid || cookieDid !== boundDeviceId) {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase();
      const isHttps = IS_PROD || proto === 'https';
      res.setHeader('Set-Cookie', `fitlite_qr_did=${encodeURIComponent(boundDeviceId)}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`);
    }

    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = new Date().toISOString();
    writeDb(db);
    await flushPersistence();

    const mappedSeats = (matchedTKey === 'ONLINE' ? table.seats.slice(0, 1) : table.seats.slice(0, 4)).map((s, i) => {
      const sItems = Array.isArray(s.items) ? s.items : [];
      const isMine = (i === finalIdx) || isSameQrPhoneSeat(s, boundDeviceId, cookieDid, reqIp, reqUa);
      return {
        seatNo: s.seatNo || (i + 1),
        guest: s.guest || `Seat ${i + 1}`,
        hasItems: sItems.length > 0,
        itemCount: sItems.reduce((acc, it) => acc + Number(it.qty || 1), 0),
        subtotal: sItems.reduce((acc, it) => acc + Number(it.price || 0) * Number(it.qty || 1), 0),
        booked: !!s.booked,
        isMine,
        guestPhone: isMine ? (s.guestPhone || '') : undefined,
        isOccupied: Boolean(sItems.length > 0 || s.booked || (s.qrDeviceId && !isMine)),
        myItems: isMine ? sItems.map(it => ({ id: it.id, name: it.name, qty: it.qty, price: Number(it.price || 0) })) : undefined
      };
    });

    io.to(`rest_${rest.id}`).to('superadmin').emit('dinein_qr_order', { restId: rest.id, tableKey: matchedTKey, seatIdx: finalIdx, seatNo: seat.seatNo, added, guest: seat.guest, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
    io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, tableKey: matchedTKey, seatIdx: finalIdx, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
    res.json({
      ok: true,
      tableKey: matchedTKey,
      seatIdx: finalIdx,
      seatNo: seat.seatNo || (finalIdx + 1),
      guest: seat.guest,
      reassigned: finalIdx !== reqIdx,
      mySeatIdx: finalIdx,
      activeLocked: true,
      resolvedDeviceId: boundDeviceId,
      added,
      seats: mappedSeats,
      syncVersion: rest.syncVersion,
      updatedAt: rest.updatedAt
    });
  } finally {
    if (lock?.acquired) await releaseDistributedLock(lockKey, lock.lockToken);
  }
});

// Restaurant Store Builder Endpoints (Strictly scoped to req.user.restId)
app.get('/api/store/config', authMiddleware, (req, res) => {
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  ent.resolveActiveSubscription(rest);
  const feat = ent.hasFeature(db, rest, 'onlineOrdering');
  const limits = ent.getEffectiveLimits(db, rest);
  res.json({
    ok: true,
    entitlement: feat,
    usage: { completedVisits: rest.usage?.completedVisits || 0, monthlyLimit: limits.monthlyVisits },
    slug: rest.slug,
    storeUrl: buildPublicStoreUrl(rest.slug),
    subdomainUrl: `https://${rest.slug}.pos.getfood.store`,
    storeConfig: rest.storeConfig,
    menu: rest.menu
  });
});

app.put('/api/store/config', authMiddleware, requireFeature('onlineOrdering'), async (req, res) => {
  const db = req.db;
  const rest = req.rest;
  const body = req.body || {};

  if (body.slug !== undefined && normalizeSlug(body.slug) !== rest.slug) {
    const check = validateStoreSlug(body.slug, db, rest.id);
    if (!check.ok) return res.status(400).json({ error: check.error });
    rest.slug = check.slug;
  }

  const sc = rest.storeConfig || {};
  const strFields = ['storeName', 'description', 'openTime', 'closeTime', 'contactPhone', 'contactEmail', 'address'];
  strFields.forEach(k => {
    if (body[k] !== undefined) sc[k] = String(body[k]).trim().slice(0, 500);
  });
  if (body.logoUrl !== undefined) sc.logoUrl = String(body.logoUrl || '').trim().slice(0, 350000);
  if (body.coverImageUrl !== undefined) sc.coverImageUrl = String(body.coverImageUrl || '').trim().slice(0, 350000);
  if (body.published !== undefined) sc.published = !!body.published;
  if (body.temporaryPaused !== undefined) sc.temporaryPaused = !!body.temporaryPaused;
  if (body.deliveryEnabled !== undefined) sc.deliveryEnabled = !!body.deliveryEnabled;
  if (body.takeawayEnabled !== undefined) sc.takeawayEnabled = !!body.takeawayEnabled;
  if (body.deliveryRadiusKm !== undefined) sc.deliveryRadiusKm = Math.max(0, Number(body.deliveryRadiusKm) || 0);
  if (body.deliveryCharge !== undefined) sc.deliveryCharge = Math.max(0, Number(body.deliveryCharge) || 0);
  if (body.freeDeliveryAbove !== undefined) sc.freeDeliveryAbove = Math.max(0, Number(body.freeDeliveryAbove) || 0);
  if (body.minOrderAmount !== undefined) sc.minOrderAmount = Math.max(0, Number(body.minOrderAmount) || 0);
  if (body.prepTimeMins !== undefined) sc.prepTimeMins = Math.max(5, Number(body.prepTimeMins) || 25);
  if (body.paymentMethods && typeof body.paymentMethods === 'object') {
    sc.paymentMethods = {
      cod: body.paymentMethods.cod !== false,
      payAtCounter: body.paymentMethods.payAtCounter !== false,
      upi: false,
      onlineGateway: false // Disabled until properly configured and approved
    };
  }
  rest.storeConfig = sc;
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, slug: rest.slug, storeUrl: buildPublicStoreUrl(rest.slug), subdomainUrl: `https://${rest.slug}.pos.getfood.store`, storeConfig: rest.storeConfig, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
});

app.post('/api/menu/parse-import', authMiddleware, async (req, res) => {
  const rl = checkIpRateLimit('menu_parse_import', req, 20, 10 * 60 * 1000);
  if (!rl.ok) {
    return res.status(429).json({ error: `Too many menu import requests. Try again in ${rl.retryAfterSec}s.` });
  }
  try {
    const db = readDb();
    const rest = db.restaurants.find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
    const role = String(req.user.role || '').trim();
    const isOwnerOrMgr = role === 'Restaurant Owner' || role === 'Manager' || role === 'Admin' || role === 'Superadmin';
    let actorPerms = {};
    if (!isOwnerOrMgr && req.user.staffId && Array.isArray(rest.staff)) {
      const staffRec = rest.staff.find(s => String(s.id) === String(req.user.staffId));
      actorPerms = (staffRec && staffRec.permissions) ? staffRec.permissions : {};
    }
    if (!isOwnerOrMgr && !actorPerms.pos_menu_view && !actorPerms.pos_menu_avail) {
      return res.status(403).json({ error: 'Menu management permission required.' });
    }
    const rawB64 = String(req.body?.dataBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
    if (!rawB64) return res.status(400).json({ error: 'Uploaded file data is required.' });
    const buffer = Buffer.from(rawB64, 'base64');
    if (!buffer.length || buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'File must be between 1 byte and 10 MB.' });
    }
    const result = await parseImportedMenuBuffer({
      filename: String(req.body?.filename || '').slice(0, 160),
      mimeType: String(req.body?.mimeType || '').slice(0, 120),
      buffer
    });
    res.json({ ok: true, items: result.items || [], sourceType: result.sourceType, rawLineCount: result.rawLineCount || 0 });
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Unable to parse uploaded menu file.' });
  }
});

app.put('/api/store/menu', authMiddleware, async (req, res) => {
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  const incoming = Array.isArray(req.body?.menu) ? req.body.menu : null;
  if (!incoming) return res.status(400).json({ error: 'menu array required' });
  rest.menu = incoming.map((m, idx) => ({
    id: String(m.id || ('m_' + (Date.now() + idx))),
    name: String(m.name || 'Item').trim().slice(0, 120),
    desc: String(m.desc || '').trim().slice(0, 300),
    price: Math.max(1, Number(m.price) || 1),
    cat: String(m.cat || 'Main Course').trim().slice(0, 60),
    veg: m.veg !== false,
    available: m.available !== false,
    imageUrl: String(m.imageUrl || '').trim().slice(0, 200000)
  }));
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
  res.json({ ok: true, menu: rest.menu, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
});

app.get('/api/store/orders', authMiddleware, (req, res) => {
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  res.json({ ok: true, orders: rest.onlineOrders || [] });
});

const VALID_ONLINE_STATUSES = [
  'New Order', 'Accepted', 'Preparing', 'Ready', 'Out for Delivery',
  'Delivered', 'Completed', 'Rejected', 'Cancelled'
];

app.patch('/api/store/orders/:orderId/status', authMiddleware, (req, res) => {
  if (req.user.tokenScope === 'CUSTOMER' || req.user.role === 'Superadmin' || req.user.role === 'PlatformTeam') {
    return res.status(403).json({ error: 'Use restaurant POS session to manage online orders.' });
  }
  const { status, paymentVerified } = req.body || {};
  if (!VALID_ONLINE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid order status' });
  }
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  const actorRec = (db.staff || []).find(s => s.id === req.user.id && s.restId === rest.id);
  const actorPerms = actorRec?.customPerms || actorRec?.permissions || {};
  const canManageOrders = OWNER_MANAGER_ROLES.has(req.user.role) || ['Cashier', 'Chef'].includes(req.user.role) || Boolean(actorPerms.pos_orders || actorPerms.pos_accept || actorPerms.pos_status || actorPerms.pos_pay);
  if (!canManageOrders) {
    return res.status(403).json({ error: 'You do not have permission to update online order statuses.' });
  }
  const canVerifyPayment = OWNER_MANAGER_ROLES.has(req.user.role) || req.user.role === 'Cashier' || Boolean(actorPerms.pos_pay);
  const order = (rest.onlineOrders || []).find(o => o.id === req.params.orderId);
  if (!order) return res.status(404).json({ error: 'Order not found for this restaurant' });

  // Note: Existing accepted orders can be completed even if subscription later expired
  order.status = status;
  order.updatedAt = new Date().toISOString();
  order.statusHistory = order.statusHistory || [];
  order.statusHistory.push({ status, at: order.updatedAt, by: req.user.name || req.user.role });

  if (status === 'Accepted' && rest.tables?.ONLINE?.seats?.[0]) {
    order.items.forEach(it => {
      const existing = rest.tables.ONLINE.seats[0].items.find(x => x.id === it.id && x.orderId === order.id);
      if (!existing) {
        rest.tables.ONLINE.seats[0].items.push({ id: it.id, orderId: order.id, name: `${it.name} (${order.id})`, price: it.unitPrice, qty: it.qty, source: 'ONLINE' });
      }
    });
  }

  if ((status === 'Delivered' || status === 'Completed') && !order.syncedToHistory) {
    if ((paymentVerified === true && canVerifyPayment) || order.paymentMethod === 'Cash on Delivery' || order.paymentMethod === 'Pay at Counter') {
      order.paymentStatus = 'Paid';
      if (paymentVerified === true && canVerifyPayment) {
        order.paymentVerifiedBy = req.user.name || req.user.role;
        order.paymentVerifiedAt = order.updatedAt;
      }
    }
    if (!Array.isArray(rest.billHistory)) rest.billHistory = [];
    rest.billHistory.unshift({
      id: order.billNo || ('INV-' + order.id),
      orderId: order.id,
      date: new Date().toISOString().slice(0, 10),
      time: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
      table: `Online (${order.orderType})`,
      duration: order.orderType,
      method: order.paymentMethod,
      taxLabel: order.taxMode === 'NON_GST' ? 'Non-GST' : `${order.taxRate}% GST`,
      total: order.grandTotal,
      items: order.items.map(it => ({ name: it.name, qty: it.qty, price: it.unitPrice }))
    });
    // Decrement mapped inventory items if configured
    (rest.inventory || []).forEach(inv => {
      order.items.forEach(it => {
        if (Array.isArray(inv.menuIds) && inv.menuIds.includes(it.id)) {
          inv.stock = Math.max(0, Number(inv.stock || 0) - Number(it.qty || 1));
        }
      });
    });
    order.syncedToHistory = true;
  }

  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  writeDb(db);
  io.to(`rest_${rest.id}`).to('superadmin').emit('online_order_updated', { restId: rest.id, orderId: order.id, status: order.status, paymentStatus: order.paymentStatus, updatedAt: order.updatedAt, syncVersion: rest.syncVersion });
  io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
  emitPublicStoreOrderEvent(rest, order);
  res.json({ ok: true, order, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
});

// Separate Customer Auth System (Mobile +91 + 6-digit MPIN)
app.post('/api/customer/auth/register', (req, res) => {
  const { fullName, mobile, mpin, confirmMpin, acceptedTerms } = req.body || {};
  const name = String(fullName || '').trim();
  const normMobile = normalizeCustomerMobile(mobile);
  if (!name || name.length < 2) return res.status(400).json({ error: 'Full name is required.' });
  if (!normMobile) return res.status(400).json({ error: 'Valid +91 10-digit Indian mobile number is required.' });
  if (!/^\d{6}$/.test(String(mpin || ''))) return res.status(400).json({ error: 'Six-digit numeric MPIN is required.' });
  if (String(mpin) !== String(confirmMpin || '')) return res.status(400).json({ error: 'MPIN and Confirm MPIN do not match.' });
  if (acceptedTerms !== true) return res.status(400).json({ error: 'You must accept the Terms & Conditions and Privacy Policy.' });

  const db = readDb();
  const existing = (db.customers || []).find(c => c.mobile === normMobile);
  if (existing && existing.mobileVerified) {
    return res.status(409).json({ error: 'Mobile number already registered. Please login with your MPIN.' });
  }

  const mpinHash = bcrypt.hashSync(String(mpin), 10);
  const cust = existing || {
    id: 'cust_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    mobile: normMobile,
    addresses: [],
    createdAt: new Date().toISOString()
  };
  cust.fullName = name;
  cust.mpinHash = mpinHash;
  cust.acceptedTerms = true;
  cust.mobileVerified = false;
  cust.status = 'PENDING_VERIFICATION';
  if (!existing) db.customers.push(cust);
  writeDb(db);

  if (!hasSmsOtpProvider()) {
    return res.status(202).json({
      ok: false,
      verificationRequired: true,
      smsDependencyMissing: true,
      mobile: normMobile,
      message: 'Account created in pending verification state. Mobile OTP verification requires an owner-approved SMS gateway (configure SMS_OTP_PROVIDER in .env). Verification cannot be bypassed.'
    });
  }

  const otp = String(crypto.randomInt(100000, 999999));
  customerOtpStore.set(normMobile, { otp, purpose: 'VERIFY', expiresAt: Date.now() + 10 * 60 * 1000 });
  return res.status(201).json({
    ok: true,
    verificationRequired: true,
    mobile: normMobile,
    message: 'OTP sent to your +91 mobile number for account activation.',
    ...(process.env.NODE_ENV === 'test' ? { testOtp: otp } : {})
  });
});

app.post('/api/customer/auth/send-otp', (req, res) => {
  const normMobile = normalizeCustomerMobile(req.body?.mobile);
  const purpose = req.body?.purpose === 'RESET_MPIN' ? 'RESET_MPIN' : 'VERIFY';
  if (!normMobile) return res.status(400).json({ error: 'Valid +91 mobile number required.' });
  if (!hasSmsOtpProvider()) {
    return res.status(503).json({
      ok: false,
      smsDependencyMissing: true,
      error: 'Mobile OTP service unavailable: Owner-approved SMS gateway (SMS_OTP_PROVIDER) is not configured.'
    });
  }
  const db = readDb();
  const cust = (db.customers || []).find(c => c.mobile === normMobile);
  if (!cust) return res.status(404).json({ error: 'Customer account not found.' });
  const prevOtp = customerOtpStore.get(normMobile);
  if (process.env.NODE_ENV !== 'test' && prevOtp && prevOtp.purpose === purpose && prevOtp.sentAt && (Date.now() - prevOtp.sentAt) < 30000) {
    const waitSec = Math.ceil((30000 - (Date.now() - prevOtp.sentAt)) / 1000);
    return res.status(429).json({ error: `Please wait ${waitSec}s before requesting another OTP.` });
  }
  const otp = String(crypto.randomInt(100000, 999999));
  customerOtpStore.set(normMobile, { otp, purpose, sentAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000 });
  res.json({ ok: true, message: 'OTP dispatched.', ...(process.env.NODE_ENV === 'test' ? { testOtp: otp } : {}) });
});

app.post('/api/customer/auth/verify-otp', (req, res) => {
  const normMobile = normalizeCustomerMobile(req.body?.mobile);
  const otp = String(req.body?.otp || '').trim();
  if (!normMobile || !otp) return res.status(400).json({ error: 'Mobile and OTP required.' });
  if (!hasSmsOtpProvider()) {
    return res.status(503).json({
      ok: false,
      smsDependencyMissing: true,
      error: 'Mobile OTP verification requires an owner-approved SMS gateway (SMS_OTP_PROVIDER).'
    });
  }
  const otpLockKey = `cust_otp:${req.ip}:${normMobile}`;
  const otpLock = checkLoginLock(otpLockKey);
  if (otpLock.locked) {
    return res.status(429).json({ error: `Too many failed OTP attempts. Try again in ${Math.ceil(otpLock.retryAfterSec / 60)} min.` });
  }
  const rec = customerOtpStore.get(normMobile);
  if (!rec || rec.expiresAt < Date.now() || rec.otp !== otp) {
    recordLoginFail(otpLockKey);
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
  clearLoginFail(otpLockKey);
  customerOtpStore.delete(normMobile);
  const db = readDb();
  const cust = (db.customers || []).find(c => c.mobile === normMobile);
  if (!cust) return res.status(404).json({ error: 'Customer not found.' });
  cust.mobileVerified = true;
  cust.status = 'ACTIVE';
  writeDb(db);
  const token = jwt.sign({ tokenScope: 'CUSTOMER', customerId: cust.id, mobile: cust.mobile, fullName: cust.fullName }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, customer: { id: cust.id, fullName: cust.fullName, mobile: cust.mobile, addresses: cust.addresses || [] } });
});

app.post('/api/customer/auth/login', (req, res) => {
  const normMobile = normalizeCustomerMobile(req.body?.mobile);
  const mpin = String(req.body?.mpin || '');
  if (!normMobile || !/^\d{6}$/.test(mpin)) {
    return res.status(400).json({ error: 'Valid +91 mobile number and 6-digit MPIN required.' });
  }
  const lockKey = 'cust_' + normMobile;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed MPIN attempts. Try again in ${Math.ceil((lock.retryAfterSec || 900) / 60)} minute(s).` });
  }
  const db = readDb();
  const cust = (db.customers || []).find(c => c.mobile === normMobile);
  if (!cust) {
    recordLoginFail(lockKey);
    const left = Math.max(0, MAX_LOGIN_FAILS - (loginAttempts.get(lockKey)?.count || 0));
    return res.status(401).json({ error: `Invalid mobile number or MPIN (${left} attempts left).` });
  }
  if (!cust.mobileVerified) {
    return res.status(403).json({
      error: 'Mobile number is not verified yet. Complete OTP verification first.',
      verificationRequired: true,
      smsDependencyMissing: !hasSmsOtpProvider()
    });
  }
  if (!bcrypt.compareSync(mpin, cust.mpinHash)) {
    recordLoginFail(lockKey);
    const left = Math.max(0, MAX_LOGIN_FAILS - (loginAttempts.get(lockKey)?.count || 0));
    return res.status(401).json({ error: `Invalid mobile number or MPIN (${left} attempts left).` });
  }
  loginAttempts.delete(lockKey);
  const token = jwt.sign({ tokenScope: 'CUSTOMER', customerId: cust.id, mobile: cust.mobile, fullName: cust.fullName }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, customer: { id: cust.id, fullName: cust.fullName, mobile: cust.mobile, addresses: cust.addresses || [] } });
});

app.post('/api/customer/auth/reset-mpin', (req, res) => {
  const normMobile = normalizeCustomerMobile(req.body?.mobile);
  const otp = String(req.body?.otp || '').trim();
  const newMpin = String(req.body?.newMpin || '');
  const confirmMpin = String(req.body?.confirmMpin || '');
  if (!normMobile) return res.status(400).json({ error: 'Valid +91 mobile number required.' });
  if (!hasSmsOtpProvider()) {
    return res.status(503).json({ ok: false, smsDependencyMissing: true, error: 'MPIN reset requires verified mobile OTP via an owner-approved SMS gateway.' });
  }
  const resetOtpLockKey = `cust_reset_otp:${req.ip}:${normMobile}`;
  const resetOtpLock = checkLoginLock(resetOtpLockKey);
  if (resetOtpLock.locked) {
    return res.status(429).json({ error: `Too many failed OTP attempts. Try again in ${Math.ceil(resetOtpLock.retryAfterSec / 60)} min.` });
  }
  const rec = customerOtpStore.get(normMobile);
  if (!rec || rec.expiresAt < Date.now() || rec.otp !== otp) {
    recordLoginFail(resetOtpLockKey);
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
  clearLoginFail(resetOtpLockKey);
  if (!/^\d{6}$/.test(newMpin) || newMpin !== confirmMpin) {
    return res.status(400).json({ error: 'New MPIN must be 6 digits and match confirmation.' });
  }
  const db = readDb();
  const cust = (db.customers || []).find(c => c.mobile === normMobile);
  if (!cust) return res.status(404).json({ error: 'Customer not found.' });
  customerOtpStore.delete(normMobile);
  cust.mpinHash = bcrypt.hashSync(newMpin, 10);
  loginAttempts.delete('cust_' + normMobile);
  writeDb(db);
  res.json({ ok: true, message: 'MPIN reset successfully. You can now login.' });
});

// Customer Dashboard Endpoints (Strictly isolated to req.customer.customerId)
app.get('/api/customer/me', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  const cust = (db.customers || []).find(c => c.id === req.customer.customerId);
  if (!cust) return res.status(404).json({ error: 'Customer not found' });
  res.json({ ok: true, customer: { id: cust.id, fullName: cust.fullName, mobile: cust.mobile, addresses: cust.addresses || [] } });
});

app.put('/api/customer/me', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  const cust = (db.customers || []).find(c => c.id === req.customer.customerId);
  if (!cust) return res.status(404).json({ error: 'Customer not found' });
  if (req.body?.fullName) cust.fullName = String(req.body.fullName).trim().slice(0, 80);
  if (Array.isArray(req.body?.addresses)) {
    cust.addresses = req.body.addresses.slice(0, 10).map((a, i) => ({
      id: String(a.id || ('addr_' + (i + 1))),
      label: String(a.label || 'Home').slice(0, 30),
      line: String(a.line || '').trim().slice(0, 250)
    })).filter(a => a.line.length >= 4);
  }
  writeDb(db);
  res.json({ ok: true, customer: { id: cust.id, fullName: cust.fullName, mobile: cust.mobile, addresses: cust.addresses || [] } });
});

app.get('/api/customer/orders', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  const filterSlug = req.query?.slug ? normalizeSlug(req.query.slug) : '';
  const orders = [];
  (db.restaurants || []).forEach(r => {
    if (filterSlug && r.slug !== filterSlug) return;
    (r.onlineOrders || []).forEach(o => {
      if (o.customerId === req.customer.customerId) {
        orders.push({ ...o, storeName: r.storeConfig?.storeName || r.name, storeSlug: r.slug });
      }
    });
  });
  orders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ ok: true, orders });
});

app.get('/api/customer/orders/:orderId', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  for (const r of (db.restaurants || [])) {
    const ord = (r.onlineOrders || []).find(o => o.id === req.params.orderId);
    if (ord) {
      if (ord.customerId !== req.customer.customerId) {
        return res.status(403).json({ error: 'Access denied: order belongs to another customer.' });
      }
      return res.json({ ok: true, order: { ...ord, storeName: r.storeConfig?.storeName || r.name, storeSlug: r.slug } });
    }
  }
  return res.status(404).json({ error: 'Order not found' });
});

app.get('/api/customer/orders/:orderId/bill', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  for (const r of (db.restaurants || [])) {
    const ord = (r.onlineOrders || []).find(o => o.id === req.params.orderId);
    if (ord) {
      if (ord.customerId !== req.customer.customerId) {
        return res.status(403).json({ error: 'Access denied: bill belongs to another customer.' });
      }
      return res.json({
        ok: true,
        bill: {
          billNo: ord.billNo || ('INV-' + ord.id),
          orderId: ord.id,
          restaurantName: r.storeConfig?.storeName || r.name,
          restaurantAddress: r.storeConfig?.address || r.address,
          gstin: r.gstin || '',
          customerName: ord.customerName,
          customerMobile: ord.customerMobile,
          orderType: ord.orderType,
          items: ord.items,
          subtotal: ord.subtotal,
          gstAmount: ord.gstAmount,
          taxRate: ord.taxRate,
          deliveryCharge: ord.deliveryCharge,
          discount: ord.discount,
          grandTotal: ord.grandTotal,
          paymentMethod: ord.paymentMethod,
          paymentStatus: ord.paymentStatus,
          createdAt: ord.createdAt
        }
      });
    }
  }
  return res.status(404).json({ error: 'Bill not found' });
});

function handleVerifiedOnlineStoreOrder(db, req, res, custInfo) {
  const resolved = resolveStoreTenant(req, db);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error });
  const rest = resolved.rest;

  if (rest.status !== 'Active') return res.status(403).json({ error: 'Restaurant is suspended or inactive.' });
  if (!rest.storeConfig?.published) return res.status(404).json({ error: 'Store is not published.' });
  if (rest.storeConfig?.temporaryPaused) return res.status(403).json({ error: 'Restaurant has temporarily paused online ordering.' });

  ent.resolveActiveSubscription(rest);
  const feat = ent.hasFeature(db, rest, 'onlineOrdering');
  if (!feat.allowed) {
    return res.status(403).json({
      error: feat.reason === 'SUBSCRIPTION_EXPIRED'
        ? 'Online ordering disabled: restaurant subscription has expired.'
        : 'Online ordering requires Growth, Pro Hotel, or Enterprise plan.',
      reason: feat.reason
    });
  }

  const limits = ent.getEffectiveLimits(db, rest);
  const used = Number(rest.usage?.completedVisits || 0);
  if (limits.monthlyVisits !== Infinity && used >= limits.monthlyVisits) {
    return res.status(403).json({ error: 'LIMIT_EXCEEDED: Monthly visit allowance reached for this restaurant.' });
  }

  const { items, orderType, deliveryAddress, paymentMethod, notes } = req.body || {};
  const type = (orderType === 'Takeaway' || orderType === 'Pickup') ? 'Takeaway' : 'Delivery';
  const sc = rest.storeConfig || {};
  if (type === 'Delivery' && sc.deliveryEnabled === false) return res.status(400).json({ error: 'Delivery is currently disabled for this store.' });
  if (type === 'Takeaway' && sc.takeawayEnabled === false) return res.status(400).json({ error: 'Takeaway is currently disabled for this store.' });

  const addrLine = String(deliveryAddress?.line || deliveryAddress || '').trim();
  if (type === 'Delivery' && addrLine.length < 5) {
    return res.status(400).json({ error: 'Valid delivery address is required for Delivery orders.' });
  }

  // Validate payment method against restaurant configuration; keep unapproved online gateways disabled
  const pm = sc.paymentMethods || {};
  const allowedMethods = [];
  if (pm.cod !== false) allowedMethods.push('Cash on Delivery');
  if (pm.payAtCounter !== false) allowedMethods.push('Pay at Counter');
  if (pm.upi === true) allowedMethods.push('UPI on Delivery / Counter');
  if (!allowedMethods.includes(paymentMethod)) {
    return res.status(400).json({ error: `Invalid or disabled payment method. Allowed: ${allowedMethods.join(', ')}` });
  }

  // Backend-only price, tax, delivery & total calculation (ignores any client-submitted totals)
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Cart is empty.' });
  const verifiedItems = [];
  let subtotal = 0;
  for (const reqItem of items) {
    const menuItem = (rest.menu || []).find(m => m.id === reqItem.id);
    if (!menuItem || menuItem.available === false) {
      return res.status(400).json({ error: `Item unavailable: ${reqItem.id}` });
    }
    const qty = Math.max(1, Math.min(50, Math.floor(Number(reqItem.qty || 1))));
    const unitPrice = Number(menuItem.price);
    const lineTotal = Number((unitPrice * qty).toFixed(2));
    subtotal += lineTotal;
    verifiedItems.push({ id: menuItem.id, name: menuItem.name, unitPrice, qty, lineTotal, veg: !!menuItem.veg });
  }
  subtotal = Number(subtotal.toFixed(2));

  const minOrd = Number(sc.minOrderAmount || 0);
  if (subtotal < minOrd) {
    return res.status(400).json({ error: `Minimum order amount is ₹${minOrd}.` });
  }

  const taxRate = getTaxRateFromRest(rest);
  const gstAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
  let deliveryCharge = 0;
  if (type === 'Delivery') {
    const freeAbove = Number(sc.freeDeliveryAbove || 0);
    deliveryCharge = (freeAbove > 0 && subtotal >= freeAbove) ? 0 : Number(sc.deliveryCharge || 0);
  }
  const grandTotal = Number((subtotal + gstAmount + deliveryCharge).toFixed(2));

  // Idempotency check to prevent duplicate orders from repeated clicks / slow network retries
  const rawCok = String(req.body?.clientOrderKey || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (rawCok.length >= 8) {
    const dup = (rest.onlineOrders || []).find(o =>
      o && o.clientOrderKey === rawCok && (Date.now() - Date.parse(o.createdAt || 0)) < 10 * 60 * 1000
    );
    if (dup) {
      return res.status(200).json({ ok: true, order: dup, deduplicated: true });
    }
  }

  const seq = db.onlineOrderSeq || 1001;
  db.onlineOrderSeq = seq + 1;
  const orderId = 'ORD-' + seq;
  const nowIso = new Date().toISOString();

  const newOrder = {
    id: orderId,
    billNo: 'INV-' + orderId,
    ...(rawCok.length >= 8 ? { clientOrderKey: rawCok } : {}),
    restId: rest.id,
    storeSlug: rest.slug,
    storeName: sc.storeName || rest.name,
    customerId: custInfo.id || null,
    customerName: custInfo.fullName,
    customerMobile: custInfo.mobile,
    orderType: type,
    status: 'New Order',
    items: verifiedItems,
    subtotal,
    taxMode: rest.taxMode || 'GST_5',
    taxRate,
    gstAmount,
    deliveryCharge,
    discount: 0,
    grandTotal,
    paymentMethod,
    paymentStatus: 'Pending',
    deliveryAddress: type === 'Delivery' ? { line: addrLine } : null,
    notes: String(notes || '').slice(0, 200),
    visitCounted: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    statusHistory: [{ status: 'New Order', at: nowIso, by: 'Customer' }]
  };

  rest.onlineOrders = rest.onlineOrders || [];
  rest.onlineOrders.unshift(newOrder);

  // Count each qualifying online order once within monthly usage allowance
  rest.usage = rest.usage || { completedVisits: 0, reservedVisits: 0, cycleStart: nowIso.slice(0, 10) };
  rest.usage.completedVisits = Number(rest.usage.completedVisits || 0) + 1;
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = nowIso;

  writeDb(db);
  io.to(`rest_${rest.id}`).to('superadmin').emit('new_online_order', { restId: rest.id, order: newOrder, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
  io.to(`rest_${rest.id}`).to('superadmin').emit('state:updated', { restId: rest.id, syncVersion: rest.syncVersion, updatedAt: rest.updatedAt });
  emitPublicStoreOrderEvent(rest, newOrder);
  return res.status(201).json({ ok: true, order: newOrder });
}

// Public zero-auth storefront order route (customer login/profile stays 100% browser-side at ₹0 auth/DB cost)
app.post('/api/public/store/order', (req, res) => {
  const rl = checkIpRateLimit('pub_store_order', req, 25, 10 * 60 * 1000);
  if (!rl.ok) {
    return res.status(429).json({ error: `Too many orders submitted recently. Try again in ${rl.retryAfterSec}s.` });
  }
  const customerName = String(req.body?.customerName || '').trim().slice(0, 80);
  const normMobile = normalizeCustomerMobile(req.body?.customerMobile);
  if (!customerName || customerName.length < 2) {
    return res.status(400).json({ error: 'Please enter your name before placing an order.' });
  }
  if (!normMobile) {
    return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
  }
  const db = readDb();
  return handleVerifiedOnlineStoreOrder(db, req, res, { id: null, fullName: customerName, mobile: normMobile });
});

app.post('/api/customer/orders', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  const cust = (db.customers || []).find(c => c.id === req.customer.customerId);
  if (!cust || !cust.mobileVerified) return res.status(403).json({ error: 'Verified customer account required.' });
  return handleVerifiedOnlineStoreOrder(db, req, res, cust);
});

app.post('/api/customer/orders/:orderId/cancel', customerAuthMiddleware, (req, res) => {
  const db = readDb();
  for (const r of (db.restaurants || [])) {
    const ord = (r.onlineOrders || []).find(o => o.id === req.params.orderId);
    if (ord) {
      if (ord.customerId !== req.customer.customerId) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      if (ord.status !== 'New Order') {
        return res.status(400).json({ error: `Cannot cancel order once status is "${ord.status}".` });
      }
      ord.status = 'Cancelled';
      ord.updatedAt = new Date().toISOString();
      ord.statusHistory.push({ status: 'Cancelled', at: ord.updatedAt, by: 'Customer' });
      writeDb(db);
      io.to(`rest_${r.id}`).to('superadmin').emit('online_order_updated', { restId: r.id, orderId: ord.id, status: 'Cancelled' });
      emitPublicStoreOrderEvent(r, ord);
      return res.json({ ok: true, order: ord });
    }
  }
  return res.status(404).json({ error: 'Order not found' });
});


// 11. ANTIGRAVITY VERSION SWITCHER & RELEASE NOTIFICATIONS
app.get('/versions/:ver/*', (req, res) => {
  const rawVer = String(req.params.ver || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const ver = rawVer && !rawVer.includes('..') ? rawVer : '';
  if (ver) {
    const verFile = path.join(__dirname, 'public', 'versions', ver, 'index.html');
    if (fs.existsSync(verFile)) return res.sendFile(verFile);
  }
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function sanitizeApkUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('/downloads/') && !s.includes('..')) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

app.get('/api/public/android-app', (req, res) => {
  const db = readDb();
  const releases = (db.releases || []).filter(r => !r.deprecated && (r.audienceMode || 'PUBLIC_ALL') === 'PUBLIC_ALL');
  const apkReleases = releases.filter(r => sanitizeApkUrl(r.apkUrl));
  const latestRel = apkReleases[0] || {};
  const diskApkPath = path.join(__dirname, 'public', 'downloads', 'fitlite-pos.apk');
  const diskApkExists = fs.existsSync(diskApkPath);
  const defaultDiskApk = diskApkExists ? '/downloads/fitlite-pos.apk' : '';
  let apkSizeBytes = 0;
  try {
    if (diskApkExists) apkSizeBytes = fs.statSync(diskApkPath).size;
  } catch {}
  const apkUrl = sanitizeApkUrl(latestRel.apkUrl) || defaultDiskApk;
  const apkSizeLabel = apkSizeBytes > 0 ? `${(apkSizeBytes / (1024 * 1024)).toFixed(2)} MB` : '3.97 MB';
  const defaultApkHistory = [
    {
      version: 'v2.4.1',
      title: 'FitLite.Pro POS v2.4.1 — Action Taker KYC, Maintenance Cat Mode & Blurred Loader',
      notes: 'Published Android & Web v2.4.1: Blurred FitLite.Pos Reload Loader, Cat Mascot Maintenance Screen, Action Taker KYC & Critical Login Security, AI Menu Import, 6-7 Digit Outlet IDs & NEW Theme UI / WhatsApp Connect.',
      publishedAt: '2026-12-13',
      sizeLabel: apkSizeLabel,
      apkUrl: defaultDiskApk
    },
    {
      version: 'v2.3.2',
      title: 'FitLite.Pro POS v2.3.2 — Heritage Themes, WhatsApp Image Bills & UPI Checkout',
      notes: 'Added 27 Indian Heritage & State POS Themes, WhatsApp Connect image bill receipts with UPI QR, Paytm-style 4x6 Table QR Standees, and instant real-time plan sync.',
      publishedAt: '2026-12-13',
      sizeLabel: apkSizeLabel,
      apkUrl: defaultDiskApk
    },
    {
      version: 'v2.2.0',
      title: 'FitLite.Pro POS v2.2.0 — Staff App & Attendance Permissions',
      notes: 'Introduced dedicated Staff Mobile Mode with strict role-permission enforcement, punch in/out clock, and salary/attendance summaries.',
      publishedAt: '2026-12-09',
      sizeLabel: '3.92 MB',
      apkUrl: defaultDiskApk
    },
    {
      version: 'v2.1.0',
      title: 'FitLite.Pro POS v2.1.0 — App-Only Shell & In-App Auto-Updater',
      notes: 'Branded dark-navy FL splash screen, pure POS app-only navigation without browser tabs, and built-in 1-100% APK update installer.',
      publishedAt: '2026-12-06',
      sizeLabel: '3.85 MB',
      apkUrl: defaultDiskApk
    },
    {
      version: 'v2.0.0',
      title: 'FitLite.Pro POS v2.0.0 — Live Table QR & Online Store Sync',
      notes: 'Instant Table QR ordering sync, seat-wise 1-4 billing split, and mobile thermal bill printing.',
      publishedAt: '2026-12-03',
      sizeLabel: '3.74 MB',
      apkUrl: defaultDiskApk
    },
    {
      version: 'v1.0.0',
      title: 'FitLite.Pro POS v1.0.0 — Initial Android POS Release',
      notes: 'Core counter billing, menu catalog manager, GST calculation, and cash/UPI settlement.',
      publishedAt: '2026-11-15',
      sizeLabel: '3.40 MB',
      apkUrl: defaultDiskApk
    }
  ];
  const seenVers = new Set();
  const mergedHistory = [];
  for (const r of apkReleases) {
    const v = String(r.version || '').trim();
    if (!v || seenVers.has(v)) continue;
    seenVers.add(v);
    mergedHistory.push({
      version: v,
      title: r.title || `FitLite.Pro POS ${v}`,
      notes: r.notes || 'Performance & stability improvements.',
      publishedAt: String(r.publishedAt || '2026-12-13').slice(0, 10),
      sizeLabel: apkSizeLabel,
      apkUrl: sanitizeApkUrl(r.apkUrl) || apkUrl
    });
  }
  for (const h of defaultApkHistory) {
    if (!seenVers.has(h.version)) {
      seenVers.add(h.version);
      mergedHistory.push(h);
    }
  }
  const topApk = mergedHistory[0] || defaultApkHistory[0];
  res.json({
    ok: true,
    appName: 'FitLite.Pro — Restaurant POS',
    developer: 'Smart Ads Tech • GetFood.store',
    packageName: 'com.getfood.fitlitepos',
    minAndroid: 'Android 8.0+',
    rating: 4.2,
    ratingCount: 148,
    downloadsCount: 563,
    version: topApk.version,
    title: topApk.title,
    notes: topApk.notes,
    publishedAt: topApk.publishedAt,
    apkUrl: topApk.apkUrl || apkUrl,
    hasApk: Boolean(topApk.apkUrl || apkUrl),
    apkSizeBytes,
    apkSizeLabel,
    forceUpdate: latestRel.forceUpdate !== false,
    minSupportedVersion: latestRel.minSupportedVersion || topApk.version,
    versionHistory: mergedHistory.map((item, idx) => ({ ...item, isLatest: idx === 0 }))
  });
});

app.get('/api/versions', authMiddleware, (req, res) => {
  const db = readDb();
  const isSa = hasSaPortalAccess(req.user, db, ['sa_support', 'sa_help']);
  const releases = (db.releases || []).filter(r => {
    if (r.deprecated) return false;
    if (isSa) return true;
    const mode = r.audienceMode || 'PUBLIC_ALL';
    if (mode === 'PUBLIC_ALL') return true;
    return Array.isArray(r.allowedRestIds) && r.allowedRestIds.includes(req.user.restId);
  });
  const latestVersion = releases[0]?.version || 'v2.0.0';
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  const currentVersion = rest?.activeVersion || latestVersion;
  res.json({
    ok: true,
    currentVersion,
    latestVersion,
    hasUpdate: currentVersion !== latestVersion,
    unseenReleaseVersion: rest?.unseenReleaseVersion || null,
    releases
  });
});

app.post('/api/restaurant/version/switch', authMiddleware, (req, res) => {
  if (!['Restaurant Owner', 'Counter Manager', 'Superadmin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only Restaurant Owner or Counter Manager can switch software versions.' });
  }
  const targetVer = String(req.body?.version || '').trim();
  const db = readDb();
  const rel = (db.releases || []).find(r => r.version === targetVer && !r.deprecated && (
    req.user.role === 'Superadmin' || (r.audienceMode || 'PUBLIC_ALL') === 'PUBLIC_ALL' || (Array.isArray(r.allowedRestIds) && r.allowedRestIds.includes(req.user.restId))
  ));
  if (!rel) return res.status(404).json({ error: 'Requested version is not available.' });
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (rest) {
    rest.activeVersion = rel.version;
    rest.unseenReleaseVersion = null;
  }
  db.auditLogs.unshift({
    time: new Date().toISOString(),
    actor: req.user.name || req.user.role,
    action: `Switched restaurant ${req.user.restId} to ${rel.version}`
  });
  writeDb(db);
  res.json({ ok: true, activeVersion: rel.version, release: rel });
});

app.post('/api/superadmin/releases', authMiddleware, requireSuperadmin, async (req, res) => {
  const { version, title, notes, deprecated, audienceMode, allowedRestIds, apkUrl, forceUpdate } = req.body || {};
  const cleanVer = String(version || '').trim();
  if (!cleanVer || !/^v?\d+\.\d+\.\d+/.test(cleanVer)) {
    return res.status(400).json({ error: 'Valid semantic version required (e.g., v2.1.0).' });
  }
  const db = readDb();
  db.releases = db.releases || [];
  const normVer = cleanVer.startsWith('v') ? cleanVer : ('v' + cleanVer);
  const mode = audienceMode === 'BETA_SELECTED' ? 'BETA_SELECTED' : 'PUBLIC_ALL';
  const allowIds = Array.isArray(allowedRestIds) ? allowedRestIds.map(String) : [];
  const existingIdx = db.releases.findIndex(r => r.version === normVer);
  const diskDefaultApk = fs.existsSync(path.join(__dirname, 'public', 'downloads', 'fitlite-pos.apk')) ? '/downloads/fitlite-pos.apk' : '';
  const cleanApkUrl = sanitizeApkUrl(apkUrl) || (existingIdx >= 0 ? sanitizeApkUrl(db.releases[existingIdx]?.apkUrl) : '') || diskDefaultApk;
  const entry = {
    version: normVer,
    title: String(title || `FitLite.Pro ${normVer}`).trim(),
    notes: String(notes || 'New Antigravity release deployed.').trim(),
    apkUrl: cleanApkUrl,
    forceUpdate: forceUpdate !== false,
    publishedAt: new Date().toISOString(),
    channel: mode === 'BETA_SELECTED' ? 'beta' : 'latest',
    audienceMode: mode,
    allowedRestIds: allowIds,
    deprecated: !!deprecated,
    bundlePath: `/versions/${normVer}/index.html`
  };
  if (mode === 'PUBLIC_ALL') {
    db.releases.forEach(r => { if (r.channel === 'latest') r.channel = 'previous'; });
  }
  if (existingIdx >= 0) db.releases[existingIdx] = entry;
  else db.releases.unshift(entry);

  const nowIso = new Date().toISOString();
  (db.restaurants || []).forEach(r => {
    if (mode === 'BETA_SELECTED' && !allowIds.includes(r.id)) return;
    r.unseenReleaseVersion = normVer;
    db.notifications = db.notifications || [];
    db.notifications.unshift({
      id: 'notif_' + Date.now() + '_' + r.id,
      restId: r.id,
      type: 'VERSION_UPDATE',
      title: `New Update Available: ${normVer}`,
      message: `${entry.title} — Open Versions & Updates to update.`,
      time: nowIso,
      read: false
    });
  });
  writeDb(db);
  await flushPersistence();
  io.emit('new_version_available', {
    version: normVer,
    title: entry.title,
    notes: entry.notes,
    apkUrl: cleanApkUrl,
    forceUpdate: entry.forceUpdate,
    audienceMode: mode,
    allowedRestIds: allowIds
  });
  io.emit('release_published', entry);
  res.status(201).json({ ok: true, release: entry, releases: db.releases });
});


// 12. SUPERADMIN MAINTENANCE MANAGEMENT
app.get('/api/public/maintenance', (req, res) => {
  const db = readDb();
  const activeOrUpcoming = (db.maintenanceSchedules || []).filter(m => m.status === 'Active' || (m.dashboardBanner && m.status === 'Upcoming'));
  res.json({ ok: true, notices: activeOrUpcoming });
});

app.get('/api/superadmin/maintenance', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({ ok: true, schedules: db.maintenanceSchedules || [] });
});

app.post('/api/superadmin/maintenance', authMiddleware, requireSuperadmin, (req, res) => {
  const b = req.body || {};
  const activateNow = Boolean(b.activateNow);
  const nowIst = new Date(Date.now() + 330 * 60 * 1000);
  const pad2 = n => String(n).padStart(2, '0');
  const todayStr = `${nowIst.getUTCFullYear()}-${pad2(nowIst.getUTCMonth() + 1)}-${pad2(nowIst.getUTCDate())}`;
  const startClock = `${pad2(nowIst.getUTCHours())}:${pad2(nowIst.getUTCMinutes())}`;
  const endIst = new Date(nowIst.getTime() + 2 * 60 * 60 * 1000);
  const endDateStr = `${endIst.getUTCFullYear()}-${pad2(endIst.getUTCMonth() + 1)}-${pad2(endIst.getUTCDate())}`;
  const endClock = `${pad2(endIst.getUTCHours())}:${pad2(endIst.getUTCMinutes())}`;
  if (!activateNow && (!b.subject || !b.startDate || !b.startTime || !b.endDate || !b.endTime)) {
    return res.status(400).json({ error: 'Subject, start date/time, and end date/time are required.' });
  }
  const db = readDb();
  db.maintenanceSchedules = db.maintenanceSchedules || [];
  const item = {
    id: 'MNT-' + (1010 + db.maintenanceSchedules.length),
    subject: String(b.subject || 'System Maintenance Mode').trim().slice(0, 140),
    startDate: String(b.startDate || todayStr),
    startTime: String(b.startTime || startClock),
    endDate: String(b.endDate || endDateStr),
    endTime: String(b.endTime || endClock),
    timezone: String(b.timezone || 'IST'),
    advanceNotify: String(b.advanceNotify || (activateNow ? 'Immediately' : '24 hours before')),
    emailOwners: b.emailOwners !== false && !activateNow,
    dashboardBanner: b.dashboardBanner !== false,
    status: activateNow ? 'Active' : 'Upcoming',
    createdAt: new Date().toISOString()
  };
  db.maintenanceSchedules.unshift(item);
  if (item.dashboardBanner) {
    (db.restaurants || []).forEach(r => {
      db.notifications = db.notifications || [];
      db.notifications.unshift({
        id: 'notif_' + Date.now() + '_' + r.id,
        restId: r.id,
        type: 'MAINTENANCE',
        title: item.subject,
        message: `Scheduled ${item.startDate} ${item.startTime}–${item.endTime} ${item.timezone}`,
        time: new Date().toISOString(),
        read: false
      });
    });
  }
  writeDb(db);
  io.emit('maintenance_updated', item);
  if (item.emailOwners) {
    const ownerRests = (db.restaurants || []).filter(r => r.email && r.email.includes('@'));
    const mntWin = `${item.startDate} ${item.startTime} – ${item.endDate} ${item.endTime} ${item.timezone}`;
    (async () => {
      for (const r of ownerRests) {
        await sendOfficialTemplateEmail(db, 'mnt_scheduled', {
          to: r.email,
          channel: 'partner',
          dedupeKey: `mnt:${item.id}:Upcoming:${r.email}`,
          vars: { user_name: r.name + ' Partner', restaurant_name: r.name, maintenance_window: mntWin, subject: item.subject },
          extra: {
            details: [
              ['Maintenance ID', item.id],
              ['Starts', `${item.startDate} ${item.startTime} ${item.timezone}`],
              ['Ends', `${item.endDate} ${item.endTime} ${item.timezone}`]
            ],
            footerNote: 'Please settle open tables/bills before the maintenance window begins.'
          }
        }).catch(() => {});
        await new Promise(w => setTimeout(w, 250));
      }
    })();
  }
  res.status(201).json({ ok: true, item });
});

app.patch('/api/superadmin/maintenance/:id', authMiddleware, requireSuperadmin, (req, res) => {
  const status = String(req.body?.status || '');
  if (!['Upcoming', 'Active', 'Completed', 'Cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  const db = readDb();
  const item = (db.maintenanceSchedules || []).find(m => m.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Schedule not found' });
  const prevStatus = item.status;
  item.status = status;
  writeDb(db);
  io.emit('maintenance_updated', item);
  if (item.emailOwners && prevStatus !== status && ['Active', 'Completed', 'Cancelled'].includes(status)) {
    const tplId = status === 'Active' ? 'mnt_started' : status === 'Completed' ? 'mnt_completed' : 'mnt_cancelled';
    const ownerRests = (db.restaurants || []).filter(r => r.email && r.email.includes('@'));
    const mntWin = `${item.startDate} ${item.startTime} – ${item.endDate} ${item.endTime} ${item.timezone}`;
    (async () => {
      for (const r of ownerRests) {
        await sendOfficialTemplateEmail(db, tplId, {
          to: r.email,
          channel: 'partner',
          dedupeKey: `mnt:${item.id}:${status}:${r.email}`,
          vars: { user_name: r.name + ' Partner', restaurant_name: r.name, maintenance_window: mntWin }
        }).catch(() => {});
        await new Promise(w => setTimeout(w, 200));
      }
    })();
  }
  res.json({ ok: true, item });
});

// 12B. ACTION TAKER — ACCOUNT RESTRICTION, KYC VERIFICATION & CRITICAL LOGIN RISK ENGINE
function ensureActionTakerDb(db) {
  if (!db.securityPolicy || typeof db.securityPolicy !== 'object') {
    db.securityPolicy = {
      autoRestrictSuspiciousLogin: true,
      failedThreshold: 5,
      ipBurstThreshold: 3,
      updatedAt: new Date().toISOString()
    };
  }
  if (!db.kycDocumentFiles || typeof db.kycDocumentFiles !== 'object') {
    db.kycDocumentFiles = {};
  }
  return db.securityPolicy;
}

const ACTION_REASON_TITLES = {
  KYC_VERIFICATION: 'KYC Verification Required',
  REVERIFICATION: 'Account Re-verification Required',
  SUSPICIOUS_LOGIN: 'Critical / Suspicious Login Detected'
};

function sanitizeKycFileName(name, fallbackName) {
  const clean = String(name || fallbackName || 'document').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 90);
  return clean || 'document.bin';
}

function parseAndValidateKycDoc(docObj, defaultBase) {
  if (!docObj || typeof docObj !== 'object') return null;
  const raw = String(docObj.dataUrl || docObj.dataBase64 || '').trim();
  if (!raw) return null;
  let mime = String(docObj.mimeType || '').toLowerCase();
  let b64 = raw;
  const m = raw.match(/^data:([a-z0-9.+\-\/]+);base64,(.+)$/i);
  if (m) {
    mime = m[1].toLowerCase();
    b64 = m[2];
  }
  const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf']);
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (!allowedMimes.has(mime)) {
    throw new Error('Only JPG, PNG, WEBP, or PDF files are accepted.');
  }
  const buf = Buffer.from(b64, 'base64');
  if (!buf || buf.length < 32) {
    throw new Error('Uploaded file appears empty or corrupted.');
  }
  if (buf.length > 5 * 1024 * 1024) {
    throw new Error('Each uploaded document must be 5 MB or smaller.');
  }
  const isPdf = buf.slice(0, 5).toString('ascii') === '%PDF-';
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  if ((mime === 'application/pdf' && !isPdf) ||
      (mime === 'image/jpeg' && !isJpg) ||
      (mime === 'image/png' && !isPng) ||
      (mime === 'image/webp' && !isWebp)) {
    throw new Error('File content does not match its declared JPG/PNG/WEBP/PDF format.');
  }
  const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const fileName = sanitizeKycFileName(docObj.fileName, `${defaultBase}.${ext}`);
  return {
    fileName,
    mimeType: mime,
    sizeBytes: buf.length,
    dataBase64: buf.toString('base64'),
    docNumber: String(docObj.docNumber || '').trim().slice(0, 32)
  };
}

function applyKycRestrictionToRestaurant(db, rest, opts = {}) {
  if (!rest) return null;
  ensureActionTakerDb(db);
  const nowIso = new Date().toISOString();
  const prev = (rest.kycRestriction && typeof rest.kycRestriction === 'object') ? rest.kycRestriction : {};
  const reasonType = ['KYC_VERIFICATION', 'REVERIFICATION', 'SUSPICIOUS_LOGIN'].includes(opts.reasonType)
    ? opts.reasonType
    : 'KYC_VERIFICATION';
  const reqDocs = {
    aadhaar: opts.requiredDocs?.aadhaar !== false,
    pan: opts.requiredDocs?.pan !== false,
    additional: Boolean(opts.requiredDocs?.additional || (opts.requiredDocs?.additionalLabel && String(opts.requiredDocs.additionalLabel).trim())),
    additionalLabel: String(opts.requiredDocs?.additionalLabel || '').trim().slice(0, 80)
  };
  const nextCaseId = (prev.active && prev.caseId) ? prev.caseId : ('KYC-' + Math.floor(100000 + Math.random() * 900000));
  const history = Array.isArray(prev.history) ? prev.history.slice(0, 14) : [];
  history.unshift({
    at: nowIso,
    action: opts.triggerSource === 'SYSTEM_CRITICAL_LOGIN' ? 'AUTO_RESTRICTED' : 'TEAM_RESTRICTED',
    actor: opts.actor || 'Platform Risk Team',
    note: String(opts.teamNote || ACTION_REASON_TITLES[reasonType]).slice(0, 220)
  });
  rest.kycRestriction = {
    active: true,
    caseId: nextCaseId,
    status: 'RESTRICTED',
    triggerSource: opts.triggerSource === 'SYSTEM_CRITICAL_LOGIN' ? 'SYSTEM_CRITICAL_LOGIN' : 'SUPERADMIN_MANUAL',
    reasonType,
    reasonTitle: String(opts.reasonTitle || ACTION_REASON_TITLES[reasonType]).slice(0, 100),
    teamNote: String(opts.teamNote || 'Please upload your Aadhaar, PAN, and any requested verification documents to lift your account restriction.').slice(0, 500),
    requiredDocs: reqDocs,
    submittedDocs: opts.resetDocs ? {} : (prev.submittedDocs || {}),
    rejectionRemark: '',
    systemSignalSummary: String(opts.systemSignalSummary || prev.systemSignalSummary || '').slice(0, 220),
    pendingWelcomeBack: null,
    triggeredBy: opts.actor || 'Platform Team',
    triggeredAt: prev.active && prev.triggeredAt ? prev.triggeredAt : nowIso,
    updatedAt: nowIso,
    history
  };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: opts.actor || 'Action Taker',
    action: `${opts.triggerSource === 'SYSTEM_CRITICAL_LOGIN' ? '[AUTO SECURITY] ' : ''}Restricted ${rest.name} (${rest.id}) — ${rest.kycRestriction.reasonTitle} [${nextCaseId}]`
  });
  return rest.kycRestriction;
}

function evaluateLoginSecurityRisk(db, rest, req, eventType, meta = {}) {
  try {
    if (!rest || rest.id === 'PLATFORM') return false;
    const policy = ensureActionTakerDb(db);
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const ipWindowMs = 10 * 60 * 1000;
    const ip = String(req?.ip || req?.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '').slice(0, 64);
    const ua = String(req?.get?.('user-agent') || '').slice(0, 120);
    if (!rest._securitySignals || typeof rest._securitySignals !== 'object') {
      rest._securitySignals = { failedWindow: [], recentLogins: [], lastEvaluatedAt: null };
    }
    const sig = rest._securitySignals;
    sig.failedWindow = (Array.isArray(sig.failedWindow) ? sig.failedWindow : []).filter(x => x && (now - x.ts) < windowMs).slice(-25);
    sig.recentLogins = (Array.isArray(sig.recentLogins) ? sig.recentLogins : []).filter(x => x && (now - x.ts) < ipWindowMs).slice(-25);
    sig.lastEvaluatedAt = new Date(now).toISOString();

    if (eventType === 'failed_password' || eventType === 'failed_otp') {
      sig.failedWindow.push({ ts: now, ip, eventType });
      const failLimit = Number(policy.failedThreshold || 5);
      if (policy.autoRestrictSuspiciousLogin !== false && sig.failedWindow.length >= failLimit && !rest.kycRestriction?.active) {
        const distinctIps = new Set(sig.failedWindow.map(x => x.ip)).size;
        const summary = `${sig.failedWindow.length} failed login/OTP attempts in 15m from ${distinctIps} IP(s) (latest: ${ip})`;
        applyKycRestrictionToRestaurant(db, rest, {
          triggerSource: 'SYSTEM_CRITICAL_LOGIN',
          reasonType: 'SUSPICIOUS_LOGIN',
          reasonTitle: 'Critical Login Attempt Blocked — KYC Required',
          teamNote: `Security engine detected ${sig.failedWindow.length} failed sign-in attempts on your restaurant account. Upload Aadhaar & PAN to verify identity and unlock your dashboard.`,
          systemSignalSummary: summary,
          actor: 'FitLite Security Engine',
          requiredDocs: { aadhaar: true, pan: true, additional: false, additionalLabel: '' }
        });
        writeDb(db);
        flushPersistence().catch(() => {});
        io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: rest.kycRestriction });
        io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, reason: 'SYSTEM_CRITICAL_LOGIN' });
        return true;
      }
      writeDb(db);
      return false;
    }

    if (eventType === 'login_success') {
      sig.recentLogins.push({ ts: now, ip, ua, method: meta.method || 'password' });
      const distinctIps = new Set(sig.recentLogins.map(x => x.ip));
      const ipBurstLimit = Number(policy.ipBurstThreshold || 3);
      const recentFailBurst = sig.failedWindow.length >= Math.max(3, Number(policy.failedThreshold || 5) - 1);
      if (policy.autoRestrictSuspiciousLogin !== false && !rest.kycRestriction?.active && (distinctIps.size >= ipBurstLimit || recentFailBurst)) {
        const summary = recentFailBurst
          ? `Suspicious login immediately after ${sig.failedWindow.length} failed attempts (IP: ${ip})`
          : `Rapid multi-location logins from ${distinctIps.size} distinct IPs within 10m (${Array.from(distinctIps).slice(0, 4).join(', ')})`;
        applyKycRestrictionToRestaurant(db, rest, {
          triggerSource: 'SYSTEM_CRITICAL_LOGIN',
          reasonType: 'SUSPICIOUS_LOGIN',
          reasonTitle: 'Unusual Login Activity — Re-verification Needed',
          teamNote: `Critical multi-device/IP login activity detected (${summary}). Complete quick Aadhaar, PAN & confirmation document verification so we can keep your POS protected.`,
          systemSignalSummary: summary,
          actor: 'FitLite Security Engine',
          requiredDocs: {
            aadhaar: true,
            pan: true,
            additional: true,
            additionalLabel: 'Owner Live Shop Photo or Business License (Optional Extra Check)'
          }
        });
        writeDb(db);
        flushPersistence().catch(() => {});
        io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: rest.kycRestriction });
        io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, reason: 'SYSTEM_CRITICAL_LOGIN' });
        return true;
      }
    }
  } catch (_) {}
  return false;
}

app.post('/api/restaurant/kyc/submit', authMiddleware, async (req, res) => {
  if (!req.user || req.user.restId === 'PLATFORM') {
    return res.status(403).json({ error: 'Only restaurant accounts can submit KYC verification.' });
  }
  const db = readDb();
  ensureActionTakerDb(db);
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  const kr = rest.kycRestriction && typeof rest.kycRestriction === 'object' ? rest.kycRestriction : null;
  if (!kr || !kr.active) {
    return res.status(400).json({ error: 'No active KYC restriction requires submission right now.' });
  }

  const bodyDocs = req.body?.documents || req.body || {};
  const reqDocs = kr.requiredDocs || { aadhaar: true, pan: true, additional: false };
  const existingDocs = kr.submittedDocs || {};
  const parsedDocs = {};

  try {
    for (const key of ['aadhaar', 'pan', 'additional']) {
      if (bodyDocs[key] && (bodyDocs[key].dataUrl || bodyDocs[key].dataBase64)) {
        parsedDocs[key] = parseAndValidateKycDoc(bodyDocs[key], `${rest.id}_${key}`);
      }
    }
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid KYC document file.' });
  }

  if (reqDocs.aadhaar && !parsedDocs.aadhaar && !existingDocs.aadhaar) {
    return res.status(400).json({ error: 'Please upload your Aadhaar Card document.' });
  }
  if (reqDocs.pan && !parsedDocs.pan && !existingDocs.pan) {
    return res.status(400).json({ error: 'Please upload your PAN Card document.' });
  }
  if (reqDocs.additional && !parsedDocs.additional && !existingDocs.additional) {
    return res.status(400).json({ error: `Please upload the requested document: ${reqDocs.additionalLabel || 'Additional Document'}.` });
  }

  const nowIso = new Date().toISOString();
  const nextSubmittedDocs = { ...existingDocs };
  for (const [docKey, parsed] of Object.entries(parsedDocs)) {
    const fileStoreKey = `${rest.id}__${docKey}`;
    db.kycDocumentFiles[fileStoreKey] = {
      restId: rest.id,
      docKey,
      label: docKey === 'aadhaar' ? 'Aadhaar Card' : docKey === 'pan' ? 'PAN Card' : (reqDocs.additionalLabel || 'Additional Document'),
      fileName: parsed.fileName,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
      dataBase64: parsed.dataBase64,
      uploadedAt: nowIso
    };
    nextSubmittedDocs[docKey] = {
      docKey,
      label: db.kycDocumentFiles[fileStoreKey].label,
      fileName: parsed.fileName,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
      docNumber: parsed.docNumber || '',
      uploadedAt: nowIso
    };
  }

  kr.submittedDocs = nextSubmittedDocs;
  kr.applicantNote = String(req.body?.applicantNote || '').trim().slice(0, 350);
  kr.status = 'UNDER_REVIEW';
  kr.submittedAt = nowIso;
  kr.updatedAt = nowIso;
  kr.rejectionRemark = '';
  kr.history = Array.isArray(kr.history) ? kr.history.slice(0, 14) : [];
  kr.history.unshift({
    at: nowIso,
    action: 'DOCS_SUBMITTED',
    actor: req.user.name || rest.name,
    note: `Submitted ${Object.keys(nextSubmittedDocs).join(', ')} for Team Review`
  });

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: req.user.name || rest.name,
    action: `KYC documents submitted by ${rest.name} (${rest.id}) [${kr.caseId}]`
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: rest.kycRestriction });
  io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, status: 'UNDER_REVIEW' });
  res.json({ ok: true, kycRestriction: rest.kycRestriction });
});

app.post('/api/restaurant/kyc/welcome-ack', authMiddleware, async (req, res) => {
  if (!req.user || req.user.restId === 'PLATFORM') {
    return res.status(403).json({ error: 'Invalid scope.' });
  }
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  if (rest.kycRestriction && rest.kycRestriction.pendingWelcomeBack) {
    rest.kycRestriction.pendingWelcomeBack = null;
    rest.kycRestriction.updatedAt = new Date().toISOString();
    writeDb(db);
    await flushPersistence();
  }
  res.json({ ok: true });
});

app.get('/api/superadmin/action-taker', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const policy = ensureActionTakerDb(db);
  const cases = (db.restaurants || [])
    .filter(r => r && (r.kycRestriction || (r._securitySignals && ((r._securitySignals.failedWindow?.length || 0) > 0 || (r._securitySignals.recentLogins?.length || 0) > 1))))
    .map(r => ({
      restId: r.id,
      name: r.name,
      email: r.email || '',
      mobile: r.mobile || '',
      city: r.city || '',
      status: r.status || 'Active',
      verificationStatus: r.verificationStatus || 'Verified',
      kycRestriction: r.kycRestriction || null,
      securitySignals: {
        failedCount15m: r._securitySignals?.failedWindow?.length || 0,
        recentLoginsCount10m: r._securitySignals?.recentLogins?.length || 0,
        lastIp: r._securitySignals?.recentLogins?.[r._securitySignals.recentLogins.length - 1]?.ip || ''
      }
    }))
    .sort((a, b) => {
      const rank = s => s === 'UNDER_REVIEW' ? 0 : s === 'RESTRICTED' ? 1 : s === 'REJECTED_RESUBMIT' ? 2 : 3;
      const ra = rank(a.kycRestriction?.status);
      const rb = rank(b.kycRestriction?.status);
      if (ra !== rb) return ra - rb;
      return new Date(b.kycRestriction?.updatedAt || 0).getTime() - new Date(a.kycRestriction?.updatedAt || 0).getTime();
    });
  const restaurantsSummary = (db.restaurants || []).map(r => ({
    id: r.id,
    name: r.name,
    email: r.email || '',
    mobile: r.mobile || '',
    kycStatus: r.kycRestriction?.status || 'NONE',
    kycActive: Boolean(r.kycRestriction?.active)
  }));
  res.json({ ok: true, policy, cases, restaurantsSummary });
});

app.patch('/api/superadmin/action-taker/policy', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const policy = ensureActionTakerDb(db);
  if (typeof req.body?.autoRestrictSuspiciousLogin === 'boolean') {
    policy.autoRestrictSuspiciousLogin = req.body.autoRestrictSuspiciousLogin;
  }
  if (Number.isFinite(Number(req.body?.failedThreshold)) && Number(req.body.failedThreshold) >= 3 && Number(req.body.failedThreshold) <= 20) {
    policy.failedThreshold = Math.round(Number(req.body.failedThreshold));
  }
  if (Number.isFinite(Number(req.body?.ipBurstThreshold)) && Number(req.body.ipBurstThreshold) >= 2 && Number(req.body.ipBurstThreshold) <= 15) {
    policy.ipBurstThreshold = Math.round(Number(req.body.ipBurstThreshold));
  }
  policy.updatedAt = new Date().toISOString();
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: policy.updatedAt,
    actor: req.user.name || 'Superadmin',
    action: `Updated Action Taker Auto-Risk Policy (autoRestrict=${policy.autoRestrictSuspiciousLogin})`
  });
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, policy });
});

app.post('/api/superadmin/action-taker/restrict', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const restId = String(b.restId || '').trim();
  if (!restId) return res.status(400).json({ error: 'Please select a restaurant.' });
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });

  const kr = applyKycRestrictionToRestaurant(db, rest, {
    triggerSource: b.simulateCriticalLogin ? 'SYSTEM_CRITICAL_LOGIN' : 'SUPERADMIN_MANUAL',
    reasonType: b.reasonType || 'KYC_VERIFICATION',
    reasonTitle: b.reasonTitle,
    teamNote: b.teamNote,
    requiredDocs: b.requiredDocs || { aadhaar: true, pan: true, additional: Boolean(b.additionalLabel), additionalLabel: b.additionalLabel || '' },
    resetDocs: Boolean(b.resetDocs),
    actor: req.user.name || req.user.email || 'Platform Team'
  });

  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: kr });
  io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, status: kr.status });

  if (b.sendEmail !== false && rest.email && rest.email.includes('@')) {
    const basePublicUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    const docList = [
      kr.requiredDocs.aadhaar ? 'Aadhaar Card' : null,
      kr.requiredDocs.pan ? 'PAN Card' : null,
      kr.requiredDocs.additional ? (kr.requiredDocs.additionalLabel || 'Additional Document') : null
    ].filter(Boolean).join(', ');
    sendPlatformEmail({
      to: rest.email,
      channel: 'partner',
      subject: `Action Required: ${kr.reasonTitle} — ${rest.name} (FitLite.Pro)`,
      html: buildFitLiteEmailHtml({
        badge: 'ACTION REQUIRED • KYC',
        accent: '#dc2626',
        title: kr.reasonTitle,
        greeting: `Hello ${rest.name} Partner,`,
        subtitle: 'Your restaurant dashboard is temporarily restricted until verification is completed.',
        bodyHtml: escapeHtmlEmail(kr.teamNote),
        details: [
          ['Case ID', kr.caseId],
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['Required Documents', docList || 'Aadhaar & PAN']
        ],
        footerNote: 'Sign in to your FitLite.Pos dashboard and upload the requested documents to restore full access.',
        ctaText: 'Upload Verification Docs →',
        ctaUrl: basePublicUrl
      }),
      text: `Action Required (${kr.caseId}): ${kr.reasonTitle}. Please log in to FitLite.Pos and upload: ${docList}.`
    }).catch(() => {});
  }
  res.json({ ok: true, kycRestriction: kr });
});

app.post('/api/superadmin/action-taker/:restId/verify', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  ensureActionTakerDb(db);
  const rest = (db.restaurants || []).find(r => r.id === req.params.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  const nowIso = new Date().toISOString();
  const actor = req.user.name || req.user.email || 'Platform Team';
  const prev = (rest.kycRestriction && typeof rest.kycRestriction === 'object') ? rest.kycRestriction : {};
  const history = Array.isArray(prev.history) ? prev.history.slice(0, 14) : [];
  history.unshift({
    at: nowIso,
    action: 'VERIFIED_AND_ACTIVATED',
    actor,
    note: String(req.body?.note || 'KYC verified and account restriction removed.').slice(0, 220)
  });

  rest.kycRestriction = {
    ...prev,
    active: false,
    status: 'VERIFIED',
    verifiedAt: nowIso,
    verifiedBy: actor,
    updatedAt: nowIso,
    rejectionRemark: '',
    pendingWelcomeBack: {
      id: 'WB-' + Date.now(),
      verifiedAt: nowIso,
      verifiedBy: actor,
      note: String(req.body?.note || 'Welcome back! We verified your documents and removed your account restriction.').slice(0, 300)
    },
    history
  };
  if (rest.status !== 'Banned') rest.status = 'Active';
  rest.verificationStatus = 'KYC Verified';
  rest.updatedAt = nowIso;
  if (rest._securitySignals) {
    rest._securitySignals.failedWindow = [];
  }

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor,
    action: `KYC Verified & Restriction Removed for ${rest.name} (${rest.id}) [${rest.kycRestriction.caseId || 'KYC'}]`
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: rest.kycRestriction });
  io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, status: 'VERIFIED' });

  if (rest.email && rest.email.includes('@')) {
    const basePublicUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    sendPlatformEmail({
      to: rest.email,
      channel: 'partner',
      subject: `Welcome Back! Account Restriction Removed — ${rest.name} (FitLite.Pro)`,
      html: buildFitLiteEmailHtml({
        badge: 'VERIFIED & ACTIVE',
        accent: '#059669',
        title: 'Welcome Back! Restriction Removed',
        greeting: `Hello ${rest.name} Partner,`,
        subtitle: 'Your documents have been verified successfully and full restaurant POS access is restored.',
        bodyHtml: escapeHtmlEmail(rest.kycRestriction.pendingWelcomeBack.note),
        details: [
          ['Case ID', rest.kycRestriction.caseId || 'KYC'],
          ['Verified By', actor],
          ['Status', 'Active & Verified']
        ],
        footerNote: 'Thank you for helping keep FitLite.Pro safe and compliant.',
        ctaText: 'Open Dashboard →',
        ctaUrl: basePublicUrl
      }),
      text: `Welcome back! Your FitLite.Pro account (${rest.name}) restriction has been removed.`
    }).catch(() => {});
  }
  res.json({ ok: true, kycRestriction: rest.kycRestriction });
});

app.post('/api/superadmin/action-taker/:restId/request-more', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  ensureActionTakerDb(db);
  const rest = (db.restaurants || []).find(r => r.id === req.params.restId);
  if (!rest || !rest.kycRestriction) return res.status(404).json({ error: 'Restriction case not found.' });
  const nowIso = new Date().toISOString();
  const actor = req.user.name || req.user.email || 'Platform Team';
  const remark = String(req.body?.remark || 'Uploaded documents were unclear. Please re-upload clear copies.').trim().slice(0, 400);
  const addLabel = String(req.body?.additionalLabel || '').trim().slice(0, 80);
  const kr = rest.kycRestriction;
  kr.active = true;
  kr.status = 'REJECTED_RESUBMIT';
  kr.rejectionRemark = remark;
  kr.updatedAt = nowIso;
  if (addLabel) {
    kr.requiredDocs = kr.requiredDocs || { aadhaar: true, pan: true, additional: false, additionalLabel: '' };
    kr.requiredDocs.additional = true;
    kr.requiredDocs.additionalLabel = addLabel;
    if (kr.submittedDocs && kr.submittedDocs.additional) delete kr.submittedDocs.additional;
  }
  kr.history = Array.isArray(kr.history) ? kr.history.slice(0, 14) : [];
  kr.history.unshift({
    at: nowIso,
    action: 'REUPLOAD_REQUESTED',
    actor,
    note: remark + (addLabel ? ` (+ Requested: ${addLabel})` : '')
  });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor,
    action: `Requested KYC re-upload/additional doc from ${rest.name} (${rest.id}): ${remark}`
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).emit('kyc_restriction_updated', { restId: rest.id, kycRestriction: kr });
  io.to('superadmin').emit('kyc_restriction_updated', { restId: rest.id, status: 'REJECTED_RESUBMIT' });
  res.json({ ok: true, kycRestriction: kr });
});

app.get('/api/superadmin/action-taker/:restId/doc/:docKey', authMiddleware, requireSuperadmin, (req, res) => {
  const restId = String(req.params.restId || '').trim();
  const docKey = String(req.params.docKey || '').trim().toLowerCase();
  if (!['aadhaar', 'pan', 'additional'].includes(docKey)) {
    return res.status(400).json({ error: 'Invalid document key.' });
  }
  const db = readDb();
  ensureActionTakerDb(db);
  const fileRec = db.kycDocumentFiles[`${restId}__${docKey}`];
  if (!fileRec || !fileRec.dataBase64) {
    return res.status(404).json({ error: 'Document file not found.' });
  }
  const buf = Buffer.from(fileRec.dataBase64, 'base64');
  const isInline = req.query.inline === '1' || req.query.inline === 'true';
  const safeName = sanitizeKycFileName(fileRec.fileName, `${restId}_${docKey}.bin`);
  res.setHeader('Content-Type', fileRec.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `${isInline ? 'inline' : 'attachment'}; filename="${safeName}"`);
  res.send(buf);
});



// === SMTP EMAIL ENGINE (Gmail / Custom SMTP via .env) ===
let _nodemailer = null;
try { _nodemailer = require('nodemailer'); } catch (e) {}

function isSmtpRelayConfigured() {
  return Boolean((process.env.SMTP_RELAY_URL || '').trim() && (process.env.SMTP_RELAY_SECRET || '').trim());
}

function getMailTransporter(channel = 'partner', overridePort) {
  const isCust = channel === 'customer';
  if (isSmtpRelayConfigured()) {
    const user = isCust
      ? (process.env.SMTP_CUSTOMER_USER || 'posfitlite.pr@gmail.com')
      : (process.env.SMTP_USER || 'posfitlite.pr@gmail.com');
    return { relay: true, user, port: 443, transporter: null };
  }
  if (!_nodemailer) return null;
  const user = (isCust && process.env.SMTP_CUSTOMER_USER) ? process.env.SMTP_CUSTOMER_USER : (process.env.SMTP_USER || 'posfitlite.pr@gmail.com');
  const configuredHost = String(process.env.SMTP_HOST || '').trim();
  const host = (/@(gmail|googlemail)\.com$/i.test(user) && (!configuredHost || /hostinger/i.test(configuredHost)))
    ? 'smtp.gmail.com'
    : (configuredHost || 'smtp.gmail.com');
  const port = Number(overridePort || process.env.SMTP_PORT || 465);
  const pass = (isCust && process.env.SMTP_CUSTOMER_PASS) ? process.env.SMTP_CUSTOMER_PASS : (process.env.SMTP_PASS || '');
  if (!user || !pass) return null;
  return {
    relay: false,
    user,
    port,
    transporter: _nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000
    })
  };
}

function escapeHtmlEmail(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br/>');
}

function getServerEmailStatusVisual(badge) {
  const b = String(badge || '').toUpperCase();
  if (b.includes('SUSPEND') || b.includes('FAIL') || b.includes('REJECT') || b.includes('ALERT')) {
    return { bg: '#ef4444', fg: '#ffffff', glyph: '!' };
  }
  if (b.includes('OTP') || b.includes('PASS') || b.includes('MAINT') || b.includes('WARN')) {
    return { bg: '#f59e0b', fg: '#111827', glyph: '!' };
  }
  if (b.includes('OFFER') || b.includes('FESTIVE') || b.includes('DISCOUNT')) {
    return { bg: '#0b162c', fg: '#fbbf24', glyph: '★' };
  }
  return { bg: '#10b981', fg: '#ffffff', glyph: '✓' };
}

function getServerDetailPrefix(label) {
  const l = String(label || '').toLowerCase();
  if (l.includes('email')) return '&#9993;';
  if (l.includes('date') || l.includes('time') || l.includes('updated') || l.includes('valid') || l.includes('expir') || l.includes('window')) return '&#128197;';
  if (l.includes('restaurant') || l.includes('outlet') || l.includes('store') || l.includes('workspace')) return '&#127978;';
  if (l.includes('plan') || l.includes('amount') || l.includes('pay') || l.includes('invoice') || l.includes('txn') || l.includes('order')) return '&#128179;';
  if (l.includes('device') || l.includes('terminal')) return '&#128187;';
  return '&#8226;';
}

function formatServerDetailValHtml(val) {
  const s = String(val ?? '');
  const esc = escapeHtmlEmail(s);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim())) {
    return `<a href="mailto:${esc}" style="color:#2563eb;text-decoration:underline;font-weight:700;">${esc}</a>`;
  }
  if (/^https?:\/\//i.test(s.trim())) {
    return `<a href="${esc}" style="color:#2563eb;text-decoration:underline;font-weight:700;">${esc}</a>`;
  }
  return esc;
}

function buildFitLiteEmailHtml({ badge = 'FITLITE.PRO', accent = '#0b162c', icon = '', title = '', subtitle = '', greeting = '', bodyHtml = '', codeLabel = '', codeBox = '', details = [], ctaText = '', ctaUrl = '', bannerCid = '', bannerUrl = '', footerNote = '', unsubscribeUrl = '', preferencesUrl = '' }) {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const supportEmail = pickActivePlatformEmail(process.env.PARTNER_EMAIL, process.env.CUSTOMER_EMAIL, 'contactpos.pr@gmail.com');
  const statusVis = getServerEmailStatusVisual(badge);
  const detailsList = Array.isArray(details) ? details : [];
  const detailRows = detailsList.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin:14px 0;table-layout:fixed;border-collapse:separate;border-spacing:0;">
        ${detailsList.map(([k, v], idx) => {
          const borderStyle = idx === detailsList.length - 1 ? '' : 'border-bottom:1px solid #e2e8f0;';
          return `<tr>
            <td class="detail-k" style="padding:10px 14px;font-size:12.5px;color:#475569;font-weight:500;${borderStyle}width:42%;word-break:break-word;vertical-align:middle;"><span style="color:#64748b;margin-right:6px;">${getServerDetailPrefix(k)}</span>${escapeHtmlEmail(k)}</td>
            <td class="detail-v" style="padding:10px 14px;font-size:13px;color:#0f172a;font-weight:700;${borderStyle}word-break:break-word;overflow-wrap:anywhere;vertical-align:middle;">${formatServerDetailValHtml(v)}</td>
          </tr>`;
        }).join('')}
      </table>`
    : '';
  const codeAlreadyInBody = Boolean(codeBox && bodyHtml && String(bodyHtml).includes(escapeHtmlEmail(codeBox)));
  const codeHtml = (codeBox && !codeAlreadyInBody)
    ? `<div style="margin:14px 0;padding:14px 16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;text-align:center;">
        ${codeLabel ? `<div style="font-size:11px;color:#475569;font-weight:700;letter-spacing:0.6px;margin-bottom:5px;text-transform:uppercase;">${escapeHtmlEmail(codeLabel)}</div>` : ''}
        <div class="email-otp" style="font-size:26px;font-weight:800;letter-spacing:5px;color:#0b162c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;">${escapeHtmlEmail(codeBox)}</div>
      </div>`
    : '';
  const ctaHtml = (ctaText && ctaUrl)
    ? `<div style="margin:18px 0 18px;text-align:left;">
        <a href="${escapeHtmlEmail(ctaUrl)}" style="display:inline-block;background-color:#0b162c;color:#ffffff;text-decoration:none;font-weight:700;font-size:13.5px;padding:11px 22px;border-radius:8px;line-height:1.2;">${escapeHtmlEmail(ctaText)}${ctaText.includes('→') ? '' : ' &rarr;'}</a>
      </div>`
    : '';
  const bannerHtml = bannerUrl
    ? `<tr><td style="padding:0;background:#0b162c;"><img class="email-hero" src="${escapeHtmlEmail(bannerUrl)}" alt="${escapeHtmlEmail(title || 'FitLite.Pro')}" width="580" style="width:100%;max-width:580px;max-height:165px;object-fit:cover;display:block;border:0;" /></td></tr>`
    : (bannerCid
      ? `<tr><td style="padding:0;"><img class="email-hero" src="cid:${bannerCid}" alt="${escapeHtmlEmail(title)}" width="580" style="width:100%;max-width:580px;max-height:165px;object-fit:cover;display:block;border:0;" /></td></tr>`
      : '');
  const prefParts = [];
  if (preferencesUrl) prefParts.push(`<a href="${escapeHtmlEmail(preferencesUrl)}" style="color:#475569;text-decoration:underline;font-weight:600;">Manage Email Preferences</a>`);
  if (unsubscribeUrl) prefParts.push(`<a href="${escapeHtmlEmail(unsubscribeUrl)}" style="color:#64748b;text-decoration:underline;">Unsubscribe</a>`);
  const unsubHtml = prefParts.length
    ? `<p style="margin:8px 0 0;font-size:11px;color:#64748b;">Receiving emails from FitLite.Pro &middot; ${prefParts.join(' &middot; ')}</p>`
    : '';
  const cleanHost = baseUrl.replace(/^https?:\/\//, '');
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>
  @media only screen and (max-width: 600px) {
    .email-outer { padding: 10px 6px !important; }
    .email-hdr { padding: 13px 16px !important; }
    .email-body { padding: 20px 16px 18px !important; }
    .email-ftr { padding: 14px 14px 16px !important; }
    .email-h1 { font-size: 18px !important; }
    .email-otp { font-size: 22px !important; letter-spacing: 3px !important; }
    .email-hero { max-height: 135px !important; }
    .detail-k, .detail-v { padding: 8px 10px !important; font-size: 12px !important; }
  }
</style>
</head>
<body class="email-outer" style="margin:0;padding:18px 10px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,Arial,sans-serif;color:#1e293b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;width:100%;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td class="email-hdr" style="padding:14px 22px;background:#0b162c;text-align:left;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
          <td width="38" style="vertical-align:middle;">
            <div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:8px;background:#10213f;border:1px solid #334155;font-weight:900;font-size:15px;letter-spacing:-0.5px;"><span style="color:#ffffff;">F</span><span style="color:#f59e0b;">L</span></div>
          </td>
          <td style="vertical-align:middle;padding-left:10px;">
            <div style="font-size:17px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;line-height:1.15;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
            <div style="font-size:11px;color:#cbd5e1;margin-top:1px;">Restaurant &amp; Hotel POS</div>
          </td>
        </tr></table>
      </td>
    </tr>
    ${bannerHtml}
    <tr>
      <td class="email-body" style="padding:24px 24px 20px;background:#ffffff;">
        ${title ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 14px;"><tr>
          <td width="30" style="vertical-align:middle;">
            <span style="display:inline-block;width:26px;height:26px;line-height:26px;border-radius:50%;background:${statusVis.bg};color:${statusVis.fg};font-size:14px;font-weight:800;text-align:center;">${statusVis.glyph}</span>
          </td>
          <td style="vertical-align:middle;padding-left:10px;">
            <h1 class="email-h1" style="margin:0;text-align:left;color:#0f172a;font-size:20px;font-weight:800;line-height:1.25;">${escapeHtmlEmail(title)}</h1>
          </td>
        </tr></table>` : ''}
        ${greeting ? `<p style="margin:0 0 10px;font-size:13.5px;font-weight:400;color:#334155;line-height:1.55;">${escapeHtmlEmail(greeting)}</p>` : ''}
        ${subtitle ? `<p style="margin:0 0 10px;color:#334155;font-size:13.5px;line-height:1.55;">${escapeHtmlEmail(subtitle)}</p>` : ''}
        ${bodyHtml ? `<div style="color:#334155;font-size:13.5px;line-height:1.6;margin-bottom:12px;word-break:break-word;">${bodyHtml}</div>` : ''}
        ${codeHtml}
        ${detailRows}
        ${footerNote ? `<p style="margin:12px 0 0;color:#475569;font-size:13px;line-height:1.55;">${escapeHtmlEmail(footerNote)}</p>` : ''}
        ${ctaHtml}
        <p style="margin:14px 0 0;font-size:13px;line-height:1.55;color:#475569;">Regards,<br/><strong style="color:#0f172a;">The FitLite.Pro Team</strong></p>
      </td>
    </tr>
    <tr>
      <td class="email-ftr" style="padding:16px 18px 18px;background:#ffffff;border-top:1px solid #e2e8f0;text-align:center;">
        <p style="margin:0 0 6px;font-size:12px;color:#475569;text-align:center;"><strong style="color:#0f172a;">FitLite.Pro</strong> &mdash; Restaurant &amp; Hotel Management Software</p>
        <p style="margin:0 0 6px;font-size:11px;line-height:1.7;color:#64748b;text-align:center;"><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#127760;</span>&nbsp;<a href="${baseUrl}" style="color:#2563eb;text-decoration:none;font-weight:500;">${cleanHost}</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9993;</span>&nbsp;<a href="mailto:${escapeHtmlEmail(supportEmail)}" style="color:#2563eb;text-decoration:none;font-weight:500;">${escapeHtmlEmail(supportEmail)}</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9742;</span>&nbsp;<a href="tel:+917821960307" style="color:#2563eb;text-decoration:none;font-weight:500;">+91&nbsp;7821960307</a></span></p>
        ${unsubHtml}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function formatRfcFrom(displayEnv, fallbackEmail) {
  const email = String(fallbackEmail || '').trim();
  const raw = String(displayEnv || '').trim();
  // Never pass broken outer-quoted `"FitLite.Pro <user>"` strings to SMTP relays/servers
  const m = raw.match(/^"?([^"<]+?)"?\s*<([^>]+)>"?$/);
  if (m && m[2].trim().toLowerCase() === email.toLowerCase()) {
    return `"${m[1].trim().replace(/"/g, '')}" <${email}>`;
  }
  return `"FitLite.Pro" <${email}>`;
}

function getSafeSmtpSettings(db) {
  const s = (db && db.smtpSettings && typeof db.smtpSettings === 'object') ? db.smtpSettings : {};
  return {
    provider: s.provider || 'auto',
    senderName: s.senderName || 'FitLite.Pro',
    senderEmail: s.senderEmail || '',
    host: s.host || 'smtp.gmail.com',
    port: Number(s.port || 465),
    user: s.user || '',
    hasApiKey: Boolean(s.apiKey),
    hasPass: Boolean(s.pass),
    updatedAt: s.updatedAt || null
  };
}

async function sendViaConfiguredProvider(smtpCfg, { to, subject, html, text, attachments = [] }) {
  if (!smtpCfg || !smtpCfg.provider || smtpCfg.provider === 'auto') return null;
  const senderName = String(smtpCfg.senderName || 'FitLite.Pro').trim();
  const senderEmail = String(smtpCfg.senderEmail || smtpCfg.user || '').trim();
  const finalHtml = html || buildFitLiteEmailHtml({ badge: 'NOTIFICATION', title: subject, bodyHtml: escapeHtmlEmail(text || '') });

  if (smtpCfg.provider === 'brevo') {
    if (!smtpCfg.apiKey || !senderEmail.includes('@')) {
      return { sent: false, reason: 'Brevo API Key and verified Sender Email are required.' };
    }
    try {
      const brevoAttachments = Array.isArray(attachments)
        ? attachments.filter(a => a && a.content && a.filename && !a.cid).map(a => ({ name: String(a.filename), content: String(a.content) }))
        : [];
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': String(smtpCfg.apiKey).trim() },
        body: JSON.stringify({
          sender: { name: senderName, email: senderEmail },
          to: [{ email: to }],
          subject,
          htmlContent: finalHtml,
          ...(text ? { textContent: text } : {}),
          ...(brevoAttachments.length ? { attachment: brevoAttachments } : {})
        }),
        signal: AbortSignal.timeout(15000)
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.messageId) return { sent: true, messageId: d.messageId, via: 'brevo' };
      return { sent: false, reason: d.message || `Brevo HTTP ${r.status}` };
    } catch (e) {
      return { sent: false, reason: `Brevo error: ${e.message}` };
    }
  }

  if (smtpCfg.provider === 'resend') {
    if (!smtpCfg.apiKey || !senderEmail.includes('@')) {
      return { sent: false, reason: 'Resend API Key and verified Sender Email are required.' };
    }
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + String(smtpCfg.apiKey).trim() },
        body: JSON.stringify({
          from: `${senderName} <${senderEmail}>`,
          to: [to],
          subject,
          html: finalHtml,
          ...(text ? { text } : {})
        }),
        signal: AbortSignal.timeout(15000)
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.id) return { sent: true, messageId: d.id, via: 'resend' };
      return { sent: false, reason: d.message || `Resend HTTP ${r.status}` };
    } catch (e) {
      return { sent: false, reason: `Resend error: ${e.message}` };
    }
  }

  if (smtpCfg.provider === 'custom_smtp') {
    if (!_nodemailer || !smtpCfg.host || !smtpCfg.user || !smtpCfg.pass) {
      return { sent: false, reason: 'Custom SMTP Host, Username, and Password/App Password are required.' };
    }
    const port = Number(smtpCfg.port || 465);
    const fromAddr = `"${senderName.replace(/"/g, '')}" <${senderEmail || smtpCfg.user}>`;
    const mailPayload = {
      from: fromAddr,
      replyTo: senderEmail || smtpCfg.user,
      to,
      subject,
      html: finalHtml,
      text,
      ...(attachments.length ? { attachments } : {})
    };
    try {
      const t = _nodemailer.createTransport({
        host: String(smtpCfg.host).trim(),
        port,
        secure: port === 465,
        auth: { user: String(smtpCfg.user).trim(), pass: String(smtpCfg.pass) },
        connectionTimeout: 9000,
        greetingTimeout: 9000,
        socketTimeout: 12000
      });
      const info = await t.sendMail(mailPayload);
      return { sent: true, messageId: info.messageId, via: 'custom_smtp' };
    } catch (e) {
      return { sent: false, reason: `Custom SMTP error: ${e.message}` };
    }
  }
  return null;
}

async function sendPlatformEmail({ to, subject, html, text, channel = 'partner', attachments = [], _isFallback = false }) {
  if (!_isFallback) {
    try {
      const dbSnap = readDb();
      const customRes = await sendViaConfiguredProvider(dbSnap?.smtpSettings, { to, subject, html, text, attachments });
      if (customRes && customRes.sent) return customRes;
      const envBrevoKey = String(process.env.BREVO_API_KEY || '').trim();
      if (envBrevoKey) {
        const envBrevoRes = await sendViaConfiguredProvider({
          provider: 'brevo',
          apiKey: envBrevoKey,
          senderName: process.env.BREVO_SENDER_NAME || 'FitLite.Pro',
          senderEmail: process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER || 'posfitlite.pr@gmail.com'
        }, { to, subject, html, text, attachments });
        if (envBrevoRes && envBrevoRes.sent) return envBrevoRes;
        if (envBrevoRes && !envBrevoRes.sent) return envBrevoRes;
      }
      if (customRes && !customRes.sent && dbSnap?.smtpSettings?.provider !== 'auto') {
        // If custom provider failed AND env relay isn't configured, return clear provider error immediately
        if (!isSmtpRelayConfigured() && !process.env.SMTP_PASS) return customRes;
      }
    } catch (e) {}
  }

  const mt = getMailTransporter(channel);
  const altChannel = channel === 'customer' ? 'partner' : 'customer';
  if (!mt) {
    if (!_isFallback) return sendPlatformEmail({ to, subject, html, text, channel: altChannel, attachments, _isFallback: true });
    return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  }
  const replyTo = channel === 'customer'
    ? pickActivePlatformEmail(process.env.BREVO_SENDER_EMAIL, process.env.CUSTOMER_EMAIL)
    : pickActivePlatformEmail(process.env.BREVO_SENDER_EMAIL, process.env.PARTNER_EMAIL);
  const from = formatRfcFrom(channel === 'partner' ? process.env.SMTP_FROM : '', mt.user);
  const finalHtml = html || buildFitLiteEmailHtml({ badge: 'NOTIFICATION', title: subject, bodyHtml: escapeHtmlEmail(text || '') });

  let failReason = null;
  if (mt.relay) {
    let lastReason = 'Relay failure';
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const relayRes = await fetch(process.env.SMTP_RELAY_URL.trim(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-relay-secret': process.env.SMTP_RELAY_SECRET.trim()
          },
          body: JSON.stringify({ channel, to, subject, html: finalHtml, text, replyTo, from, ...(attachments.length ? { attachments } : {}) }),
          signal: AbortSignal.timeout(15000)
        });
        const relayData = await relayRes.json().catch(() => ({}));
        if (relayRes.ok && relayData.ok) {
          return { sent: true, messageId: relayData.messageId, via: 'vercel-relay', channel };
        }
        lastReason = relayData.error || `Relay HTTP ${relayRes.status}`;
      } catch (err) {
        lastReason = `Relay error: ${err.message}`;
      }
      if (attempt < 2) await new Promise(w => setTimeout(w, 500));
    }
    failReason = lastReason;
  } else {
    const mailPayload = { from, replyTo, to, subject, html: finalHtml, text, ...(attachments.length ? { attachments } : {}) };
    try {
      const info = await mt.transporter.sendMail(mailPayload);
      return { sent: true, messageId: info.messageId, channel };
    } catch (err) {
      if (mt.port === 465 && /timeout|ECONNREFUSED|ETIMEDOUT|ENETUNREACH/i.test(err.message || '')) {
        try {
          const mt587 = getMailTransporter(channel, 587);
          const info = await mt587.transporter.sendMail(mailPayload);
          return { sent: true, messageId: info.messageId, channel };
        } catch (err587) {
          failReason = err587.message;
        }
      } else {
        failReason = err.message;
      }
    }
  }

  // Automatic cross-channel recovery (e.g. if partner SMTP returns 553/auth error, retry cleanly on customer SMTP)
  if (!_isFallback) {
    const fbRes = await sendPlatformEmail({ to, subject, html, text, channel: altChannel, attachments, _isFallback: true });
    if (fbRes?.sent) return fbRes;
    return { sent: false, reason: `${failReason || 'Primary channel failed'} | fallback(${altChannel}): ${fbRes?.reason || 'failed'}` };
  }
  return { sent: false, reason: failReason || 'EMAIL_SEND_FAILED' };
}

// === SUPERADMIN EMAIL MARKETING & FESTIVE OFFERS ===

// === OFFICIAL 74 EMAIL TEMPLATES ENGINE (DURABLE DEDUPLICATION + DISTRIBUTED SCHEDULER + HMAC UNSUBSCRIBE) ===
async function sendOfficialTemplateEmail(db, templateId, { to, vars = {}, channel, dedupeKey, dedupeTtlMs = 30 * 86400000, essentialFallback = false, extra = {}, attachments = [] } = {}) {
  if (!to || !String(to).includes('@')) return { sent: false, reason: 'INVALID_RECIPIENT' };
  const tpl = emailTpl.getTemplateById(db, templateId);
  if (!tpl) return { sent: false, reason: 'TEMPLATE_NOT_FOUND' };
  if (!tpl.enabled && !essentialFallback && !tpl.essential) return { sent: false, reason: 'TEMPLATE_DISABLED' };

  const cleanTo = String(to).trim().toLowerCase();
  if (tpl.isMarketing && Array.isArray(db.unsubscribedEmails) && db.unsubscribedEmails.includes(cleanTo)) {
    return { sent: false, reason: 'UNSUBSCRIBED' };
  }

  if (dedupeKey) {
    const claimed = await claimEmailDedupeKey(dedupeKey, { templateId: tpl.id, recipient: cleanTo, ttlMs: dedupeTtlMs });
    if (!claimed) return { sent: false, reason: 'DEDUPLICATED' };
  }

  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const prefToken = encodeURIComponent(signUnsubscribeToken(cleanTo));
  const unsubscribeUrl = tpl.isMarketing ? `${baseUrl}/api/public/unsubscribe?token=${prefToken}` : '';
  const preferencesUrl = `${baseUrl}/api/public/email-preferences?token=${prefToken}`;
  const rendered = emailTpl.renderOfficialEmailHtml(tpl, {
    ...vars,
    recipient_email: cleanTo,
    unsubscribe_url: unsubscribeUrl,
    preferences_url: preferencesUrl
  }, { ...extra, unsubscribeUrl, preferencesUrl });
  const targetChannel = channel || (tpl.isMarketing || tpl.category === 'account' ? 'customer' : 'partner');
  let sendRes;
  try {
    sendRes = await sendPlatformEmail({
      to: cleanTo,
      channel: targetChannel,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      attachments
    });
  } catch (err) {
    if (dedupeKey) await releaseEmailDedupeKey(dedupeKey).catch(() => {});
    throw err;
  }
  if (!sendRes?.sent && dedupeKey) {
    await releaseEmailDedupeKey(dedupeKey).catch(() => {});
  }
  return sendRes;
}

function renderEmailPreferencesPage({ title, heading, statusLabel, badgeBg, badgeFg, message, email, subscribed, token, baseUrl }) {
  const safeEmail = escapeHtmlEmail(email || '');
  const encTok = encodeURIComponent(String(token || ''));
  const actionHref = subscribed
    ? `${baseUrl}/api/public/unsubscribe?token=${encTok}`
    : `${baseUrl}/api/public/resubscribe?token=${encTok}`;
  const actionLabel = subscribed ? 'Unsubscribe from Promotional Emails' : 'Re-Subscribe to Offers & Product Updates';
  const actionStyle = subscribed
    ? 'background:#ffffff;color:#be123c;border:1px solid #fecdd3;'
    : 'background:#059669;color:#ffffff;border:1px solid #059669;';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escapeHtmlEmail(title)} — FitLite.Pro</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f1f5f9;padding:40px 16px;text-align:center;color:#0f172a;margin:0;">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 10px 30px rgba(15,23,42,0.08);">
    <div style="background:#0f172a;padding:18px 24px;text-align:center;">
      <div style="font-size:22px;font-weight:800;color:#ffffff;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
      <div style="font-size:11px;color:#cbd5e1;margin-top:3px;">Restaurant &amp; Hotel Management Platform</div>
    </div>
    <div style="padding:28px 24px;">
      <span style="display:inline-block;padding:4px 12px;border-radius:999px;font-size:11px;font-weight:800;background:${badgeBg};color:${badgeFg};margin-bottom:12px;">${escapeHtmlEmail(statusLabel)}</span>
      <h2 style="font-size:20px;margin:0 0 10px;color:#0f172a;">${escapeHtmlEmail(heading)}</h2>
      <p style="font-size:13.5px;color:#475569;line-height:1.6;margin:0 0 18px;"><strong>${safeEmail}</strong> — ${escapeHtmlEmail(message)}</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;font-size:12px;color:#64748b;margin-bottom:20px;text-align:left;">
        <strong>Essential Account &amp; Security Emails:</strong> Always enabled (login OTPs, password resets, billing receipts &amp; support tickets).
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <a href="${actionHref}" style="display:block;padding:12px 18px;border-radius:10px;font-weight:700;font-size:13.5px;text-decoration:none;${actionStyle}">${escapeHtmlEmail(actionLabel)}</a>
        <a href="${baseUrl}" style="display:block;padding:11px 18px;border-radius:10px;font-weight:700;font-size:13.5px;text-decoration:none;background:#f59e0b;color:#111827;">Return to FitLite.Pro</a>
      </div>
    </div>
  </div>
</body></html>`;
}

function renderInvalidPrefLinkPage(baseUrl) {
  return `<!DOCTYPE html><html><body style="font-family:Inter,Arial,sans-serif;background:#f8fafc;padding:40px 16px;text-align:center;color:#0f172a;">
    <div style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;">
      <div style="font-size:22px;font-weight:800;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
      <h2 style="font-size:18px;margin:16px 0 8px;">Invalid or Missing Preference Link</h2>
      <p style="font-size:13px;color:#475569;line-height:1.6;">Please open this link directly from an email sent by FitLite.Pro, or manage email preferences inside your restaurant Profile settings.</p>
      <a href="${baseUrl}" style="display:inline-block;margin-top:14px;background:#f59e0b;color:#111827;text-decoration:none;font-weight:700;padding:10px 20px;border-radius:8px;font-size:13px;">Open FitLite.Pro</a>
    </div></body></html>`;
}

app.get('/api/public/unsubscribe', async (req, res) => {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const token = String(req.query?.token || '').trim();
  const verifiedEmail = token ? verifyUnsubscribeToken(token) : null;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!verifiedEmail) return res.status(400).send(renderInvalidPrefLinkPage(baseUrl));

  const db = readDb();
  db.unsubscribedEmails = Array.isArray(db.unsubscribedEmails) ? db.unsubscribedEmails : [];
  if (!db.unsubscribedEmails.includes(verifiedEmail)) {
    db.unsubscribedEmails.push(verifiedEmail);
    writeDb(db);
    await flushPersistence().catch(() => {});
  }
  res.send(renderEmailPreferencesPage({
    title: 'Unsubscribed',
    heading: 'Unsubscribed from Promotional Emails',
    statusLabel: 'PROMOTIONAL EMAILS: OFF',
    badgeBg: '#fff1f2',
    badgeFg: '#be123c',
    message: 'has been removed from promotional offers & newsletter emails. Changed your mind? You can re-subscribe anytime with one click below.',
    email: verifiedEmail,
    subscribed: false,
    token,
    baseUrl
  }));
});

app.get('/api/public/resubscribe', async (req, res) => {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const token = String(req.query?.token || '').trim();
  const verifiedEmail = token ? verifyUnsubscribeToken(token) : null;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!verifiedEmail) return res.status(400).send(renderInvalidPrefLinkPage(baseUrl));

  const db = readDb();
  const prev = Array.isArray(db.unsubscribedEmails) ? db.unsubscribedEmails : [];
  const next = prev.filter(e => String(e).trim().toLowerCase() !== verifiedEmail);
  if (next.length !== prev.length) {
    db.unsubscribedEmails = next;
    writeDb(db);
    await flushPersistence().catch(() => {});
  }
  res.send(renderEmailPreferencesPage({
    title: 'Subscribed Again',
    heading: "You're Subscribed Again!",
    statusLabel: 'PROMOTIONAL EMAILS: ON',
    badgeBg: '#ecfdf5',
    badgeFg: '#047857',
    message: 'is now subscribed to FitLite.Pro product updates, festive discounts, and partner announcements.',
    email: verifiedEmail,
    subscribed: true,
    token,
    baseUrl
  }));
});

app.get('/api/public/email-preferences', (req, res) => {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const token = String(req.query?.token || '').trim();
  const verifiedEmail = token ? verifyUnsubscribeToken(token) : null;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!verifiedEmail) return res.status(400).send(renderInvalidPrefLinkPage(baseUrl));

  const db = readDb();
  const unsubSet = new Set((db.unsubscribedEmails || []).map(e => String(e).trim().toLowerCase()));
  const isSubscribed = !unsubSet.has(verifiedEmail);
  res.send(renderEmailPreferencesPage({
    title: 'Email Preferences',
    heading: isSubscribed ? 'Subscribed to FitLite.Pro Updates' : 'Currently Unsubscribed from Promotions',
    statusLabel: isSubscribed ? 'PROMOTIONAL EMAILS: ON' : 'PROMOTIONAL EMAILS: OFF',
    badgeBg: isSubscribed ? '#ecfdf5' : '#fff1f2',
    badgeFg: isSubscribed ? '#047857' : '#be123c',
    message: isSubscribed
      ? 'is currently receiving FitLite.Pro festive offers, release updates, and tips.'
      : 'is currently unsubscribed from promotional offers. Click below to start receiving them again.',
    email: verifiedEmail,
    subscribed: isSubscribed,
    token,
    baseUrl
  }));
});

app.get('/api/superadmin/email-templates', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({
    ok: true,
    categories: emailTpl.CATEGORIES,
    templates: emailTpl.getMergedTemplates(db),
    scheduledCampaigns: db.scheduledEmailCampaigns || []
  });
});

app.put('/api/superadmin/email-templates/:id', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const def = emailTpl.OFFICIAL_EMAIL_TEMPLATES.find(x => x.id === req.params.id);
  if (!def) return res.status(404).json({ error: 'Template not found' });
  const isEssential = emailTpl.ESSENTIAL_TEMPLATE_IDS.has(def.id);
  const b = req.body || {};
  db.emailTemplates = db.emailTemplates || {};
  const prev = db.emailTemplates[def.id] || {};
  const actor = req.user?.email || 'Superadmin';
  const nowIso = new Date().toISOString();
  const changed = [];
  if (b.subject !== undefined && b.subject !== (prev.subject ?? def.subject)) changed.push('Subject');
  if (b.heading !== undefined && b.heading !== (prev.heading ?? def.heading)) changed.push('Heading');
  if (b.bodyHtml !== undefined && b.bodyHtml !== (prev.bodyHtml ?? def.bodyHtml)) changed.push('Content');
  if (b.ctaText !== undefined && b.ctaText !== (prev.ctaText ?? def.ctaText)) changed.push('Button Text');
  if (b.ctaUrl !== undefined && b.ctaUrl !== (prev.ctaUrl ?? def.ctaUrl)) changed.push('Button URL');
  const nextEnabled = isEssential ? true : (b.enabled !== undefined ? !!b.enabled : (prev.enabled !== undefined ? !!prev.enabled : def.defaultActive));
  if (b.enabled !== undefined && !isEssential && !!b.enabled !== (prev.enabled !== undefined ? !!prev.enabled : def.defaultActive)) {
    changed.push(b.enabled ? 'Enabled' : 'Disabled');
  }

  const history = Array.isArray(prev.history) ? [...prev.history] : [];
  history.unshift({
    at: nowIso,
    by: actor,
    note: changed.length ? `Updated: ${changed.join(', ')}` : 'Saved template'
  });
  if (history.length > 25) history.length = 25;

  db.emailTemplates[def.id] = {
    ...prev,
    enabled: nextEnabled,
    subject: b.subject !== undefined ? String(b.subject) : (prev.subject ?? def.subject),
    heading: b.heading !== undefined ? String(b.heading) : (prev.heading ?? def.heading),
    greeting: b.greeting !== undefined ? String(b.greeting) : (prev.greeting ?? def.greeting),
    bodyHtml: b.bodyHtml !== undefined ? String(b.bodyHtml) : (prev.bodyHtml ?? def.bodyHtml),
    ctaText: b.ctaText !== undefined ? String(b.ctaText) : (prev.ctaText ?? def.ctaText),
    ctaUrl: b.ctaUrl !== undefined ? String(b.ctaUrl) : (prev.ctaUrl ?? def.ctaUrl),
    lastModifiedAt: nowIso,
    lastModifiedBy: actor,
    history
  };
  writeDb(db);
  res.json({
    ok: true,
    essentialProtected: isEssential && b.enabled === false,
    template: emailTpl.getTemplateById(db, def.id)
  });
});

app.post('/api/superadmin/email-templates/:id/restore', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const def = emailTpl.OFFICIAL_EMAIL_TEMPLATES.find(x => x.id === req.params.id);
  if (!def) return res.status(404).json({ error: 'Template not found' });
  db.emailTemplates = db.emailTemplates || {};
  const prevHist = Array.isArray(db.emailTemplates[def.id]?.history) ? db.emailTemplates[def.id].history : [];
  const nowIso = new Date().toISOString();
  db.emailTemplates[def.id] = {
    enabled: emailTpl.ESSENTIAL_TEMPLATE_IDS.has(def.id) ? true : def.defaultActive,
    lastModifiedAt: nowIso,
    lastModifiedBy: req.user?.email || 'Superadmin',
    history: [{ at: nowIso, by: req.user?.email || 'Superadmin', note: 'Restored to official default' }, ...prevHist].slice(0, 25)
  };
  writeDb(db);
  res.json({ ok: true, template: emailTpl.getTemplateById(db, def.id) });
});

const PROMO_OFFER_TEMPLATE_IDS = new Set([
  'mkt_promo_offer', 'mkt_festival_offer', 'mkt_coupon_offer',
  'mkt_special_discount', 'mkt_plan_upgrade_offer', 'mkt_offer_expiring'
]);

function ensureOfferRecordFromTemplate(db, tpl, vars = {}, meta = {}) {
  const isOfferTpl = tpl && (PROMO_OFFER_TEMPLATE_IDS.has(tpl.id) || (Array.isArray(tpl.variables) && tpl.variables.includes('offer_code')));
  if (!isOfferTpl && !vars?.offer_code) return null;
  const offerCode = String(vars.offer_code || 'FITLITE25').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!offerCode) return null;

  const planId = String(vars.plan_name || 'GROWTH').toUpperCase().trim() || 'GROWTH';
  const billingCycle = String(vars.billing_cycle || 'monthly').toLowerCase() === 'yearly' ? 'yearly' : 'monthly';
  const discLabel = String(vars.discount_label || '25% OFF').trim();
  const isFlat = /(?:₹|rs\.?|inr|flat)/i.test(discLabel) && !discLabel.includes('%');
  const numMatch = discLabel.match(/(\d+(?:\.\d+)?)/);
  const discountType = isFlat ? 'flat' : 'percent';
  const discountValue = Math.max(1, Number(numMatch ? numMatch[1] : 25));
  const rawVu = String(vars.valid_until || '').trim();
  const validUntil = normalizeDateIso(rawVu) || rawVu;
  const audience = String(meta.audience || 'ALL').toUpperCase();
  const extraTargets = Array.isArray(meta.targetEmails) ? meta.targetEmails.map(e => String(e).trim().toLowerCase()).filter(Boolean) : [];
  const appBase = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const claimUrl = `${appBase}/?go=plans&claimOffer=${encodeURIComponent(offerCode)}&plan=${encodeURIComponent(planId)}&cycle=${encodeURIComponent(billingCycle)}`;

  db.offers = db.offers || [];
  const existingIdx = db.offers.findIndex(o => String(o.code || '').toUpperCase() === offerCode);
  const existing = existingIdx >= 0 ? db.offers[existingIdx] : null;
  const mergedAudience = existing && existing.audience && existing.audience !== 'CUSTOM' && audience === 'CUSTOM'
    ? existing.audience
    : audience;
  const mergedTargets = Array.from(new Set([...(existing?.targetEmails || []), ...extraTargets]));

  const offerRecord = {
    code: offerCode,
    title: String(vars.offer_title || tpl?.name || `Special ${discountLabel(discountType, discountValue)} Offer`).trim(),
    occasion: String(tpl?.id || 'promo'),
    planId,
    billingCycle,
    discountType,
    discountValue,
    validUntil,
    claimUrl,
    audience: mergedAudience,
    targetEmails: mergedTargets,
    active: true,
    claimsCount: Number(existing?.claimsCount || 0),
    redeemedByRestIds: Array.isArray(existing?.redeemedByRestIds) ? existing.redeemedByRestIds : [],
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (existingIdx >= 0) db.offers[existingIdx] = offerRecord;
  else db.offers.unshift(offerRecord);

  // Notify matching restaurants inside POS notification bell + WebSocket live push
  if (meta.notifyOutlets !== false) {
    db.notifications = db.notifications || [];
    (db.restaurants || []).forEach(matchRest => {
      const restEmailLow = String(matchRest.email || '').trim().toLowerCase();
      const rPlan = String(matchRest.subscription?.planId || matchRest.plan || 'FREE').toUpperCase();
      if (audience === 'CUSTOM') {
        if (!restEmailLow || !extraTargets.includes(restEmailLow)) return;
      } else if (audience === 'FREE' && rPlan !== 'FREE') return;
      else if (audience === 'PAID' && rPlan === 'FREE') return;
      else if (audience === 'ACTIVE' && (matchRest.status || 'Active') !== 'Active') return;

      const discTxt = discountType === 'flat' ? `₹${discountValue} OFF` : `${discountValue}% OFF`;
      db.notifications.unshift({
        id: 'ntf_off_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
        restId: matchRest.id,
        type: 'OFFER',
        title: offerRecord.title || 'Special Plan Offer!',
        message: `Use code ${offerRecord.code} for ${discTxt} on ${offerRecord.planId} (${offerRecord.billingCycle}).`,
        offerCode: offerRecord.code,
        time: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
        unread: true
      });
      io.to(`rest_${matchRest.id}`).emit('offer_published', offerRecord);
    });
  }
  return offerRecord;
}

function discountLabel(type, val) {
  return type === 'flat' ? `₹${val}` : `${val}%`;
}

app.post('/api/superadmin/email-templates/:id/test', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const tpl = emailTpl.getTemplateById(db, req.params.id);
  if (!tpl) return res.status(404).json({ error: 'Template not found' });
  const to = String(req.body?.to || req.user?.email || '').trim().toLowerCase();
  if (!to.includes('@')) return res.status(400).json({ error: 'Valid test email address required' });
  const vars = { ...(req.body?.vars || {}) };
  const createdOffer = ensureOfferRecordFromTemplate(db, tpl, vars, { audience: 'CUSTOM', targetEmails: [to] });
  if (createdOffer) {
    writeDb(db);
    await flushPersistence();
  }
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const prefTok = encodeURIComponent(signUnsubscribeToken(to));
  const unsubscribeUrl = tpl.isMarketing ? `${baseUrl}/api/public/unsubscribe?token=${prefTok}` : '';
  const preferencesUrl = `${baseUrl}/api/public/email-preferences?token=${prefTok}`;
  const rendered = emailTpl.renderOfficialEmailHtml(tpl, {
    user_name: 'Rahul',
    restaurant_name: 'FitLite Demo Kitchen',
    recipient_email: to,
    unsubscribe_url: unsubscribeUrl,
    preferences_url: preferencesUrl,
    ...vars
  }, { unsubscribeUrl, preferencesUrl });
  const ch = tpl.isMarketing || tpl.category === 'account' ? 'customer' : 'partner';
  const result = await sendPlatformEmail({
    to,
    channel: ch,
    subject: `[TEST] ${rendered.subject}`,
    html: rendered.html,
    text: rendered.text
  });
  res.json({ ok: true, sent: !!result.sent, reason: result.reason || null, to, offer: createdOffer || null });
});

function resolveEmailRecipients(db, { audience = 'ALL', selectedRestaurantIds = [], selectedEmails = [], customEmails = [], onlyMarketing = false } = {}) {
  const aud = String(audience || 'ALL').toUpperCase();
  const parseEmails = (val) => (Array.isArray(val) ? val : String(val || '').split(/[,\n;]+/))
    .map(s => String(s || '').trim().toLowerCase())
    .filter(s => s && s.includes('@'));

  const extraEmails = Array.from(new Set([...parseEmails(selectedEmails), ...parseEmails(customEmails)]));
  const selRestSet = new Set((Array.isArray(selectedRestaurantIds) ? selectedRestaurantIds : []).map(id => String(id || '').trim()).filter(Boolean));
  const selEmailSet = new Set(extraEmails);
  const unsubSet = new Set((db.unsubscribedEmails || []).map(e => String(e || '').trim().toLowerCase()));

  const restByEmail = new Map();
  for (const r of (db.restaurants || [])) {
    const em = String(r.email || '').trim().toLowerCase();
    if (em && em.includes('@') && !restByEmail.has(em)) restByEmail.set(em, r);
    for (const st of (Array.isArray(r.staffAccounts) ? r.staffAccounts : [])) {
      const se = String(st.email || '').trim().toLowerCase();
      if (se && se.includes('@') && !restByEmail.has(se)) {
        restByEmail.set(se, { id: r.id, name: r.name, ownerName: st.name || r.ownerName, email: se, plan: r.plan, subscription: r.subscription });
      }
    }
  }

  const outMap = new Map();
  const addRec = (email, restObj) => {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) return;
    if (onlyMarketing && unsubSet.has(clean)) return;
    if (outMap.has(clean)) return;
    const r = restObj || restByEmail.get(clean);
    outMap.set(clean, {
      email: clean,
      restaurantId: r?.id || '',
      name: r?.name || 'FitLite.Pro User',
      ownerName: r?.ownerName || r?.name || 'Partner',
      plan: (r?.subscription?.planId || r?.plan || 'FREE').toUpperCase()
    });
  };

  if (aud === 'CUSTOM') {
    extraEmails.forEach(e => addRec(e, null));
    return Array.from(outMap.values());
  }

  if (aud === 'SELECTED') {
    for (const r of (db.restaurants || [])) {
      const clean = String(r.email || '').trim().toLowerCase();
      if (selRestSet.has(String(r.id || '').trim()) || (clean && selEmailSet.has(clean))) {
        addRec(clean, r);
      }
    }
    extraEmails.forEach(e => addRec(e, null));
    return Array.from(outMap.values());
  }

  for (const r of (db.restaurants || [])) {
    const p = (r.subscription?.planId || r.plan || 'FREE').toUpperCase();
    if (aud === 'FREE' && p !== 'FREE') continue;
    if (aud === 'PAID' && p === 'FREE') continue;
    if (aud === 'ACTIVE' && (r.status || 'Active') !== 'Active') continue;
    addRec(r.email, r);
  }
  extraEmails.forEach(e => addRec(e, null));
  return Array.from(outMap.values());
}

app.post('/api/superadmin/email-templates/:id/send-campaign', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const tpl = emailTpl.getTemplateById(db, req.params.id);
  if (!tpl) return res.status(404).json({ error: 'Template not found' });
  const b = req.body || {};
  const audience = String(b.audience || 'ALL').toUpperCase();
  const selectedRestaurantIds = Array.isArray(b.selectedRestaurantIds) ? b.selectedRestaurantIds : [];
  const selectedEmails = Array.isArray(b.selectedEmails) ? b.selectedEmails : [];
  const customEmails = b.customEmails || '';
  const scheduledAt = b.scheduledAt ? new Date(b.scheduledAt).toISOString() : null;
  const vars = b.vars && typeof b.vars === 'object' ? b.vars : {};

  const recipients = resolveEmailRecipients(db, {
    audience,
    selectedRestaurantIds,
    selectedEmails,
    customEmails,
    onlyMarketing: !!tpl.isMarketing
  });
  if (!recipients.length) {
    return res.status(400).json({ error: (audience === 'SELECTED' || audience === 'CUSTOM') ? 'Please select at least one user or enter a valid email address.' : 'No matching recipients found for this audience.' });
  }

  const targetEmails = recipients.map(r => r.email);
  const syncedOffer = ensureOfferRecordFromTemplate(db, tpl, vars, { audience, targetEmails, notifyOutlets: !(scheduledAt && new Date(scheduledAt).getTime() > Date.now() + 15000) });

  if (scheduledAt && new Date(scheduledAt).getTime() > Date.now() + 15000) {
    db.scheduledEmailCampaigns = db.scheduledEmailCampaigns || [];
    const job = {
      id: 'SCH-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase(),
      templateId: tpl.id,
      templateName: tpl.name,
      category: tpl.category,
      audience,
      selectedRestaurantIds,
      selectedEmails,
      customEmails,
      vars,
      scheduledAt,
      status: 'Scheduled',
      recipientCount: recipients.length,
      deliveredRecipients: [],
      failedRecipients: [],
      attempts: 0,
      createdAt: new Date().toISOString()
    };
    db.scheduledEmailCampaigns.unshift(job);
    writeDb(db);
    await flushPersistence();
    return res.status(201).json({ ok: true, scheduled: true, job, offer: syncedOffer || null });
  }

  let sentCount = 0;
  const sendBatchId = Date.now().toString(36);
  const targetChannel = tpl.isMarketing || tpl.category === 'account' ? 'customer' : 'partner';
  for (const r of recipients) {
    const rRes = await sendOfficialTemplateEmail(db, tpl.id, {
      to: r.email,
      channel: targetChannel,
      essentialFallback: !tpl.isMarketing,
      dedupeKey: `camp:${tpl.id}:${sendBatchId}:${r.email}`,
      vars: { ...vars, user_name: r.ownerName || r.name, restaurant_name: r.name, plan_name: vars.plan_name || r.plan || 'GROWTH' }
    });
    if (rRes.sent) sentCount++;
  }
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, sentCount, totalRecipients: recipients.length, category: tpl.category, offer: syncedOffer || null });
});

// Distributed Atomic Scheduled Marketing Campaign Worker (safe across Render + Railway & restarts)
let _schedulerRunning = false;
async function processScheduledEmailCampaigns() {
  if (_schedulerRunning) return;
  _schedulerRunning = true;
  try {
    const dbSnapshot = readDb();
    const jobs = dbSnapshot.scheduledEmailCampaigns || [];
    const now = Date.now();
    const dueJobs = jobs.filter(j => {
      if (j.status === 'Scheduled') return Date.parse(j.scheduledAt) <= now;
      // Recover stalled 'Processing' job if worker crashed past its 3-min lease
      if (j.status === 'Processing' && j.leaseUntil && Date.parse(j.leaseUntil) < now && (j.attempts || 0) < 3) return true;
      return false;
    });

    for (const due of dueJobs) {
      const lockKey = `sch_camp:${due.id}`;
      const lock = await acquireDistributedLock(lockKey, 180000, { templateId: due.templateId });
      if (!lock.acquired) continue; // Another replica (Render or Railway) owns this campaign lock!
      try {
        const db = readDb();
        const job = (db.scheduledEmailCampaigns || []).find(x => x.id === due.id);
        if (!job || (job.status !== 'Scheduled' && !(job.status === 'Processing' && job.leaseUntil && Date.parse(job.leaseUntil) < Date.now()))) {
          continue;
        }
        job.status = 'Processing';
        job.attempts = (job.attempts || 0) + 1;
        job.leaseUntil = new Date(Date.now() + 180000).toISOString();
        job.deliveredRecipients = Array.isArray(job.deliveredRecipients) ? job.deliveredRecipients : [];
        writeDb(db);
        await flushPersistence();

        const deliveredSet = new Set(job.deliveredRecipients);
        const tplObj = emailTpl.getTemplateById(db, job.templateId);
        const recs = resolveEmailRecipients(db, {
          audience: job.audience,
          selectedRestaurantIds: job.selectedRestaurantIds,
          selectedEmails: job.selectedEmails,
          customEmails: job.customEmails,
          onlyMarketing: !!(tplObj && tplObj.isMarketing)
        });

        if (tplObj) {
          ensureOfferRecordFromTemplate(db, tplObj, job.vars || {}, {
            audience: job.audience,
            targetEmails: recs.map(x => x.email),
            notifyOutlets: true
          });
        }

        const failedList = [];
        const schChannel = (tplObj && (tplObj.isMarketing || tplObj.category === 'account')) ? 'customer' : 'partner';
        for (const r of recs) {
          const cleanEmail = r.email;
          if (deliveredSet.has(cleanEmail)) continue;
          const rRes = await sendOfficialTemplateEmail(db, job.templateId, {
            to: cleanEmail,
            channel: schChannel,
            essentialFallback: !(tplObj && tplObj.isMarketing),
            dedupeKey: `sch:${job.id}:${cleanEmail}`,
            vars: { ...(job.vars || {}), user_name: r.ownerName || r.name, restaurant_name: r.name }
          });
          if (rRes.sent) {
            deliveredSet.add(cleanEmail);
            job.deliveredRecipients.push(cleanEmail);
          } else if (rRes.reason !== 'DEDUPLICATED' && rRes.reason !== 'UNSUBSCRIBED') {
            failedList.push({ email: cleanEmail, reason: rRes.reason || 'Send failed' });
          }
        }

        job.sentCount = job.deliveredRecipients.length;
        job.failedRecipients = failedList;
        job.leaseUntil = null;
        if (failedList.length > 0 && job.attempts < 3) {
          job.status = 'Scheduled';
          job.scheduledAt = new Date(Date.now() + 300000).toISOString(); // retry remaining after 5m
        } else {
          job.status = failedList.length > 0 ? 'Partial' : 'Sent';
          job.sentAt = new Date().toISOString();
        }
        writeDb(db);
        await flushPersistence();
      } finally {
        await releaseDistributedLock(lockKey, lock.lockToken);
      }
    }
  } catch (e) {
    console.error('[Scheduled Campaign Worker Error]', e?.message || e);
  } finally {
    _schedulerRunning = false;
  }
}
const _campaignSchedulerTimer = setInterval(processScheduledEmailCampaigns, 60000);
if (_campaignSchedulerTimer.unref) _campaignSchedulerTimer.unref();

app.get('/api/superadmin/email-campaigns', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({
    ok: true,
    smtpConfigured: !!getMailTransporter(),
    smtpUser: process.env.SMTP_USER || '',
    campaigns: db.emailCampaigns || [],
    offers: db.offers || []
  });
});

app.get('/api/public/offer-banner/:code', (req, res) => {
  const rawCode = String(req.params.code || '').replace(/\.(png|jpg|jpeg|webp)$/i, '').trim().toUpperCase();
  const db = readDb();
  const offer = (db.offers || []).find(o => String(o.code || '').toUpperCase() === rawCode);
  if (offer && typeof offer.bannerDataUrl === 'string') {
    const m = offer.bannerDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (m) {
      res.setHeader('Content-Type', `image/${m[1]}`);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(Buffer.from(m[2], 'base64'));
    }
  }
  return res.sendFile(path.join(__dirname, 'public', 'hero-preview.jpg'));
});

app.post('/api/superadmin/email-campaigns/send', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const db = readDb();
  const title = String(b.title || 'Festive Offer').trim();
  const subject = String(b.subject || title).trim();
  const occasion = String(b.occasion || 'Festive Offer').trim();
  const planId = String(b.planId || 'GROWTH').toUpperCase();
  const billingCycle = b.billingCycle === 'yearly' ? 'yearly' : 'monthly';
  const discountType = b.discountType === 'flat' ? 'flat' : 'percent';
  const discountValue = Math.max(0, Number(b.discountValue || 0));
  const offerCode = String(b.offerCode || ('FIT' + Math.floor(1000 + Math.random() * 9000))).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const rawValidUntil = String(b.validUntil || '').trim();
  const validUntil = normalizeDateIso(rawValidUntil) || rawValidUntil;
  const audience = String(b.audience || 'ALL').toUpperCase();
  const selectedRestaurantIds = Array.isArray(b.selectedRestaurantIds) ? b.selectedRestaurantIds : [];
  const selectedEmails = Array.isArray(b.selectedEmails) ? b.selectedEmails : [];
  const customEmails = Array.isArray(b.customEmails) ? b.customEmails : String(b.customEmails || '').split(/[,\n]+/).map(s => s.trim().toLowerCase()).filter(s => s.includes('@'));
  const bannerDataUrl = typeof b.bannerDataUrl === 'string' && b.bannerDataUrl.startsWith('data:image/') ? b.bannerDataUrl : '';
  const bodyHtml = String(b.bodyHtml || '').trim();
  const appBase = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const claimUrl = `${appBase}/?go=plans&claimOffer=${encodeURIComponent(offerCode)}&plan=${encodeURIComponent(planId)}&cycle=${encodeURIComponent(billingCycle)}`;

  // Resolve target recipient emails
  let recipients = resolveEmailRecipients(db, {
    audience,
    selectedRestaurantIds,
    selectedEmails,
    customEmails,
    onlyMarketing: false
  }).map(r => r.email);
  const normTargetEmails = recipients.map(e => String(e).trim().toLowerCase()).filter(Boolean);
  if (!normTargetEmails.length && (audience === 'SELECTED' || audience === 'CUSTOM')) {
    return res.status(400).json({ error: 'Please select at least one user or enter a valid email address.' });
  }

  // Save Offer in db.offers
  db.offers = db.offers || [];
  const existingIdx = db.offers.findIndex(o => o.code === offerCode);
  const existingOffer = existingIdx >= 0 ? db.offers[existingIdx] : null;
  const offerRecord = {
    code: offerCode,
    title,
    occasion,
    planId,
    billingCycle,
    discountType,
    discountValue,
    validUntil,
    claimUrl,
    audience,
    targetEmails: normTargetEmails,
    bannerDataUrl: bannerDataUrl || existingOffer?.bannerDataUrl || '',
    active: true,
    claimsCount: Number(existingOffer?.claimsCount || 0),
    redeemedByRestIds: Array.isArray(existingOffer?.redeemedByRestIds) ? existingOffer.redeemedByRestIds : [],
    createdAt: existingOffer?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (existingIdx >= 0) db.offers[existingIdx] = offerRecord;
  else db.offers.unshift(offerRecord);

  // Convert canvas data URL into Gmail/Outlook-compatible inline CID attachment
  const attachments = [];
  let bannerCid = '';
  if (bannerDataUrl) {
    const base64Match = bannerDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (base64Match) {
      bannerCid = 'fitlite-offer-banner';
      attachments.push({
        filename: `fitlite-offer.${base64Match[1] === 'jpeg' ? 'jpg' : 'png'}`,
        content: base64Match[2],
        encoding: 'base64',
        cid: bannerCid,
        contentType: `image/${base64Match[1]}`
      });
    }
  }

  const bannerUrl = bannerDataUrl
    ? `${appBase}/api/public/offer-banner/${encodeURIComponent(offerCode)}.png?v=${Date.now()}`
    : `${appBase}/hero-preview.jpg`;

  const formattedBody = bodyHtml
    ? (/<[a-z][\s\S]*>/i.test(bodyHtml) ? bodyHtml : escapeHtmlEmail(bodyHtml))
    : `Unlock <strong>${planId}</strong> (${billingCycle}) with exclusive festive code <strong>${offerCode}</strong>.`;

  const emailHtml = buildFitLiteEmailHtml({
    badge: String(occasion || 'FESTIVE OFFER').toUpperCase(),
    accent: '#ea580c',
    bannerCid,
    bannerUrl,
    title,
    subtitle: `${discountType === 'flat' ? 'FLAT ₹' + discountValue : discountValue + '%'} OFF on FitLite.Pro ${planId} (${billingCycle})`,
    bodyHtml: formattedBody,
    codeLabel: 'USE OFFER CODE AT CHECKOUT',
    codeBox: offerCode,
    details: [
      ['Target Plan', `${planId} (${billingCycle})`],
      ['Discount', discountType === 'flat' ? `₹${discountValue} OFF` : `${discountValue}% OFF`],
      ...(validUntil ? [['Valid Until', validUntil]] : [])
    ],
    ctaText: `Claim Offer & Activate ${planId}`,
    ctaUrl: claimUrl
  });

  const unsubSet = new Set(db.unsubscribedEmails || []);
  recipients = recipients.filter(e => !unsubSet.has(String(e).trim().toLowerCase()));

  let sentCount = 0;
  const failedRecipients = [];
  for (const email of recipients) {
    const cleanRec = String(email).trim().toLowerCase();
    const recTok = encodeURIComponent(signUnsubscribeToken(cleanRec));
    const unsubUrl = `${appBase}/api/public/unsubscribe?token=${recTok}`;
    const prefUrl = `${appBase}/api/public/email-preferences?token=${recTok}`;
    const perUserHtml = buildFitLiteEmailHtml({
      badge: String(occasion || 'FESTIVE OFFER').toUpperCase(),
      accent: '#f59e0b',
      bannerCid,
      bannerUrl,
      title,
      subtitle: `${discountType === 'flat' ? 'FLAT ₹' + discountValue : discountValue + '%'} OFF on FitLite.Pro ${planId} (${billingCycle})`,
      bodyHtml: formattedBody,
      codeLabel: 'USE OFFER CODE AT CHECKOUT',
      codeBox: offerCode,
      details: [
        ['Target Plan', `${planId} (${billingCycle})`],
        ['Discount', discountType === 'flat' ? `₹${discountValue} OFF` : `${discountValue}% OFF`],
        ...(validUntil ? [['Valid Until', validUntil]] : [])
      ],
      ctaText: `Claim Offer & Activate ${planId}`,
      ctaUrl: claimUrl,
      unsubscribeUrl: unsubUrl,
      preferencesUrl: prefUrl
    });
    const claimed = await claimEmailDedupeKey(`festive:${offerCode}:${getIstDateStr()}:${cleanRec}`, { templateId: 'festive_campaign', recipient: cleanRec });
    if (!claimed) continue;
    const r = await sendPlatformEmail({
      channel: 'customer',
      to: cleanRec,
      subject,
      html: perUserHtml,
      text: `${title} - Code: ${offerCode} - Claim: ${claimUrl}`,
      attachments
    });
    if (r.sent) sentCount++;
    else failedRecipients.push({ email: cleanRec, reason: r.reason || 'Failed' });
    if (recipients.length > 1) await new Promise(w => setTimeout(w, 250));
  }
  const smtpStatus = !getMailTransporter('customer')
    ? 'Queued (Configure SMTP in .env)'
    : recipients.length === 0
      ? 'No Target Emails Found'
      : sentCount === recipients.length
        ? `Sent (${sentCount}/${recipients.length})`
        : sentCount > 0
          ? `Partial (${sentCount}/${recipients.length})`
          : `Failed (${failedRecipients[0]?.reason || 'SMTP Error'})`;

  db.emailCampaigns = db.emailCampaigns || [];
  const campaign = {
    id: 'CMP-' + (1001 + db.emailCampaigns.length),
    title,
    subject,
    occasion,
    planId,
    billingCycle,
    discountType,
    discountValue,
    offerCode,
    claimUrl,
    audience,
    recipientsCount: recipients.length,
    sentCount,
    failedCount: failedRecipients.length,
    failedRecipients,
    status: smtpStatus,
    sentAt: new Date().toISOString()
  };
  db.emailCampaigns.unshift(campaign);
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), action: `Email Campaign "${title}" (${offerCode}) -> ${recipients.length} recipients (${smtpStatus})`, actor: req.user?.email || 'Superadmin' });
  db.notifications = db.notifications || [];
  const customEmailSet = new Set(normTargetEmails);
  (db.restaurants || []).forEach(matchRest => {
    const restEmailLow = String(matchRest.email || '').trim().toLowerCase();
    const rPlan = (matchRest.subscription?.planId || matchRest.plan || 'FREE').toUpperCase();
    if (audience === 'CUSTOM') {
      if (!restEmailLow || !customEmailSet.has(restEmailLow)) return;
    } else if (audience === 'FREE' && rPlan !== 'FREE') return;
    else if (audience === 'PAID' && rPlan === 'FREE') return;
    else if (audience === 'ACTIVE' && (matchRest.status || 'Active') !== 'Active') return;
    const nItem = {
      id: 'ntf_off_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      restId: matchRest.id,
      type: 'OFFER',
      title: offerRecord.title || 'Special Plan Offer!',
      message: `Use code ${offerRecord.code} to get ${offerRecord.discountType === 'flat' ? '₹' + offerRecord.discountValue + ' OFF' : offerRecord.discountValue + '% OFF'} on ${offerRecord.planId} (${offerRecord.billingCycle}).`,
      offerCode: offerRecord.code,
      time: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
      unread: true
    };
    db.notifications.unshift(nItem);
    io.to(`rest_${matchRest.id}`).emit('offer_published', offerRecord);
  });
  writeDb(db);
  await flushPersistence();
  res.status(201).json({ ok: true, campaign, offer: offerRecord });
});

app.get('/api/public/offer/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase().trim();
  const db = readDb();
  const offer = (db.offers || []).find(o => String(o.code || '').toUpperCase() === code);
  if (!offer) {
    return res.status(404).json({ ok: false, reason: 'not_found', error: `Offer code "${code}" was not found.` });
  }
  if (offer.active === false) {
    return res.status(410).json({ ok: false, reason: 'inactive', error: `Offer "${code}" is no longer active.` });
  }
  if (isOfferExpired(offer)) {
    return res.status(410).json({ ok: false, reason: 'expired', error: `Offer "${code}" expired${offer.validUntil ? ' on ' + offer.validUntil : ''}.` });
  }
  if (offer.maxUses && Number(offer.claimsCount || 0) >= Number(offer.maxUses)) {
    return res.status(410).json({ ok: false, reason: 'limit_reached', error: `Offer "${code}" redemption limit has been reached.` });
  }
  const { redeemedByRestIds, targetEmails, targetRestIds, ...safeOffer } = offer;
  res.json({ ok: true, offer: safeOffer });
});

app.post('/api/offers/claim', authMiddleware, async (req, res) => {
  const code = String(req.body?.code || '').toUpperCase().trim();
  if (!code) return res.status(400).json({ ok: false, error: 'Enter an offer / coupon code.' });
  const db = readDb();
  const offer = (db.offers || []).find(o => String(o.code || '').toUpperCase() === code);
  if (!offer) {
    return res.status(404).json({ ok: false, reason: 'not_found', error: `Offer code "${code}" was not found.` });
  }
  if (offer.active === false) {
    return res.status(410).json({ ok: false, reason: 'inactive', error: `Offer "${code}" is no longer active.` });
  }
  if (isOfferExpired(offer)) {
    return res.status(410).json({ ok: false, reason: 'expired', error: `Offer "${code}" expired${offer.validUntil ? ' on ' + offer.validUntil : ''}.` });
  }
  if (offer.maxUses && Number(offer.claimsCount || 0) >= Number(offer.maxUses)) {
    return res.status(410).json({ ok: false, reason: 'limit_reached', error: `Offer "${code}" redemption limit reached.` });
  }
  if (Array.isArray(offer.redeemedByRestIds) && offer.redeemedByRestIds.includes(req.user.restId)) {
    return res.status(409).json({ ok: false, reason: 'already_redeemed', error: `Offer "${code}" has already been redeemed by your restaurant.` });
  }
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (Array.isArray(offer.targetRestIds) && offer.targetRestIds.length > 0 && !offer.targetRestIds.includes(req.user.restId)) {
    return res.status(403).json({ ok: false, reason: 'not_eligible', error: `Offer "${code}" is restricted to specific accounts.` });
  }
  if (Array.isArray(offer.targetEmails) && offer.targetEmails.length > 0) {
    const userEmail = String(rest?.email || req.user.email || '').trim().toLowerCase();
    const allowedEmails = offer.targetEmails.map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
    if (allowedEmails.length > 0 && (!userEmail || !allowedEmails.includes(userEmail))) {
      return res.status(403).json({ ok: false, reason: 'not_eligible', error: `Offer "${code}" is restricted to specific accounts.` });
    }
  }
  if (rest) {
    rest.pendingOfferCode = offer.code;
    rest.pendingOfferClaimedAt = new Date().toISOString();
    writeDb(db);
    await flushPersistence();
  }
  const { redeemedByRestIds, targetEmails, targetRestIds, ...safeOffer } = offer;
  res.json({ ok: true, offer: safeOffer });
});

app.delete('/api/offers/claim', authMiddleware, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
  if (rest && rest.pendingOfferCode) {
    rest.pendingOfferCode = null;
    writeDb(db);
    await flushPersistence();
  }
  res.json({ ok: true });
});


// === REAL WHATSAPP-WEB STYLE QR DEVICE LOGIN + LINKED DEVICES ===
const qrSessions = new Map(); // sessionId -> { sessionId, pairCode, expiresAt, status, token, user, restaurant }
const passwordResetOtps = new Map(); // email -> { otp, expiresAt }

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of qrSessions.entries()) {
    if (now > v.expiresAt + 60000) qrSessions.delete(k);
  }
  for (const [k, v] of passwordResetOtps.entries()) {
    if (now > v.expiresAt) passwordResetOtps.delete(k);
  }
}, 30000);

app.post('/api/auth/qr/create', async (req, res) => {
  const sessionId = crypto.randomBytes(16).toString('hex');
  const pairCode = 'FL-' + String(crypto.randomInt(100000, 999999));
  const expiresAt = Date.now() + 180000; // 3 minutes
  const appBase = (process.env.APP_PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const qrPayload = `${appBase}/?approveQr=${encodeURIComponent(sessionId)}&code=${encodeURIComponent(pairCode)}`;
  const deviceHint = String(req.body?.deviceHint || 'Desktop Counter Browser').trim().slice(0, 80);
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(qrPayload, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0F172A', light: '#FFFFFF' }
    });
  } catch (_) {}
  qrSessions.set(sessionId, { sessionId, pairCode, qrPayload, deviceHint, expiresAt, status: 'pending', token: null, user: null, restaurant: null });
  res.json({ ok: true, sessionId, pairCode, qrPayload, qrDataUrl, deviceHint, expiresAt, ttlSeconds: 180 });
});

app.get('/api/auth/qr/lookup', authMiddleware, (req, res) => {
  const sessionId = String(req.query?.sessionId || '').trim();
  const pairCode = String(req.query?.pairCode || '').trim().toUpperCase();
  let target = sessionId ? qrSessions.get(sessionId) : null;
  if (!target && pairCode) {
    for (const s of qrSessions.values()) {
      if (s.pairCode === pairCode) { target = s; break; }
    }
  }
  if (!target) return res.status(404).json({ error: 'QR session not found. Please refresh QR on desktop.' });
  if (Date.now() > target.expiresAt) {
    target.status = 'expired';
    return res.status(410).json({ error: 'QR code expired. Please refresh QR on desktop.' });
  }
  res.json({
    ok: true,
    sessionId: target.sessionId,
    pairCode: target.pairCode,
    deviceHint: target.deviceHint || 'Desktop Counter PC',
    expiresInSec: Math.max(0, Math.floor((target.expiresAt - Date.now()) / 1000))
  });
});

app.get('/api/auth/qr/status/:sessionId', (req, res) => {
  const s = qrSessions.get(req.params.sessionId);
  if (!s) return res.json({ status: 'expired' });
  if (Date.now() > s.expiresAt && s.status !== 'approved') {
    s.status = 'expired';
    return res.json({ status: 'expired' });
  }
  if (s.status === 'approved' && s.token) {
    const isSaUser = Boolean(s.user && (s.user.role === 'Superadmin' || s.user.role === 'PlatformTeam'));
    issueSessionCookies(req, res, s.token, isSaUser);
    const resp = { status: 'approved', token: s.token, user: s.user, restaurant: s.restaurant };
    qrSessions.delete(req.params.sessionId); // one-time consumption
    return res.json(resp);
  }
  res.json({ status: 'pending', expiresAt: s.expiresAt });
});

app.post('/api/auth/qr/approve', authMiddleware, async (req, res) => {
  let sessionId = String(req.body?.sessionId || '').trim();
  let pairCode = String(req.body?.pairCode || '').trim().toUpperCase();
  const rawQrText = String(req.body?.qrText || '').trim();
  if (rawQrText) {
    try {
      if (/^https?:/i.test(rawQrText) || rawQrText.includes('approveQr=')) {
        const u = new URL(rawQrText.startsWith('http') ? rawQrText : ('https://pos.getfood.store/' + rawQrText.replace(/^\/+/, '')));
        if (!sessionId && u.searchParams.get('approveQr')) sessionId = u.searchParams.get('approveQr').trim();
        if (!pairCode && u.searchParams.get('code')) pairCode = u.searchParams.get('code').trim().toUpperCase();
      } else if (/^FL-\d{6}$/i.test(rawQrText)) {
        pairCode = rawQrText.toUpperCase();
      } else if (/^\d{6}$/.test(rawQrText)) {
        pairCode = 'FL-' + rawQrText;
      }
    } catch (_) {}
  }
  if (/^\d{6}$/.test(pairCode)) pairCode = 'FL-' + pairCode;
  let target = sessionId ? qrSessions.get(sessionId) : null;
  if (!target && pairCode) {
    for (const s of qrSessions.values()) {
      if (s.pairCode === pairCode) { target = s; break; }
    }
  }
  if (!target) return res.status(404).json({ error: 'QR session or Pair Code not found. Please refresh QR on desktop.' });
  if (Date.now() > target.expiresAt) {
    target.status = 'expired';
    return res.status(410).json({ error: 'QR code expired. Please refresh QR on desktop.' });
  }

  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.user.restId) || null;
  const deviceId = 'dev_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
  const staffRec = (db.staff || []).find(s => s && s.id === req.user.id);
  const qrTokPayload = {
    id: req.user.id,
    restId: req.user.restId,
    role: req.user.role,
    mobile: req.user.mobile || staffRec?.mobile || '',
    email: req.user.email || staffRec?.email || '',
    name: req.user.name || staffRec?.name || '',
    deviceId
  };
  if (req.user.role === 'PlatformTeam') {
    const tm = findPlatformTeamMember(db, req.user);
    if (!tm || tm.status === 'Inactive') {
      return res.status(403).json({ error: 'Inactive company team member cannot link devices.' });
    }
    qrTokPayload.teamMemberId = tm.id;
    qrTokPayload.companyRole = tm.role;
    qrTokPayload.permissions = tm.permissions || {};
  }
  const desktopToken = jwt.sign(qrTokPayload, JWT_SECRET, { expiresIn: '30d' });

  db.linkedDevices = db.linkedDevices || [];
  const deviceObj = {
    id: deviceId,
    restId: req.user.restId,
    userId: req.user.id,
    name: String(req.body?.deviceName || target.deviceHint || 'Desktop Counter PC • Linked via QR').slice(0, 90),
    ip: req.ip || '',
    linkedAt: new Date().toISOString(),
    status: 'Active'
  };
  db.linkedDevices.unshift(deviceObj);
  writeDb(db);
  await flushPersistence().catch(() => {});

  target.status = 'approved';
  target.token = desktopToken;
  target.user = {
    id: req.user.id,
    empId: staffRec?.empId || req.user.id,
    name: qrTokPayload.name,
    role: req.user.role,
    mobile: qrTokPayload.mobile,
    email: qrTokPayload.email,
    restId: req.user.restId,
    deviceId,
    companyRole: qrTokPayload.companyRole,
    teamMemberId: qrTokPayload.teamMemberId,
    permissions: qrTokPayload.permissions || staffRec?.customPerms || staffRec?.permissions
  };
  target.restaurant = rest ? { id: rest.id, name: rest.name, plan: rest.subscription?.planId || 'FREE' } : null;
  io.to(`rest_${req.user.restId}`).emit('linked_devices_updated', { restId: req.user.restId, device: deviceObj });
  if (req.user.email && req.user.email.includes('@')) {
    sendOfficialTemplateEmail(db, 'acc_new_device', {
      to: req.user.email,
      channel: 'customer',
      dedupeKey: `new_device:${deviceObj.id}`,
      vars: {
        user_name: req.user.name || 'Partner',
        restaurant_name: rest?.name || 'FitLite.Pro',
        device_info: deviceObj.name,
        event_time: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
      }
    }).catch(() => {});
  }
  res.json({ ok: true, device: deviceObj });
});

app.get('/api/auth/devices', authMiddleware, (req, res) => {
  const db = readDb();
  const list = (db.linkedDevices || []).filter(d => d.restId === req.user.restId && d.status === 'Active');
  res.json({ ok: true, devices: list });
});

app.delete('/api/auth/devices', authMiddleware, async (req, res) => {
  const db = readDb();
  const nowIso = new Date().toISOString();
  const revokedIds = [];
  for (const d of (db.linkedDevices || [])) {
    if (d && d.restId === req.user.restId && d.status === 'Active') {
      d.status = 'Revoked';
      d.revokedAt = nowIso;
      d.revokedBy = 'bulk_unlink';
      revokedIds.push(d.id);
    }
  }
  if (revokedIds.length) {
    writeDb(db);
    await flushPersistence().catch(() => {});
  }
  const revPayload = { revokedIds, restId: req.user.restId, reason: 'All linked desktop sessions logged out' };
  io.to(`rest_${req.user.restId}`).emit('device_revoked', revPayload);
  io.to(`rest_${req.user.restId}`).emit('linked_devices_updated', { restId: req.user.restId });
  disconnectRevokedSockets(req.user.restId, (u) => Boolean(u?.deviceId && revokedIds.includes(u.deviceId)), revPayload);
  res.json({ ok: true, revokedCount: revokedIds.length });
});

app.delete('/api/auth/devices/:deviceId', authMiddleware, async (req, res) => {
  const db = readDb();
  const dev = (db.linkedDevices || []).find(d => d.id === req.params.deviceId && d.restId === req.user.restId);
  if (!dev) return res.status(404).json({ error: 'Device not found' });
  dev.status = 'Revoked';
  dev.revokedAt = new Date().toISOString();
  writeDb(db);
  await flushPersistence().catch(() => {});
  const revPayload = { deviceId: dev.id, restId: req.user.restId, reason: 'Device logged out remotely' };
  io.to(`rest_${req.user.restId}`).emit('device_revoked', revPayload);
  io.to(`rest_${req.user.restId}`).emit('linked_devices_updated', { restId: req.user.restId });
  disconnectRevokedSockets(req.user.restId, (u) => u?.deviceId === dev.id, revPayload);
  res.json({ ok: true });
});

// === REAL FORGOT PASSWORD / MPIN RESET VIA SMTP OTP ===
app.post('/api/auth/forgot-password', async (req, res) => {
  const rl = checkIpRateLimit('forgot_pwd', req, 8, 15 * 60 * 1000);
  if (!rl.ok) return res.status(429).json({ error: `Too many password reset requests. Try again in ${rl.retryAfterSec}s.` });
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid registered email address.' });
  const prev = passwordResetOtps.get(email);
  if (prev && prev.sentAt && (Date.now() - prev.sentAt) < 30000) {
    const waitSec = Math.ceil((30000 - (Date.now() - prev.sentAt)) / 1000);
    return res.status(429).json({ error: `Please wait ${waitSec}s before requesting another OTP.` });
  }
  const db = readDb();
  const user = (db.staff || []).find(u => (u.email || '').toLowerCase() === email);
  if (!user) return res.status(404).json({ error: 'No account found with this email.' });
  if ((user.role === 'Superadmin' || user.role === 'PlatformTeam' || user.restId === 'PLATFORM') && !hasValidSaGateProof(req)) {
    return res.status(403).json({ error: 'Enter the 6-digit Superadmin security code first.', code: 'SA_GATE_REQUIRED' });
  }
  const restObj = (db.restaurants || []).find(r => r.id === user.restId);

  const otp = String(crypto.randomInt(100000, 999999));
  passwordResetOtps.set(email, { otp, sentAt: Date.now(), expiresAt: Date.now() + 600000 }); // 10 mins
  const sent = await sendOfficialTemplateEmail(db, 'acc_forgot_password', {
    to: email,
    channel: 'customer',
    dedupeKey: `pwd_otp:${email}:${otp}`,
    dedupeTtlMs: 600000,
    essentialFallback: true,
    vars: { user_name: user.name || 'Partner', restaurant_name: restObj?.name || 'FitLite.Pro', otp_code: otp },
    extra: {
      details: [['Account Email', email], ['Valid For', '10 minutes']],
      footerNote: 'If you did not request a password reset, please ignore this email and keep your account secure.'
    }
  });
  if (!sent.sent) {
    const msg = sent.reason === 'SMTP_NOT_CONFIGURED'
      ? 'Email SMTP is not configured on the server yet. Set SMTP_USER and SMTP_PASS in .env.'
      : `Email delivery failed (${sent.reason}). Note: Free cloud tiers may block outbound SMTP ports 465/587.`;
    return res.status(503).json({ error: msg });
  }
  res.json({ ok: true, message: 'OTP sent to your registered email.' });
});

app.post('/api/auth/reset-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const otp = String(req.body?.otp || '').trim();
  const newPassword = String(req.body?.newPassword || '').trim();
  if (!email.includes('@') || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ error: 'Valid email and 6-digit OTP are required.' });
  }
  const lockKey = `pwd_reset:${req.ip}:${email}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed OTP attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  const rec = passwordResetOtps.get(email);
  if (!rec || Date.now() > rec.expiresAt || rec.otp !== otp) {
    recordLoginFail(lockKey);
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  const db = readDb();
  const user = (db.staff || []).find(u => (u.email || '').toLowerCase() === email);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  if ((user.role === 'Superadmin' || user.role === 'PlatformTeam' || user.restId === 'PLATFORM') && !hasValidSaGateProof(req)) {
    return res.status(403).json({ error: 'Enter the 6-digit Superadmin security code first.', code: 'SA_GATE_REQUIRED' });
  }
  clearLoginFail(lockKey);
  const restObj = (db.restaurants || []).find(r => r.id === user.restId);
  user.mpinHash = bcrypt.hashSync(newPassword, 10);
  delete user.mpin;
  user.mustChangePassword = false;
  user.passwordChangedAt = new Date().toISOString();
  if (restObj) {
    restObj.mustChangePassword = false;
    clearOwnerSupportPassword(restObj);
    io.to('superadmin').emit('restaurant_updated', { restId: restObj.id, action: 'password_updated' });
  }
  writeDb(db);
  await flushPersistence();
  passwordResetOtps.delete(email);
  sendOfficialTemplateEmail(db, 'acc_password_reset', {
    to: email,
    channel: 'customer',
    dedupeKey: `pwd_reset:${user.id}:${Date.now()}`,
    essentialFallback: true,
    vars: { user_name: user.name || 'Partner', restaurant_name: restObj?.name || 'FitLite.Pro' }
  }).catch(() => {});
  res.json({ ok: true, message: 'Password / MPIN updated successfully.' });
});


// === MOBILE-ONLY STAFF ATTENDANCE APP (SalaryBox Style) ===
app.get('/staff', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'staff.html'));
});

function parseClockToMins(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return null;
  const m = s.match(/(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm < 0 || mm > 59) return null;
  const ap = m[3];
  if (ap === 'PM' && hh < 12) hh += 12;
  else if (ap === 'AM' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23) return null;
  return hh * 60 + mm;
}

function formatMinsTo12h(totalMins) {
  const m = ((Math.round(Number(totalMins || 0)) % 1440) + 1440) % 1440;
  const hh24 = Math.floor(m / 60);
  const mm = m % 60;
  const ap = hh24 >= 12 ? 'pm' : 'am';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return `${String(hh12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ap}`;
}

function getIstMinutesOfDay(dateObj) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(dateObj || new Date());
  const m = String(parts).match(/(\d{2}):(\d{2})/);
  if (!m) return 9 * 60;
  return (Number(m[1]) % 24) * 60 + Number(m[2]);
}

function resolveStaffShiftWindow(rest, member) {
  const shifts = Array.isArray(rest?.staffModule?.shifts) ? rest.staffModule.shifts : [];
  const memberShift = String(member?.shift || 'Morning Shift (09:00 AM – 05:00 PM)').trim();
  const low = memberShift.toLowerCase();
  const matched = shifts.find(sh => {
    const nm = String(sh?.name || '').trim().toLowerCase();
    return nm && (low === nm || low.startsWith(nm + ' ') || low.startsWith(nm + '(') || low.includes(nm));
  });
  let startMins = matched ? parseClockToMins(matched.start) : null;
  let endMins = matched ? parseClockToMins(matched.end) : null;
  let graceMins = matched && Number.isFinite(Number(matched.graceMins)) ? Math.max(0, Number(matched.graceMins)) : 15;
  if (startMins === null || endMins === null) {
    const rangeM = memberShift.match(/(\d{1,2}:\d{2}(?:\s*[AP]M)?)\s*[–\-to]+\s*(\d{1,2}:\d{2}(?:\s*[AP]M)?)/i);
    if (rangeM) {
      if (startMins === null) startMins = parseClockToMins(rangeM[1]);
      if (endMins === null) endMins = parseClockToMins(rangeM[2]);
    }
  }
  if (startMins === null) startMins = 9 * 60;
  if (endMins === null) endMins = 17 * 60;
  const spanMins = endMins > startMins ? (endMins - startMins) : (1440 - startMins + endMins);
  const dutyHours = Math.max(1, +(Math.max(60, spanMins) / 60).toFixed(2));
  return {
    name: matched?.name || memberShift.split('(')[0].trim() || 'Morning Shift',
    startMins,
    endMins,
    startStr: formatMinsTo12h(startMins),
    endStr: formatMinsTo12h(endMins),
    graceMins,
    dutyHours
  };
}

function recomputeMemberPresentCount(member, shiftWin) {
  const logs = member?.attendanceLogs || {};
  const dutyMs = Math.max(1, Number(shiftWin?.dutyHours || 8)) * 3600000;
  let totalEq = 0;
  for (const rec of Object.values(logs)) {
    if (!rec) continue;
    const st = String(rec.status || '');
    if (st === 'Absent' || st === 'Unpaid Leave') continue;
    if (st === 'Half Day') { totalEq += 0.5; continue; }
    if (['Present', 'Paid Leave', 'Weekly Off', 'Holiday'].includes(st)) {
      if (Number(rec.totalMs || 0) > 0 && st === 'Present') {
        totalEq += Math.min(1, Number(rec.totalMs) / dutyMs);
      } else {
        totalEq += 1;
      }
    }
  }
  member.daysPresent = +totalEq.toFixed(2);
}

function computeStaffMonthlyPayroll(rest, member, monthKey, otList, advList, payList, nowMs) {
  const sm = (rest && rest.staffModule && typeof rest.staffModule === 'object') ? rest.staffModule : {};
  const basis = Math.max(1, Number(sm?.settings?.salaryDaysBasis || 30));
  const statutoryPct = Math.max(0, Number(sm?.settings?.statutoryPct || 0));
  const shiftWin = resolveStaffShiftWindow(rest, member);
  const monthlyBasic = Math.max(0, Number(member?.salary || 0));
  const dailyRate = monthlyBasic / basis;
  const hourlyRate = dailyRate / shiftWin.dutyHours;

  const todayStr = getIstDateStr(new Date(nowMs || Date.now()));
  const rawLogs = member?.attendanceLogs || {};
  let workedHoursTotal = 0;
  let creditedHoursTotal = 0;
  let lateDays = 0;
  let totalLateMins = 0;
  let presentDaysCount = 0;

  for (const [k, rec] of Object.entries(rawLogs)) {
    if (!k.startsWith(monthKey) || !rec) continue;
    const st = String(rec.status || '');
    const isTodayActive = (k === todayStr && Boolean(member?.onDuty) && Number(rec.inTs || 0) > 0);
    const liveMs = isTodayActive
      ? (Number(rec.totalMs || 0) + Math.max(0, (nowMs || Date.now()) - Number(rec.inTs)))
      : Number(rec.totalMs || 0);

    let dayHoursWorked = liveMs > 0 ? (liveMs / 3600000) : 0;
    let dayHoursCredit = 0;
    if (st === 'Absent' || st === 'Unpaid Leave') {
      dayHoursCredit = 0;
    } else if (st === 'Paid Leave' || st === 'Weekly Off' || st === 'Holiday') {
      dayHoursCredit = shiftWin.dutyHours;
      if (dayHoursWorked <= 0) dayHoursWorked = shiftWin.dutyHours;
    } else if (liveMs > 0) {
      dayHoursCredit = Math.min(shiftWin.dutyHours, dayHoursWorked);
    } else if (st === 'Half Day') {
      dayHoursCredit = shiftWin.dutyHours * 0.5;
      dayHoursWorked = dayHoursCredit;
    } else if (st === 'Present') {
      dayHoursCredit = shiftWin.dutyHours;
      dayHoursWorked = dayHoursCredit;
    }

    if (dayHoursCredit > 0) presentDaysCount += (dayHoursCredit / shiftWin.dutyHours);
    if (Number(rec.lateMins || 0) > 0) {
      lateDays += 1;
      totalLateMins += Number(rec.lateMins || 0);
    }
    workedHoursTotal += dayHoursWorked;
    creditedHoursTotal += dayHoursCredit;
  }

  const overtimeSum = (Array.isArray(otList) ? otList : []).reduce((s, x) => s + Math.max(0, Number(x.amount || 0)), 0);
  const advanceSum = (Array.isArray(advList) ? advList : []).reduce((s, x) => s + Math.max(0, Number(x.balance ?? x.amount ?? 0)), 0);
  const earnedBasic = Math.round(creditedHoursTotal * hourlyRate);
  const statutoryDed = Math.round((earnedBasic + overtimeSum) * (statutoryPct / 100));
  const netPayable = Math.max(0, earnedBasic + overtimeSum - advanceSum - statutoryDed);
  const payoutSum = (Array.isArray(payList) ? payList : []).filter(p => !p.month || p.month === monthKey).reduce((s, p) => s + Math.max(0, Number(p.netPaid ?? p.paidAmount ?? p.amount ?? 0)), 0);

  return {
    basic: monthlyBasic,
    monthlyBasic,
    earnedBasic,
    allowance: 0,
    overtime: overtimeSum,
    leaveDed: 0,
    advanceDed: advanceSum,
    statutoryDed,
    statutoryPct,
    netPayable,
    paidAmount: payoutSum,
    balance: Math.max(0, netPayable - payoutSum),
    dailyRate: +dailyRate.toFixed(2),
    hourlyRate: +hourlyRate.toFixed(2),
    dutyHoursPerDay: shiftWin.dutyHours,
    scheduledStart: shiftWin.startStr,
    scheduledEnd: shiftWin.endStr,
    graceMins: shiftWin.graceMins,
    salaryDaysBasis: basis,
    workedHours: +workedHoursTotal.toFixed(2),
    creditedHours: +creditedHoursTotal.toFixed(2),
    lateDays,
    totalLateMins,
    daysWorkedEq: +presentDaysCount.toFixed(2),
    monthKey
  };
}

function buildStaffAppStatePayload(db, rest, member) {
  const perms = member.customPerms || member.permissions || {};
  const sm = (rest && rest.staffModule && typeof rest.staffModule === 'object') ? rest.staffModule : {};
  const matchesStaff = (rec) => {
    if (!rec) return false;
    if (rec.staffId && rec.staffId === member.id) return true;
    if (member.empId && rec.empId && String(rec.empId).toLowerCase() === String(member.empId).toLowerCase()) return true;
    if (rec.staffName && member.name && String(rec.staffName).toLowerCase() === String(member.name).toLowerCase()) return true;
    return false;
  };
  const otList = (Array.isArray(sm.overtime) ? sm.overtime : []).filter(matchesStaff);
  const advList = (Array.isArray(sm.advances) ? sm.advances : []).filter(matchesStaff);
  const payList = (Array.isArray(sm.payouts) ? sm.payouts : []).filter(matchesStaff);
  const payrollRecords = [
    ...otList.map(x => ({ kind: 'Overtime / Incentive', title: x.reason || 'Overtime', amount: Number(x.amount || 0), date: x.date || '' })),
    ...advList.map(x => ({ kind: 'Advance', title: x.reason || 'Salary Advance', amount: -Number(x.balance ?? x.amount ?? 0), date: x.date || '' })),
    ...payList.map(x => ({ kind: 'Salary Payout', title: x.month || x.note || 'Monthly Payout', amount: Number(x.netPaid ?? x.amount ?? 0), date: x.paidAt || x.date || '' }))
  ];
  const leaves = (db.leaveRequests || []).filter(l => l && l.restId === member.restId && (
    l.staffId === member.id ||
    (member.empId && l.empId === member.empId) ||
    (!l.staffId && member.name && l.staffName === member.name)
  ));
  const rawLogs = member.attendanceLogs || {};
  const nowMs = Date.now();
  const todayStr = getIstDateStr(new Date(nowMs));
  const todayLog = rawLogs[todayStr] || null;
  const shiftWin = resolveStaffShiftWindow(rest, member);
  const activeShiftTxt = member.shift || `${shiftWin.name} (${shiftWin.startStr} – ${shiftWin.endStr})`;
  const calcPayroll = computeStaffMonthlyPayroll(rest, member, todayStr.slice(0, 7), otList, advList, payList, nowMs);

  return {
    ok: true,
    serverNowMs: nowMs,
    restaurantName: rest?.name || 'FitLite.Pro Outlet',
    restaurantSlug: rest?.slug || '',
    configuredQrCode: String(rest?.staffModule?.settings?.qrCode || 'FITLITE-QR-01'),
    shiftWindow: shiftWin,
    user: {
      id: member.id,
      empId: member.empId || member.id,
      name: member.name,
      mobile: member.mobile || '',
      email: member.email || '',
      address: member.address || '',
      role: member.role || 'Staff',
      department: member.department || 'Operations',
      joiningDate: member.joiningDate || '',
      bankHolder: member.bankHolder || member.name || '',
      bankName: member.bankName || '',
      bankAcc: member.bankAcc || '',
      ifsc: member.ifsc || '',
      upiId: member.upiId || '',
      salary: Number(member.salary || 0),
      shift: activeShiftTxt,
      onDuty: Boolean(member.onDuty),
      inTime: member.inTime || todayLog?.inTime || '--:--',
      outTime: member.outTime || todayLog?.outTime || '--:--',
      daysPresent: Number(member.daysPresent || 0),
      permissions: perms
    },
    allowedMethods: {
      punch: perms.att_punch !== false,
      selfie: perms.att_selfie !== false,
      qr: perms.att_qr !== false,
      gps: perms.att_gps !== false
    },
    logs: rawLogs,
    leaves,
    payroll: {
      ...calcPayroll,
      records: payrollRecords
    },
    shifts: (Array.isArray(sm.shifts) && sm.shifts.length)
      ? sm.shifts.map(sh => ({
          tab: String(sh.name || '').toLowerCase() === shiftWin.name.toLowerCase() ? 'Current' : 'All Shifts',
          title: `${sh.name} (${formatMinsTo12h(parseClockToMins(sh.start) ?? 540)} – ${formatMinsTo12h(parseClockToMins(sh.end) ?? 1020)}) • Grace ${sh.graceMins ?? 15}m`,
          mgr: rest?.ownerName || rest?.name || 'Manager'
        }))
      : [
          { tab: 'Current', title: activeShiftTxt, mgr: rest?.ownerName || rest?.name || 'Manager' }
        ],
    notifications: (db.notifications || []).filter(n => n.restId === member.restId).slice(0, 20)
  };
}

app.post('/api/staff/login', async (req, res) => {
  const rawIdent = String(req.body?.identifier || req.body?.mobile || req.body?.email || '').trim();
  const mpin = String(req.body?.mpin || req.body?.password || '').trim();
  if (!rawIdent || mpin.length < 4) {
    return res.status(400).json({ error: 'Enter valid Staff ID / Mobile / Email and Password / MPIN.' });
  }
  const staffLockKey = `staff_login:${req.ip}:${rawIdent.toLowerCase()}`;
  const lock = checkLoginLock(staffLockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  const db = readDb();
  const pool = (db.staff || []).filter(s => s.restId !== 'PLATFORM');
  const candidates = findStaffCandidatesByIdentifier(pool, rawIdent);
  if (!candidates.length) {
    recordLoginFail(staffLockKey);
    return res.status(401).json({ error: 'Invalid credentials.' });
  }
  const member = candidates.find(c => verifyStaffCredential(c, mpin)) || candidates[0];
  if (['On Hold', 'Inactive', 'Suspended', 'Banned', 'Removed'].includes(member.status || member.accountStatus)) {
    return res.status(403).json({ error: `Account is currently ${member.status || member.accountStatus}. Contact your restaurant manager.` });
  }
  if (!verifyStaffCredential(member, mpin)) {
    recordLoginFail(staffLockKey);
    return res.status(401).json({ error: 'Invalid credentials.' });
  }
  clearLoginFail(staffLockKey);
  if (member._credentialMigrated) {
    delete member._credentialMigrated;
    writeDb(db);
    await flushPersistence();
  }
  if (!isRestaurantActive(member.restId)) {
    return res.status(401).json({ error: 'This restaurant account is no longer active.' });
  }
  const rest = (db.restaurants || []).find(r => r.id === member.restId);
  const token = jwt.sign({ id: member.id, restId: member.restId, role: member.role, mobile: member.mobile, name: member.name, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: '30d' });
  issueSessionCookies(req, res, token, false);
  return res.json({
    ...buildStaffAppStatePayload(db, rest, member),
    token
  });
});

app.get('/api/staff/me', authMiddleware, (req, res) => {
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id && s.restId === req.user.restId);
  if (!member) return res.status(404).json({ error: 'Staff account not found.' });
  if (['On Hold', 'Inactive', 'Suspended', 'Banned', 'Removed'].includes(member.status || member.accountStatus)) {
    return res.status(403).json({ error: `Account is currently ${member.status || member.accountStatus}.` });
  }
  if (!isRestaurantActive(member.restId)) {
    return res.status(403).json({ error: 'Restaurant account is inactive.' });
  }
  const rest = (db.restaurants || []).find(r => r.id === member.restId);
  return res.json(buildStaffAppStatePayload(db, rest, member));
});

app.post('/api/staff/punch', authMiddleware, async (req, res) => {
  const action = String(req.body?.action || '').toUpperCase();
  if (action !== 'PUNCH_IN' && action !== 'PUNCH_OUT') {
    return res.status(400).json({ error: 'Invalid punch action.' });
  }
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id && s.restId === req.user.restId);
  if (!member) return res.status(404).json({ error: 'Staff account not found' });
  const mPerms = member.customPerms || member.permissions || {};
  if (mPerms.att_punch === false) {
    return res.status(403).json({ error: 'Self Punch In/Out permission is disabled by your manager.' });
  }
  const method = String(req.body?.method || 'POS').toUpperCase();
  if (method === 'SELFIE' && mPerms.att_selfie === false) return res.status(403).json({ error: 'Selfie attendance is disabled by your manager.' });
  if (method === 'QR' && mPerms.att_qr === false) return res.status(403).json({ error: 'QR attendance is disabled by your manager.' });
  if (method === 'GPS' && mPerms.att_gps === false) return res.status(403).json({ error: 'GPS attendance is disabled by your manager.' });

  const rest = (db.restaurants || []).find(r => r.id === member.restId);
  const rawQr = String(req.body?.qrCode || '').trim();
  let qrLabel = '';
  if (method === 'QR') {
    const restSlug = String(rest?.slug || '').trim().toLowerCase();
    const expectedStaffQr = String(rest?.staffModule?.settings?.qrCode || 'FITLITE-QR-01').trim().toUpperCase();
    const tblMatch = rawQr.match(/\/qr\/([a-z0-9-]+)\/([a-z0-9_-]+)/i);
    const subStoreMatch = rawQr.match(/^https?:\/\/([a-z0-9-]+)\.(?:pos\.)?getfood\.store/i);
    const pathStoreMatch = rawQr.match(/\/store\/([a-z0-9-]+)/i);
    if (tblMatch) {
      const qrSlug = tblMatch[1].toLowerCase();
      const tblKey = tblMatch[2];
      if (restSlug && qrSlug !== restSlug) {
        return res.status(403).json({ error: 'This Table QR belongs to a different restaurant.' });
      }
      const tblObj = rest?.tables?.[tblKey] || rest?.tables?.[tblKey.toUpperCase()];
      qrLabel = `Table ${tblObj?.label || tblKey}`;
    } else if (subStoreMatch || pathStoreMatch) {
      const sMatchSlug = String((subStoreMatch ? subStoreMatch[1] : pathStoreMatch[1]) || '').toLowerCase();
      if (restSlug && sMatchSlug !== restSlug) {
        return res.status(403).json({ error: 'This Store QR belongs to a different restaurant.' });
      }
      qrLabel = 'Store QR';
    } else if (rawQr.toUpperCase() === expectedStaffQr || (rest?.tables && (rest.tables[rawQr] || rest.tables[rawQr.toUpperCase()]))) {
      qrLabel = rawQr.toUpperCase() === expectedStaffQr ? 'Counter QR' : `Table ${rawQr.toUpperCase()}`;
    } else {
      return res.status(400).json({ error: 'Invalid QR code. Scan your restaurant Table QR or Counter Staff QR.' });
    }
  }

  const now = new Date();
  const key = getIstDateStr(now);
  const tStr = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  const shiftWin = resolveStaffShiftWindow(rest, member);
  member.attendanceLogs = member.attendanceLogs || {};
  const existingToday = member.attendanceLogs[key];

  if (action === 'PUNCH_IN') {
    if (member.onDuty) {
      return res.status(400).json({ error: 'You are already punched in. Tap Punch Out to end your shift.' });
    }
    const istMins = getIstMinutesOfDay(now);
    let delayMins = istMins - shiftWin.startMins;
    if (delayMins < -720) delayMins += 1440;
    const isLate = delayMins > shiftWin.graceMins;
    const lateMins = isLate ? delayMins : 0;

    member.onDuty = true;
    member.inTime = tStr;
    member.outTime = '—';
    member.attendanceLogs[key] = {
      inTime: existingToday?.inTime && existingToday.inTs ? existingToday.inTime : tStr,
      inTs: now.getTime(),
      firstInTs: Number(existingToday?.firstInTs || existingToday?.inTs || now.getTime()),
      outTime: '--:--',
      totalMs: Number(existingToday?.totalMs || 0),
      workedMs: Number(existingToday?.totalMs || 0),
      scheduledStart: shiftWin.startStr,
      scheduledEnd: shiftWin.endStr,
      dutyHours: shiftWin.dutyHours,
      graceMins: shiftWin.graceMins,
      delayMins: existingToday?.delayMins !== undefined ? existingToday.delayMins : Math.max(0, delayMins),
      lateMins: existingToday?.lateMins !== undefined ? existingToday.lateMins : lateMins,
      isLate: existingToday?.isLate !== undefined ? existingToday.isLate : isLate,
      status: 'Present',
      method: qrLabel ? `QR (${qrLabel})` : method,
      gps: String(req.body?.gps || '').slice(0, 80),
      qrCode: rawQr.slice(0, 140),
      qrLabel,
      hasSelfie: !!req.body?.hasSelfie
    };
  } else {
    if (!member.onDuty && !existingToday) {
      return res.status(400).json({ error: 'Please Punch In first before punching out.' });
    }
    member.onDuty = false;
    member.outTime = tStr;
    const prevRec = existingToday || { inTime: member.inTime || '--:--', inTs: now.getTime() };
    const sessionMs = prevRec.inTs ? Math.max(0, now.getTime() - Number(prevRec.inTs)) : 0;
    const totalMs = Number(prevRec.totalMs || 0) + sessionMs;
    const halfCutoffMs = Math.max(1, shiftWin.dutyHours * 0.5) * 3600000;
    member.attendanceLogs[key] = Object.assign({}, prevRec, {
      outTime: tStr,
      outTs: now.getTime(),
      totalMs,
      workedMs: totalMs,
      scheduledStart: prevRec.scheduledStart || shiftWin.startStr,
      scheduledEnd: prevRec.scheduledEnd || shiftWin.endStr,
      dutyHours: prevRec.dutyHours || shiftWin.dutyHours,
      status: totalMs > 0 && totalMs < halfCutoffMs ? 'Half Day' : 'Present'
    });
  }
  recomputeMemberPresentCount(member, shiftWin);
  writeDb(db);
  await flushPersistence();
  const payload = buildStaffAppStatePayload(db, rest, member);
  io.to(`rest_${member.restId}`).emit('staff_attendance_updated', {
    restId: member.restId,
    staffId: member.id,
    staffName: member.name,
    action,
    date: key,
    time: tStr,
    inTs: now.getTime(),
    lateMins: Number(member.attendanceLogs[key]?.lateMins || 0),
    isLate: Boolean(member.attendanceLogs[key]?.isLate),
    log: member.attendanceLogs[key],
    onDuty: member.onDuty
  });
  res.json({
    ok: true,
    serverNowMs: Date.now(),
    onDuty: member.onDuty,
    inTime: member.inTime,
    outTime: member.outTime,
    daysPresent: member.daysPresent,
    log: member.attendanceLogs[key],
    attendanceLogs: member.attendanceLogs,
    payroll: payload.payroll,
    shiftWindow: payload.shiftWindow
  });
});

app.post('/api/staff/change-mpin', authMiddleware, async (req, res) => {
  const oldPin = String(req.body?.oldPin || '').trim();
  const newPin = String(req.body?.newPin || '').trim();
  if (newPin.length < 4) return res.status(400).json({ error: 'New MPIN must be at least 4 characters.' });
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id);
  if (!member) return res.status(404).json({ error: 'Staff account not found.' });
  const okOld = member.mpinHash ? bcrypt.compareSync(oldPin, member.mpinHash) : String(member.mpin || '') === oldPin;
  if (!okOld) return res.status(401).json({ error: 'Current MPIN is incorrect.' });
  member.mpinHash = bcrypt.hashSync(newPin, 10);
  delete member.mpin;
  member.passwordChangedAt = new Date().toISOString();
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true });
});

app.post('/api/staff/leaves', authMiddleware, async (req, res) => {
  const b = req.body || {};
  const fromDate = String(b.fromDate || b.date || '').trim().slice(0, 20);
  const toDate = String(b.toDate || fromDate).trim().slice(0, 20);
  const reason = String(b.reason || '').trim().slice(0, 300);
  if (!fromDate || reason.length < 2) {
    return res.status(400).json({ error: 'Select From Date and enter a valid reason.' });
  }
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id);
  db.leaveRequests = db.leaveRequests || [];
  const item = {
    id: 'lv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    restId: req.user.restId,
    staffId: req.user.id,
    empId: member?.empId || '',
    staffName: member?.name || req.user.name,
    type: String(b.type || 'Casual Leave').slice(0, 60),
    date: fromDate,
    fromDate,
    toDate,
    reason,
    status: 'Pending',
    appliedAt: new Date().toISOString()
  };
  db.leaveRequests.unshift(item);
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${req.user.restId}`).emit('staff_leave_requested', item);
  res.status(201).json({ ok: true, item });
});


app.post('/api/auth/set-new-password', async (req, res) => {
  const tempToken = String(req.body?.tempToken || '').trim();
  const newPassword = String(req.body?.newPassword || '').trim();
  if (!tempToken || newPassword.length < 6) {
    return res.status(400).json({ error: 'Valid token and new password (min 6 chars) are required.' });
  }
  let decoded;
  try {
    decoded = jwt.verify(tempToken, JWT_SECRET);
  } catch (e) {
    return res.status(401).json({ error: 'Session expired. Please log in again with your temporary password.' });
  }
  if (!decoded || (!decoded.forceReset && decoded.tokenScope !== 'FORCE_RESET')) {
    return res.status(403).json({ error: 'Invalid reset token scope.' });
  }
  if (decoded.jti) {
    if (consumedForceResetJtis.has(decoded.jti)) {
      return res.status(401).json({ error: 'This password reset link/session has already been used.' });
    }
    consumedForceResetJtis.set(decoded.jti, (decoded.exp ? decoded.exp * 1000 : Date.now() + 900000));
  }
  const db = readDb();
  const user = (db.staff || []).find(u => u.id === decoded.id);
  if (!user) return res.status(404).json({ error: 'User account not found.' });
  user.mpinHash = bcrypt.hashSync(newPassword, 10);
  delete user.mpin;
  user.mustChangePassword = false;
  user.passwordChangedAt = new Date().toISOString();
  const rest = (db.restaurants || []).find(r => r.id === user.restId);
  if (rest) {
    rest.mustChangePassword = false;
    clearOwnerSupportPassword(rest);
    io.to('superadmin').emit('restaurant_updated', { restId: rest.id, action: 'password_updated' });
  }
  let teamMemberRec = null;
  if (user.role === 'PlatformTeam') {
    teamMemberRec = findPlatformTeamMember(db, user);
    if (teamMemberRec) {
      teamMemberRec.mustChangePassword = false;
      teamMemberRec.lastActive = 'Active Now';
      ensureCompanyTeamDb(db).activities.unshift({ actor: teamMemberRec.name, action: 'activated account & set permanent password', time: 'Just now' });
      io.to('superadmin').emit('company_team_updated', { action: 'password_activated', memberId: teamMemberRec.id });
    }
  }
  writeDb(db);
  await flushPersistence();
  if (user.email && user.email.includes('@')) {
    sendOfficialTemplateEmail(db, 'acc_password_changed', {
      to: user.email,
      channel: user.role === 'PlatformTeam' ? 'partner' : 'customer',
      dedupeKey: `pwd_changed:${user.id}:${Date.now()}`,
      essentialFallback: true,
      vars: { user_name: user.name || 'Partner', restaurant_name: rest?.name || 'FitLite.Pro' }
    }).catch(() => {});
  }
  const fullTokenPayload = {
    id: user.id,
    restId: user.restId,
    role: user.role,
    mobile: user.mobile,
    email: user.email || '',
    name: user.name
  };
  if (teamMemberRec) {
    fullTokenPayload.teamMemberId = teamMemberRec.id;
    fullTokenPayload.companyRole = teamMemberRec.role;
    fullTokenPayload.permissions = teamMemberRec.permissions || {};
  }
  const fullToken = jwt.sign(fullTokenPayload, JWT_SECRET, { expiresIn: '30d' });
  issueSessionCookies(req, res, fullToken, user.role === 'Superadmin' || user.role === 'PlatformTeam');
  res.json({
    ok: true,
    token: fullToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      mobile: user.mobile,
      role: user.role,
      restId: user.restId,
      companyRole: teamMemberRec?.role || undefined,
      teamMemberId: teamMemberRec?.id || undefined,
      permissions: teamMemberRec?.permissions || undefined
    },
    restaurantName: rest?.name || (teamMemberRec ? 'FitLite.Pro Internal Team' : '')
  });
});

app.post('/api/superadmin/restaurants/:id/regenerate-password', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  const owner = (db.staff || []).find(u => u.restId === rest.id && u.role === 'Restaurant Owner');
  if (!owner) return res.status(404).json({ error: 'Owner account not found for this outlet.' });
  const tempPassword = 'Fit@' + crypto.randomInt(100000, 999999);
  owner.mpinHash = bcrypt.hashSync(tempPassword, 10);
  owner.mustChangePassword = true;
  if (rest.email && !owner.email) owner.email = rest.email;
  recordOwnerSupportPassword(rest, tempPassword, 'temp_reset');
  rest.mustChangePassword = true;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: rest.tempPasswordUpdatedAt, action: `Password reset issued for ${rest.name} (${rest.id})`, actor: req.user?.email || 'Superadmin' });
  writeDb(db);
  await flushPersistence();

  let emailSent = false;
  let emailReason = null;
  const targetEmail = owner.email || rest.email;
  if (targetEmail && targetEmail.includes('@')) {
    const mailRes = await sendOfficialTemplateEmail(db, 'acc_password_changed', {
      to: targetEmail,
      channel: 'partner',
      dedupeKey: `regen_pwd:${rest.id}:${Date.now()}`,
      essentialFallback: true,
      vars: { user_name: owner.name || 'Partner', restaurant_name: rest.name },
      extra: {
        codeLabel: 'TEMPORARY LOGIN PASSWORD',
        codeBox: tempPassword,
        details: [['Restaurant', `${rest.name} (${rest.id})`], ['Login Email', targetEmail], ['Login Portal', 'https://pos.getfood.store/']],
        footerNote: 'Use this temporary password to log in to FitLite.Pro. You will be asked to set your new permanent password after signing in.'
      }
    });
    emailSent = !!mailRes.sent;
    emailReason = mailRes.reason || null;
  } else {
    emailReason = 'NO_OWNER_EMAIL';
  }
  res.json({ ok: true, tempPassword, passwordSource: 'temp_reset', emailSent, emailReason, email: targetEmail || '', updatedAt: rest.tempPasswordUpdatedAt });
});


app.patch('/api/superadmin/releases/:version/promote', authMiddleware, requireSuperadmin, async (req, res) => {
  const targetVer = String(req.params.version || '').trim();
  const db = readDb();
  const rel = (db.releases || []).find(r => r.version === targetVer);
  if (!rel) return res.status(404).json({ error: 'Release not found' });
  const mode = req.body?.audienceMode === 'BETA_SELECTED' ? 'BETA_SELECTED' : 'PUBLIC_ALL';
  rel.audienceMode = mode;
  if (req.body?.apkUrl !== undefined) rel.apkUrl = sanitizeApkUrl(req.body.apkUrl);
  if (Array.isArray(req.body?.allowedRestIds)) rel.allowedRestIds = req.body.allowedRestIds.map(String);
  if (mode === 'PUBLIC_ALL') {
    db.releases.forEach(r => { if (r.channel === 'latest') r.channel = 'previous'; });
    rel.channel = 'latest';
    (db.restaurants || []).forEach(r => { r.unseenReleaseVersion = rel.version; });
  } else {
    rel.channel = 'beta';
  }
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: req.user?.email || 'Superadmin', action: `Updated release ${rel.version} rollout to ${mode}` });
  writeDb(db);
  await flushPersistence();
  io.emit('release_published', rel);
  res.json({ ok: true, release: rel });
});

// === SUPERADMIN REAL-TIME STORAGE, PLUGIN TELEMETRY & SAFE RESET ===
const PLAN_STORAGE_QUOTAS = {
  FREE: 25 * 1024 * 1024,
  STARTER: 250 * 1024 * 1024,
  GROWTH: 1024 * 1024 * 1024,
  PRO: 3 * 1024 * 1024 * 1024,
  ENTERPRISE: 10 * 1024 * 1024 * 1024
};
const SUPABASE_FREE_QUOTA_BYTES = 500 * 1024 * 1024;
const RENDER_FREE_RAM_BYTES = 512 * 1024 * 1024;

let _storageSupaClient = null;
function getStorageSupabaseClient() {
  if (_storageSupaClient) return _storageSupaClient;
  const url = String(process.env.SUPABASE_URL || '').trim();
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  try {
    const { createClient } = require('@supabase/supabase-js');
    const opts = { auth: { persistSession: false, autoRefreshToken: false } };
    if (typeof globalThis.WebSocket === 'undefined') {
      try {
        opts.realtime = { transport: require('ws') };
      } catch (_) {}
    }
    _storageSupaClient = createClient(url, key, opts);
    return _storageSupaClient;
  } catch (e) {
    console.error('[server.js] Storage Supabase client init failed:', e?.message || e);
    return null;
  }
}

function byteLengthJson(val) {
  try {
    return Buffer.byteLength(JSON.stringify(val ?? null), 'utf8');
  } catch (e) {
    return 0;
  }
}

function formatStorageBytes(bytes) {
  const n = Math.max(0, Number(bytes || 0));
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptimeShort(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

async function probeSupabaseTelemetry() {
  const client = getStorageSupabaseClient();
  const persistence = getPersistenceStatus();
  const result = {
    connected: persistence.mode === 'supabase' && !persistence.lastSyncError,
    latencyMs: null,
    tablesCount: 0,
    tableRows: {},
    error: persistence.lastSyncError || null
  };
  if (!client) return result;

  const tables = ['fitlite_state', 'restaurants', 'staff', 'menu_items', 'bill_history', 'payment_requests', 'audit_logs', 'customers', 'online_orders'];
  const started = Date.now();
  try {
    const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Supabase telemetry timeout')), 2200));
    const countPromise = Promise.all(
      tables.map(async (tbl) => {
        const { count, error } = await client.from(tbl).select('*', { count: 'exact', head: true });
        return { tbl, count: error ? null : (count || 0), error: error ? error.message : null };
      })
    );
    const rows = await Promise.race([countPromise, timeoutPromise]);
    result.latencyMs = Date.now() - started;
    let reachableTables = 0;
    rows.forEach((r) => {
      if (!r.error) {
        reachableTables += 1;
        result.tableRows[r.tbl] = r.count;
      }
    });
    result.tablesCount = reachableTables;
    result.connected = reachableTables > 0 && !persistence.lastSyncError;
  } catch (err) {
    result.latencyMs = Date.now() - started;
    result.error = err?.message || 'Supabase unreachable';
    result.connected = false;
  }
  return result;
}

function buildRealStorageTrend(db, totalStateBytes) {
  const totalKb = Math.max(0.1, Math.round((totalStateBytes / 1024) * 10) / 10);
  const nowMs = Date.now();
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const nowIst = new Date(nowMs + IST_OFFSET_MS);
  const allEvents = [];
  const parseTs = (raw) => {
    if (!raw) return NaN;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(raw).trim())) {
      return Date.parse(`${String(raw).trim()}T12:00:00+05:30`);
    }
    return Date.parse(raw);
  };

  (db.billHistory || []).forEach(b => allEvents.push({ ts: parseTs(b.createdAt || b.date), bytes: byteLengthJson(b) }));
  (db.onlineOrders || []).forEach(o => allEvents.push({ ts: parseTs(o.createdAt || o.updatedAt), bytes: byteLengthJson(o) }));
  (db.paymentRequests || []).forEach(p => allEvents.push({ ts: parseTs(p.createdAt || p.submittedAt), bytes: byteLengthJson(p) }));
  (db.receipts || []).forEach(rc => allEvents.push({ ts: parseTs(rc.issuedAt || rc.createdAt), bytes: byteLengthJson(rc) }));
  (db.supportTickets || []).forEach(t => allEvents.push({ ts: parseTs(t.createdAt || t.updatedAt), bytes: byteLengthJson(t) }));
  (db.supportSubmissions || []).forEach(s => allEvents.push({ ts: parseTs(s.createdAt), bytes: byteLengthJson(s) }));
  (db.grievances || []).forEach(g => allEvents.push({ ts: parseTs(g.createdAt), bytes: byteLengthJson(g) }));
  (db.auditLogs || []).forEach(a => allEvents.push({ ts: parseTs(a.time || a.createdAt), bytes: byteLengthJson(a) }));
  (db.emailCampaigns || []).forEach(c => allEvents.push({ ts: parseTs(c.sentAt || c.createdAt), bytes: byteLengthJson(c) }));
  (db.staff || []).forEach(s => allEvents.push({ ts: parseTs(s.createdAt || s.joiningDate), bytes: byteLengthJson(s) }));
  Object.values(db.cashfreeOrders || {}).forEach(cf => allEvents.push({ ts: parseTs(cf.paidAt || cf.createdAt), bytes: byteLengthJson(cf) }));

  (db.restaurants || []).forEach(r => {
    const restBills = Array.isArray(r.billHistory) ? r.billHistory : [];
    const restOrders = Array.isArray(r.onlineOrders) ? r.onlineOrders : [];
    restBills.forEach(b => allEvents.push({ ts: parseTs(b.createdAt || b.date), bytes: byteLengthJson(b) }));
    restOrders.forEach(o => allEvents.push({ ts: parseTs(o.createdAt || o.updatedAt), bytes: byteLengthJson(o) }));
    const restCoreBytes = Math.max(0, byteLengthJson(r) - byteLengthJson(restBills) - byteLengthJson(restOrders));
    allEvents.push({ ts: parseTs(r.createdAt || r.subscription?.activatedAt || r.updatedAt), bytes: restCoreBytes });
  });

  const datedEvents = allEvents.filter(ev => Number.isFinite(ev.ts) && ev.ts > 0 && ev.bytes > 0);
  const validDatedBytes = datedEvents.reduce((acc, ev) => acc + ev.bytes, 0);
  const baseBytes = Math.max(0, totalStateBytes - validDatedBytes);

  function buildBuckets(bucketEnds) {
    const vals = [];
    const addedKb = [];
    const counts = [];
    let prevCumBytes = null;
    for (let idx = 0; idx < bucketEnds.length; idx++) {
      const endTs = bucketEnds[idx];
      const startTs = idx === 0 ? -Infinity : bucketEnds[idx - 1];
      let cumBytes = baseBytes;
      let bucketBytes = 0;
      let bucketCount = 0;
      for (const ev of datedEvents) {
        if (ev.ts <= endTs) cumBytes += ev.bytes;
        if (ev.ts > startTs && ev.ts <= endTs) {
          bucketBytes += ev.bytes;
          bucketCount += 1;
        }
      }
      const clampedBytes = idx === bucketEnds.length - 1 ? totalStateBytes : Math.min(totalStateBytes, cumBytes);
      const kb = Math.round((clampedBytes / 1024) * 10) / 10;
      const deltaBytes = prevCumBytes === null ? bucketBytes : Math.max(0, clampedBytes - prevCumBytes);
      vals.push(kb);
      addedKb.push(Math.round((deltaBytes / 1024) * 10) / 10);
      counts.push(bucketCount);
      prevCumBytes = clampedBytes;
    }
    if (vals.length) vals[vals.length - 1] = totalKb;
    return { vals, addedKb, counts };
  }

  // Daily: 7 points across today IST (00:00 -> Now)
  const istMidnightUtcMs = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()) - IST_OFFSET_MS;
  const dailyHours = [4, 8, 12, 16, 20, 22];
  const dailyLabels = ['4a', '8a', '12p', '4p', '8p', '10p', 'Now'];
  const dailyEnds = [...dailyHours.map(h => Math.min(nowMs, istMidnightUtcMs + h * 3600000)), nowMs];

  // Weekly: last 7 IST days
  const weeklyLabels = [];
  const weeklyEnds = [];
  const weekDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  for (let i = 6; i >= 0; i--) {
    const dayUtc = istMidnightUtcMs - i * 86400000;
    const endUtc = i === 0 ? nowMs : (dayUtc + 86400000 - 1);
    const istD = new Date(dayUtc + IST_OFFSET_MS);
    weeklyLabels.push(i === 0 ? 'Today' : weekDays[istD.getUTCDay()]);
    weeklyEnds.push(Math.min(nowMs, endUtc));
  }

  // Monthly: last 6 5-day intervals (30 days)
  const monthlyLabels = ['D-25', 'D-20', 'D-15', 'D-10', 'D-5', 'Today'];
  const monthlyEnds = [25, 20, 15, 10, 5, 0].map(daysAgo => (
    daysAgo === 0 ? nowMs : (istMidnightUtcMs - (daysAgo - 1) * 86400000 - 1)
  ));

  // Yearly: last 7 months IST
  const yearlyLabels = [];
  const yearlyEnds = [];
  const monthsShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 6; i >= 0; i--) {
    const mStart = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth() - i, 1));
    const mEndUtc = Date.UTC(mStart.getUTCFullYear(), mStart.getUTCMonth() + 1, 1) - IST_OFFSET_MS - 1;
    yearlyLabels.push(monthsShort[mStart.getUTCMonth()]);
    yearlyEnds.push(i === 0 ? nowMs : Math.min(nowMs, mEndUtc));
  }

  const dailyB = buildBuckets(dailyEnds);
  const weeklyB = buildBuckets(weeklyEnds);
  const monthlyB = buildBuckets(monthlyEnds);
  const yearlyB = buildBuckets(yearlyEnds);

  return {
    unit: 'KB',
    maxKb: Math.max(50, Math.ceil(totalKb * 1.25)),
    Daily: { labels: dailyLabels, ...dailyB },
    Weekly: { labels: weeklyLabels, ...weeklyB },
    Monthly: { labels: monthlyLabels, ...monthlyB },
    Yearly: { labels: yearlyLabels, ...yearlyB }
  };
}

async function computeSaStorageSnapshot(db, req) {
  const restaurantsList = db.restaurants || [];
  const billsList = db.billHistory || [];
  const payReqsList = db.paymentRequests || [];
  const staffList = db.staff || [];
  const leaveList = db.leaveRequests || [];
  const ordersList = db.onlineOrders || [];
  const customersList = db.customers || [];
  const campaignsList = db.emailCampaigns || [];
  const auditLogsList = db.auditLogs || [];
  const notifsList = db.notifications || [];
  const supportList = db.supportSubmissions || [];
  const onlineNotifsList = db.onlineOrderNotifs || [];

  const totalStateBytes = byteLengthJson(db);

  // Measure images separately from restaurants/menus/campaigns
  let restImagesBytes = 0;
  restaurantsList.forEach((r) => {
    if (r.logoDataUrl) restImagesBytes += Buffer.byteLength(String(r.logoDataUrl), 'utf8');
    (r.menu || []).forEach((m) => {
      if (m.imageUrl) restImagesBytes += Buffer.byteLength(String(m.imageUrl), 'utf8');
    });
  });
  let campaignImagesBytes = 0;
  campaignsList.forEach((c) => {
    if (c.bannerDataUrl) campaignImagesBytes += Buffer.byteLength(String(c.bannerDataUrl), 'utf8');
  });

  const imagesBytes = restImagesBytes + campaignImagesBytes;
  const rawRestBytes = byteLengthJson(restaurantsList);
  const restaurantsBytes = Math.max(0, rawRestBytes - restImagesBytes);
  const billsBytes = byteLengthJson(billsList) + byteLengthJson(payReqsList);
  const mediaOrdersBytes = byteLengthJson(ordersList) + byteLengthJson(customersList) + Math.max(0, byteLengthJson(campaignsList) - campaignImagesBytes);
  const staffBytes = byteLengthJson(staffList) + byteLengthJson(leaveList);
  const logsBytes = byteLengthJson(auditLogsList) + byteLengthJson(notifsList) + byteLengthJson(supportList) + byteLengthJson(onlineNotifsList);
  const accountedBytes = imagesBytes + restaurantsBytes + billsBytes + mediaOrdersBytes + staffBytes + logsBytes;
  const coreDbBytes = Math.max(0, totalStateBytes - accountedBytes);

  let localDataFileBytes = 0;
  try {
    const st = fs.statSync(path.join(__dirname, 'data.json'));
    localDataFileBytes = st.size || 0;
  } catch (e) {}

  const mem = process.memoryUsage();
  const persistence = getPersistenceStatus();
  const supa = await probeSupabaseTelemetry();
  const cf = getCashfreeConfig();
  const cfConfigured = !!(cf.appId && cf.secretKey);
  const relayConfigured = isSmtpRelayConfigured();
  const smtpDirectConfigured = !!(process.env.SMTP_USER && process.env.SMTP_PASS);
  const appUrl = String(process.env.APP_PUBLIC_URL || '').trim();
  const cfProxyActive = !!(req?.headers?.['cf-ray'] || req?.headers?.['cf-connecting-ip'] || appUrl.includes('getfood.store'));
  const isRailwayHost = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  const isRenderHost = !!process.env.RENDER;

  const pctQuota = Math.min(100, Math.round((totalStateBytes / SUPABASE_FREE_QUOTA_BYTES) * 10000) / 100);
  const supaRingPct = totalStateBytes > 0 ? Math.max(1, Math.round(pctQuota)) : 0;
  const ramPct = Math.min(100, Math.round((mem.rss / RENDER_FREE_RAM_BYTES) * 100));
  const paidTxnsCount = payReqsList.filter(p => String(p.status || '').toLowerCase().includes('approved') || String(p.status || '').toLowerCase().includes('paid')).length;

  const breakdown = [
    { key: 'core', label: 'Database Core (fitlite_state / Plans)', bytes: coreDbBytes, color: 'bg-orange-600' },
    { key: 'restaurants', label: 'Restaurant Records & Menus', bytes: restaurantsBytes, color: 'bg-indigo-600' },
    { key: 'bills', label: 'Invoices / Bills & Payments', bytes: billsBytes, color: 'bg-emerald-600' },
    { key: 'images', label: 'Images (Logos, Menu, Banners)', bytes: imagesBytes, color: 'bg-amber-500' },
    { key: 'media', label: 'Online Orders, CRM & Campaigns', bytes: mediaOrdersBytes, color: 'bg-purple-600' },
    { key: 'staff', label: 'Staff Profiles & Attendance/Leaves', bytes: staffBytes, color: 'bg-sky-600' },
    { key: 'logs', label: 'Audit Logs, Alerts & Support', bytes: logsBytes, color: 'bg-slate-500' }
  ].map(item => ({
    ...item,
    formatted: formatStorageBytes(item.bytes),
    pct: totalStateBytes > 0 ? Math.round((item.bytes / totalStateBytes) * 1000) / 10 : 0
  }));

  const providers = [
    {
      id: 'supabase',
      name: 'Supabase Postgres',
      sub: '(Primary DB • ap-south-1)',
      pct: supaRingPct,
      pctLabel: `${pctQuota < 0.1 && totalStateBytes > 0 ? '<0.1' : pctQuota.toFixed(1)}%`,
      used: `${formatStorageBytes(totalStateBytes)} / 500 MB`,
      rem: `Free : ${formatStorageBytes(Math.max(0, SUPABASE_FREE_QUOTA_BYTES - totalStateBytes))} • ${supa.tablesCount || 0}/9 tables`,
      meta: supa.latencyMs != null ? `${supa.latencyMs}ms ping` : 'Snapshot DB',
      color: '#10b981',
      status: supa.connected ? 'Connected' : (persistence.mode === 'supabase' ? 'Sync Warning' : 'Local Only'),
      ok: supa.connected
    },
    {
      id: 'render',
      name: 'Render Web Host',
      sub: isRenderHost ? '(Active Primary)' : '(Primary • pos.getfood.store)',
      pct: ramPct,
      pctLabel: `${ramPct}%`,
      used: `${formatStorageBytes(mem.rss)} / 512 MB RAM`,
      rem: `Heap : ${formatStorageBytes(mem.heapUsed)} • Up ${formatUptimeShort(process.uptime())}`,
      meta: localDataFileBytes ? `Cache ${formatStorageBytes(localDataFileBytes)}` : 'In-Memory Sync',
      color: '#ea580c',
      status: 'Active',
      ok: true
    },
    {
      id: 'railway',
      name: 'Railway Backup',
      sub: isRailwayHost ? '(Running Here)' : '(Failover Replica)',
      pct: supa.connected ? 100 : (persistence.mode === 'supabase' ? 75 : 0),
      pctLabel: supa.connected ? '100%' : 'Wait',
      used: supa.connected ? `Synced (${formatStorageBytes(totalStateBytes)})` : 'Awaiting Supabase',
      rem: `Shared fitlite_state failover ready`,
      meta: 'fitlite-pos-pro',
      color: '#6366f1',
      status: supa.connected ? 'Standby Synced' : 'Standby',
      ok: supa.connected
    },
    {
      id: 'smtp_relay',
      name: 'Vercel SMTP Relay',
      sub: '(Hostinger Dual Mail)',
      pct: relayConfigured ? 100 : (smtpDirectConfigured ? 60 : 0),
      pctLabel: relayConfigured ? '100%' : (smtpDirectConfigured ? 'SMTP' : 'OFF'),
      used: relayConfigured ? 'patner@ + customer@ Ready' : (smtpDirectConfigured ? 'Direct SMTP Only' : 'Not Configured'),
      rem: `Campaigns : ${campaignsList.length} • Relay ${relayConfigured ? 'HTTPS' : 'Direct'}`,
      meta: 'fitlite-smtp-relay',
      color: '#2563eb',
      status: relayConfigured ? 'Active' : (smtpDirectConfigured ? 'Fallback' : 'Unconfigured'),
      ok: relayConfigured || smtpDirectConfigured
    },
    {
      id: 'cloudflare',
      name: 'Cloudflare DNS',
      sub: '(Edge Proxy & SSL)',
      pct: cfProxyActive ? 100 : 50,
      pctLabel: cfProxyActive ? 'SSL' : 'DNS',
      used: appUrl ? appUrl.replace(/^https?:\/\//, '') : 'pos.getfood.store',
      rem: `CNAME → fitlite-pos-pro.onrender.com`,
      meta: 'Proxied HTTPS',
      color: '#f97316',
      status: cfProxyActive ? 'Active' : 'Configured',
      ok: true
    },
    {
      id: 'cashfree',
      name: 'Cashfree PG',
      sub: `(${String(cf.env || 'production').toUpperCase()})`,
      pct: cfConfigured ? 100 : 0,
      pctLabel: cfConfigured ? 'LIVE' : 'OFF',
      used: `${payReqsList.length} Orders • ${paidTxnsCount} Paid`,
      rem: cf.appId ? `App ID : ${cf.appId.slice(0, 6)}•••${cf.appId.slice(-4)}` : 'Credentials missing',
      meta: cf.env === 'production' ? 'Prod Keys OK' : 'Sandbox',
      color: '#0284c7',
      status: cfConfigured ? 'Active' : 'Missing Keys',
      ok: cfConfigured
    }
  ];

  const restaurants = restaurantsList.map((r) => {
    const planKey = String(r.subscription?.planId || r.plan || 'FREE').toUpperCase();
    const planLabel = ent.PLANS[planKey] ? (planKey.charAt(0) + planKey.slice(1).toLowerCase()) : 'Free';
    const quotaBytes = PLAN_STORAGE_QUOTAS[planKey] || PLAN_STORAGE_QUOTAS.FREE;
    const rBills = billsList.filter(b => b.restId === r.id);
    const rStaff = staffList.filter(s => s.restId === r.id);
    const rOrders = ordersList.filter(o => o.restId === r.id);
    const rCustomers = customersList.filter(c => c.restId === r.id);
    const rPayReqs = payReqsList.filter(p => p.restId === r.id);
    const rLeaves = leaveList.filter(l => l.restId === r.id);

    const usedBytes = byteLengthJson(r) + byteLengthJson(rBills) + byteLengthJson(rStaff) + byteLengthJson(rOrders) + byteLengthJson(rCustomers) + byteLengthJson(rPayReqs) + byteLengthJson(rLeaves);
    const pctRaw = (usedBytes / quotaBytes) * 100;
    const pct = Math.min(100, Math.round(pctRaw * 10) / 10);
    const limits = ent.getEffectiveLimits(db, r);
    const visitsUsed = Number(r.usage?.completedVisits || 0) + Number(r.usage?.reservedVisits || 0);
    const visitLimit = limits.monthlyVisits === Infinity ? 'Unlimited' : Number(limits.monthlyVisits || 100);

    return {
      id: r.id,
      name: r.name,
      plan: planLabel,
      planKey,
      limitBytes: quotaBytes,
      limit: formatStorageBytes(quotaBytes).replace('.00', ''),
      usedBytes,
      used: formatStorageBytes(usedBytes),
      pct,
      visitsUsed,
      visitLimit,
      billsCount: rBills.length,
      menuCount: (r.menu || []).length,
      staffCount: rStaff.length,
      ordersCount: rOrders.length,
      status: pct >= 90 ? 'Critical' : (pct >= 70 ? 'High' : 'Normal')
    };
  });

  const nowMonthVisits = restaurants.reduce((sum, r) => sum + (r.visitsUsed || 0), 0);

  return {
    ok: true,
    timestamp: new Date().toISOString(),
    summary: {
      quotaBytes: SUPABASE_FREE_QUOTA_BYTES,
      quotaLabel: '500 MB',
      usedBytes: totalStateBytes,
      usedLabel: formatStorageBytes(totalStateBytes),
      availableBytes: Math.max(0, SUPABASE_FREE_QUOTA_BYTES - totalStateBytes),
      availableLabel: formatStorageBytes(Math.max(0, SUPABASE_FREE_QUOTA_BYTES - totalStateBytes)),
      pctExact: pctQuota,
      pctRing: supaRingPct,
      monthlyExpense: 0,
      planBadge: 'Supabase Free Tier (500 MB)',
      runtimeRamBytes: mem.rss,
      runtimeRamLabel: `${formatStorageBytes(mem.rss)} / 512 MB`,
      localCacheBytes: localDataFileBytes,
      localCacheLabel: formatStorageBytes(localDataFileBytes),
      uptimeSec: Math.round(process.uptime()),
      totalRestaurants: restaurants.length,
      totalBills: billsList.length,
      totalAuditLogs: auditLogsList.length,
      totalNotifications: notifsList.length + onlineNotifsList.length,
      totalMonthlyVisits: nowMonthVisits
    },
    persistence: {
      ...persistence,
      supabaseConnected: supa.connected,
      latencyMs: supa.latencyMs,
      tablesCount: supa.tablesCount,
      tableRows: supa.tableRows
    },
    breakdown,
    providers,
    trend: buildRealStorageTrend(db, totalStateBytes),
    restaurants
  };
}

app.get('/api/superadmin/storage', authMiddleware, requireSuperadmin, async (req, res) => {
  try {
    const db = readDb();
    const snapshot = await computeSaStorageSnapshot(db, req);
    res.json(snapshot);
  } catch (err) {
    console.error('[Superadmin Storage Error]', err);
    res.status(500).json({ error: IS_PROD ? 'Failed to inspect live storage.' : (err?.message || 'Failed to inspect live storage') });
  }
});

app.post('/api/superadmin/storage/reset', authMiddleware, requireSuperadmin, async (req, res) => {
  try {
    const scope = String(req.body?.scope || '').trim().toLowerCase();
    const restId = req.body?.restId ? String(req.body.restId).trim() : null;
    if (!['visits', 'logs', 'outlet', 'sync'].includes(scope)) {
      return res.status(400).json({ error: 'Invalid reset scope. Use visits, logs, outlet, or sync.' });
    }

    const db = readDb();
    const nowIso = new Date().toISOString();
    const monthKey = getIstDateStr().slice(0, 7);
    const actor = req.user?.email || 'Superadmin';
    let actionMsg = '';

    if (scope === 'visits') {
      let resetCount = 0;
      (db.restaurants || []).forEach((r) => {
        if (!restId || r.id === restId) {
          r.usage = { monthKey, completedVisits: 0, reservedVisits: 0 };
          resetCount += 1;
        }
      });
      actionMsg = restId ? `Reset monthly visits counter for ${restId}` : `Reset monthly visits counters across ${resetCount} restaurants`;
      db.auditLogs = db.auditLogs || [];
      db.auditLogs.unshift({ time: nowIso, actor, action: actionMsg });
      writeDb(db);
      await flushPersistence();
      io.emit('restaurant_updated', { restId: restId || 'ALL', action: 'visits_reset' });
    } else if (scope === 'logs') {
      const clearedAudit = (db.auditLogs || []).length;
      const clearedNotifs = (db.notifications || []).length + (db.onlineOrderNotifs || []).length;
      db.notifications = [];
      db.onlineOrderNotifs = [];
      actionMsg = `Cleared ${clearedAudit} audit logs & ${clearedNotifs} transient alerts`;
      db.auditLogs = [{ time: nowIso, actor, action: actionMsg }];
      writeDb(db);
      await flushPersistence();
    } else if (scope === 'outlet') {
      if (!restId) return res.status(400).json({ error: 'restId is required for outlet reset' });
      const target = (db.restaurants || []).find(r => r.id === restId);
      if (!target) return res.status(404).json({ error: 'Restaurant not found' });
      target.usage = { monthKey, completedVisits: 0, reservedVisits: 0 };
      db.onlineOrderNotifs = (db.onlineOrderNotifs || []).filter(n => n.restId !== restId);
      actionMsg = `Reset monthly usage & order alerts for ${target.name} (${restId})`;
      db.auditLogs = db.auditLogs || [];
      db.auditLogs.unshift({ time: nowIso, actor, action: actionMsg });
      writeDb(db);
      await flushPersistence();
      io.emit('restaurant_updated', { restId, action: 'outlet_usage_reset' });
    } else if (scope === 'sync') {
      actionMsg = 'Forced live Supabase backup snapshot sync & verification';
      db.auditLogs = db.auditLogs || [];
      db.auditLogs.unshift({ time: nowIso, actor, action: actionMsg });
      writeDb(db);
      await flushPersistence();
    }

    const storage = await computeSaStorageSnapshot(readDb(), req);
    res.json({ ok: true, scope, message: actionMsg, storage });
  } catch (err) {
    console.error('[Superadmin Storage Reset Error]', err);
    res.status(500).json({ error: IS_PROD ? 'Storage reset failed.' : (err?.message || 'Storage reset failed') });
  }
});

// === PRODUCTION HEALTH CHECK & SUPERADMIN OUTLET UPDATE ===
app.get('/api/health', (req, res) => {
  try {
    const db = readDb();
    res.json({
      ok: true,
      status: 'healthy',
      uptimeSec: Math.round(process.uptime()),
      restaurants: (db.restaurants || []).length,
      persistence: getPersistenceStatus(),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Database read failed' });
  }
});

app.put('/api/superadmin/restaurants/:id', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  const b = req.body || {};
  // Permanent rest.id and rest.createdAt are strictly immutable
  const prevStatus = rest.status;
  const prevEmail = String(rest.email || '').trim().toLowerCase();
  const prevPlan = String(rest.subscription?.planId || rest.plan || 'FREE').toUpperCase();
  const nextEmail = b.email !== undefined ? String(b.email || '').trim().toLowerCase() : undefined;
  const nextMobile = b.mobile !== undefined ? String(b.mobile || '').replace(/\D/g, '') : undefined;
  if (nextEmail !== undefined && !nextEmail && prevEmail) {
    return res.status(400).json({ error: 'Owner login email cannot be blank — enter a valid email address.' });
  }
  if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
    return res.status(400).json({ error: 'Invalid email address format.' });
  }
  if (nextEmail && (
    (db.staff || []).some(u => String(u.email || '').toLowerCase() === nextEmail && u.restId !== rest.id) ||
    (db.restaurants || []).some(other => other.id !== rest.id && String(other.email || '').toLowerCase() === nextEmail)
  )) {
    return res.status(409).json({ error: 'This email address is already registered to another account.' });
  }
  if (nextMobile && !/^\d{10}$/.test(nextMobile)) {
    return res.status(400).json({ error: 'Owner mobile must be a valid 10-digit number.' });
  }
  if (nextMobile && (db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === nextMobile && u.restId !== rest.id && u.restId !== 'PLATFORM')) {
    return res.status(409).json({ error: 'This mobile number is already registered to another outlet.' });
  }

  if (b.name && String(b.name).trim().length >= 2) rest.name = String(b.name).trim().slice(0, 140);
  if (b.city !== undefined && String(b.city).trim()) rest.city = String(b.city).trim().slice(0, 80);
  if (nextMobile !== undefined && nextMobile) rest.mobile = nextMobile;
  if (nextEmail !== undefined) rest.email = nextEmail;
  if (b.gstin !== undefined) rest.gstin = String(b.gstin || '').trim().toUpperCase().slice(0, 40);
  if (b.upiId !== undefined) rest.upiId = String(b.upiId || '').trim().slice(0, 120);
  if (b.address !== undefined) rest.address = String(b.address || '').trim().slice(0, 300);
  if (b.mapsLink !== undefined) rest.mapsLink = String(b.mapsLink || '').trim().slice(0, 500);
  if (b.kyc !== undefined) rest.kycStatus = String(b.kyc).trim();
  if (b.verificationStatus !== undefined && ['Verified', 'Pending Verification', 'Rejected'].includes(String(b.verificationStatus).trim())) {
    rest.verificationStatus = String(b.verificationStatus).trim();
  }
  if (b.setupStatus !== undefined && ['Setup Completed', 'Setup in Progress', 'Pending Verification', 'Setup Failed'].includes(String(b.setupStatus).trim())) {
    rest.setupStatus = String(b.setupStatus).trim();
  }
  if (b.status !== undefined) rest.status = String(b.status).trim();
  if (b.billingType !== undefined) rest.billingType = String(b.billingType).trim();
  if (b.payStatus !== undefined) rest.payStatus = String(b.payStatus).trim();
  if (b.dueAmt !== undefined) rest.dueAmount = Number(b.dueAmt || 0);
  if (rest.storeConfig && typeof rest.storeConfig === 'object') {
    rest.storeConfig.storeName = rest.name;
    rest.storeConfig.address = rest.address;
    if (rest.mobile) rest.storeConfig.contactPhone = rest.mobile;
    if (rest.email) rest.storeConfig.contactEmail = rest.email;
  }
  const reqPlan = b.plan || b.subscription?.planId;
  let nextPlan = prevPlan;
  if (reqPlan) {
    nextPlan = String(reqPlan).toUpperCase();
    const cycle = (b.billingCycle === 'yearly' || b.subscription?.billingCycle === 'yearly') ? 'yearly' : (rest.subscription?.billingCycle || 'monthly');
    rest.plan = nextPlan;
    rest.subscription = rest.subscription || {};
    rest.subscription.planId = nextPlan;
    rest.subscription.status = 'ACTIVE';
    rest.subscription.billingCycle = nextPlan === 'FREE' ? 'monthly' : cycle;
    rest.subscription.activatedAt = new Date().toISOString();
    rest.subscription.expiresAt = nextPlan === 'FREE'
      ? null
      : new Date(Date.now() + (cycle === 'yearly' ? 365 : 30) * 86400000).toISOString();
    rest.subscription.graceUntil = null;
    rest.subscription.scheduledDowngrade = null;
    if (nextPlan === 'FREE') {
      const tNow = new Date();
      rest.trialStartedAt = tNow.toISOString();
      rest.trialExpiresAt = new Date(tNow.getTime() + ent.TRIAL_DURATION_MS).toISOString();
      rest.subscription.trialStartedAt = rest.trialStartedAt;
      rest.subscription.trialExpiresAt = rest.trialExpiresAt;
    } else {
      delete rest.trialStartedAt;
      delete rest.trialExpiresAt;
      delete rest.subscription.trialStartedAt;
      delete rest.subscription.trialExpiresAt;
      if (rest.restrictions) {
        delete rest.restrictions.themeGallery;
        delete rest.restrictions.whatsappConnect;
      }
    }
    if (nextPlan !== prevPlan) {
      markPendingPlanWelcome(rest, nextPlan, prevPlan, 'superadmin_switch');
    }
  }
  if (b.activeVersion) rest.activeVersion = String(b.activeVersion).trim();
  if (b.customPrice !== undefined) rest.customPrice = Number(b.customPrice || 0);
  if (b.visits !== undefined) {
    const monthKey = getIstDateStr().slice(0, 7);
    rest.usage = rest.usage || { monthKey, completedVisits: 0, reservedVisits: 0 };
    rest.usage.completedVisits = Number(b.visits || 0);
  }
  if (b.customLimits && typeof b.customLimits === 'object') {
    const cleanLimits = {};
    for (const [k, v] of Object.entries(b.customLimits)) {
      if (v === 'Unlimited' || v === Infinity) cleanLimits[k] = Infinity;
      else if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) cleanLimits[k] = Number(v);
    }
    rest.customLimits = cleanLimits;
  }
  if (b.overrides && typeof b.overrides === 'object') rest.overrides = b.overrides;
  if (b.restrictions && typeof b.restrictions === 'object') rest.restrictions = b.restrictions;
  const ownerRoles = new Set(['Restaurant Owner', 'Owner']);
  const matchedOwners = (db.staff || []).filter(s =>
    s.restId === rest.id && (
      ownerRoles.has(s.role) ||
      (prevEmail && String(s.email || '').trim().toLowerCase() === prevEmail)
    )
  );
  matchedOwners.forEach((ownerStaff) => {
    if (b.ownerName && String(b.ownerName).trim()) ownerStaff.name = String(b.ownerName).trim().slice(0, 120);
    if (nextEmail !== undefined && nextEmail) ownerStaff.email = nextEmail;
    if (nextMobile !== undefined && nextMobile) ownerStaff.mobile = nextMobile;
    if (ownerRoles.has(ownerStaff.role) && b.ownerMpin && /^\d{4,6}$/.test(String(b.ownerMpin).trim())) {
      const cleanPin = String(b.ownerMpin).trim();
      ownerStaff.mpinHash = bcrypt.hashSync(cleanPin, 10);
      recordOwnerSupportPassword(rest, cleanPin, 'temp_reset');
    }
  });
  const emailChanged = Boolean(nextEmail && nextEmail !== prevEmail);
  if (emailChanged) {
    rest.verificationStatus = 'Verified';
    (db.supportTickets || []).forEach(t => { if (t.restId === rest.id) t.email = nextEmail; });
  }
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = new Date().toISOString();
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: rest.updatedAt,
    action: emailChanged
      ? `Updated outlet email for ${rest.name} (${rest.id}): ${prevEmail || 'none'} -> ${nextEmail}`
      : `Updated outlet ${rest.name} (${rest.id}) -> ${rest.subscription?.planId || rest.plan || 'FREE'}`,
    actor: req.user?.email || 'Superadmin'
  });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', {
    restId: rest.id,
    status: rest.status || 'Active',
    planId: rest.subscription?.planId || rest.plan || 'FREE',
    emailChanged,
    updatedAt: rest.updatedAt,
    source: 'superadmin_update'
  });

  if (emailChanged && nextEmail.includes('@')) {
    const basePublicUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    sendPlatformEmail({
      to: nextEmail,
      channel: 'partner',
      subject: `Account Email Updated — ${rest.name} (FitLite.Pro)`,
      html: buildFitLiteEmailHtml({
        badge: 'ACCOUNT UPDATED',
        accent: '#0b162c',
        title: 'Owner Login Email Updated',
        greeting: `Hello ${rest.name} Partner,`,
        subtitle: 'Your FitLite.Pro login and notification email has been updated by Platform Support.',
        bodyHtml: `You can now sign in using the new email and receive password resets, invoices, and support replies at <a href="mailto:${escapeHtmlEmail(nextEmail)}" style="color:#2563eb;text-decoration:underline;font-weight:600;">${escapeHtmlEmail(nextEmail)}</a>.`,
        details: [
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['New Login Email', nextEmail],
          ['Updated At', new Date(rest.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST']
        ],
        footerNote: "If you didn't request this change, please contact our support team immediately.",
        ctaText: 'Sign In to FitLite.Pro',
        ctaUrl: basePublicUrl
      }),
      text: `Your FitLite.Pro login email for ${rest.name} (${rest.id}) was updated to ${nextEmail}.`
    }).catch(() => {});
  }

  if (rest.email && rest.email.includes('@')) {
    if ((rest.status === 'Suspended' || rest.status === 'Banned') && prevStatus !== rest.status) {
      sendOfficialTemplateEmail(db, 'acc_suspended', {
        to: rest.email,
        channel: 'partner',
        dedupeKey: `susp:${rest.id}:${rest.updatedAt}`,
        essentialFallback: true,
        vars: { user_name: rest.name + ' Owner', restaurant_name: rest.name, reason: b.reason || 'Administrative review' }
      }).catch(() => {});
    } else if (rest.status === 'Active' && (prevStatus === 'Suspended' || prevStatus === 'Banned')) {
      sendOfficialTemplateEmail(db, 'acc_reactivated', {
        to: rest.email,
        channel: 'partner',
        dedupeKey: `react:${rest.id}:${rest.updatedAt}`,
        essentialFallback: true,
        vars: { user_name: rest.name + ' Owner', restaurant_name: rest.name }
      }).catch(() => {});
    } else if (reqPlan && nextPlan !== prevPlan) {
      const tplId = nextPlan === 'FREE' ? 'sub_downgraded' : 'sub_upgraded';
      sendOfficialTemplateEmail(db, tplId, {
        to: rest.email,
        channel: 'partner',
        dedupeKey: `plan_sa:${rest.id}:${nextPlan}:${rest.updatedAt}`,
        vars: { user_name: rest.name + ' Owner', restaurant_name: rest.name, plan_name: nextPlan, billing_cycle: rest.subscription?.billingCycle || 'monthly' }
      }).catch(() => {});
    }
  }
  res.json({ ok: true, restaurant: getSafeRestaurantPayload(rest, db, true) });
});

/**
 * Executes an atomic in-memory purge of a single restaurant and cleans up transient OTP/login/QR maps.
 */
function executeRestaurantDelete(db, restId) {
  const purgeResult = purgeRestaurantData(db, restId);
  if (!purgeResult) return null;

  const freedEmailSet = new Set(purgeResult.freedEmails || []);
  const freedMobileSet = new Set(purgeResult.freedMobiles || []);
  for (const key of Array.from(emailOtpStore.keys())) {
    const emailPart = key.includes(':') ? key.split(':').slice(1).join(':') : key;
    if (freedEmailSet.has(String(emailPart).trim().toLowerCase())) emailOtpStore.delete(key);
  }
  for (const em of freedEmailSet) {
    passwordResetOtps.delete(em);
  }
  for (const key of Array.from(loginAttempts.keys())) {
    const targetPart = key.split(':').pop() || '';
    if (freedEmailSet.has(targetPart.toLowerCase()) || freedMobileSet.has(targetPart)) {
      loginAttempts.delete(key);
    }
  }
  for (const [sid, sess] of Array.from(qrSessions.entries())) {
    if (sess?.restId === restId || sess?.user?.restId === restId) {
      qrSessions.delete(sid);
    }
  }
  return purgeResult;
}

async function notifyAndDisconnectDeletedRestaurant(restId, name, reason = 'Deleted permanently by Superadmin') {
  io.to(`rest_${restId}`).emit('restaurant_deleted', { restId, name, reason });
  try {
    const roomSockets = await io.in(`rest_${restId}`).fetchSockets();
    roomSockets.forEach(s => { try { s.disconnect(true); } catch (e) {} });
  } catch (e) {}
}

app.delete('/api/superadmin/restaurants/:id', authMiddleware, requireSuperadmin, async (req, res) => {
  const restId = String(req.params.id || '').trim();
  if (!restId) return res.status(400).json({ error: 'Restaurant ID is required.' });

  const lockKey = `sa_delete_rest:${restId}`;
  const lock = await acquireDistributedLock(lockKey, 20000, { restId, actor: req.user?.email || 'Superadmin' });
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Another operation is currently updating this restaurant. Please retry.' });
  }

  try {
    const db = readDb();
    const purgeResult = executeRestaurantDelete(db, restId);
    if (!purgeResult) {
      return res.status(404).json({ error: 'Restaurant not found.' });
    }

    for (const em of (purgeResult.freedEmails || [])) {
      await releaseEmailDedupeKey(`welcome:${restId}:${em}`).catch(() => {});
      await releaseEmailDedupeKey(`outlet_created:${restId}:${em}`).catch(() => {});
    }

    const nowIso = new Date().toISOString();
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: nowIso,
      actor: req.user?.email || 'Superadmin',
      action: `Permanently deleted restaurant ${purgeResult.deletedRestaurant.name} (${restId}) and all data — freed email/mobile for re-signup`
    });

    writeDb(db);
    await flushPersistence().catch((err) => {
      console.error('[sa-delete] flushPersistence warning:', err?.message || err);
    });

    await notifyAndDisconnectDeletedRestaurant(restId, purgeResult.deletedRestaurant.name);
    io.to('superadmin').emit('restaurant_updated', {
      restId,
      action: 'deleted',
      name: purgeResult.deletedRestaurant.name,
      updatedAt: nowIso,
      source: 'superadmin_delete'
    });

    res.json({
      ok: true,
      deletedId: restId,
      deletedName: purgeResult.deletedRestaurant.name,
      freedEmails: purgeResult.freedEmails,
      freedMobiles: purgeResult.freedMobiles,
      counts: purgeResult.counts
    });
  } catch (err) {
    console.error('[sa-delete] error:', err);
    res.status(500).json({ error: err?.message || 'Failed to delete restaurant.' });
  } finally {
    await releaseDistributedLock(lockKey, lock.lockToken);
  }
});

app.post('/api/superadmin/restaurants/bulk-delete', authMiddleware, requireSuperadmin, async (req, res) => {
  const rawIds = Array.isArray(req.body?.restaurantIds)
    ? req.body.restaurantIds
    : (Array.isArray(req.body?.ids) ? req.body.ids : []);
  const targetIds = Array.from(new Set(rawIds.map(x => String(x || '').trim()).filter(Boolean)));
  if (!targetIds.length) {
    return res.status(400).json({ error: 'Select at least one restaurant to delete.' });
  }
  if (targetIds.length > 200) {
    return res.status(400).json({ error: 'Cannot delete more than 200 restaurants in a single batch.' });
  }

  const lockKey = 'sa_bulk_delete_rest';
  const lock = await acquireDistributedLock(lockKey, 30000, { count: targetIds.length, actor: req.user?.email || 'Superadmin' });
  if (!lock?.acquired) {
    return res.status(409).json({ error: 'Another delete operation is in progress. Please retry in a moment.' });
  }

  try {
    const db = readDb();
    const deletedResults = [];
    const notFoundIds = [];
    const freedEmailsAll = new Set();
    const freedMobilesAll = new Set();

    for (const rid of targetIds) {
      const purgeResult = executeRestaurantDelete(db, rid);
      if (!purgeResult) {
        notFoundIds.push(rid);
        continue;
      }
      deletedResults.push(purgeResult);
      (purgeResult.freedEmails || []).forEach(em => freedEmailsAll.add(em));
      (purgeResult.freedMobiles || []).forEach(mb => freedMobilesAll.add(mb));
    }

    if (!deletedResults.length) {
      return res.status(404).json({ error: 'None of the selected restaurants were found.' });
    }

    for (const pr of deletedResults) {
      const rid = pr.deletedRestaurant.id;
      for (const em of (pr.freedEmails || [])) {
        await releaseEmailDedupeKey(`welcome:${rid}:${em}`).catch(() => {});
        await releaseEmailDedupeKey(`outlet_created:${rid}:${em}`).catch(() => {});
      }
    }

    const nowIso = new Date().toISOString();
    const deletedIds = deletedResults.map(pr => pr.deletedRestaurant.id);
    const deletedNames = deletedResults.map(pr => pr.deletedRestaurant.name);
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: nowIso,
      actor: req.user?.email || 'Superadmin',
      action: `Bulk permanently deleted ${deletedIds.length} restaurant(s): ${deletedNames.slice(0, 5).join(', ')}${deletedNames.length > 5 ? ` +${deletedNames.length - 5} more` : ''} (${deletedIds.join(', ')})`
    });

    writeDb(db);
    await flushPersistence().catch((err) => {
      console.error('[sa-bulk-delete] flushPersistence warning:', err?.message || err);
    });

    for (const pr of deletedResults) {
      await notifyAndDisconnectDeletedRestaurant(pr.deletedRestaurant.id, pr.deletedRestaurant.name);
    }
    io.to('superadmin').emit('restaurant_updated', {
      restId: 'ALL',
      action: 'bulk_deleted',
      deletedIds,
      deletedCount: deletedIds.length,
      updatedAt: nowIso,
      source: 'superadmin_bulk_delete'
    });

    res.json({
      ok: true,
      deletedIds,
      deletedNames,
      deletedCount: deletedIds.length,
      notFoundIds,
      freedEmails: Array.from(freedEmailsAll),
      freedMobiles: Array.from(freedMobilesAll)
    });
  } catch (err) {
    console.error('[sa-bulk-delete] error:', err);
    res.status(500).json({ error: err?.message || 'Bulk delete failed.' });
  } finally {
    await releaseDistributedLock(lockKey, lock.lockToken);
  }
});

app.post('/api/superadmin/restaurants/:id/retry-setup', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  if (!rest.tables || !Object.keys(rest.tables).length) rest.tables = buildDefaultTables();
  if (!rest.storeConfig) rest.storeConfig = defaultStoreConfig(rest);
  if (!Array.isArray(rest.billHistory)) rest.billHistory = [];
  if (!Array.isArray(rest.onlineOrders)) rest.onlineOrders = [];
  if (!Array.isArray(rest.inventory)) rest.inventory = [];
  if (!rest.subscription) {
    rest.subscription = { planId: rest.plan || 'FREE', status: 'ACTIVE', billingCycle: 'monthly', activatedAt: rest.createdAt || new Date().toISOString(), expiresAt: null, graceUntil: null };
  }
  rest.setupStatus = 'Setup Completed';
  rest.updatedAt = new Date().toISOString();
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: rest.updatedAt, actor: req.user?.email || 'Superadmin', action: `Retried/verified workspace setup for ${rest.name} (${rest.id})` });
  writeDb(db);
  await flushPersistence();
  io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', { restId: rest.id, action: 'setup_retried', setupStatus: 'Setup Completed', updatedAt: rest.updatedAt, source: 'superadmin_retry' });
  res.json({ ok: true, restaurant: getSafeRestaurantPayload(rest, db, true) });
});

// === SUPERADMIN RESTAURANT PROFILE PERSONAL DISCOUNT (DASHBOARD + EMAIL) ===
app.post('/api/superadmin/restaurants/:id/discount', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });

  const b = req.body || {};
  const allowedPlans = new Set(['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE', 'ALL']);
  const rawPlan = String(b.planId || 'GROWTH').toUpperCase().trim();
  const planId = allowedPlans.has(rawPlan) ? rawPlan : 'GROWTH';
  const rawCycle = String(b.billingCycle || 'monthly').toLowerCase().trim();
  const billingCycle = ['monthly', 'yearly', 'any'].includes(rawCycle) ? rawCycle : 'monthly';
  const discountType = String(b.discountType || 'percent').toLowerCase() === 'flat' ? 'flat' : 'percent';
  const rawVal = Number(b.discountValue);
  if (!Number.isFinite(rawVal) || rawVal <= 0) {
    return res.status(400).json({ error: 'Enter a valid discount amount or percentage greater than 0.' });
  }
  const discountValue = discountType === 'flat'
    ? Math.max(1, Math.round(rawVal))
    : Math.min(90, Math.max(1, Math.round(rawVal)));

  const defaultExpiry = getIstDateStr(new Date(Date.now() + 30 * 86400000));
  const rawValid = String(b.validUntil || '').trim();
  const validUntil = (typeof normalizeDateIso === 'function' ? normalizeDateIso(rawValid) : '') || rawValid || defaultExpiry;
  const discTxt = discountType === 'flat' ? `₹${discountValue} OFF` : `${discountValue}% OFF`;
  const title = String(b.title || `Personal ${discTxt} Plan Offer for ${rest.name || rest.id}`).trim().slice(0, 140);
  const sendEmailFlag = b.sendEmail !== false;

  const restSlug = String(rest.id || 'FL').replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase();
  const randSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const offerCode = `FITP-${restSlug}-${randSuffix}`;
  const nowIso = new Date().toISOString();
  const appBase = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const claimPlan = planId === 'ALL' ? 'GROWTH' : planId;
  const claimCycle = billingCycle === 'any' ? 'monthly' : billingCycle;
  const claimUrl = `${appBase}/?go=plans&claimOffer=${encodeURIComponent(offerCode)}&plan=${encodeURIComponent(claimPlan)}&cycle=${encodeURIComponent(claimCycle)}`;
  const targetEmail = String(rest.email || '').trim().toLowerCase();

  db.offers = Array.isArray(db.offers) ? db.offers : [];
  db.offers.forEach(o => {
    if (o && o.personalForRestId === rest.id) {
      o.active = false;
      o.updatedAt = nowIso;
    }
  });

  const offerRecord = {
    id: 'OFF-P-' + Date.now().toString(36).toUpperCase(),
    code: offerCode,
    title,
    occasion: 'personal_discount',
    planId,
    billingCycle,
    discountType,
    discountValue,
    validUntil,
    claimUrl,
    audience: 'CUSTOM',
    personal: true,
    personalForRestId: rest.id,
    targetRestIds: [rest.id],
    targetEmails: targetEmail ? [targetEmail] : [],
    active: true,
    maxUses: 1,
    claimsCount: 0,
    redeemedByRestIds: [],
    createdBy: req.user?.email || 'FitLite.Pro Team',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  db.offers.unshift(offerRecord);

  rest.pendingOfferCode = offerCode;
  rest.pendingOfferClaimedAt = nowIso;
  rest.personalDiscount = {
    code: offerCode,
    planId,
    billingCycle,
    discountType,
    discountValue,
    title,
    validUntil,
    grantedAt: nowIso,
    grantedBy: req.user?.email || 'FitLite.Pro Team'
  };
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = nowIso;

  db.notifications = Array.isArray(db.notifications) ? db.notifications : [];
  const planDisplay = planId === 'ALL' ? 'All Paid Plans' : `${planId} Plan`;
  const cycleDisplay = billingCycle === 'any' ? 'Monthly / Yearly' : (billingCycle === 'yearly' ? 'Yearly' : 'Monthly');
  db.notifications.unshift({
    id: 'ntf_pdisc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    restId: rest.id,
    type: 'OFFER',
    title: `${discTxt} Personal Offer Unlocked!`,
    message: `Exclusive ${discTxt} discount applied directly to ${planDisplay} (${cycleDisplay}) on your Plan Pricing page${validUntil ? ' until ' + validUntil : ''}.`,
    offerCode,
    time: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
    unread: true
  });

  let emailStatus = 'Skipped (Send Email unchecked)';
  if (sendEmailFlag) {
    if (!targetEmail) {
      emailStatus = 'Skipped (No email registered on restaurant)';
    } else if (!getMailTransporter('customer')) {
      emailStatus = 'Dashboard Activated (SMTP not configured on server)';
    } else {
      const catalog = ent.getPlanCatalog(db);
      const targetPlanObj = catalog.find(p => p.id === claimPlan) || { id: claimPlan, name: claimPlan, price: 649, yearlyPrice: 6490 };
      const baseAmt = claimCycle === 'yearly' ? Number(targetPlanObj.yearlyPrice || targetPlanObj.price * 10) : Number(targetPlanObj.price || 0);
      const calcFinalAmt = discountType === 'flat'
        ? Math.max(1, Math.round(baseAmt - discountValue))
        : Math.max(1, Math.round(baseAmt * (1 - Math.min(90, discountValue) / 100)));
      const recTok = encodeURIComponent(signUnsubscribeToken(targetEmail));
      const unsubUrl = `${appBase}/api/public/unsubscribe?token=${recTok}`;
      const prefUrl = `${appBase}/api/public/email-preferences?token=${recTok}`;
      const html = buildFitLiteEmailHtml({
        badge: 'EXCLUSIVE PERSONAL DISCOUNT',
        accent: '#059669',
        title,
        greeting: `Hi ${rest.ownerName || rest.name || 'Partner'},`,
        subtitle: `FitLite.Pro Team has unlocked a personal ${discTxt} discount for ${rest.name || rest.id} on your dashboard.`,
        bodyHtml: `Your discounted pricing is <strong>already active on your FitLite.Pro Plan Pricing screen</strong>. Open your dashboard or click below to upgrade immediately${validUntil ? ` before <strong>${escapeHtmlEmail(validUntil)}</strong>` : ''}.`,
        codeLabel: 'PERSONAL OFFER CODE (AUTO-APPLIED)',
        codeBox: offerCode,
        details: [
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['Eligible Plan', `${planDisplay} (${cycleDisplay})`],
          ['Your Discount', discTxt],
          ...(planId !== 'ALL' ? [['Discounted Price', `₹${calcFinalAmt.toLocaleString('en-IN')} (instead of ₹${baseAmt.toLocaleString('en-IN')})`]] : []),
          ...(validUntil ? [['Valid Until', validUntil]] : [])
        ],
        ctaText: 'View Discounted Plan & Upgrade →',
        ctaUrl: claimUrl,
        unsubscribeUrl: unsubUrl,
        preferencesUrl: prefUrl,
        footerNote: 'This personal offer is linked strictly to your restaurant account and applies automatically on Plan Pricing.'
      });
      const mailRes = await sendPlatformEmail({
        channel: 'customer',
        to: targetEmail,
        subject: `🎁 ${discTxt} Personal Offer Unlocked for ${rest.name || rest.id} — FitLite.Pro`,
        html,
        text: `Hi ${rest.ownerName || rest.name},\n\nA personal ${discTxt} discount has been unlocked on your FitLite.Pro dashboard for ${planDisplay} (${cycleDisplay}).\nCode: ${offerCode} (auto-applied on Plan Pricing)\nValid until: ${validUntil}\nClaim now: ${claimUrl}\n`
      });
      emailStatus = mailRes.sent ? `Email sent to ${targetEmail}` : `Dashboard Activated (Email error: ${mailRes.reason || 'SMTP failed'})`;
    }
  }

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: req.user?.email || 'Superadmin',
    action: `Granted personal discount ${offerCode} (${discTxt} on ${planDisplay}/${cycleDisplay}) to ${rest.name} (${rest.id}) • ${emailStatus}`
  });

  writeDb(db);
  await flushPersistence();

  const { redeemedByRestIds, targetEmails, targetRestIds, ...safeOffer } = offerRecord;
  io.to(`rest_${rest.id}`).emit('offer_published', safeOffer);
  io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', {
    restId: rest.id,
    action: 'personal_discount_granted',
    pendingOfferCode: offerCode,
    personalDiscount: rest.personalDiscount,
    updatedAt: nowIso,
    source: 'superadmin_discount'
  });

  res.status(201).json({
    ok: true,
    offer: safeOffer,
    personalDiscount: rest.personalDiscount,
    emailStatus,
    restaurant: getSafeRestaurantPayload(rest, db, true)
  });
});

app.delete('/api/superadmin/restaurants/:id/discount', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });

  const nowIso = new Date().toISOString();
  const prevCode = rest.personalDiscount?.code || null;
  if (Array.isArray(db.offers)) {
    db.offers.forEach(o => {
      if (o && (o.personalForRestId === rest.id || (prevCode && String(o.code || '').toUpperCase() === String(prevCode).toUpperCase()))) {
        o.active = false;
        o.updatedAt = nowIso;
      }
    });
  }
  if (prevCode && rest.pendingOfferCode && String(rest.pendingOfferCode).toUpperCase() === String(prevCode).toUpperCase()) {
    rest.pendingOfferCode = null;
  }
  rest.personalDiscount = null;
  rest.syncVersion = Number(rest.syncVersion || 1) + 1;
  rest.updatedAt = nowIso;

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    time: nowIso,
    actor: req.user?.email || 'Superadmin',
    action: `Removed personal discount${prevCode ? ' (' + prevCode + ')' : ''} from ${rest.name} (${rest.id})`
  });

  writeDb(db);
  await flushPersistence();

  io.to(`rest_${rest.id}`).emit('offer_cleared', { restId: rest.id, code: prevCode });
  io.to(`rest_${rest.id}`).to('superadmin').emit('restaurant_updated', {
    restId: rest.id,
    action: 'personal_discount_removed',
    pendingOfferCode: rest.pendingOfferCode || null,
    personalDiscount: null,
    updatedAt: nowIso,
    source: 'superadmin_discount_clear'
  });

  res.json({ ok: true, restaurant: getSafeRestaurantPayload(rest, db, true) });
});

// === SUPERADMIN COMPANY TEAM MANAGEMENT + TEMP PASSWORD EMAIL + GRANULAR PERMISSIONS FUNNEL ===
async function sendCompanyTeamCredentialEmail(db, member, tempPassword, { isResend = false, actorEmail = 'Superadmin' } = {}) {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const loginUrl = `${baseUrl}/superadmin`;
  const activePerms = Object.entries(member.permissions || {})
    .filter(([, on]) => Boolean(on))
    .map(([k]) => SA_MODULE_LABELS[k] || k);
  const permSummary = activePerms.length ? activePerms.join(', ') : 'Platform Overview';
  const subject = isResend
    ? `FitLite.Pro Team: Your New Temporary Login Password`
    : `Welcome to FitLite.Pro Team — Your Login Credentials (${member.role})`;
  const html = buildFitLiteEmailHtml({
    badge: isResend ? 'PASSWORD RESET' : 'TEAM INVITE',
    title: isResend ? 'New Temporary Login Password' : 'Welcome to FitLite.Pro Internal Team!',
    greeting: `Hi ${member.name},`,
    subtitle: isResend
      ? `${actorEmail} issued a fresh temporary password for your FitLite.Pro Platform Control Center account.`
      : `You have been added to the FitLite.Pro Platform Control Center as ${member.role} (${member.department}). Use the temporary password below to log in and set your permanent password.`,
    codeLabel: 'TEMPORARY LOGIN PASSWORD',
    codeBox: tempPassword,
    details: [
      ['Login Email', member.email],
      ['Role & Dept', `${member.role} • ${member.department}`],
      ['Assigned Permissions', permSummary],
      ['Portal URL', loginUrl]
    ],
    ctaText: 'Sign In to Control Center →',
    ctaUrl: loginUrl,
    footerNote: 'On your first sign-in, you will be prompted to replace this temporary password with your own permanent password.'
  });
  const text = `Hi ${member.name},\n\nLogin Email: ${member.email}\nTemporary Password: ${tempPassword}\nRole: ${member.role} (${member.department})\nPermissions: ${permSummary}\nSign in at: ${loginUrl}\n`;
  return sendPlatformEmail({
    to: member.email,
    channel: 'customer',
    subject,
    html,
    text
  });
}

async function sendCompanyTeamPermissionsEmail(member, actorEmail = 'Superadmin') {
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const loginUrl = `${baseUrl}/superadmin`;
  const activePerms = Object.entries(member.permissions || {})
    .filter(([, on]) => Boolean(on))
    .map(([k]) => SA_MODULE_LABELS[k] || k);
  const permSummary = activePerms.length ? activePerms.join(', ') : 'No active module permissions';
  const html = buildFitLiteEmailHtml({
    badge: 'PERMISSIONS UPDATED',
    title: 'Your FitLite.Pro Team Access Was Updated',
    greeting: `Hi ${member.name},`,
    subtitle: `${actorEmail} updated your role or platform permissions in FitLite.Pro Control Center.`,
    details: [
      ['Role & Dept', `${member.role} • ${member.department}`],
      ['Account Status', member.status],
      ['Active Permissions', permSummary]
    ],
    ctaText: 'Open Control Center →',
    ctaUrl: loginUrl
  });
  return sendPlatformEmail({
    to: member.email,
    channel: 'customer',
    subject: `FitLite.Pro Team Access Updated (${member.role})`,
    html,
    text: `Hi ${member.name},\nYour Role: ${member.role} (${member.department})\nStatus: ${member.status}\nPermissions: ${permSummary}\nOpen: ${loginUrl}\n`
  });
}

app.get('/api/superadmin/company-team', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  res.json({ ok: true, companyTeam: sct });
});

app.post('/api/superadmin/company-team', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 80);
  const email = String(b.email || '').trim().toLowerCase();
  const mobile = String(b.mobile || '').replace(/\D/g, '').slice(-10);
  const role = String(b.role || 'Support').trim() || 'Support';
  const department = String(b.department || 'Support').trim() || 'Support';
  const status = ['Active', 'On Leave', 'Inactive'].includes(b.status) ? b.status : 'Active';
  const salary = Math.max(0, Number(b.salary || 45000));
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid Full Name and Company Email are required.' });
  }
  if (mobile && !/^\d{10}$/.test(mobile)) {
    return res.status(400).json({ error: 'If provided, Mobile Number must be 10 digits.' });
  }

  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const emailInUse = (db.staff || []).some(u => String(u.email || '').toLowerCase() === email) ||
    sct.members.some(m => String(m.email || '').toLowerCase() === email);
  if (emailInUse) {
    return res.status(409).json({ error: 'An account with this company email already exists.' });
  }
  if (mobile && (db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === mobile)) {
    return res.status(409).json({ error: 'This mobile number is already linked to another login account.' });
  }

  const permissions = normalizeCompanyPermissions(role, b.permissions);
  if (req.user.role === 'PlatformTeam') {
    if (role === 'CEO') return res.status(403).json({ error: 'Only main Superadmin can create CEO accounts.' });
    const callerRec = findPlatformTeamMember(db, req.user);
    const callerPerms = callerRec?.permissions || {};
    const escalated = Object.entries(permissions).some(([k, v]) => v && !callerPerms[k]);
    if (escalated) return res.status(403).json({ error: 'Cannot grant module permissions that you do not hold.' });
  }
  const customPass = String(b.tempPassword || '').trim();
  if (customPass && (customPass.length < 6 || customPass.length > 64)) {
    return res.status(400).json({ error: 'Temporary password must be 6 to 64 characters.' });
  }
  const tempPassword = customPass || ('Fit@' + crypto.randomInt(100000, 999999));
  const nowIso = new Date().toISOString();
  const staffId = 'tm_u_' + Date.now() + '_' + crypto.randomInt(100, 999);
  const memberId = 'ct_' + Date.now() + '_' + crypto.randomInt(100, 999);

  db.staff.push({
    id: staffId,
    restId: 'PLATFORM',
    teamMemberId: memberId,
    name,
    email,
    mobile: mobile || '',
    role: 'PlatformTeam',
    companyRole: role,
    permissions,
    mpinHash: bcrypt.hashSync(tempPassword, 10),
    mustChangePassword: true,
    status: status === 'Inactive' ? 'Inactive' : 'Active',
    createdAt: nowIso
  });

  const member = {
    id: memberId,
    staffId,
    name,
    email,
    mobile: mobile || '',
    role,
    department,
    status,
    salary,
    payoutStatus: 'Pending',
    permissions,
    mustChangePassword: true,
    inviteEmailSent: false,
    inviteEmailError: null,
    inviteEmailVia: null,
    tempPasswordIssuedAt: nowIso,
    lastActive: 'Invited (Pending Login)',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  sct.members.unshift(member);
  sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `added ${name} (${role}) & initiated invite email`, time: 'Just now' });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: nowIso, actor: req.user?.email || 'Superadmin', action: `Added Company Team member ${name} (${email}, ${role})` });
  writeDb(db);
  await flushPersistence();

  const mailRes = await sendCompanyTeamCredentialEmail(db, member, tempPassword, { isResend: false, actorEmail: req.user?.email || 'Superadmin' })
    .catch(err => ({ sent: false, reason: err?.message || 'EMAIL_FAILED' }));

  const dbAfter = readDb();
  const savedM = ensureCompanyTeamDb(dbAfter).members.find(x => x.id === member.id);
  if (savedM) {
    savedM.inviteEmailSent = Boolean(mailRes?.sent);
    savedM.inviteEmailError = mailRes?.sent ? null : (mailRes?.reason || 'SMTP_FAILED');
    savedM.inviteEmailVia = mailRes?.via || mailRes?.channel || null;
    writeDb(dbAfter);
    await flushPersistence();
  }
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  io.to('superadmin').emit('company_team_updated', { action: 'added', memberId: member.id, companyTeam: ensureCompanyTeamDb(dbAfter) });
  res.status(201).json({
    ok: true,
    member: savedM || member,
    tempPassword,
    loginUrl: `${baseUrl}/superadmin`,
    emailSent: Boolean(mailRes?.sent),
    emailVia: mailRes?.via || mailRes?.channel || null,
    emailReason: mailRes?.reason || null,
    companyTeam: ensureCompanyTeamDb(dbAfter)
  });
});

app.put('/api/superadmin/company-team/:id', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const member = sct.members.find(m => m.id === req.params.id);
  if (!member) return res.status(404).json({ error: 'Team member not found.' });
  if (req.user.role === 'PlatformTeam') {
    if (member.role === 'CEO' || b.role === 'CEO') return res.status(403).json({ error: 'Only main Superadmin can modify CEO accounts.' });
    if (b.permissions && typeof b.permissions === 'object') {
      const callerRec = findPlatformTeamMember(db, req.user);
      const callerPerms = callerRec?.permissions || {};
      const nextP = normalizeCompanyPermissions(b.role || member.role, b.permissions);
      if (Object.entries(nextP).some(([k, v]) => v && !callerPerms[k])) {
        return res.status(403).json({ error: 'Cannot grant module permissions that you do not hold.' });
      }
    }
  }

  if (b.name !== undefined) {
    const cleanName = String(b.name || '').trim().slice(0, 80);
    if (!cleanName) return res.status(400).json({ error: 'Name cannot be empty.' });
    member.name = cleanName;
  }
  if (b.email !== undefined) {
    const nextEmail = String(b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) return res.status(400).json({ error: 'Valid email required.' });
    const clash = (db.staff || []).some(u => u.id !== member.staffId && String(u.email || '').toLowerCase() === nextEmail);
    if (clash) return res.status(409).json({ error: 'Email is already used by another account.' });
    member.email = nextEmail;
  }
  if (b.mobile !== undefined) {
    const nextMob = String(b.mobile || '').replace(/\D/g, '').slice(-10);
    if (nextMob && !/^\d{10}$/.test(nextMob)) return res.status(400).json({ error: 'Mobile must be 10 digits.' });
    if (nextMob && (db.staff || []).some(u => u.id !== member.staffId && String(u.mobile || '').replace(/\D/g, '') === nextMob)) {
      return res.status(409).json({ error: 'Mobile number already used by another account.' });
    }
    member.mobile = nextMob;
  }
  if (b.role !== undefined) member.role = String(b.role || member.role).trim();
  if (b.department !== undefined) member.department = String(b.department || member.department).trim();
  if (b.status !== undefined && ['Active', 'On Leave', 'Inactive'].includes(b.status)) member.status = b.status;
  if (b.salary !== undefined && Number.isFinite(Number(b.salary))) member.salary = Math.max(0, Number(b.salary));
  if (b.payoutStatus !== undefined && ['Pending', 'Paid'].includes(b.payoutStatus)) member.payoutStatus = b.payoutStatus;
  if (b.permissions && typeof b.permissions === 'object') {
    member.permissions = normalizeCompanyPermissions(member.role, b.permissions);
  }
  member.updatedAt = new Date().toISOString();

  const staffUser = (db.staff || []).find(u => u.id === member.staffId || u.teamMemberId === member.id);
  if (staffUser) {
    staffUser.name = member.name;
    staffUser.email = member.email;
    staffUser.mobile = member.mobile || '';
    staffUser.companyRole = member.role;
    staffUser.permissions = member.permissions;
    staffUser.status = member.status === 'Inactive' ? 'Inactive' : 'Active';
  }
  sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `updated profile & permissions for ${member.name}`, time: 'Just now' });
  writeDb(db);
  await flushPersistence();

  let emailSent = false;
  let emailReason = null;
  if (b.notifyPermissions) {
    const mailRes = await sendCompanyTeamPermissionsEmail(member, req.user?.email || 'Superadmin')
      .catch(err => ({ sent: false, reason: err?.message || 'EMAIL_FAILED' }));
    emailSent = Boolean(mailRes?.sent);
    emailReason = mailRes?.reason || null;
  }

  io.to('superadmin').emit('company_team_updated', { action: 'updated', memberId: member.id, companyTeam: sct });
  res.json({ ok: true, member, emailSent, emailReason, companyTeam: sct });
});

app.post('/api/superadmin/company-team/:id/resend-invite', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const member = sct.members.find(m => m.id === req.params.id);
  if (!member) return res.status(404).json({ error: 'Team member not found.' });
  if (req.user.role === 'PlatformTeam') {
    if (member.role === 'CEO' || b.role === 'CEO') return res.status(403).json({ error: 'Only main Superadmin can modify CEO accounts.' });
    if (b.permissions && typeof b.permissions === 'object') {
      const callerRec = findPlatformTeamMember(db, req.user);
      const callerPerms = callerRec?.permissions || {};
      const nextP = normalizeCompanyPermissions(b.role || member.role, b.permissions);
      if (Object.entries(nextP).some(([k, v]) => v && !callerPerms[k])) {
        return res.status(403).json({ error: 'Cannot grant module permissions that you do not hold.' });
      }
    }
  }

  const tempPassword = 'Fit@' + crypto.randomInt(100000, 999999);
  const nowIso = new Date().toISOString();
  member.mustChangePassword = true;
  member.tempPasswordIssuedAt = nowIso;
  member.updatedAt = nowIso;

  let staffUser = (db.staff || []).find(u => u.id === member.staffId || u.teamMemberId === member.id);
  if (!staffUser) {
    staffUser = {
      id: member.staffId || ('tm_u_' + Date.now()),
      restId: 'PLATFORM',
      teamMemberId: member.id,
      name: member.name,
      email: member.email,
      mobile: member.mobile || '',
      role: 'PlatformTeam',
      companyRole: member.role,
      permissions: normalizeCompanyPermissions(member.role, member.permissions),
      status: member.status === 'Inactive' ? 'Inactive' : 'Active',
      createdAt: nowIso
    };
    member.staffId = staffUser.id;
    db.staff.push(staffUser);
  }
  staffUser.mpinHash = bcrypt.hashSync(tempPassword, 10);
  staffUser.mustChangePassword = true;
  sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `sent new temp password email to ${member.name}`, time: 'Just now' });
  writeDb(db);
  await flushPersistence();

  const mailRes = await sendCompanyTeamCredentialEmail(db, member, tempPassword, { isResend: true, actorEmail: req.user?.email || 'Superadmin' })
    .catch(err => ({ sent: false, reason: err?.message || 'EMAIL_FAILED' }));

  const dbAfter = readDb();
  const savedM = ensureCompanyTeamDb(dbAfter).members.find(x => x.id === member.id);
  if (savedM) {
    savedM.inviteEmailSent = Boolean(mailRes?.sent);
    savedM.inviteEmailError = mailRes?.sent ? null : (mailRes?.reason || 'SMTP_FAILED');
    savedM.inviteEmailVia = mailRes?.via || mailRes?.channel || null;
    writeDb(dbAfter);
    await flushPersistence();
  }
  const baseUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  io.to('superadmin').emit('company_team_updated', { action: 'resent', memberId: member.id, companyTeam: ensureCompanyTeamDb(dbAfter) });
  res.json({
    ok: true,
    member: savedM || member,
    tempPassword,
    loginUrl: `${baseUrl}/superadmin`,
    emailSent: Boolean(mailRes?.sent),
    emailVia: mailRes?.via || mailRes?.channel || null,
    emailReason: mailRes?.reason || null,
    companyTeam: ensureCompanyTeamDb(dbAfter)
  });
});

app.post('/api/superadmin/company-team/retry-pending-invites', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const pending = sct.members.filter(m => m.mustChangePassword && !m.inviteEmailSent && m.status !== 'Inactive');
  if (!pending.length) {
    return res.json({ ok: true, total: 0, sentCount: 0, companyTeam: sct });
  }
  let sentCount = 0;
  let lastError = null;
  for (const m of pending) {
    const tempPwd = 'Fit@' + crypto.randomInt(100000, 999999);
    const staffUser = (db.staff || []).find(u => u.id === m.staffId || u.teamMemberId === m.id);
    if (staffUser) {
      staffUser.mpinHash = bcrypt.hashSync(tempPwd, 10);
      staffUser.mustChangePassword = true;
    }
    m.tempPasswordIssuedAt = new Date().toISOString();
    const r = await sendCompanyTeamCredentialEmail(db, m, tempPwd, { isResend: true, actorEmail: req.user?.email || 'Superadmin' })
      .catch(err => ({ sent: false, reason: err?.message || 'EMAIL_FAILED' }));
    if (r?.sent) {
      m.inviteEmailSent = true;
      m.inviteEmailError = null;
      m.inviteEmailVia = r.via || r.channel || null;
      sentCount++;
    } else {
      m.inviteEmailSent = false;
      m.inviteEmailError = r?.reason || 'SMTP_FAILED';
      lastError = m.inviteEmailError;
    }
  }
  if (sentCount > 0) {
    sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `auto-sent ${sentCount} pending team invite email(s)`, time: 'Just now' });
  }
  writeDb(db);
  await flushPersistence();
  io.to('superadmin').emit('company_team_updated', { action: 'retry_pending', companyTeam: sct });
  res.json({ ok: true, total: pending.length, sentCount, lastError, companyTeam: sct });
});

app.get('/api/superadmin/smtp-settings', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({ ok: true, smtpSettings: getSafeSmtpSettings(db) });
});

app.put('/api/superadmin/smtp-settings', authMiddleware, requireSuperadmin, async (req, res) => {
  const b = req.body || {};
  const provider = ['auto', 'brevo', 'resend', 'custom_smtp'].includes(b.provider) ? b.provider : 'auto';
  const db = readDb();
  const prev = db.smtpSettings && typeof db.smtpSettings === 'object' ? db.smtpSettings : {};
  db.smtpSettings = {
    provider,
    senderName: String(b.senderName || prev.senderName || 'FitLite.Pro').trim().slice(0, 60) || 'FitLite.Pro',
    senderEmail: String(b.senderEmail !== undefined ? b.senderEmail : (prev.senderEmail || '')).trim().toLowerCase(),
    host: String(b.host !== undefined ? b.host : (prev.host || 'smtp.gmail.com')).trim(),
    port: Number(b.port || prev.port || 465),
    user: String(b.user !== undefined ? b.user : (prev.user || '')).trim(),
    apiKey: b.apiKey ? String(b.apiKey).trim() : (prev.apiKey || ''),
    pass: b.pass ? String(b.pass) : (prev.pass || ''),
    updatedAt: new Date().toISOString()
  };
  writeDb(db);
  await flushPersistence();
  res.json({ ok: true, smtpSettings: getSafeSmtpSettings(db) });
});

app.post('/api/superadmin/smtp-settings/test', authMiddleware, requireSuperadmin, async (req, res) => {
  const to = String(req.body?.to || req.user?.email || '').trim().toLowerCase();
  if (!to.includes('@')) return res.status(400).json({ error: 'Valid recipient email required.' });
  const db = readDb();
  const result = await sendPlatformEmail({
    to,
    channel: 'customer',
    subject: 'FitLite.Pro Email Delivery Test Successful',
    html: buildFitLiteEmailHtml({
      badge: 'SMTP TEST',
      title: 'Email Automation Ready!',
      subtitle: 'Your FitLite.Pro Control Center email sender is live and ready to deliver team login credentials, restaurant invites, and OTP emails.',
      details: [['Recipient', to], ['Tested At IST', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]]
    }),
    text: `FitLite.Pro email test succeeded for ${to}.`
  });
  res.json({ ok: true, sent: Boolean(result?.sent), via: result?.via || result?.channel || null, reason: result?.reason || null, smtpSettings: getSafeSmtpSettings(db) });
});

app.delete('/api/superadmin/company-team/:id', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const idx = sct.members.findIndex(m => m.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Team member not found.' });
  const [removed] = sct.members.splice(idx, 1);
  if (req.user.role === 'PlatformTeam' && (removed.role === 'CEO' || removed.id === req.user.teamMemberId)) {
    return res.status(403).json({ error: 'Cannot remove CEO or your own active team account.' });
  }
  db.staff = (db.staff || []).filter(u => u.id !== removed.staffId && u.teamMemberId !== removed.id);
  sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `removed ${removed.name}`, time: 'Just now' });
  writeDb(db);
  await flushPersistence();
  io.to('superadmin').emit('company_team_updated', { action: 'removed', memberId: removed.id, companyTeam: sct });
  res.json({ ok: true, companyTeam: sct });
});

app.post('/api/superadmin/company-team/tasks', authMiddleware, requireSuperadmin, async (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 140);
  if (!title) return res.status(400).json({ error: 'Task title required.' });
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const task = {
    id: 'tsk_' + Date.now(),
    title,
    assignee: String(req.body?.assignee || 'Unassigned').trim(),
    priority: ['High', 'Medium', 'Normal'].includes(req.body?.priority) ? req.body.priority : 'Medium',
    status: 'Pending',
    createdAt: new Date().toISOString()
  };
  sct.tasks.unshift(task);
  sct.activities.unshift({ actor: req.user?.email || 'Superadmin', action: `assigned task to ${task.assignee}`, time: 'Just now' });
  writeDb(db);
  await flushPersistence();
  io.to('superadmin').emit('company_team_updated', { action: 'task_added', companyTeam: sct });
  res.status(201).json({ ok: true, task, companyTeam: sct });
});

app.patch('/api/superadmin/company-team/tasks/:id', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const sct = ensureCompanyTeamDb(db);
  const task = sct.tasks.find(t => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  task.status = ['Pending', 'In Progress', 'Done'].includes(req.body?.status)
    ? req.body.status
    : (task.status === 'Done' ? 'Pending' : (task.status === 'Pending' ? 'In Progress' : 'Done'));
  writeDb(db);
  await flushPersistence();
  io.to('superadmin').emit('company_team_updated', { action: 'task_updated', companyTeam: sct });
  res.json({ ok: true, task, companyTeam: sct });
});

// === RESTAURANT PERSONAL WHATSAPP QR LINK & AUTO BILL SEND (PAID PLANS) ===
app.get('/api/whatsapp/status', authMiddleware, (req, res) => {
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  const featCheck = ent.hasFeature(db, rest, 'whatsappConnect');
  res.json({ ok: true, lockedByPlan: !featCheck.allowed, minPlan: featCheck.minPlan || 'STARTER', ...waManager.getStatus(req.user.restId) });
});

app.post('/api/whatsapp/connect', authMiddleware, requireFeature('whatsappConnect'), async (req, res) => {
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const st = await waManager.connectRestaurantWhatsApp(req.user.restId, io, { force: Boolean(req.body?.force) });
  res.json({ ok: true, ...st });
});

app.post('/api/whatsapp/pairing-code', authMiddleware, requireFeature('whatsappConnect'), async (req, res) => {
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const r = await waManager.requestPairingCodeForRestaurant(req.user.restId, req.body?.phone, io);
  res.status(r.ok ? 200 : 400).json(r);
});

app.post('/api/whatsapp/disconnect', authMiddleware, async (req, res) => {
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const st = await waManager.disconnectRestaurantWhatsApp(req.user.restId, io);
  res.json({ ok: true, ...st });
});

app.post('/api/whatsapp/send-bill', authMiddleware, requireFeature('whatsappConnect'), async (req, res) => {
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const body = req.body || {};
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  let enrichedBillData = body.billData && typeof body.billData === 'object' ? { ...body.billData } : null;
  if (enrichedBillData && rest) {
    const planId = String(rest.subscription?.planId || rest.plan || 'FREE').toUpperCase();
    const feats = ent.getEffectiveFeatures ? ent.getEffectiveFeatures(rest) : {};
    enrichedBillData.restaurantName = enrichedBillData.restaurantName || rest.name || 'FitLite.Pos';
    enrichedBillData.address = enrichedBillData.address || rest.address || '';
    enrichedBillData.phone = enrichedBillData.phone || rest.mobile || '';
    enrichedBillData.gstin = enrichedBillData.gstin || rest.gstin || '';
    enrichedBillData.upiId = enrichedBillData.upiId || rest.upiId || '';
    enrichedBillData.billTheme = String(enrichedBillData.billTheme || rest.billTheme || 'minimal').trim();
    if (enrichedBillData.showPoweredBy === undefined) {
      enrichedBillData.showPoweredBy = planId === 'FREE' || !feats.removeBranding;
    }
  }
  const result = await waManager.sendBillViaWhatsApp(req.user.restId, { ...body, billData: enrichedBillData }, io);
  if (!result.ok) return res.status(result.code === 'WA_NOT_CONNECTED' ? 409 : 400).json(result);
  res.json(result);
});

app.post('/api/whatsapp/mock-scan', authMiddleware, (req, res) => {
  if (process.env.FITLITE_WA_TEST_MOCK !== '1') return res.status(404).json({ error: 'Not found' });
  if (!req.user?.restId || req.user.restId === 'PLATFORM') return res.status(403).json({ error: 'Restaurant account required' });
  const r = waManager.mockSimulateScan(req.user.restId, req.body?.phone, req.body?.pushName, io);
  res.status(r.ok ? 200 : 400).json(r);
});

/* [ANWAR_START] Project ANWAR — Modular Google Auth & 1-Click Google Drive Cloud Backup */
const { registerAnwarModule } = require('./anwar_google_module');
const anwarModule = registerAnwarModule({
  app,
  io,
  readDb,
  writeDb,
  flushPersistence,
  authMiddleware,
  requireSuperadmin,
  jwt,
  JWT_SECRET,
  issueSessionCookies,
  crypto,
  bcrypt,
  ent,
  defaultStoreConfig,
  buildDefaultTables,
  clearOwnerSupportPassword,
  purgeRestaurantData,
  evaluateLoginSecurityRisk,
  sendOfficialTemplateEmail,
  getIstDateStr
});
/* [ANWAR_END] */

// Global Express error handler so malformed JSON or unhandled route errors never crash the server
app.use((err, req, res, next) => {
  console.error('[FitLite.Pro Server Error]', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  const status = err?.status || 500;
  const safeMsg = (IS_PROD && status >= 500) ? 'Internal server error' : (err?.message || 'Internal server error');
  res.status(status).json({ error: safeMsg });
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

async function shutdownGracefully(signal) {
  console.log(`[FitLite.Pro] Received ${signal}, flushing persistence...`);
  try { await flushPersistence(); } catch (e) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdownGracefully('SIGTERM'));
process.on('SIGINT', () => shutdownGracefully('SIGINT'));

if (require.main === module) {
  initDbFromSupabase()
    .catch((err) => console.error('[FitLite.Pro] Persistence init warning:', err?.message || err))
    .finally(async () => {
      try {
        const bootDb = readDb();
        const mig = migrateShortRestaurantIds(bootDb);
        const relUpd = ensureLatestApkRelease(bootDb);
        if (mig.migratedCount > 0 || relUpd) {
          if (mig.migratedCount > 0) {
            console.log(`[FitLite.Pro] Migrated ${mig.migratedCount} restaurant ID(s) to 6-7 digit FL format:`, mig.mappings.map(m => `${m.oldId}->${m.newId}`).join(', '));
          }
          writeDb(bootDb);
          await flushPersistence().catch(() => {});
        }
      } catch (migErr) {
        console.error('[FitLite.Pro] Startup ID/Release migration warning:', migErr?.message || migErr);
      }
      processScheduledEmailCampaigns().catch(() => {});
      server.listen(PORT, '0.0.0.0', () => {
        console.log(`FitLite.Pro server running on http://localhost:${PORT} (Cashfree ${getCashfreeConfig().env.toUpperCase()})`);
        waManager.restoreRegisteredSessions(io);
      });
    });
}
module.exports = { app, server, processScheduledEmailCampaigns, sendOfficialTemplateEmail, migrateShortRestaurantIds, generateUniqueRestaurantId, resolveCanonicalRestId, ensureLatestApkRelease, /* [ANWAR_START] */ anwarModule /* [ANWAR_END] */ };
