const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const Module = require('module');

// Offline sandbox fallback shims when node_modules is not yet installed (uses real packages when installed)
let hasRealDeps = true;
try {
  require.resolve('express');
  require.resolve('jsonwebtoken');
  require.resolve('bcryptjs');
} catch {
  hasRealDeps = false;
}

if (!hasRealDeps) {
  const origLoad = Module._load;
  const mockJwt = {
    sign(payload, secret, opts) {
      const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const s = crypto.createHmac('sha256', secret).update(h + '.' + b).digest('base64url');
      return `${h}.${b}.${s}`;
    },
    verify(token, secret) {
      const parts = String(token || '').split('.');
      if (parts.length !== 3) throw new Error('Invalid token');
      const expected = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest('base64url');
      if (expected !== parts[2]) throw new Error('Invalid signature');
      return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    }
  };
  const mockBcrypt = {
    hashSync(val) {
      const salt = crypto.randomBytes(8).toString('hex');
      const h = crypto.createHmac('sha256', salt).update(String(val)).digest('hex');
      return `mock$${salt}$${h}`;
    },
    compareSync(val, hash) {
      const [, salt, h] = String(hash || '').split('$');
      if (!salt || !h) return false;
      return crypto.createHmac('sha256', salt).update(String(val)).digest('hex') === h;
    }
  };
  function createMockExpress() {
    const routes = [];
    const middlewares = [];
    const app = function (req, res) {
      const parsedUrl = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
      req.path = parsedUrl.pathname;
      req.query = Object.fromEntries(parsedUrl.searchParams.entries());
      req.protocol = 'http';
      req.get = (k) => req.headers[String(k).toLowerCase()];
      res.setHeader = res.setHeader.bind(res);
      res.status = (code) => { res.statusCode = code; return res; };
      res.json = (obj) => {
        if (!res.headersSent) res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(obj));
      };
      res.sendFile = (p) => { res.end(fs.readFileSync(p)); };
      res.send = (s) => { res.end(String(s)); };

      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        req.rawBody = raw.toString('utf8');
        try { req.body = raw.length ? JSON.parse(req.rawBody) : {}; } catch { req.body = {}; }

        const chain = [];
        for (const mw of middlewares) chain.push(mw);
        for (const r of routes) {
          if (r.method !== req.method) continue;
          let matched = false;
          let params = {};
          for (const pat of r.paths) {
            if (pat === req.path) { matched = true; break; }
            if (pat.includes(':')) {
              const pParts = pat.split('/');
              const rParts = req.path.split('/');
              if (pParts.length === rParts.length) {
                let ok = true;
                const pMap = {};
                for (let i = 0; i < pParts.length; i++) {
                  if (pParts[i].startsWith(':')) pMap[pParts[i].slice(1)] = decodeURIComponent(rParts[i]);
                  else if (pParts[i] !== rParts[i]) { ok = false; break; }
                }
                if (ok) { matched = true; params = pMap; break; }
              }
            }
          }
          if (matched) {
            req.params = params;
            chain.push(...r.handlers);
            break;
          }
        }
        let idx = 0;
        function next(err) {
          if (err) { res.status(500).json({ error: err.message }); return; }
          const fn = chain[idx++];
          if (!fn) { if (!res.writableEnded) res.status(404).json({ error: 'Not found' }); return; }
          try {
            const ret = fn(req, res, next);
            if (ret && typeof ret.catch === 'function') ret.catch(next);
          } catch (e) { next(e); }
        }
        next();
      });
    };
    app.disable = () => {};
    app.use = (fn) => { if (typeof fn === 'function') middlewares.push(fn); };
    ['get', 'post', 'put', 'patch', 'delete'].forEach(m => {
      app[m] = (p, ...handlers) => {
        const paths = Array.isArray(p) ? p : [p];
        routes.push({ method: m.toUpperCase(), paths, handlers });
      };
    });
    return app;
  }
  createMockExpress.json = () => (req, res, next) => next();
  createMockExpress.static = () => (req, res, next) => next();

  Module._load = function (request, parent, isMain) {
    if (request === 'dotenv') return { config: () => {} };
    if (request === 'cors') return () => (req, res, next) => next();
    if (request === 'bcryptjs') return mockBcrypt;
    if (request === 'jsonwebtoken') return mockJwt;
    if (request === 'express') return createMockExpress;
    if (request === 'socket.io') return { Server: class { on() {} to() { return { emit() {} }; } } };
    return origLoad.apply(this, arguments);
  };
}

const tmpDb = path.join(os.tmpdir(), 'fitlite_online_test_' + Date.now() + '.json');
process.env.FITLITE_DB_PATH = tmpDb;
process.env.FITLITE_DISABLE_SUPABASE = '1';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_secret_fitlite_online_store_2026';

const jwt = require('jsonwebtoken');
const { server } = require('./server');
const { readDb, writeDb, makeFourSeats } = require('./db');

// Seed isolated QA restaurant fixtures strictly into tmpDb (never touches production DB)
(function seedIsolatedOnlineStoreFixtures() {
  const db = readDb();
  const now = new Date();
  const ym = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const activeSub = {
    planId: 'GROWTH',
    status: 'ACTIVE',
    billingCycle: 'monthly',
    activatedAt: now.toISOString(),
    expiresAt: '2099-01-01T00:00:00Z',
    graceUntil: null
  };
  db.restaurants = [
    {
      id: 'FL-101',
      name: 'SmartAds Kitchen',
      slug: 'smartadstech',
      city: 'Pune',
      address: 'Hinjewadi Phase 1, Pune',
      mobile: '9876500101',
      email: 'qa-fl101@example.com',
      plan: 'GROWTH',
      status: 'Active',
      kyc: 'Verified',
      taxMode: 'GST_5',
      subscription: { ...activeSub },
      usage: { month: ym, reservedVisits: 0, completedVisits: 0 },
      menu: [
        { id: 'm1', name: 'Paneer Tikka', price: 220, category: 'Starters', veg: true, available: true }
      ],
      tables: {
        T1: { name: 'Table 1', status: 'available', guests: 4, seats: makeFourSeats() },
        T2: { name: 'Table 2', status: 'available', guests: 4, seats: makeFourSeats() }
      },
      storeConfig: {
        published: true,
        temporaryPaused: false,
        storeName: 'SmartAds Kitchen',
        deliveryEnabled: true,
        takeawayEnabled: true,
        deliveryCharge: 30,
        freeDeliveryAbove: 499,
        minOrderAmount: 100,
        paymentMethods: { cod: true, payAtCounter: true, upi: false, onlineGateway: false }
      },
      onlineOrders: []
    },
    {
      id: 'FL-102',
      name: 'Royal Hotel',
      slug: 'royalhotel',
      city: 'Pune',
      address: 'Baner Road, Pune',
      mobile: '9876500102',
      email: 'qa-fl102@example.com',
      plan: 'GROWTH',
      status: 'Active',
      kyc: 'Verified',
      taxMode: 'GST_5',
      subscription: { ...activeSub },
      usage: { month: ym, reservedVisits: 0, completedVisits: 0 },
      menu: [
        { id: 'rm1', name: 'Royal Dum Biryani', price: 290, category: 'Main Course', veg: false, available: true }
      ],
      tables: {
        T1: { name: 'Table 1', status: 'available', guests: 4, seats: makeFourSeats() }
      },
      storeConfig: {
        published: true,
        temporaryPaused: false,
        storeName: 'Royal Hotel',
        deliveryEnabled: true,
        takeawayEnabled: true,
        deliveryCharge: 30,
        freeDeliveryAbove: 499,
        minOrderAmount: 100,
        paymentMethods: { cod: true, payAtCounter: true, upi: false, onlineGateway: false }
      },
      onlineOrders: []
    }
  ];
  writeDb(db);
})();

function reqJson(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw || '{}') }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    // 1. Subdomain tenant resolution for two independent restaurants + reserved slug check
    const s1 = await reqJson(port, 'GET', '/api/public/store', null, { Host: 'smartadstech.pos.getfood.store' });
    assert.strictEqual(s1.status, 200);
    assert.strictEqual(s1.body.store.restId, 'FL-101');
    assert.strictEqual(s1.body.store.slug, 'smartadstech');

    const s2 = await reqJson(port, 'GET', '/api/public/store', null, { Host: 'royalhotel.pos.getfood.store' });
    assert.strictEqual(s2.status, 200);
    assert.strictEqual(s2.body.store.restId, 'FL-102');
    assert.strictEqual(s2.body.store.slug, 'royalhotel');

    const resReserved = await reqJson(port, 'GET', '/api/public/store', null, { Host: 'superadmin.pos.getfood.store' });
    assert.strictEqual(resReserved.status, 404);

    // 2. Customer registration without SMS OTP provider -> must NOT bypass verification
    delete process.env.SMS_OTP_PROVIDER;
    const regNoSms = await reqJson(port, 'POST', '/api/customer/auth/register', {
      fullName: 'Aarav Sharma',
      mobile: '9876543201',
      mpin: '123456',
      confirmMpin: '123456',
      acceptedTerms: true
    });
    assert.strictEqual(regNoSms.status, 202);
    assert.strictEqual(regNoSms.body.smsDependencyMissing, true);

    const loginUnverified = await reqJson(port, 'POST', '/api/customer/auth/login', {
      mobile: '9876543201',
      mpin: '123456'
    });
    assert.strictEqual(loginUnverified.status, 403);

    // 3. Enable test_mock SMS OTP adapter -> register, verify OTP, login two customers
    process.env.SMS_OTP_PROVIDER = 'test_mock';
    const reg1 = await reqJson(port, 'POST', '/api/customer/auth/register', {
      fullName: 'Aarav Sharma',
      mobile: '+919876543201',
      mpin: '123456',
      confirmMpin: '123456',
      acceptedTerms: true
    });
    assert.strictEqual(reg1.status, 201);
    const v1 = await reqJson(port, 'POST', '/api/customer/auth/verify-otp', {
      mobile: '9876543201',
      otp: reg1.body.testOtp
    });
    assert.strictEqual(v1.status, 200);
    const cust1Token = v1.body.token;

    const reg2 = await reqJson(port, 'POST', '/api/customer/auth/register', {
      fullName: 'Priya Verma',
      mobile: '9876543202',
      mpin: '654321',
      confirmMpin: '654321',
      acceptedTerms: true
    });
    const v2 = await reqJson(port, 'POST', '/api/customer/auth/verify-otp', {
      mobile: '9876543202',
      otp: reg2.body.testOtp
    });
    const cust2Token = v2.body.token;

    // 4. Privilege separation: customer token MUST be rejected from restaurant/admin routes
    const privEsc = await reqJson(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + cust1Token });
    assert.strictEqual(privEsc.status, 403);

    // 5. Login rate limiting (5 wrong MPIN attempts -> 429 lockout) & MPIN reset
    for (let i = 0; i < 5; i++) {
      const bad = await reqJson(port, 'POST', '/api/customer/auth/login', { mobile: '9876543201', mpin: '000000' });
      assert.strictEqual(bad.status, 401);
    }
    const locked = await reqJson(port, 'POST', '/api/customer/auth/login', { mobile: '9876543201', mpin: '123456' });
    assert.strictEqual(locked.status, 429);

    const resetOtp = await reqJson(port, 'POST', '/api/customer/auth/send-otp', { mobile: '9876543201', purpose: 'RESET_MPIN' });
    const resetRes = await reqJson(port, 'POST', '/api/customer/auth/reset-mpin', {
      mobile: '9876543201',
      otp: resetOtp.body.testOtp,
      newMpin: '246810',
      confirmMpin: '246810'
    });
    assert.strictEqual(resetRes.status, 200);
    const goodLogin = await reqJson(port, 'POST', '/api/customer/auth/login', { mobile: '9876543201', mpin: '246810' });
    assert.strictEqual(goodLogin.status, 200);

    // 6. Checkout on royalhotel.pos.getfood.store (backend price & GST validation, unapproved online gateway blocked)
    const badPay = await reqJson(port, 'POST', '/api/customer/orders', {
      items: [{ id: 'rm1', qty: 1 }],
      orderType: 'Delivery',
      deliveryAddress: 'Flat 302, Hinjewadi, Pune',
      paymentMethod: 'OnlineGateway'
    }, { Host: 'royalhotel.pos.getfood.store', Authorization: 'Bearer ' + cust1Token });
    assert.strictEqual(badPay.status, 400);

    const dbBefore = readDb();
    const visitsBefore = dbBefore.restaurants.find(r => r.id === 'FL-102').usage.completedVisits;

    const ordRes = await reqJson(port, 'POST', '/api/customer/orders', {
      items: [{ id: 'rm1', qty: 2, price: 1 }], // attempted client price tampering (₹1 ignored!)
      orderType: 'Delivery',
      deliveryAddress: 'Flat 302, Hinjewadi, Pune',
      paymentMethod: 'Cash on Delivery'
    }, { Host: 'royalhotel.pos.getfood.store', Authorization: 'Bearer ' + cust1Token });
    assert.strictEqual(ordRes.status, 201);
    assert.strictEqual(ordRes.body.order.subtotal, 580); // 2 * 290
    assert.strictEqual(ordRes.body.order.deliveryCharge, 0); // >= freeDeliveryAbove 499
    assert.strictEqual(ordRes.body.order.gstAmount, 29); // 5% of 580
    assert.strictEqual(ordRes.body.order.grandTotal, 609);

    // Visit counted exactly once
    const dbAfter = readDb();
    assert.strictEqual(dbAfter.restaurants.find(r => r.id === 'FL-102').usage.completedVisits, visitsBefore + 1);

    // 7. Cross-customer isolation: Cust 2 cannot access Cust 1's order or bill
    const crossRead = await reqJson(port, 'GET', '/api/customer/orders/' + ordRes.body.order.id, null, { Authorization: 'Bearer ' + cust2Token });
    assert.strictEqual(crossRead.status, 403);
    const crossBill = await reqJson(port, 'GET', '/api/customer/orders/' + ordRes.body.order.id + '/bill', null, { Authorization: 'Bearer ' + cust2Token });
    assert.strictEqual(crossBill.status, 403);

    // 8. Restaurant Owner order lifecycle & public idempotency / zero-PII status tracker
    const ownerToken = jwt.sign({ id: 'u_royal1', restId: 'FL-102', role: 'Co-Founder', name: 'Royal Owner' }, process.env.JWT_SECRET);
    const acc = await reqJson(port, 'PATCH', `/api/store/orders/${ordRes.body.order.id}/status`, { status: 'Accepted' }, { Authorization: 'Bearer ' + ownerToken });
    assert.strictEqual(acc.status, 200);

    // Public order idempotency: repeated clientOrderKey must NOT create duplicate orders
    const pub1 = await reqJson(port, 'POST', '/api/public/store/order', {
      storeSlug: 'royalhotel',
      clientOrderKey: 'ck_test_idemp_001',
      customerName: 'Idemp Tester',
      customerMobile: '9876543219',
      orderType: 'Takeaway',
      paymentMethod: 'Pay at Counter',
      items: [{ id: 'rm1', qty: 1 }]
    }, { Host: 'royalhotel.pos.getfood.store' });
    assert.strictEqual(pub1.status, 201);
    const visitsAfterPub1 = readDb().restaurants.find(r => r.id === 'FL-102').usage.completedVisits;
    const pub2 = await reqJson(port, 'POST', '/api/public/store/order', {
      storeSlug: 'royalhotel',
      clientOrderKey: 'ck_test_idemp_001',
      customerName: 'Idemp Tester',
      customerMobile: '9876543219',
      orderType: 'Takeaway',
      paymentMethod: 'Pay at Counter',
      items: [{ id: 'rm1', qty: 1 }]
    }, { Host: 'royalhotel.pos.getfood.store' });
    assert.strictEqual(pub2.status, 200);
    assert.strictEqual(pub2.body.deduplicated, true);
    assert.strictEqual(pub2.body.order.id, pub1.body.order.id);
    assert.strictEqual(readDb().restaurants.find(r => r.id === 'FL-102').usage.completedVisits, visitsAfterPub1);

    // Zero-PII public order status polling check
    const stPoll = await reqJson(port, 'GET', `/api/public/store/order-status?slug=royalhotel&ids=${encodeURIComponent(ordRes.body.order.id)},${encodeURIComponent(pub1.body.order.id)}`);
    assert.strictEqual(stPoll.status, 200);
    const polledOrd = stPoll.body.statuses.find(s => s.id === ordRes.body.order.id);
    assert.strictEqual(polledOrd.status, 'Accepted');
    assert.strictEqual(polledOrd.customerMobile, undefined);
    assert.strictEqual(polledOrd.customerName, undefined);
    assert.strictEqual(polledOrd.deliveryAddress, undefined);

    // Simulate subscription expiry: new orders MUST be blocked, existing accepted order CAN be completed
    const dbExp = readDb();
    const r2 = dbExp.restaurants.find(r => r.id === 'FL-102');
    r2.subscription.expiresAt = '2020-01-01T00:00:00Z';
    r2.subscription.graceUntil = '2020-01-02T00:00:00Z';
    writeDb(dbExp);

    const blockedNew = await reqJson(port, 'POST', '/api/customer/orders', {
      items: [{ id: 'rm1', qty: 1 }],
      orderType: 'Takeaway',
      paymentMethod: 'Pay at Counter'
    }, { Host: 'royalhotel.pos.getfood.store', Authorization: 'Bearer ' + cust2Token });
    assert.strictEqual(blockedNew.status, 403);

    const comp = await reqJson(port, 'PATCH', `/api/store/orders/${ordRes.body.order.id}/status`, { status: 'Completed' }, { Authorization: 'Bearer ' + ownerToken });
    assert.strictEqual(comp.status, 200);
    assert.strictEqual(comp.body.order.paymentStatus, 'Paid');

    // 9. Preserve Dine-in Table QR ordering without customer registration
    const qrOrd = await reqJson(port, 'POST', '/api/public/qr-order', {
      restId: 'FL-101',
      tableKey: 'T2',
      seatIdx: 0,
      guestName: 'Walk-in Guest',
      items: [{ id: 'm1', qty: 1 }]
    });
    assert.strictEqual(qrOrd.status, 200);

    // 10. Staff App API (/api/staff/login, /api/staff/me, punch In/Out, leaves, CSP external script check)
    const staffHtml = fs.readFileSync(path.join(__dirname, 'public', 'staff.html'), 'utf8');
    assert.ok(!/\son[a-z]+\s*=|<script(?![^>]*src=)/i.test(staffHtml), 'public/staff.html must remain strictly CSP compliant (no inline script/on* attrs)');
    assert.ok(staffHtml.includes('/js/staff-app.js'), 'public/staff.html must load /js/staff-app.js');

    const dbStaff = readDb();
    dbStaff.staff = dbStaff.staff || [];
    dbStaff.staff.push({
      id: 'st_qa_1',
      restId: 'FL-101',
      empId: 'EMP-901',
      name: 'QA Staff Member',
      mobile: '9876500999',
      email: 'qastaff@example.com',
      role: 'Waiter',
      salary: 18000,
      bankName: 'SBI Bank',
      bankAcc: 'XXXX1234',
      mpin: '1234',
      status: 'Active',
      attendanceLogs: {}
    });
    writeDb(dbStaff);

    const stLogin = await reqJson(port, 'POST', '/api/staff/login', { identifier: 'EMP-901', mpin: '1234' });
    assert.strictEqual(stLogin.status, 200);
    assert.ok(stLogin.body.token);
    assert.strictEqual(stLogin.body.user.bankName, 'SBI Bank');
    assert.strictEqual(stLogin.body.payroll.basic, 18000);

    const stPunchIn = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_IN', method: 'GPS', gps: '18.5204, 73.8567' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stPunchIn.status, 200);
    assert.strictEqual(stPunchIn.body.onDuty, true);
    assert.ok(stPunchIn.body.log.inTs > 0);

    const stDupIn = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_IN', method: 'GPS' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stDupIn.status, 400);

    const stPunchOut = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_OUT', method: 'GPS' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stPunchOut.status, 200);
    assert.strictEqual(stPunchOut.body.onDuty, false);
    assert.ok(Number(stPunchOut.body.log.totalMs) >= 0);

    // Table QR Punch Verification: same-restaurant Table QR succeeds, wrong-restaurant Table QR blocked (403)
    const wrongQrPunch = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_IN', method: 'QR', qrCode: 'https://pos.getfood.store/qr/royalhotel/T1' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(wrongQrPunch.status, 403);
    const tblQrPunchIn = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_IN', method: 'QR', qrCode: 'https://pos.getfood.store/qr/smartadstech/T2' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(tblQrPunchIn.status, 200);
    assert.strictEqual(tblQrPunchIn.body.onDuty, true);
    assert.ok(String(tblQrPunchIn.body.log.method || '').includes('QR'));
    const tblQrPunchOut = await reqJson(port, 'POST', '/api/staff/punch', { action: 'PUNCH_OUT', method: 'QR', qrCode: 'https://pos.getfood.store/qr/smartadstech/T2' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(tblQrPunchOut.status, 200);
    assert.strictEqual(tblQrPunchOut.body.onDuty, false);

    const stLeave = await reqJson(port, 'POST', '/api/staff/leaves', { type: 'Sick Leave', fromDate: '2026-12-20', toDate: '2026-12-21', reason: 'Fever recovery' }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stLeave.status, 201);
    assert.strictEqual(stLeave.body.item.fromDate, '2026-12-20');

    const fl101OwnerTok = jwt.sign({ id: 'u_owner_fl101', restId: 'FL-101', role: 'Restaurant Owner', name: 'Owner' }, process.env.JWT_SECRET);
    const approveSync = await reqJson(port, 'PUT', '/api/restaurant/sync', {
      leaveRequests: [{ ...stLeave.body.item, status: 'Approved' }]
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(approveSync.status, 200);

    const stMe = await reqJson(port, 'GET', '/api/staff/me', null, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stMe.status, 200);
    assert.strictEqual(stMe.body.leaves[0].status, 'Approved');
    assert.strictEqual(stMe.body.user.onDuty, false);
    assert.ok(stMe.body.shiftWindow && Number(stMe.body.shiftWindow.dutyHours) === 8);

    // 11. Multi-date 1-click attendance security & hours-based salary with late punch tracking
    const unauthBulk = await reqJson(port, 'POST', '/api/restaurant/staff/attendance-bulk', {
      staffIds: ['st_qa_1'],
      dates: ['2026-12-01', '2026-12-02'],
      status: 'Present'
    }, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(unauthBulk.status, 403);

    const crossRestBulk = await reqJson(port, 'POST', '/api/restaurant/staff/attendance-bulk', {
      staffIds: ['st_qa_1'],
      dates: ['2026-12-01'],
      status: 'Present'
    }, { Authorization: 'Bearer ' + ownerToken });
    assert.strictEqual(crossRestBulk.status, 404);

    // Mark 3 dates in current IST month Present with late In 11:00 -> Out 17:00 (6h worked out of 8h duty => 120m late, ₹75/hr * 18h = ₹1,350)
    const curYm = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
    const multiDates = [`${curYm}-01`, `${curYm}-02`, `${curYm}-03`];
    const bulkRes = await reqJson(port, 'POST', '/api/restaurant/staff/attendance-bulk', {
      staffIds: ['st_qa_1'],
      dates: multiDates,
      status: 'Present',
      inTime: '11:00',
      outTime: '17:00'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(bulkRes.status, 200);
    assert.strictEqual(bulkRes.body.updatedCount, 3);

    const stMeAfter = await reqJson(port, 'GET', '/api/staff/me', null, { Authorization: 'Bearer ' + stLogin.body.token });
    assert.strictEqual(stMeAfter.status, 200);
    for (const dt of multiDates) {
      assert.strictEqual(stMeAfter.body.logs[dt].status, 'Present');
      assert.strictEqual(stMeAfter.body.logs[dt].isLate, true);
      assert.strictEqual(stMeAfter.body.logs[dt].lateMins, 120);
      assert.strictEqual(stMeAfter.body.logs[dt].totalMs, 6 * 3600000);
    }
    assert.strictEqual(stMeAfter.body.payroll.hourlyRate, 75);
    assert.ok(stMeAfter.body.payroll.creditedHours >= 18 && stMeAfter.body.payroll.creditedHours < 19);
    assert.ok(stMeAfter.body.payroll.lateDays >= 3);
    assert.ok(stMeAfter.body.payroll.earnedBasic >= 1350 && stMeAfter.body.payroll.earnedBasic < 1500);

    // 12. Support Auto-AI Reply (Hinglish/Hindi/English), Language Detection & Live Human Handoff
    const tktRes = await reqJson(port, 'POST', '/api/support/tickets', {
      subject: 'WhatsApp Connect Help',
      category: 'Technical Issue',
      priority: 'Normal',
      message: 'Sir mera WhatsApp QR link kaise connect karu bataiye plz'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(tktRes.status, 201);
    assert.strictEqual(tktRes.body.ticket.handlerMode, 'AI');
    assert.strictEqual(tktRes.body.ticket.lastDetectedLang, 'hinglish');
    assert.strictEqual(tktRes.body.ticket.messages.length, 2);
    assert.strictEqual(tktRes.body.ticket.messages[1].senderRole, 'AI');

    const hiReply = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/reply`, {
      text: 'मेरा पेमेंट अभी तक एक्टिवेट नहीं हुआ है कृपया मदद करें'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(hiReply.status, 200);
    assert.strictEqual(hiReply.body.ticket.lastDetectedLang, 'hi');
    assert.strictEqual(hiReply.body.ticket.messages[3].senderRole, 'AI');
    assert.ok(/[\u0900-\u097F]/.test(hiReply.body.ticket.messages[3].text), 'AI reply should be in Hindi Devanagari');

    const crossTransfer = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/transfer`, { mode: 'HUMAN' }, { Authorization: 'Bearer ' + ownerToken });
    assert.strictEqual(crossTransfer.status, 403);
    const forbiddenBackToAi = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/transfer`, { mode: 'AI' }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(forbiddenBackToAi.status, 403);

    const trHuman = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/transfer`, { mode: 'HUMAN' }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(trHuman.status, 200);
    assert.strictEqual(trHuman.body.handlerMode, 'HUMAN');
    const lastSys = trHuman.body.ticket.messages[trHuman.body.ticket.messages.length - 1];
    assert.strictEqual(lastSys.senderRole, 'SYSTEM');

    const postHumanMsg = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/reply`, {
      text: 'Hello team I am waiting live',
      clientMsgId: 'dedupe_msg_101'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(postHumanMsg.status, 200);
    assert.strictEqual(postHumanMsg.body.ticket.handlerMode, 'HUMAN');
    const msgCountBeforeDedupe = postHumanMsg.body.ticket.messages.length;

    const dupMsg = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/reply`, {
      text: 'Hello team I am waiting live',
      clientMsgId: 'dedupe_msg_101'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(dupMsg.status, 200);
    assert.strictEqual(dupMsg.body.deduplicated, true);
    assert.strictEqual(dupMsg.body.ticket.messages.length, msgCountBeforeDedupe);

    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const mediaMsg = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/reply`, {
      text: '',
      clientMsgId: 'media_msg_102',
      attachment: { name: 'bill.png', mime: 'image/png', size: 68, dataUrl: png1x1 }
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(mediaMsg.status, 200);
    assert.strictEqual(mediaMsg.body.ticket.messages[mediaMsg.body.ticket.messages.length - 1].attachment.kind, 'image');

    const badMediaMsg = await reqJson(port, 'POST', `/api/support/tickets/${tktRes.body.ticket.id}/reply`, {
      text: '',
      attachment: { name: 'xss.svg', mime: 'image/svg+xml', size: 20, dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(badMediaMsg.status, 400);

    // 13. Non-repeating conversational AI & restaurant cannot close own ticket
    const aiTkt = await reqJson(port, 'POST', '/api/support/tickets', {
      subject: 'WhatsApp QR link nahi ho raha',
      category: 'Technical Issue',
      priority: 'Normal',
      message: 'WhatsApp kaise connect karu?'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(aiTkt.status, 201);
    const ai1 = aiTkt.body.ticket.messages[1].text;

    const aiTurn2 = await reqJson(port, 'POST', `/api/support/tickets/${aiTkt.body.ticket.id}/reply`, {
      text: 'nahi hua still error aa raha hai'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(aiTurn2.status, 200);
    const ai2 = aiTurn2.body.ticket.messages[aiTurn2.body.ticket.messages.length - 1].text;
    assert.notStrictEqual(ai2, ai1, 'AI must not repeat the exact same reply on follow-up');

    const aiTurn3 = await reqJson(port, 'POST', `/api/support/tickets/${aiTkt.body.ticket.id}/reply`, {
      text: 'ok thanks'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(aiTurn3.status, 200);
    const ai3 = aiTurn3.body.ticket.messages[aiTurn3.body.ticket.messages.length - 1].text;
    assert.notStrictEqual(ai3, ai2);
    assert.notStrictEqual(ai3, ai1);

    // Server-side 4s duplicate-tap protection even with a different clientMsgId
    const rapid1 = await reqJson(port, 'POST', `/api/support/tickets/${aiTkt.body.ticket.id}/reply`, {
      text: 'unique test message for rapid double tap check',
      clientMsgId: 'tap_a'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    const cntAfterRapid1 = rapid1.body.ticket.messages.length;
    const rapid2 = await reqJson(port, 'POST', `/api/support/tickets/${aiTkt.body.ticket.id}/reply`, {
      text: 'unique test message for rapid double tap check',
      clientMsgId: 'tap_b'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(rapid2.status, 200);
    assert.strictEqual(rapid2.body.deduplicated, true);
    assert.strictEqual(rapid2.body.ticket.messages.length, cntAfterRapid1);

    // Restaurant owner MUST NOT be able to close its own ticket
    const restCloseDenied = await reqJson(port, 'PATCH', `/api/support/tickets/${aiTkt.body.ticket.id}/status`, {
      status: 'Closed'
    }, { Authorization: 'Bearer ' + fl101OwnerTok });
    assert.strictEqual(restCloseDenied.status, 403);

    console.log('ALL_ONLINE_STORE_AND_CUSTOMER_TESTS_PASSED');
  } finally {
    try { server.closeAllConnections && server.closeAllConnections(); } catch (e) {}
    server.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
