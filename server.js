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
const { readDb, writeDb, initDbFromSupabase, flushPersistence, getPersistenceStatus, makeFourSeats } = require('./db');
const ent = require('./entitlements');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const server = http.createServer(app);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || false;
const io = new Server(server, { cors: { origin: ALLOWED_ORIGIN || '*' } });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex');

// Security Headers (Clickjacking, MIME-sniffing, Referrer)
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(cors(ALLOWED_ORIGIN ? { origin: ALLOWED_ORIGIN, credentials: true } : {}));
app.use(express.json({ limit: '5mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));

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
app.use(express.static(path.join(__dirname, 'public')));
app.get([
  '/superadmin', '/about', '/privacy-policy', '/refund-policy', '/terms-and-conditions',
  '/cookie-policy', '/data-policy', '/delivery-policy', '/contact', '/grievance',
  '/partner-support', '/faq', '/pricing', '/store/:slug'
], (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.tokenScope === 'CUSTOMER') {
      return res.status(403).json({ error: 'Customer accounts cannot access restaurant or admin endpoints.' });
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

function requireSuperadmin(req, res, next) {
  if (req.user.role !== 'Superadmin') return res.status(403).json({ error: 'Superadmin access required' });
  next();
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

// 1. Email Code Auth (Sender: patner@getfood.store)

// Email Verification Code Store (Sender: patner@getfood.store)
const emailOtpStore = new Map();
const SMTP_FROM = process.env.SMTP_FROM || 'patner@getfood.store';

app.post('/api/auth/send-code', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Valid email address is required' });
  }
  const code = String(crypto.randomInt(100000, 999999));
  emailOtpStore.set(email, { code, expiresAt: Date.now() + 10 * 60 * 1000 });
  if (getMailTransporter('partner')) {
    const sent = await sendPlatformEmail({
      to: email,
      channel: 'partner',
      subject: 'Your FitLite.Pro Login Verification Code',
      html: buildFitLiteEmailHtml({
        badge: 'LOGIN VERIFICATION',
        accent: '#ea580c',
        title: 'Verify Your Login Email',
        subtitle: 'Use the one-time verification code below to continue signing in to FitLite.Pro.',
        codeLabel: 'ONE-TIME VERIFICATION CODE',
        codeBox: code,
        details: [
          ['Email', email],
          ['Valid For', '10 minutes']
        ],
        footerNote: 'Do not share this code with anyone.'
      }),
      text: `Your 6-digit FitLite.Pro verification code is: ${code}. Valid for 10 minutes.`
    });
    if (!sent.sent) {
      return res.status(500).json({ error: `Failed to send verification email: ${sent.reason}` });
    }
  } else {
    console.log(`[FitLite Email OTP from ${SMTP_FROM}] ${email} -> ${code}`);
  }
  res.json({ ok: true, from: SMTP_FROM });
});

app.post('/api/auth/verify-code', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const lockKey = `${req.ip}:${email}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  const rec = emailOtpStore.get(email);
  if (!rec || Date.now() > rec.expiresAt || rec.code !== code) {
    recordLoginFail(lockKey);
    return res.status(401).json({ error: 'Invalid or expired verification code' });
  }
  emailOtpStore.delete(email);
  clearLoginFail(lockKey);
  const db = readDb();
  const user = db.staff.find(u => String(u.email || '').toLowerCase() === email) || {
    id: 'u-' + Date.now(), restId: db.restaurants[0]?.id || 'FL-101', name: email.split('@')[0], email, mobile: '', role: 'Restaurant Owner', status: 'Active'
  };
  if (user.status === 'On Hold') return res.status(403).json({ error: 'Account is On Hold' });
  const token = jwt.sign({ id: user.id, restId: user.restId, email, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, restId: user.restId, name: user.name, email, role: user.role } });
});


app.post('/api/auth/signup', (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '').trim();
  const mobile = String(req.body?.mobile || '').trim();
  if (!name || !email.includes('@') || password.length < 6) {
    return res.status(400).json({ error: 'Restaurant name, valid email, and password (min 6 chars) required.' });
  }
  const db = readDb();
  if (db.staff.find(u => String(u.email || '').toLowerCase() === email)) {
    return res.status(409).json({ error: 'Email already registered.' });
  }
  const restId = 'FL-' + (101 + db.restaurants.length);
  const now = new Date().toISOString();
  const newRest = {
    id: restId, name, city: 'Pune', address: '', mapsLink: '', mobile, email, gstin: '', upiId: '', logoDataUrl: '',
    kycStatus: 'Pending', status: 'Active', billingType: 'Prepaid', payStatus: 'Paid', dueAmount: 0,
    subscription: { planId: 'FREE', status: 'ACTIVE', billingCycle: 'monthly', activatedAt: now, expiresAt: null, graceUntil: null },
    usage: { completedVisits: 0, reservedVisits: 0, cycleStart: now.slice(0, 10) },
    customLimits: {}, restrictions: {}, overrides: {}, activeAddons: [], taxMode: 'GST_5', customGstRate: 5, billTheme: 'minimal',
    menu: [], tables: { T1: { label: 'Table 1', seats: makeFourSeats() }, T2: { label: 'Table 2', seats: makeFourSeats() }, T3: { label: 'Table 3', seats: makeFourSeats() } },
    waitlist: [], billHistory: []
  };
  const owner = {
    id: 'u-' + Date.now(), restId, name: name + ' Owner', email, mobile,
    mpinHash: bcrypt.hashSync(password, 10), role: 'Restaurant Owner', salary: 0, daysPresent: 0, leaves: 0, inTime: '—', outTime: '—', onDuty: false, status: 'Active'
  };
  db.restaurants.unshift(newRest);
  db.staff.push(owner);
  writeDb(db);
  const appUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  sendPlatformEmail({
    to: email,
    channel: 'customer',
    subject: `Welcome to FitLite.Pro — ${name} is Live!`,
    html: buildFitLiteEmailHtml({
      badge: 'WELCOME ABOARD',
      accent: '#10b981',
      title: `Welcome to FitLite.Pro, ${name}!`,
      subtitle: 'Your restaurant POS & online storefront account is active on the Free Forever plan.',
      details: [
        ['Restaurant', name],
        ['Outlet ID', restId],
        ['Registered Email', email],
        ['Current Plan', 'Free Forever (₹0, No Expiry)']
      ],
      ctaText: 'Open FitLite.Pro POS',
      ctaUrl: appUrl
    }),
    text: `Welcome to FitLite.Pro! Your restaurant ${name} (${restId}) is ready on the Free Forever plan. Login at ${appUrl}`
  }).catch(() => {});
  const token = jwt.sign({ id: owner.id, restId, email, role: owner.role, name: owner.name }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ ok: true, token, user: { id: owner.id, restId, name: owner.name, email, role: owner.role } });
});

app.post('/api/auth/login', (req, res) => {
  const cleanMob = String(req.body?.email || req.body?.mobile || '').trim().toLowerCase();
  const cleanPin = String(req.body?.password || req.body?.mpin || '').trim();
  const lockKey = `${req.ip}:${cleanMob}`;
  const lock = checkLoginLock(lockKey);
  if (lock.locked) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` });
  }
  if (!cleanMob || cleanPin.length < 4) {
    recordLoginFail(lockKey);
    return res.status(400).json({ error: 'Valid mobile and 4-6 digit MPIN required' });
  }
  const db = readDb();
  const user = db.staff.find(u => String(u.email || '').toLowerCase() === cleanMob || u.mobile === cleanMob);
  if (!user || !bcrypt.compareSync(cleanPin, user.mpinHash)) {
    recordLoginFail(lockKey);
    return res.status(401).json({ error: 'Invalid mobile or MPIN' });
  }
  if (user.status === 'On Hold') return res.status(403).json({ error: 'Account is On Hold' });
  clearLoginFail(lockKey);

  if (user.mustChangePassword) {
    const tempToken = jwt.sign({ id: user.id, restId: user.restId, role: user.role, forceReset: true }, JWT_SECRET, { expiresIn: '15m' });
    const restObj = (db.restaurants || []).find(r => r.id === user.restId);
    return res.json({
      ok: true,
      mustChangePassword: true,
      tempToken,
      email: user.email || '',
      name: user.name || '',
      restaurantName: restObj?.name || ''
    });
  }

  let activePlanId = 'FREE';
  if (user.restId !== 'PLATFORM') {
    const rest = db.restaurants.find(r => r.id === user.restId);
    if (rest && (rest.status === 'Banned' || rest.status === 'Suspended')) {
      return res.status(403).json({ error: 'Restaurant account is suspended/banned' });
    }
    if (rest) {
      const sub = ent.resolveActiveSubscription(rest);
      activePlanId = sub.planId || 'FREE';
      if (user.role === 'CA' && !ent.hasFeature(db, rest, 'caAccess').allowed) {
        return res.status(403).json({ error: 'CA login requires Growth, Pro Hotel, or Enterprise plan.' });
      }
      if (['Counter Manager', 'Waiter', 'Staff'].includes(user.role) && !ent.hasFeature(db, rest, 'staffManagement').allowed) {
        return res.status(403).json({ error: 'Staff login requires Starter plan or higher.' });
      }
      writeDb(db);
    }
  }
  const token = jwt.sign({ id: user.id, restId: user.restId, email: user.email || '', mobile: user.mobile || '', role: user.role, name: user.name, plan: activePlanId }, JWT_SECRET, { expiresIn: '7d' });
  const restObj = user.restId !== 'PLATFORM' ? (db.restaurants || []).find(r => r.id === user.restId) : null;
  res.json({
    token,
    user: { id: user.id, restId: user.restId, name: user.name, email: user.email || '', mobile: user.mobile || '', role: user.role },
    restaurant: restObj ? {
      id: restObj.id,
      name: restObj.name,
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

// 2. Tenant State + Computed Entitlements
app.get('/api/state', authMiddleware, (req, res) => {
  const db = readDb();
  if (req.user.role === 'Superadmin') {
    const mergedTkt = getCombinedSupportTickets(db);
    return res.json({
      restaurants: db.restaurants,
      globalFeatures: db.globalFeatures,
      companyPayment: db.companyPayment,
      paymentRequests: db.paymentRequests,
      receipts: db.receipts,
      auditLogs: db.auditLogs,
      supportTickets: mergedTkt
    });
  }
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found for this account' });
  ent.resolveActiveSubscription(rest);
  writeDb(db);
  const limits = ent.getEffectiveLimits(db, rest);
  const catalog = ent.getPlanCatalog(db);
  res.json({
    restaurant: rest,
    limits,
    plansCatalog: catalog,
    addonsCatalog: ent.ADDONS,
    globalFeatures: db.globalFeatures,
    companyPayment: db.companyPayment,
    paymentRequests: db.paymentRequests.filter(p => p.restId === rest.id),
    receipts: db.receipts.filter(r => r.restId === rest.id),
    notifications: db.notifications.filter(n => n.restId === rest.id),
    supportTickets: (db.supportTickets || []).filter(t => t.restId === rest.id)
  });
});

// 3. Protected Orders & Visit Reservation
app.post('/api/orders/add', authMiddleware, requireFeature('counterPos'), (req, res) => {
  const { tableKey, seatIdx, item, source } = req.body;
  const db = req.db;
  const rest = req.rest;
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

  writeDb(db);
  io.emit('state:updated', { restId: rest.id, tableKey, seatIdx });
  res.json({ ok: true, seat, warningLevel: visitCheck.warningLevel });
});

// 4. Settle Bill (Cash & Counter UPI only; never interrupts active sessions)
app.post('/api/bills/settle', authMiddleware, (req, res) => {
  const { tableKey, seatIdx, method, grandTotal, taxLabel, duration } = req.body;
  if (!['Cash', 'Counter UPI', 'Cashfree'].includes(method)) {
    return res.status(400).json({ error: 'Allowed methods: Cash, Counter UPI, Cashfree.' });
  }
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  const tbl = rest?.tables?.[tableKey];
  const seat = tbl?.seats?.[seatIdx];
  if (!seat || seat.items.length === 0) return res.status(400).json({ error: 'No items to settle' });

  ent.completeVisit(rest, seat);
  const now = new Date();
  const bill = {
    id: 'INV-' + (1049 + rest.billHistory.length),
    date: now.toISOString().slice(0, 10),
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    table: `${tbl.label} • ${seat.guest}`,
    duration: duration || '30 min',
    method,
    taxLabel,
    total: Number(grandTotal),
    items: seat.items
  };
  rest.billHistory.unshift(bill);
  seat.items = [];
  seat.discount = 0;
  if (tableKey !== 'ONLINE') seat.guest = `Seat ${seat.seatNo}`;
  writeDb(db);
  io.emit('state:updated', { restId: rest.id, tableKey, seatIdx });
  res.json({ ok: true, bill });
});

// 5. CSV Export (Growth+ Feature)
app.get('/api/history/export.csv', authMiddleware, requireFeature('csvExport'), (req, res) => {
  const rest = req.rest;
  const header = 'Bill ID,Date,Time,Table/Seat,Duration,Payment Method,Tax,Total (INR)\n';
  const csv = header + rest.billHistory.map(r =>
    `${r.id},${r.date},${r.time},"${r.table}",${r.duration},${r.method},${r.taxLabel},${r.total.toFixed(2)}`
  ).join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="fitlite-sales.csv"');
  res.send(csv);
});

// 6. Manual Subscription Payment Submission (Pending Verification)
app.post('/api/subscriptions/pay', authMiddleware, (req, res) => {
  const db = readDb();
  const result = ent.submitPaymentRequest(db, req.user.restId, req.body);
  if (!result.ok) return res.status(400).json(result);
  writeDb(db);
  res.json(result);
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
  if (rest) io.emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'payment_approved' });
  if (rest && rest.email && rest.email.includes('@')) {
    const appUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    sendPlatformEmail({
      to: rest.email,
      channel: 'partner',
      subject: `FitLite.Pro — Payment Approved & ${reqObj.targetId} Plan Activated!`,
      html: buildFitLiteEmailHtml({
        badge: 'SUBSCRIPTION ACTIVE',
        accent: '#059669',
        title: `${reqObj.targetId} Plan Activated!`,
        subtitle: `Thank you! Your payment for ${rest.name} has been verified and approved.`,
        details: [
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['Activated Plan', `${reqObj.targetId} (${reqObj.billingCycle || 'monthly'})`],
          ['Amount Paid', `₹${reqObj.amount}`],
          ['UTR Reference', reqObj.utr || '—']
        ],
        ctaText: 'Open Restaurant Dashboard',
        ctaUrl: appUrl
      }),
      text: `Payment approved for ${rest.name}. Plan ${reqObj.targetId} is now active.`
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
  if (rejRest && rejRest.email && rejRest.email.includes('@')) {
    const appUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    sendPlatformEmail({
      to: rejRest.email,
      channel: 'partner',
      subject: `FitLite.Pro — Subscription Payment Verification Update`,
      html: buildFitLiteEmailHtml({
        badge: 'PAYMENT UPDATE',
        accent: '#dc2626',
        title: 'Payment Verification Declined',
        subtitle: `We could not match your payment submission for ${rejRest.name}. Please review and resubmit with a valid UTR.`,
        details: [
          ['Restaurant', `${rejRest.name} (${rejRest.id})`],
          ['Amount', `₹${reqObj.amount}`],
          ['UTR Submitted', reqObj.utr || '—'],
          ['Reason', reqObj.adminNote || 'UTR not matched in bank statement']
        ],
        ctaText: 'Resubmit Payment',
        ctaUrl: appUrl
      }),
      text: `Payment verification declined for UTR ${reqObj.utr}. Contact Smartadstech.digital@gmail.com.`
    }).catch(() => {});
  }
  res.json(result);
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
  const db = readDb();
  if (cleanEmail && (db.staff || []).some(u => String(u.email || '').toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'An account with this owner email already exists.' });
  }
  if ((db.staff || []).some(u => String(u.mobile || '').replace(/\D/g, '') === cleanMobile)) {
    return res.status(409).json({ error: 'An account with this owner mobile already exists.' });
  }
  const restId = 'FL-' + (101 + db.restaurants.length);
  const reqPlan = String(planId || plan || 'FREE').toUpperCase();
  const chosenPlan = ent.PLANS[reqPlan] ? reqPlan : 'FREE';
  const now = new Date();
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
    gstin: String(gstin || 'KYC-PENDING').trim(),
    upiId: '',
    logoDataUrl: '',
    kycStatus: gstin && gstin !== 'KYC-PENDING' ? 'Verified' : 'Pending',
    status: status || 'Active',
    billingType: 'Prepaid',
    payStatus: chosenPlan === 'FREE' ? 'Free' : 'Paid',
    dueAmount: 0,
    plan: chosenPlan,
    subscription: {
      planId: chosenPlan,
      status: 'ACTIVE',
      billingCycle: 'monthly',
      activatedAt: now.toISOString(),
      expiresAt: chosenPlan === 'FREE' ? null : exp.toISOString(),
      graceUntil: null
    },
    usage: { completedVisits: 0, reservedVisits: 0, cycleStart: now.toISOString().slice(0, 10) },
    customLimits: {},
    restrictions: restrictions && typeof restrictions === 'object' ? restrictions : {},
    overrides: overrides && typeof overrides === 'object' ? overrides : {},
    activeAddons: [],
    taxMode: 'GST_5',
    customGstRate: 5,
    billTheme: 'minimal',
    menu: [],
    tables: {
      T1: { label: 'Table 1', seats: makeFourSeats() },
      T2: { label: 'Table 2', seats: makeFourSeats() },
      T3: { label: 'Table 3', seats: makeFourSeats() },
      ONLINE: { label: 'Online Orders', seats: [{ seatNo: 1, guest: 'Order #101', items: [], discount: 0, visitReserved: false, visitCompleted: false }] }
    },
    waitlist: [],
    billHistory: []
  };
  db.restaurants.unshift(newRest);
  db.staff.push({
    id: 'u-' + Date.now(),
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
    status: 'Active'
  });
  db.auditLogs.unshift({ time: now.toISOString(), actor: 'Superadmin', action: `Created outlet ${newRest.name} (${restId}) on ${chosenPlan}` });
  writeDb(db);
  if (cleanEmail) {
    const appUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    sendPlatformEmail({
      to: cleanEmail,
      channel: 'partner',
      subject: `Welcome to FitLite.Pro — ${newRest.name} Account Ready`,
      text: `Your FitLite.Pro outlet ${newRest.name} (${restId}) is active on ${chosenPlan}.\nLogin URL: ${appUrl}\nEmail: ${cleanEmail}\nMobile: ${newRest.mobile}\nPassword: ${cleanMpin}`,
      html: buildFitLiteEmailHtml({
        badge: 'OUTLET ONBOARDED',
        accent: '#ea580c',
        title: `Your FitLite.Pro Outlet is Live!`,
        subtitle: `${newRest.name} (${restId}) has been created and activated on the ${chosenPlan} plan.`,
        codeLabel: 'LOGIN PASSWORD / MPIN',
        codeBox: cleanMpin,
        details: [
          ['Outlet Name', `${newRest.name} (${restId})`],
          ['Active Plan', chosenPlan],
          ['Login Email', cleanEmail],
          ['Registered Mobile', `+91 ${newRest.mobile}`]
        ],
        ctaText: 'Login to POS Dashboard',
        ctaUrl: appUrl,
        footerNote: 'Please keep your login password confidential.'
      })
    }).catch(() => {});
  }
  res.json({ ok: true, restaurant: newRest, credentials: { email: cleanEmail, mobile: newRest.mobile, password: cleanMpin } });
});

app.put('/api/superadmin/global-features', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  db.globalFeatures = { ...db.globalFeatures, ...req.body };
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: 'Superadmin', action: `Updated global features: ${JSON.stringify(db.globalFeatures)}` });
  writeDb(db);
  res.json({ ok: true, globalFeatures: db.globalFeatures });
});

app.put('/api/superadmin/company-payment', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const b = req.body || {};
  db.companyPayment = {
    name: String(b.name || db.companyPayment?.name || 'FitLite.Pro').trim(),
    upiId: String(b.upiId ?? db.companyPayment?.upiId ?? '').trim()
  };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: req.user?.email || 'Superadmin', action: `Updated Company UPI (${db.companyPayment.upiId || 'Cleared'})` });
  writeDb(db);
  res.json({ ok: true, companyPayment: db.companyPayment });
});


// 8. Public Legal, Support & Grievance Endpoints
app.get('/api/public/legal', (req, res) => {
  const db = readDb();
  res.json({ ok: true, legalSettings: db.legalSettings || {} });
});

app.post('/api/public/support', (req, res) => {
  const { kind, name, mobile, email, restaurantName, category, subject, message, privacyAccepted } = req.body || {};
  if (!name || !email || !message || !privacyAccepted) {
    return res.status(400).json({ ok: false, error: 'Name, email, message, and privacy acknowledgement are required.' });
  }
  const db = readDb();
  if (!Array.isArray(db.supportSubmissions)) db.supportSubmissions = [];
  if (!Array.isArray(db.grievances)) db.grievances = [];
  const isGrievance = kind === 'grievance' || category === 'Complaint or Grievance';
  const refId = (isGrievance ? 'GRV-' : 'SUP-') + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + Math.floor(1000 + Math.random() * 9000);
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
  if (email && email.includes('@')) {
    sendPlatformEmail({
      to: email,
      channel: 'customer',
      subject: `[FitLite.Pro Support] Ticket Received — ${entry.refId}`,
      html: buildFitLiteEmailHtml({
        badge: isGrievance ? 'GRIEVANCE ACKNOWLEDGED' : 'SUPPORT TICKET',
        accent: '#0f172a',
        title: 'We Have Received Your Request',
        subtitle: isGrievance ? 'Your grievance has been logged under our 48-hour acknowledgement SLA.' : 'Our support team has received your enquiry and will respond shortly.',
        codeLabel: 'REFERENCE ID',
        codeBox: entry.refId,
        details: [
          ['Category', entry.category],
          ['Subject', entry.subject || entry.category],
          ['Restaurant', entry.restaurantName || entry.name],
          ['Status', entry.status]
        ]
      }),
      text: `Support ticket ${entry.refId} received: ${entry.subject || entry.category}`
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
  io.emit('support_ticket_updated', { type: 'public_support', refId: entry.refId });
  res.json({ ok: true, refId, entry });
});

function getCombinedSupportTickets(db) {
  const base = Array.isArray(db.supportTickets) ? [...db.supportTickets] : [];
  const pubItems = [...(db.supportSubmissions || []), ...(db.grievances || [])];
  pubItems.forEach((p) => {
    if (!base.some(t => t.id === p.refId)) {
      base.push({
        id: p.refId,
        restId: 'PUBLIC',
        restaurant: p.restaurantName || p.name || 'Public / Website',
        mobile: p.mobile || '',
        email: p.email || '',
        subject: p.subject || p.category || 'Support Request',
        category: p.category || 'General Enquiry',
        priority: 'Normal',
        status: (p.status === 'Closed' || p.status === 'Resolved') ? 'Closed' : 'Open',
        time: p.createdAt ? new Date(p.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'Just now',
        createdAt: p.createdAt || new Date().toISOString(),
        messages: [
          { sender: 'Restaurant', text: p.message || '', time: p.createdAt ? new Date(p.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '' },
          ...((p.timeline || []).map(tl => ({ sender: tl.actor || 'System', text: tl.note || tl.status, time: tl.time || '' })))
        ]
      });
    }
  });
  return base.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

// Authenticated Restaurant <-> Superadmin Support Tickets
app.get('/api/support/tickets', authMiddleware, (req, res) => {
  const db = readDb();
  if (req.user.role === 'Superadmin') {
    return res.json({ ok: true, tickets: getCombinedSupportTickets(db) });
  }
  const restTickets = (db.supportTickets || []).filter(t => t.restId === req.user.restId);
  res.json({ ok: true, tickets: restTickets });
});

app.post('/api/support/tickets', authMiddleware, (req, res) => {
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
  const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const id = 'TKT-' + (1001 + db.supportTickets.length + Math.floor(Math.random() * 90));
  const ticket = {
    id,
    restId: req.user.restId || rest?.id || 'PLATFORM',
    restaurant: String(b.restaurant || rest?.name || req.user.name || 'Restaurant').trim(),
    mobile: String(b.mobile || rest?.mobile || req.user.mobile || '').trim(),
    email: String(rest?.email || req.user.email || '').trim(),
    subject,
    category: String(b.category || 'Technical Issue').trim(),
    priority: String(b.priority || 'Normal').trim(),
    status: 'Open',
    time: timeStr,
    createdAt: nowIso,
    messages: [{ sender: 'Restaurant', text: message, time: timeStr }]
  };
  db.supportTickets.unshift(ticket);
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: nowIso, actor: ticket.restaurant, action: `Raised Support Ticket ${ticket.id}: ${ticket.subject}` });
  writeDb(db);
  io.emit('support_ticket_updated', { action: 'created', ticket });

  const ownerEmail = ticket.email;
  if (ownerEmail && ownerEmail.includes('@')) {
    sendPlatformEmail({
      to: ownerEmail,
      channel: 'partner',
      subject: `[FitLite.Pro] Ticket ${ticket.id} Received — ${ticket.subject}`,
      html: buildFitLiteEmailHtml({
        badge: 'SUPPORT TICKET CREATED',
        accent: '#ea580c',
        title: `Ticket ${ticket.id} Logged`,
        subtitle: `Hi ${ticket.restaurant}, our technical & billing team has received your ticket.`,
        codeLabel: 'TICKET ID',
        codeBox: ticket.id,
        bodyHtml: escapeHtmlEmail(message),
        details: [
          ['Subject', ticket.subject],
          ['Category', ticket.category],
          ['Priority', ticket.priority],
          ['Status', 'Open']
        ]
      }),
      text: `Ticket ${ticket.id} received: ${ticket.subject}`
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

app.post('/api/support/tickets/:id/reply', authMiddleware, (req, res) => {
  const txt = String(req.body?.text || req.body?.message || '').trim();
  if (!txt) return res.status(400).json({ ok: false, error: 'Reply message is required.' });
  const db = readDb();
  const tid = String(req.params.id || '').trim();
  const ticket = (db.supportTickets || []).find(t => t.id === tid);
  const isSa = req.user.role === 'Superadmin';
  if (!ticket) {
    // Also support replying to GRV-/SUP- public submissions
    const pub = (db.grievances || []).find(g => g.refId === tid) || (db.supportSubmissions || []).find(s => s.refId === tid);
    if (!pub) return res.status(404).json({ ok: false, error: 'Support ticket not found.' });
    if (!isSa) return res.status(403).json({ ok: false, error: 'Forbidden' });
    pub.updatedAt = new Date().toISOString();
    if (!Array.isArray(pub.timeline)) pub.timeline = [];
    pub.timeline.push({ time: pub.updatedAt, actor: 'Superadmin', status: pub.status, note: txt });
    writeDb(db);
    io.emit('support_ticket_updated', { action: 'replied', ticketId: tid });
    if (pub.email && pub.email.includes('@')) {
      sendPlatformEmail({
        to: pub.email,
        channel: 'customer',
        subject: `[FitLite.Pro Support] Reply on ${tid}`,
        html: buildFitLiteEmailHtml({
          badge: 'SUPPORT REPLY',
          accent: '#2563eb',
          title: `Update on ${tid}`,
          subtitle: 'Superadmin team replied to your support request:',
          bodyHtml: escapeHtmlEmail(txt)
        }),
        text: `Reply on ${tid}: ${txt}`
      }).catch(() => {});
    }
    return res.json({ ok: true, ticketId: tid });
  }
  if (!isSa && ticket.restId !== req.user.restId) {
    return res.status(403).json({ ok: false, error: 'Cannot reply to another restaurant ticket.' });
  }
  const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  ticket.messages = ticket.messages || [];
  ticket.messages.push({ sender: isSa ? 'Superadmin' : 'Restaurant', text: txt, time: timeStr });
  if (isSa && ticket.status === 'Closed') ticket.status = 'Open';
  ticket.updatedAt = new Date().toISOString();
  writeDb(db);
  io.emit('support_ticket_updated', { action: 'replied', ticket });

  if (isSa && ticket.email && ticket.email.includes('@')) {
    sendPlatformEmail({
      to: ticket.email,
      channel: 'partner',
      subject: `[FitLite.Pro Support] Reply on Ticket ${ticket.id} — ${ticket.subject}`,
      html: buildFitLiteEmailHtml({
        badge: 'SUPPORT TEAM REPLY',
        accent: '#10b981',
        title: `New Reply on ${ticket.id}`,
        subtitle: `Superadmin responded to "${ticket.subject}":`,
        bodyHtml: escapeHtmlEmail(txt),
        details: [
          ['Ticket ID', ticket.id],
          ['Status', ticket.status]
        ]
      }),
      text: `Reply on ${ticket.id}: ${txt}`
    }).catch(() => {});
  }
  res.json({ ok: true, ticket });
});

app.patch('/api/superadmin/tickets/:id/status', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const tid = String(req.params.id || '').trim();
  const nextStatus = req.body?.status === 'Closed' ? 'Closed' : 'Open';
  const ticket = (db.supportTickets || []).find(t => t.id === tid);
  if (!ticket) {
    const pub = (db.grievances || []).find(g => g.refId === tid) || (db.supportSubmissions || []).find(s => s.refId === tid);
    if (!pub) return res.status(404).json({ ok: false, error: 'Ticket not found.' });
    pub.status = nextStatus === 'Closed' ? 'Resolved' : 'Open';
    pub.updatedAt = new Date().toISOString();
    writeDb(db);
    io.emit('support_ticket_updated', { action: 'status', ticketId: tid, status: nextStatus });
    return res.json({ ok: true, status: nextStatus });
  }
  ticket.status = nextStatus;
  ticket.updatedAt = new Date().toISOString();
  writeDb(db);
  io.emit('support_ticket_updated', { action: 'status', ticket });
  res.json({ ok: true, ticket });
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

app.put('/api/superadmin/legal', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const prev = db.legalSettings || {};
  const next = { ...prev, ...(req.body || {}) };
  if (!Array.isArray(next.policyHistory)) next.policyHistory = prev.policyHistory || [];
  next.policyHistory.unshift({
    version: next.policyVersion || 'v1.0-draft',
    date: new Date().toISOString().slice(0, 10),
    note: req.body?.changeNote || 'Updated legal & business settings by Superadmin'
  });
  db.legalSettings = next;
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: 'Superadmin', action: `Updated Legal & Business Settings (${next.policyVersion})` });
  writeDb(db);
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

app.post('/api/payments/cashfree/order', authMiddleware, async (req, res) => {
  const amountInr = Number(req.body?.amount || 0);
  const { planId, billingCycle, customerName, customerEmail, customerPhone } = req.body || {};
  if (!amountInr || amountInr <= 0) return res.status(400).json({ error: 'Valid amount required' });

  const cf = getCashfreeConfig();
  const cfConfigured = !!(cf.appId && cf.secretKey);
  const orderId = 'cf_ord_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  if (!cf.appId || !cf.secretKey) {
    return res.json({
      ok: true,
      mode: 'test_stub',
      orderId,
      paymentSessionId: 'session_stub_' + Date.now(),
      amount: Number(amountInr.toFixed(2)),
      currency: 'INR',
      env: cf.env
    });
  }

  try {
    const db = readDb();
    const rest = db.restaurants.find(r => r.id === req.user.restId);
    const cleanPhone = String(customerPhone || rest?.mobile || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999';
    const cleanEmail = String(customerEmail || rest?.email || req.user.email || 'customer@getfood.store').trim();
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
          return_url: `${origin}/?cf_order_id={order_id}&planId=${encodeURIComponent(planId || '')}&billingCycle=${encodeURIComponent(billingCycle || 'monthly')}`,
          notify_url: `${origin}/api/webhooks/cashfree`
        },
        order_note: planId ? `FitLite.Pro ${planId} (${billingCycle || 'monthly'})` : 'FitLite.Pro Payment',
        order_tags: {
          restId: String(req.user.restId || ''),
          planId: String(planId || ''),
          billingCycle: String(billingCycle || 'monthly')
        }
      })
    });

    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data.message || 'Cashfree order creation failed' });

    res.json({
      ok: true,
      orderId: data.order_id,
      cfOrderId: data.cf_order_id,
      paymentSessionId: data.payment_session_id,
      amount: data.order_amount,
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

  const cf = getCashfreeConfig();
  const cfConfigured = !!(cf.appId && cf.secretKey);
  let orderStatus = 'PAID';

  if (cf.appId && cf.secretKey && !String(orderId).startsWith('cf_ord_stub_')) {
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
      if (orderStatus !== 'PAID') {
        return res.status(400).json({ error: `Payment not completed (status: ${orderStatus})`, orderStatus });
      }
    } catch (err) {
      return res.status(500).json({ error: 'Cashfree verification connection error' });
    }
  }

  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (rest && planId && ent.PLANS[planId]) {
    const now = new Date();
    const exp = new Date(now);
    if (billingCycle === 'yearly') exp.setFullYear(exp.getFullYear() + 1);
    else exp.setMonth(exp.getMonth() + 1);
    rest.plan = planId;
    rest.subscription = {
      planId,
      status: 'ACTIVE',
      billingCycle: billingCycle || 'monthly',
      activatedAt: now.toISOString(),
      expiresAt: planId === 'FREE' ? null : exp.toISOString(),
      graceUntil: null,
      paymentGateway: 'Cashfree',
      lastOrderId: orderId
    };
    db.auditLogs.unshift({
      time: now.toISOString(),
      actor: req.user.email || 'Owner',
      action: `Cashfree verified ${planId} (${orderId})`
    });
    writeDb(db);
    io.emit('restaurant_updated', { restId: rest.id, planId, source: 'cashfree_verify' });
  }
  res.json({ ok: true, orderId, orderStatus, gateway: 'Cashfree', planId: planId || null });
});

app.post('/api/webhooks/cashfree', (req, res) => {
  const cf = getCashfreeConfig();
  const cfConfigured = !!(cf.appId && cf.secretKey);
  const whSecret = (process.env.CASHFREE_WEBHOOK_SECRET || cf.secretKey || '').trim();
  const sig = req.headers['x-webhook-signature'] || '';
  const ts = req.headers['x-webhook-timestamp'] || '';
  if (whSecret && sig && ts) {
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const expected = crypto.createHmac('sha256', whSecret).update(ts + rawBody).digest('base64');
    if (expected !== sig) return res.status(400).json({ error: 'Invalid Cashfree webhook signature' });
  }
  const eventType = req.body?.type || '';
  if (eventType === 'PAYMENT_SUCCESS_WEBHOOK') {
    const orderData = req.body?.data?.order || {};
    const tags = orderData.order_tags || {};
    if (tags.restId && tags.planId && ent.PLANS[tags.planId]) {
      const db = readDb();
      const rest = db.restaurants.find(r => r.id === tags.restId);
      if (rest) {
        const now = new Date();
        const exp = new Date(now);
        if (tags.billingCycle === 'yearly') exp.setFullYear(exp.getFullYear() + 1);
        else exp.setMonth(exp.getMonth() + 1);
        rest.plan = tags.planId;
        rest.subscription = {
          planId: tags.planId,
          status: 'ACTIVE',
          billingCycle: tags.billingCycle || 'monthly',
          activatedAt: now.toISOString(),
          expiresAt: tags.planId === 'FREE' ? null : exp.toISOString(),
          graceUntil: null,
          paymentGateway: 'Cashfree',
          lastOrderId: orderData.order_id
        };
        db.auditLogs.unshift({
          time: now.toISOString(),
          actor: 'Cashfree Webhook',
          action: `Cashfree webhook activated ${tags.planId} (${orderData.order_id || ''})`
        });
        writeDb(db);
        io.emit('restaurant_updated', { restId: rest.id, planId: tags.planId, source: 'cashfree_webhook' });
      }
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
  if (rawHost.endsWith('.localhost')) {
    const sub = rawHost.slice(0, -'.localhost'.length);
    return sub && !sub.includes('.') ? sub : '';
  }
  return '';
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
    storeUrl: `https://${rest.slug}.pos.getfood.store`,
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

// Socket.IO tenant room join
io.on('connection', (socket) => {
  socket.on('join_restaurant', (restId) => {
    if (restId && typeof restId === 'string') socket.join(`rest_${restId}`);
  });
});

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

// Preserve existing Dine-In Table QR Ordering (No mandatory customer registration)
app.post('/api/public/qr-order', (req, res) => {
  const { restId, slug, tableKey, seatIdx, items, guestName } = req.body || {};
  const db = readDb();
  const rest = db.restaurants.find(r => (restId && r.id === restId) || (slug && r.slug === normalizeSlug(slug)));
  if (!rest || rest.status !== 'Active') return res.status(404).json({ error: 'Restaurant not available' });
  const table = rest.tables?.[tableKey || 'T1'];
  if (!table) return res.status(400).json({ error: 'Invalid table' });
  const seat = table.seats?.[Number(seatIdx || 0)];
  if (!seat) return res.status(400).json({ error: 'Invalid seat' });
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
  if (guestName) seat.guest = String(guestName).slice(0, 40);
  writeDb(db);
  io.to(`rest_${rest.id}`).emit('dinein_qr_order', { restId: rest.id, tableKey: tableKey || 'T1', seatIdx: Number(seatIdx || 0), added });
  res.json({ ok: true, tableKey: tableKey || 'T1', seatIdx: Number(seatIdx || 0), added });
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
    storeUrl: `https://${rest.slug}.pos.getfood.store`,
    storeConfig: rest.storeConfig,
    menu: rest.menu
  });
});

app.put('/api/store/config', authMiddleware, requireFeature('onlineOrdering'), (req, res) => {
  const db = req.db;
  const rest = req.rest;
  const body = req.body || {};

  if (body.slug !== undefined && normalizeSlug(body.slug) !== rest.slug) {
    const check = validateStoreSlug(body.slug, db, rest.id);
    if (!check.ok) return res.status(400).json({ error: check.error });
    rest.slug = check.slug;
  }

  const sc = rest.storeConfig || {};
  const strFields = ['storeName', 'description', 'logoUrl', 'coverImageUrl', 'openTime', 'closeTime', 'contactPhone', 'contactEmail', 'address'];
  strFields.forEach(k => {
    if (body[k] !== undefined) sc[k] = String(body[k]).trim().slice(0, 500);
  });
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
  writeDb(db);
  res.json({ ok: true, slug: rest.slug, storeUrl: `https://${rest.slug}.pos.getfood.store`, storeConfig: rest.storeConfig });
});

app.put('/api/store/menu', authMiddleware, (req, res) => {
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
    imageUrl: String(m.imageUrl || '').trim().slice(0, 500)
  }));
  writeDb(db);
  res.json({ ok: true, menu: rest.menu });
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
  const { status, paymentVerified } = req.body || {};
  if (!VALID_ONLINE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid order status' });
  }
  const db = readDb();
  const rest = db.restaurants.find(r => r.id === req.user.restId);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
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
    if (paymentVerified === true || order.paymentMethod === 'Cash on Delivery' || order.paymentMethod === 'Pay at Counter') {
      order.paymentStatus = 'Paid';
    }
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

  writeDb(db);
  io.to(`rest_${rest.id}`).emit('online_order_updated', { restId: rest.id, orderId: order.id, status: order.status });
  res.json({ ok: true, order });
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
  const otp = String(crypto.randomInt(100000, 999999));
  customerOtpStore.set(normMobile, { otp, purpose, expiresAt: Date.now() + 10 * 60 * 1000 });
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
  const rec = customerOtpStore.get(normMobile);
  if (!rec || rec.expiresAt < Date.now() || rec.otp !== otp) {
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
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
  const rec = customerOtpStore.get(normMobile);
  if (!rec || rec.expiresAt < Date.now() || rec.otp !== otp) {
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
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

app.post('/api/customer/orders', customerAuthMiddleware, (req, res) => {
  const db = readDb();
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

  const cust = (db.customers || []).find(c => c.id === req.customer.customerId);
  if (!cust || !cust.mobileVerified) return res.status(403).json({ error: 'Verified customer account required.' });

  const { items, orderType, deliveryAddress, paymentMethod, notes } = req.body || {};
  const type = orderType === 'Takeaway' ? 'Takeaway' : 'Delivery';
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
  if (pm.upi === true) allowedMethods.push('UPI on Delivery / Counter'); // Disabled (Coming Soon) by default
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

  const seq = db.onlineOrderSeq || 1001;
  db.onlineOrderSeq = seq + 1;
  const orderId = 'ORD-' + seq;
  const nowIso = new Date().toISOString();

  const newOrder = {
    id: orderId,
    billNo: 'INV-' + orderId,
    restId: rest.id,
    storeSlug: rest.slug,
    customerId: cust.id,
    customerName: cust.fullName,
    customerMobile: cust.mobile,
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

  writeDb(db);
  io.to(`rest_${rest.id}`).emit('new_online_order', { restId: rest.id, order: newOrder });
  res.status(201).json({ ok: true, order: newOrder });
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
      io.to(`rest_${r.id}`).emit('online_order_updated', { restId: r.id, orderId: ord.id, status: 'Cancelled' });
      return res.json({ ok: true, order: ord });
    }
  }
  return res.status(404).json({ error: 'Order not found' });
});


// 11. ANTIGRAVITY VERSION SWITCHER & RELEASE NOTIFICATIONS
app.get('/versions/:ver/*', (req, res) => {
  const ver = String(req.params.ver || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const verFile = path.join(__dirname, 'public', 'versions', ver, 'index.html');
  if (fs.existsSync(verFile)) return res.sendFile(verFile);
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/api/versions', authMiddleware, (req, res) => {
  const db = readDb();
  const isSa = req.user.role === 'Superadmin';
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

app.post('/api/superadmin/releases', authMiddleware, requireSuperadmin, (req, res) => {
  const { version, title, notes, deprecated, audienceMode, allowedRestIds } = req.body || {};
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
  const entry = {
    version: normVer,
    title: String(title || `FitLite.Pro ${normVer}`).trim(),
    notes: String(notes || 'New Antigravity release deployed.').trim(),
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
      message: `${entry.title} — Open Versions & Updates to switch.`,
      time: nowIso,
      read: false
    });
  });
  writeDb(db);
  io.emit('new_version_available', { version: normVer, title: entry.title, notes: entry.notes });
  res.status(201).json({ ok: true, release: entry, releases: db.releases });
});


// 12. SUPERADMIN MAINTENANCE MANAGEMENT
app.get('/api/public/maintenance', (req, res) => {
  const db = readDb();
  const activeOrUpcoming = (db.maintenanceSchedules || []).filter(m => m.dashboardBanner && (m.status === 'Active' || m.status === 'Upcoming'));
  res.json({ ok: true, notices: activeOrUpcoming });
});

app.get('/api/superadmin/maintenance', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  res.json({ ok: true, schedules: db.maintenanceSchedules || [] });
});

app.post('/api/superadmin/maintenance', authMiddleware, requireSuperadmin, (req, res) => {
  const b = req.body || {};
  if (!b.subject || !b.startDate || !b.startTime || !b.endDate || !b.endTime) {
    return res.status(400).json({ error: 'Subject, start date/time, and end date/time are required.' });
  }
  const db = readDb();
  db.maintenanceSchedules = db.maintenanceSchedules || [];
  const item = {
    id: 'MNT-' + (1010 + db.maintenanceSchedules.length),
    subject: String(b.subject).trim().slice(0, 140),
    startDate: String(b.startDate),
    startTime: String(b.startTime),
    endDate: String(b.endDate),
    endTime: String(b.endTime),
    timezone: String(b.timezone || 'IST'),
    advanceNotify: String(b.advanceNotify || '24 hours before'),
    emailOwners: b.emailOwners !== false,
    dashboardBanner: b.dashboardBanner !== false,
    status: 'Upcoming',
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
    const ownerEmails = Array.from(new Set((db.restaurants || []).map(r => r.email).filter(e => e && e.includes('@'))));
    (async () => {
      for (const to of ownerEmails) {
        await sendPlatformEmail({
          to,
          channel: 'partner',
          subject: `[FitLite.Pro Alert] ${item.subject}`,
          html: buildFitLiteEmailHtml({
            badge: 'SCHEDULED MAINTENANCE',
            accent: '#f59e0b',
            title: item.subject,
            subtitle: 'FitLite.Pro will undergo scheduled maintenance to improve stability and performance.',
            details: [
              ['Maintenance ID', item.id],
              ['Starts', `${item.startDate} ${item.startTime} ${item.timezone}`],
              ['Ends', `${item.endDate} ${item.endTime} ${item.timezone}`]
            ],
            footerNote: 'Please settle open tables/bills before the maintenance window begins.'
          }),
          text: `${item.subject} — ${item.startDate} ${item.startTime} to ${item.endDate} ${item.endTime} (${item.timezone})`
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
  item.status = status;
  writeDb(db);
  io.emit('maintenance_updated', item);
  res.json({ ok: true, item });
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
      ? (process.env.SMTP_CUSTOMER_USER || 'customer@getfood.store')
      : (process.env.SMTP_USER || 'patner@getfood.store');
    return { relay: true, user, port: 443, transporter: null };
  }
  if (!_nodemailer) return null;
  const host = process.env.SMTP_HOST || 'smtp.hostinger.com';
  const port = Number(overridePort || process.env.SMTP_PORT || 465);
  const user = (isCust && process.env.SMTP_CUSTOMER_USER) ? process.env.SMTP_CUSTOMER_USER : (process.env.SMTP_USER || 'patner@getfood.store');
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

function buildFitLiteEmailHtml({ badge = 'FITLITE.PRO', accent = '#ea580c', title = '', subtitle = '', bodyHtml = '', codeLabel = '', codeBox = '', details = [], ctaText = '', ctaUrl = '', bannerCid = '', footerNote = '' }) {
  const detailRows = Array.isArray(details) && details.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin:16px 0;">
        ${details.map(([k, v]) => `<tr><td style="padding:8px 14px;font-size:12px;color:#64748b;font-weight:600;border-bottom:1px solid #e2e8f0;width:38%;">${escapeHtmlEmail(k)}</td><td style="padding:8px 14px;font-size:13px;color:#0f172a;font-weight:700;border-bottom:1px solid #e2e8f0;">${escapeHtmlEmail(v)}</td></tr>`).join('')}
      </table>`
    : '';
  const codeHtml = codeBox
    ? `<div style="margin:18px 0;padding:16px;background:#fff7ed;border:1px dashed #fb923c;border-radius:12px;text-align:center;">
        ${codeLabel ? `<div style="font-size:11px;color:#9a3412;font-weight:700;letter-spacing:1px;margin-bottom:4px;">${escapeHtmlEmail(codeLabel)}</div>` : ''}
        <div style="font-size:24px;font-weight:800;letter-spacing:3px;color:#0f172a;font-family:monospace;">${escapeHtmlEmail(codeBox)}</div>
      </div>`
    : '';
  const ctaHtml = (ctaText && ctaUrl)
    ? `<div style="text-align:center;margin:22px 0 6px;">
        <a href="${ctaUrl}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 26px;border-radius:999px;font-size:13px;">${escapeHtmlEmail(ctaText)} &rarr;</a>
      </div>`
    : '';
  const bannerHtml = bannerCid
    ? `<tr><td style="padding:0;"><img src="cid:${bannerCid}" alt="${escapeHtmlEmail(title)}" style="width:100%;max-width:600px;display:block;border:0;" /></td></tr>`
    : '';
  return `<!DOCTYPE html><html><body style="margin:0;padding:16px;background:#f1f5f9;font-family:Inter,-apple-system,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr><td style="background:#0f172a;padding:16px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="color:#ffffff;font-size:16px;font-weight:800;letter-spacing:-0.3px;">FitLite.Pro</td>
          <td align="right"><span style="display:inline-block;background:${accent};color:#ffffff;font-size:10px;font-weight:800;padding:4px 10px;border-radius:999px;letter-spacing:0.6px;">${escapeHtmlEmail(badge)}</span></td>
        </tr></table>
      </td></tr>
      ${bannerHtml}
      <tr><td style="padding:24px;">
        ${title ? `<h2 style="margin:0 0 8px;color:#0f172a;font-size:20px;line-height:1.3;">${escapeHtmlEmail(title)}</h2>` : ''}
        ${subtitle ? `<p style="margin:0 0 14px;color:#475569;font-size:14px;line-height:1.5;">${escapeHtmlEmail(subtitle)}</p>` : ''}
        ${bodyHtml ? `<div style="color:#334155;font-size:14px;line-height:1.65;margin-bottom:14px;">${bodyHtml}</div>` : ''}
        ${codeHtml}
        ${detailRows}
        ${ctaHtml}
        ${footerNote ? `<p style="margin:14px 0 0;color:#b45309;font-size:12px;font-weight:600;">${escapeHtmlEmail(footerNote)}</p>` : ''}
      </td></tr>
      <tr><td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;text-align:center;">
        FitLite.Pro &bull; Powered by GetFood.store &bull; Support: Smartadstech.digital@gmail.com &bull; +916287554686
      </td></tr>
    </table>
  </body></html>`;
}

async function sendPlatformEmail({ to, subject, html, text, channel = 'partner', attachments = [] }) {
  const mt = getMailTransporter(channel);
  if (!mt) return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  const replyTo = channel === 'customer' ? (process.env.CUSTOMER_EMAIL || 'customer@getfood.store') : (process.env.PARTNER_EMAIL || 'patner@getfood.store');
  const envFrom = (process.env.SMTP_FROM || '').trim();
  const from = (channel === 'partner' && envFrom && envFrom.toLowerCase().includes(mt.user.toLowerCase()))
    ? envFrom
    : `"FitLite.Pro" <${mt.user}>`;
  const finalHtml = html || buildFitLiteEmailHtml({ badge: 'NOTIFICATION', title: subject, bodyHtml: escapeHtmlEmail(text || '') });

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
          return { sent: true, messageId: relayData.messageId, via: 'vercel-relay' };
        }
        lastReason = relayData.error || `Relay HTTP ${relayRes.status}`;
      } catch (err) {
        lastReason = `Relay error: ${err.message}`;
      }
      if (attempt < 2) await new Promise(w => setTimeout(w, 700));
    }
    return { sent: false, reason: lastReason };
  }

  const mailPayload = { from, replyTo, to, subject, html: finalHtml, text, ...(attachments.length ? { attachments } : {}) };
  try {
    const info = await mt.transporter.sendMail(mailPayload);
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    if (mt.port === 465 && /timeout|ECONNREFUSED|ETIMEDOUT|ENETUNREACH/i.test(err.message || '')) {
      try {
        const mt587 = getMailTransporter(channel, 587);
        const info = await mt587.transporter.sendMail(mailPayload);
        return { sent: true, messageId: info.messageId };
      } catch (err587) {
        return { sent: false, reason: err587.message };
      }
    }
    return { sent: false, reason: err.message };
  }
}

// === SUPERADMIN EMAIL MARKETING & FESTIVE OFFERS ===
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
  const validUntil = String(b.validUntil || '').trim();
  const audience = String(b.audience || 'ALL').toUpperCase();
  const customEmails = Array.isArray(b.customEmails) ? b.customEmails : String(b.customEmails || '').split(/[,\n]+/).map(s => s.trim()).filter(s => s.includes('@'));
  const bannerDataUrl = typeof b.bannerDataUrl === 'string' && b.bannerDataUrl.startsWith('data:image/') ? b.bannerDataUrl : '';
  const bodyHtml = String(b.bodyHtml || '').trim();
  const appBase = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
  const claimUrl = `${appBase}/?claimOffer=${encodeURIComponent(offerCode)}&plan=${encodeURIComponent(planId)}&cycle=${encodeURIComponent(billingCycle)}`;

  // Resolve target recipient emails
  let recipients = [];
  if (audience === 'CUSTOM') {
    recipients = customEmails;
  } else {
    recipients = (db.restaurants || [])
      .filter(r => {
        const p = (r.subscription?.planId || r.plan || 'FREE').toUpperCase();
        if (audience === 'FREE') return p === 'FREE';
        if (audience === 'PAID') return p !== 'FREE';
        if (audience === 'ACTIVE') return (r.status || 'Active') === 'Active';
        return true;
      })
      .map(r => r.email)
      .filter(e => e && e.includes('@'));
    if (customEmails.length) recipients = Array.from(new Set([...recipients, ...customEmails]));
  }

  // Save Offer in db.offers
  db.offers = db.offers || [];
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
    active: true,
    claimsCount: 0,
    createdAt: new Date().toISOString()
  };
  const existingIdx = db.offers.findIndex(o => o.code === offerCode);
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

  const formattedBody = bodyHtml
    ? (/<[a-z][\s\S]*>/i.test(bodyHtml) ? bodyHtml : escapeHtmlEmail(bodyHtml))
    : `Unlock <strong>${planId}</strong> (${billingCycle}) with exclusive festive code <strong>${offerCode}</strong>.`;

  const emailHtml = buildFitLiteEmailHtml({
    badge: String(occasion || 'FESTIVE OFFER').toUpperCase(),
    accent: '#ea580c',
    bannerCid,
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

  let sentCount = 0;
  const failedRecipients = [];
  for (const email of recipients) {
    const r = await sendPlatformEmail({
      channel: 'customer',
      to: email,
      subject,
      html: emailHtml,
      text: `${title} - Code: ${offerCode} - Claim: ${claimUrl}`,
      attachments
    });
    if (r.sent) sentCount++;
    else failedRecipients.push({ email, reason: r.reason || 'Failed' });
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
  writeDb(db);
  res.status(201).json({ ok: true, campaign, offer: offerRecord });
});

app.get('/api/public/offer/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase().trim();
  const db = readDb();
  const offer = (db.offers || []).find(o => o.code === code && o.active);
  if (!offer) return res.status(404).json({ error: 'Offer code not found or expired' });
  res.json({ ok: true, offer });
});

app.post('/api/offers/claim', authMiddleware, (req, res) => {
  const code = String(req.body?.code || '').toUpperCase().trim();
  const db = readDb();
  const offer = (db.offers || []).find(o => o.code === code && o.active);
  if (!offer) return res.status(404).json({ error: 'Invalid or inactive offer code' });
  offer.claimsCount = (offer.claimsCount || 0) + 1;
  writeDb(db);
  res.json({ ok: true, offer });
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

app.post('/api/auth/qr/create', (req, res) => {
  const crypto = require('crypto');
  const sessionId = crypto.randomBytes(16).toString('hex');
  const pairCode = 'FL-' + String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = Date.now() + 180000; // 3 minutes
  const appBase = (process.env.APP_PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const qrPayload = `${appBase}/?approveQr=${encodeURIComponent(sessionId)}&code=${encodeURIComponent(pairCode)}`;
  qrSessions.set(sessionId, { sessionId, pairCode, expiresAt, status: 'pending', token: null, user: null, restaurant: null });
  res.json({ ok: true, sessionId, pairCode, qrPayload, expiresAt, ttlSeconds: 180 });
});

app.get('/api/auth/qr/status/:sessionId', (req, res) => {
  const s = qrSessions.get(req.params.sessionId);
  if (!s) return res.json({ status: 'expired' });
  if (Date.now() > s.expiresAt && s.status !== 'approved') {
    s.status = 'expired';
    return res.json({ status: 'expired' });
  }
  if (s.status === 'approved') {
    const resp = { status: 'approved', token: s.token, user: s.user, restaurant: s.restaurant };
    qrSessions.delete(req.params.sessionId); // one-time consumption
    return res.json(resp);
  }
  res.json({ status: 'pending', expiresAt: s.expiresAt });
});

app.post('/api/auth/qr/approve', authMiddleware, (req, res) => {
  const sessionId = String(req.body?.sessionId || '').trim();
  const pairCode = String(req.body?.pairCode || '').trim().toUpperCase();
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
  const deviceId = 'dev_' + Date.now();
  const desktopToken = jwt.sign(
    { id: req.user.id, restId: req.user.restId, role: req.user.role, mobile: req.user.mobile || '', email: req.user.email || '', name: req.user.name || '', deviceId },
    JWT_SECRET,
    { expiresIn: '30d' }
  );

  db.linkedDevices = db.linkedDevices || [];
  const deviceObj = {
    id: deviceId,
    restId: req.user.restId,
    userId: req.user.id,
    name: String(req.body?.deviceName || 'Desktop Counter PC • Linked via QR'),
    ip: req.ip || '',
    linkedAt: new Date().toISOString(),
    status: 'Active'
  };
  db.linkedDevices.unshift(deviceObj);
  writeDb(db);

  target.status = 'approved';
  target.token = desktopToken;
  target.user = { id: req.user.id, name: req.user.name, role: req.user.role, mobile: req.user.mobile || '', email: req.user.email || '', restId: req.user.restId };
  target.restaurant = rest ? { id: rest.id, name: rest.name, plan: rest.subscription?.planId || 'FREE' } : null;
  io.emit('qr_login_approved', { sessionId: target.sessionId });
  res.json({ ok: true, device: deviceObj });
});

app.get('/api/auth/devices', authMiddleware, (req, res) => {
  const db = readDb();
  const list = (db.linkedDevices || []).filter(d => d.restId === req.user.restId && d.status === 'Active');
  res.json({ ok: true, devices: list });
});

app.delete('/api/auth/devices/:deviceId', authMiddleware, (req, res) => {
  const db = readDb();
  const dev = (db.linkedDevices || []).find(d => d.id === req.params.deviceId && d.restId === req.user.restId);
  if (!dev) return res.status(404).json({ error: 'Device not found' });
  dev.status = 'Revoked';
  dev.revokedAt = new Date().toISOString();
  writeDb(db);
  io.emit('device_revoked', { deviceId: dev.id, restId: req.user.restId });
  res.json({ ok: true });
});

// === REAL FORGOT PASSWORD / MPIN RESET VIA SMTP OTP ===
app.post('/api/auth/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid registered email address.' });
  const db = readDb();
  const user = (db.staff || []).find(u => (u.email || '').toLowerCase() === email);
  if (!user) return res.status(404).json({ error: 'No account found with this email.' });

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  passwordResetOtps.set(email, { otp, expiresAt: Date.now() + 600000 }); // 10 mins
  const sent = await sendPlatformEmail({
    to: email,
    channel: 'customer',
    subject: 'FitLite.Pro — Password / MPIN Reset OTP',
    html: buildFitLiteEmailHtml({
      badge: 'SECURITY OTP',
      accent: '#ea580c',
      title: 'Reset Your Password / MPIN',
      subtitle: 'Use the 6-digit security OTP below to verify your identity and set a new password.',
      codeLabel: 'PASSWORD RESET OTP',
      codeBox: otp,
      details: [
        ['Account Email', email],
        ['Valid For', '10 minutes']
      ],
      footerNote: 'If you did not request a password reset, please ignore this email.'
    }),
    text: `Your FitLite.Pro reset OTP is ${otp} (valid 10 minutes).`
  });
  if (!sent.sent) {
    const msg = sent.reason === 'SMTP_NOT_CONFIGURED'
      ? 'Email SMTP is not configured on the server yet. Set SMTP_USER and SMTP_PASS in .env.'
      : `Email delivery failed (${sent.reason}). Note: Free cloud tiers may block outbound SMTP ports 465/587.`;
    return res.status(503).json({ error: msg });
  }
  res.json({ ok: true, message: 'OTP sent to your registered email.' });
});

app.post('/api/auth/reset-password', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const otp = String(req.body?.otp || '').trim();
  const newPassword = String(req.body?.newPassword || '').trim();
  const rec = passwordResetOtps.get(email);
  if (!rec || Date.now() > rec.expiresAt || rec.otp !== otp) {
    return res.status(400).json({ error: 'Invalid or expired OTP.' });
  }
  if (newPassword.length < 4) return res.status(400).json({ error: 'New password/MPIN must be at least 4 characters.' });
  const db = readDb();
  const user = (db.staff || []).find(u => (u.email || '').toLowerCase() === email);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  user.mpinHash = bcrypt.hashSync(newPassword, 10);
  writeDb(db);
  passwordResetOtps.delete(email);
  res.json({ ok: true, message: 'Password / MPIN updated successfully.' });
});


// === MOBILE-ONLY STAFF ATTENDANCE APP (SalaryBox Style) ===
app.get('/staff', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'staff.html'));
});

app.post('/api/staff/login', (req, res) => {
  const rawIdent = String(req.body?.identifier || req.body?.mobile || '').trim();
  const mobile = rawIdent.replace(/\D/g, '');
  const mpin = String(req.body?.mpin || '').trim();
  if (!rawIdent || mpin.length < 4) {
    return res.status(400).json({ error: 'Enter valid 10-digit mobile and 4–6 digit MPIN.' });
  }
  const db = readDb();
  const member = (db.staff || []).find(s => (String(s.id || '').toLowerCase() === rawIdent.toLowerCase() || (mobile && String(s.mobile || '').replace(/\D/g, '') === mobile)) && s.restId !== 'PLATFORM');
  if (!member) return res.status(404).json({ error: 'Staff mobile number not registered. Ask your manager to add you.' });
  const okPin = member.mpinHash ? bcrypt.compareSync(mpin, member.mpinHash) : String(member.mpin || '') === mpin;
  if (!okPin) return res.status(401).json({ error: 'Invalid Staff MPIN.' });
  const rest = (db.restaurants || []).find(r => r.id === member.restId);
  const token = jwt.sign({ id: member.id, restId: member.restId, role: member.role, mobile: member.mobile, name: member.name }, JWT_SECRET, { expiresIn: '30d' });
  res.json({
    ok: true,
    token,
    restaurantName: rest?.name || 'FitLite.Pro Outlet',
    user: { id: member.id, name: member.name, mobile: member.mobile, role: member.role, salary: Number(member.salary || 0) },
    logs: member.attendanceLogs || {},
    leaves: (db.leaveRequests || []).filter(l => l.staffId === member.id)
  });
});

app.post('/api/staff/punch', authMiddleware, (req, res) => {
  const action = String(req.body?.action || '');
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id);
  if (!member) return res.status(404).json({ error: 'Staff account not found' });
  const now = new Date();
  const key = now.toISOString().slice(0, 10);
  const tStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
  member.attendanceLogs = member.attendanceLogs || {};
  if (action === 'PUNCH_IN') {
    member.onDuty = true;
    member.inTime = tStr;
    member.outTime = '—';
    member.daysPresent = (member.daysPresent || 0) + (member.attendanceLogs[key] ? 0 : 1);
    member.attendanceLogs[key] = { inTime: tStr, outTime: '--:--', status: 'Present', gps: req.body?.gps || '', hasSelfie: !!req.body?.hasSelfie };
  } else if (action === 'PUNCH_OUT') {
    member.onDuty = false;
    member.outTime = tStr;
    member.attendanceLogs[key] = Object.assign(member.attendanceLogs[key] || { inTime: member.inTime || '--:--' }, { outTime: tStr, status: 'Present' });
  }
  writeDb(db);
  io.emit('staff_attendance_updated', { restId: member.restId, staffId: member.id, action, time: tStr });
  res.json({ ok: true, onDuty: member.onDuty, log: member.attendanceLogs[key] });
});


app.post('/api/staff/change-mpin', authMiddleware, (req, res) => {
  const oldPin = String(req.body?.oldPin || '').trim();
  const newPin = String(req.body?.newPin || '').trim();
  if (newPin.length < 4) return res.status(400).json({ error: 'New MPIN must be at least 4 characters.' });
  const db = readDb();
  const member = (db.staff || []).find(s => s.id === req.user.id);
  if (!member) return res.status(404).json({ error: 'Staff account not found.' });
  const okOld = member.mpinHash ? bcrypt.compareSync(oldPin, member.mpinHash) : String(member.mpin || '') === oldPin;
  if (!okOld) return res.status(401).json({ error: 'Current MPIN is incorrect.' });
  member.mpinHash = bcrypt.hashSync(newPin, 10);
  writeDb(db);
  res.json({ ok: true });
});

app.post('/api/staff/leaves', authMiddleware, (req, res) => {
  const b = req.body || {};
  const db = readDb();
  db.leaveRequests = db.leaveRequests || [];
  const item = {
    id: 'lv_' + Date.now(),
    restId: req.user.restId,
    staffId: req.user.id,
    staffName: req.user.name,
    type: String(b.type || 'Casual Leave'),
    date: String(b.date || ''),
    reason: String(b.reason || '').slice(0, 300),
    status: 'Pending',
    appliedAt: new Date().toISOString()
  };
  db.leaveRequests.unshift(item);
  writeDb(db);
  io.emit('staff_leave_requested', item);
  res.status(201).json({ ok: true, item });
});


app.post('/api/auth/set-new-password', (req, res) => {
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
  const db = readDb();
  const user = (db.staff || []).find(u => u.id === decoded.id);
  if (!user) return res.status(404).json({ error: 'User account not found.' });
  user.mpinHash = bcrypt.hashSync(newPassword, 10);
  user.mustChangePassword = false;
  writeDb(db);
  const rest = (db.restaurants || []).find(r => r.id === user.restId);
  const fullToken = jwt.sign(
    { id: user.id, restId: user.restId, role: user.role, mobile: user.mobile, email: user.email || '', name: user.name },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
  res.json({ ok: true, token: fullToken, user: { id: user.id, name: user.name, email: user.email, mobile: user.mobile, role: user.role, restId: user.restId }, restaurantName: rest?.name || '' });
});

app.post('/api/superadmin/restaurants/:id/regenerate-password', authMiddleware, requireSuperadmin, async (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found.' });
  const owner = (db.staff || []).find(u => u.restId === rest.id && u.role === 'Restaurant Owner');
  if (!owner) return res.status(404).json({ error: 'Owner account not found for this outlet.' });
  const tempPassword = 'Fit@' + Math.floor(100000 + Math.random() * 900000);
  owner.mpinHash = bcrypt.hashSync(tempPassword, 10);
  owner.mustChangePassword = true;
  if (rest.email && !owner.email) owner.email = rest.email;
  writeDb(db);

  let emailSent = false;
  const targetEmail = owner.email || rest.email;
  if (targetEmail && targetEmail.includes('@')) {
    const appUrl = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
    const mailRes = await sendPlatformEmail({
      to: targetEmail,
      channel: 'partner',
      subject: `FitLite.Pro — Temporary Login Password for ${rest.name}`,
      html: buildFitLiteEmailHtml({
        badge: 'PASSWORD REGENERATED',
        accent: '#f59e0b',
        title: `New Temporary Password for ${rest.name}`,
        subtitle: 'Your outlet login password was regenerated by Superadmin.',
        codeLabel: 'TEMPORARY LOGIN PASSWORD',
        codeBox: tempPassword,
        details: [
          ['Restaurant', `${rest.name} (${rest.id})`],
          ['Login Email', targetEmail]
        ],
        ctaText: 'Login Now',
        ctaUrl: appUrl,
        footerNote: 'You will be prompted to set a new permanent password right after login.'
      }),
      text: `Temporary password for ${rest.name}: ${tempPassword} (Login at ${appUrl})`
    });
    emailSent = !!mailRes.sent;
  }
  res.json({ ok: true, tempPassword, emailSent, email: targetEmail || '' });
});


app.patch('/api/superadmin/releases/:version/promote', authMiddleware, requireSuperadmin, (req, res) => {
  const targetVer = String(req.params.version || '').trim();
  const db = readDb();
  const rel = (db.releases || []).find(r => r.version === targetVer);
  if (!rel) return res.status(404).json({ error: 'Release not found' });
  const mode = req.body?.audienceMode === 'BETA_SELECTED' ? 'BETA_SELECTED' : 'PUBLIC_ALL';
  rel.audienceMode = mode;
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
    _storageSupaClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    return _storageSupaClient;
  } catch (e) {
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
  const now = new Date();
  const allEvents = [];
  (db.billHistory || []).forEach(b => allEvents.push({ ts: b.date || b.createdAt || b.time, bytes: byteLengthJson(b) }));
  (db.onlineOrders || []).forEach(o => allEvents.push({ ts: o.createdAt || o.time, bytes: byteLengthJson(o) }));
  (db.paymentRequests || []).forEach(p => allEvents.push({ ts: p.createdAt || p.submittedAt, bytes: byteLengthJson(p) }));
  (db.auditLogs || []).forEach(a => allEvents.push({ ts: a.time || a.createdAt, bytes: byteLengthJson(a) }));
  (db.restaurants || []).forEach(r => allEvents.push({ ts: r.createdAt || r.subscription?.activatedAt, bytes: byteLengthJson(r) }));

  const validDatedBytes = allEvents.reduce((acc, ev) => {
    const t = ev.ts ? Date.parse(ev.ts) : NaN;
    return Number.isFinite(t) ? acc + ev.bytes : acc;
  }, 0);
  const baseBytes = Math.max(0, totalStateBytes - validDatedBytes);

  function buildBuckets(bucketStarts) {
    const vals = bucketStarts.map((endTs) => {
      const cumBytes = baseBytes + allEvents.reduce((sum, ev) => {
        const t = ev.ts ? Date.parse(ev.ts) : NaN;
        if (Number.isFinite(t) && t <= endTs) return sum + ev.bytes;
        return sum;
      }, 0);
      return Math.round((Math.min(totalStateBytes, cumBytes) / 1024) * 10) / 10;
    });
    if (vals.length) vals[vals.length - 1] = totalKb;
    return vals;
  }

  // Daily: 7 points across today (04:00 -> Now)
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dailyHours = [4, 8, 12, 16, 20, 22];
  const dailyLabels = ['4a', '8a', '12p', '4p', '8p', '10p', 'Now'];
  const dailyEnds = [...dailyHours.map(h => Math.min(now.getTime(), dayStart + h * 3600000)), now.getTime()];

  // Weekly: last 7 days
  const weeklyLabels = [];
  const weeklyEnds = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 23, 59, 59, 999);
    weeklyLabels.push(i === 0 ? 'Today' : d.toLocaleDateString('en-IN', { weekday: 'short' }));
    weeklyEnds.push(Math.min(now.getTime(), d.getTime()));
  }

  // Monthly: W1..W4
  const monthlyLabels = ['W1', 'W2', 'W3', 'W4'];
  const monthlyEnds = [21, 14, 7, 0].map(daysAgo => {
    const d = new Date(now.getTime() - daysAgo * 86400000);
    return daysAgo === 0 ? now.getTime() : d.getTime();
  });

  // Yearly: last 7 months
  const yearlyLabels = [];
  const yearlyEnds = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59, 999);
    const labelDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
    yearlyLabels.push(labelDate.toLocaleDateString('en-IN', { month: 'short' }));
    yearlyEnds.push(i === 0 ? now.getTime() : d.getTime());
  }

  return {
    unit: 'KB',
    maxKb: Math.max(100, Math.ceil(totalKb * 1.35)),
    Daily: { labels: dailyLabels, vals: buildBuckets(dailyEnds) },
    Weekly: { labels: weeklyLabels, vals: buildBuckets(weeklyEnds) },
    Monthly: { labels: monthlyLabels, vals: buildBuckets(monthlyEnds) },
    Yearly: { labels: yearlyLabels, vals: buildBuckets(yearlyEnds) }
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
    res.status(500).json({ error: err?.message || 'Failed to inspect live storage' });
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
    const monthKey = nowIso.slice(0, 7);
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
    res.status(500).json({ error: err?.message || 'Storage reset failed' });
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

app.put('/api/superadmin/restaurants/:id', authMiddleware, requireSuperadmin, (req, res) => {
  const db = readDb();
  const rest = (db.restaurants || []).find(r => r.id === req.params.id);
  if (!rest) return res.status(404).json({ error: 'Restaurant not found' });
  const b = req.body || {};
  if (b.name) rest.name = String(b.name).trim();
  if (b.mobile !== undefined) rest.mobile = String(b.mobile).trim();
  if (b.email !== undefined) rest.email = String(b.email).trim();
  if (b.gstin !== undefined) rest.gstin = String(b.gstin).trim();
  if (b.upiId !== undefined) rest.upiId = String(b.upiId).trim();
  if (b.address !== undefined) rest.address = String(b.address).trim();
  if (b.kyc !== undefined) rest.kycStatus = String(b.kyc).trim();
  if (b.status !== undefined) rest.status = String(b.status).trim();
  if (b.billingType !== undefined) rest.billingType = String(b.billingType).trim();
  if (b.payStatus !== undefined) rest.payStatus = String(b.payStatus).trim();
  if (b.dueAmt !== undefined) rest.dueAmount = Number(b.dueAmt || 0);
  const reqPlan = b.plan || b.subscription?.planId;
  if (reqPlan) {
    const nextPlan = String(reqPlan).toUpperCase();
    rest.plan = nextPlan;
    rest.subscription = rest.subscription || {};
    rest.subscription.planId = nextPlan;
    rest.subscription.status = 'ACTIVE';
    rest.subscription.activatedAt = rest.subscription.activatedAt || new Date().toISOString();
    rest.subscription.expiresAt = nextPlan === 'FREE' ? null : new Date(Date.now() + 30 * 86400000).toISOString();
    rest.subscription.graceUntil = null;
  }
  if (b.activeVersion) rest.activeVersion = String(b.activeVersion).trim();
  if (b.customPrice !== undefined) rest.customPrice = Number(b.customPrice || 0);
  if (b.visits !== undefined) {
    const monthKey = new Date().toISOString().slice(0, 7);
    rest.usage = rest.usage || { monthKey, completedVisits: 0, reservedVisits: 0 };
    rest.usage.completedVisits = Number(b.visits || 0);
  }
  if (b.ownerMpin && /^\d{4,6}$/.test(String(b.ownerMpin).trim())) {
    rest.ownerMpin = String(b.ownerMpin).trim();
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
  const ownerStaff = (db.staff || []).find(s => s.restId === rest.id && s.role === 'Restaurant Owner');
  if (ownerStaff) {
    if (b.email !== undefined) ownerStaff.email = String(b.email).trim().toLowerCase();
    if (b.mobile !== undefined) ownerStaff.mobile = String(b.mobile).trim();
    if (b.ownerMpin && /^\d{4,6}$/.test(String(b.ownerMpin).trim())) ownerStaff.mpin = String(b.ownerMpin).trim();
  }
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ time: new Date().toISOString(), action: `Updated outlet ${rest.name} (${rest.id}) -> ${rest.subscription?.planId || rest.plan || 'FREE'}`, actor: req.user?.email || 'Superadmin' });
  writeDb(db);
  io.emit('restaurant_updated', { restId: rest.id, planId: rest.subscription?.planId || rest.plan || 'FREE', source: 'superadmin_update' });
  res.json({ ok: true, restaurant: rest });
});

// Global Express error handler so malformed JSON or unhandled route errors never crash the server
app.use((err, req, res, next) => {
  console.error('[FitLite.Pro Server Error]', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  res.status(err?.status || 500).json({ error: err?.message || 'Internal server error' });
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
    .finally(() => {
      server.listen(PORT, '0.0.0.0', () => console.log(`FitLite.Pro server running on http://localhost:${PORT} (Cashfree ${getCashfreeConfig().env.toUpperCase()})`));
    });
}
module.exports = { app, server };
