const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const tmpDb = path.join(os.tmpdir(), `fitlite-sec-test-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
process.env.NODE_ENV = 'test';
process.env.FITLITE_DB_PATH = tmpDb;
process.env.FITLITE_DISABLE_SUPABASE = '1';
process.env.FITLITE_TEST_RETURN_OTP = '1';
process.env.SMS_OTP_PROVIDER = 'test_mock';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.JWT_SECRET = 'sec_test_jwt_' + crypto.randomBytes(12).toString('hex');
process.env.SUPPORT_VAULT_KEY = 'sec_test_vault_' + crypto.randomBytes(12).toString('hex');
process.env.CASHFREE_WEBHOOK_SECRET = 'sec_test_cf_wh_secret';
process.env.CASHFREE_SECRET_KEY = 'sec_test_cf_wh_secret';
process.env.SUPERADMIN_PASSWORD = 'TestSuperAdmin!987';
process.env.SA_GATE_PIN = String(562 * 1000);
process.env.FITLITE_WA_TEST_MOCK = '1';

const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { readDb, writeDb } = require('./db');
const { server } = require('./server');

function httpReq(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined && body !== null
      ? (typeof body === 'string' ? body : JSON.stringify(body))
      : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(data && !headers['Content-Type'] && !headers['content-type'] ? { 'Content-Type': 'application/json' } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, body: json || raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function seedSecurityTestDb() {
  const db = readDb();
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 30 * 86400000).toISOString();
  const baseTables = (itemId, price) => ({
    T1: {
      label: 'Table 1',
      seats: [
        { seatNo: 1, guest: 'Guest A', items: [{ id: itemId, name: 'Test Dish', price, qty: 2 }], discount: 0, visitReserved: false, visitCompleted: false },
        { seatNo: 2, guest: 'Seat 2', items: [], discount: 0 },
        { seatNo: 3, guest: 'Seat 3', items: [], discount: 0 },
        { seatNo: 4, guest: 'Seat 4', items: [], discount: 0 }
      ]
    }
  });

  db.restaurants = [
    {
      id: 'FL-A',
      name: 'Tenant A Cafe',
      slug: 'tenanta',
      status: 'Active',
      email: 'ownera@example.com',
      mobile: '9911000001',
      taxMode: 'NON_GST',
      upiId: 'tenanta@upi',
      plan: 'PRO',
      subscription: { planId: 'PRO', status: 'ACTIVE', billingCycle: 'monthly', activatedAt: nowIso, expiresAt: expIso },
      usage: { completedVisits: 0, reservedVisits: 0 },
      menu: [{ id: 'mA1', name: 'Paneer Tikka', price: 240, cat: 'Starters', inStock: true }],
      tables: baseTables('mA1', 240),
      billHistory: [{
        id: 'INV-FORMULA-1',
        date: '2026-12-13',
        time: '12:00 PM',
        table: '=cmd|calc!A0',
        duration: '10 min',
        method: '+Cash',
        taxLabel: 'Non-GST',
        total: 480
      }],
      onlineOrders: [{
        id: 'ORD-A-1',
        orderNumber: 'ORD-A-1',
        status: 'New Order',
        paymentMethod: 'Cash on Delivery',
        items: [{ id: 'mA1', name: 'Paneer Tikka', unitPrice: 240, qty: 1 }]
      }]
    },
    {
      id: 'FL-B',
      name: 'Tenant B Bistro',
      slug: 'tenantb',
      status: 'Active',
      email: 'ownerb@example.com',
      mobile: '9911000002',
      taxMode: 'nongst',
      upiId: 'tenantb@upi',
      plan: 'PRO',
      subscription: { planId: 'PRO', status: 'ACTIVE', billingCycle: 'monthly', activatedAt: nowIso, expiresAt: expIso },
      usage: { completedVisits: 0, reservedVisits: 0 },
      menu: [{ id: 'mB1', name: 'Masala Dosa', price: 150, cat: 'South', inStock: true }],
      tables: baseTables('mB1', 150),
      billHistory: [],
      onlineOrders: [{
        id: 'ORD-B-1',
        orderNumber: 'ORD-B-1',
        status: 'New Order',
        paymentMethod: 'Cash on Delivery',
        items: [{ id: 'mB1', name: 'Masala Dosa', unitPrice: 150, qty: 1 }]
      }]
    }
  ];

  db.staff = [
    {
      id: 'sa_root',
      restId: 'PLATFORM',
      role: 'Superadmin',
      name: 'Root Superadmin',
      email: 'superadmin@fitlite.local',
      mobile: '9000000000',
      mpinHash: bcrypt.hashSync(process.env.SUPERADMIN_PASSWORD, 10),
      accountStatus: 'Active'
    },
    {
      id: 'pt_sup_1',
      restId: 'PLATFORM',
      role: 'PlatformTeam',
      teamMemberId: 'tm_sup_1',
      name: 'Support Agent',
      email: 'support-team@fitlite.local',
      mobile: '9000000009',
      mpinHash: bcrypt.hashSync('Support!123', 10),
      accountStatus: 'Active'
    },
    {
      id: 'u_owner_a',
      restId: 'FL-A',
      role: 'Co-Founder',
      name: 'Owner A',
      email: 'ownera@example.com',
      mobile: '9911000001',
      mpinHash: bcrypt.hashSync('OwnerA!123', 10),
      accountStatus: 'Active'
    },
    {
      id: 'u_waiter_a',
      restId: 'FL-A',
      empId: 'EMP-W1',
      role: 'Waiter',
      name: 'Waiter A',
      email: 'waitera@example.com',
      mobile: '9911001100',
      mpin: '4321', // intentional legacy plaintext to test automatic bcrypt migration on login
      accountStatus: 'Active',
      customPerms: { att_selfie: true }
    },
    {
      id: 'u_ca_a',
      restId: 'FL-A',
      role: 'CA',
      name: 'CA A',
      email: 'caa@example.com',
      mobile: '9911002200',
      mpinHash: bcrypt.hashSync('CaPass!123', 10),
      accountStatus: 'Active'
    },
    {
      id: 'u_owner_b',
      restId: 'FL-B',
      role: 'Co-Founder',
      name: 'Owner B',
      email: 'ownerb@example.com',
      mobile: '9911000002',
      mpinHash: bcrypt.hashSync('OwnerB!123', 10),
      accountStatus: 'Active'
    }
  ];

  db.companyTeam = {
    members: [{
      id: 'tm_sup_1',
      staffId: 'pt_sup_1',
      name: 'Support Agent',
      email: 'support-team@fitlite.local',
      role: 'Support',
      status: 'Active',
      permissions: { sa_help: true, sa_support: true, sa_plans: false, sa_restaurants: false }
    }],
    tasks: [],
    activities: [],
    selectedRole: 'Support'
  };

  db.linkedDevices = [
    { id: 'dev-a', restId: 'FL-A', name: 'POS A Desktop', status: 'Active', createdAt: nowIso },
    { id: 'dev-b', restId: 'FL-B', name: 'POS B Desktop', status: 'Active', createdAt: nowIso }
  ];

  db.supportTickets = [
    { id: 'TKT-A-1', restId: 'FL-A', restaurant: 'Tenant A Cafe', subject: 'Printer query', status: 'Open', createdAt: nowIso, updatedAt: nowIso, messages: [{ sender: 'Restaurant', text: 'Help A', time: '10:00 AM' }] },
    { id: 'TKT-B-1', restId: 'FL-B', restaurant: 'Tenant B Bistro', subject: 'Billing query', status: 'Open', createdAt: nowIso, updatedAt: nowIso, messages: [{ sender: 'Restaurant', text: 'Private B secret', time: '10:05 AM' }] }
  ];

  db.cashfreeOrders = {
    CF_ORD_SEC_1: {
      orderId: 'CF_ORD_SEC_1',
      restId: 'FL-A',
      planId: 'PRO',
      billingCycle: 'monthly',
      type: 'PLAN',
      targetId: 'PRO',
      amount: 1149,
      currency: 'INR',
      status: 'CREATED',
      createdAt: nowIso
    }
  };

  db.receipts = [];
  db.paymentRequests = [];
  db.customerOtpRequests = [];
  writeDb(db);
}

(async () => {
  seedSecurityTestDb();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const ownerAToken = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder', name: 'Owner A', email: 'ownera@example.com', deviceId: 'dev-a' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const ownerBToken = jwt.sign({ id: 'u_owner_b', restId: 'FL-B', role: 'Co-Founder', name: 'Owner B', email: 'ownerb@example.com', deviceId: 'dev-b' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const waiterAToken = jwt.sign({ id: 'u_waiter_a', restId: 'FL-A', role: 'Waiter', name: 'Waiter A', email: 'waitera@example.com' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const caAToken = jwt.sign({ id: 'u_ca_a', restId: 'FL-A', role: 'CA', name: 'CA A', email: 'caa@example.com' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const ptSupportToken = jwt.sign({ id: 'pt_sup_1', restId: 'PLATFORM', role: 'PlatformTeam', teamMemberId: 'tm_sup_1', name: 'Support Agent', email: 'support-team@fitlite.local', permissions: { sa_help: true, sa_support: true } }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const saToken = jwt.sign({ id: 'sa_root', restId: 'PLATFORM', role: 'Superadmin', name: 'Root Superadmin', email: 'superadmin@fitlite.local' }, process.env.JWT_SECRET, { expiresIn: '1h' });

  try {
    // 1. Security Headers & Strict CORS Allowlist
    const hdrRes = await httpReq(port, 'GET', '/api/health', null, { Origin: 'https://pos.getfood.store', 'X-Forwarded-Proto': 'https' });
    assert.strictEqual(hdrRes.status, 200);
    assert.strictEqual(hdrRes.headers['x-frame-options'], 'DENY');
    assert.strictEqual(hdrRes.headers['x-content-type-options'], 'nosniff');
    assert.ok(String(hdrRes.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"));
    assert.ok(String(hdrRes.headers['strict-transport-security'] || '').includes('max-age=31536000'));
    assert.strictEqual(hdrRes.headers['access-control-allow-origin'], 'https://pos.getfood.store');

    const badCors = await httpReq(port, 'GET', '/api/health', null, { Origin: 'https://evil-attacker.example' });
    assert.strictEqual(badCors.headers['access-control-allow-origin'], undefined);

    // 2. Unregistered & Privileged Email OTP Verify-Code Bypass Blocked (even with valid email OTP)
    const sendUnreg = await httpReq(port, 'POST', '/api/auth/send-code', { email: 'hacker@unregistered.example', purpose: 'login' });
    assert.strictEqual(sendUnreg.status, 200);
    const unregOtp = await httpReq(port, 'POST', '/api/auth/verify-code', { email: 'hacker@unregistered.example', code: sendUnreg.body.testOtp, purpose: 'login' });
    assert.strictEqual(unregOtp.status, 401);
    assert.strictEqual(unregOtp.body.token, undefined);

    const sendSa = await httpReq(port, 'POST', '/api/auth/send-code', { email: 'superadmin@fitlite.local', purpose: 'login' });
    assert.strictEqual(sendSa.status, 200);
    const saOtp = await httpReq(port, 'POST', '/api/auth/verify-code', { email: 'superadmin@fitlite.local', code: sendSa.body.testOtp, purpose: 'login' });
    assert.strictEqual(saOtp.status, 403);
    assert.strictEqual(saOtp.body.token, undefined);

    const sendPt = await httpReq(port, 'POST', '/api/auth/send-code', { email: 'support-team@fitlite.local', purpose: 'login' });
    assert.strictEqual(sendPt.status, 200);
    const ptOtp = await httpReq(port, 'POST', '/api/auth/verify-code', { email: 'support-team@fitlite.local', code: sendPt.body.testOtp, purpose: 'login' });
    assert.strictEqual(ptOtp.status, 403);
    assert.strictEqual(ptOtp.body.token, undefined);

    // 3. Unauthorized Superadmin & PlatformTeam Least-Privilege Enforcement
    const ownerSaPricing = await httpReq(port, 'PUT', '/api/superadmin/pricing', { plans: {} }, { Authorization: 'Bearer ' + ownerAToken });
    assert.strictEqual(ownerSaPricing.status, 403);

    const waiterSaSmtp = await httpReq(port, 'GET', '/api/superadmin/smtp-settings', null, { Authorization: 'Bearer ' + waiterAToken });
    assert.strictEqual(waiterSaSmtp.status, 403);

    const ptSupportPricing = await httpReq(port, 'PUT', '/api/superadmin/pricing', { plans: {} }, { Authorization: 'Bearer ' + ptSupportToken });
    assert.strictEqual(ptSupportPricing.status, 403);

    const ptSupportSmtp = await httpReq(port, 'GET', '/api/superadmin/smtp-settings', null, { Authorization: 'Bearer ' + ptSupportToken });
    assert.strictEqual(ptSupportSmtp.status, 403);

    const ptSupportTickets = await httpReq(port, 'GET', '/api/support/tickets', null, { Authorization: 'Bearer ' + ptSupportToken });
    assert.strictEqual(ptSupportTickets.status, 200);

    // 4. Staff Privilege Escalation Blocked
    const waiterSyncUpi = await httpReq(port, 'PUT', '/api/restaurant/sync', {
      profile: { upiId: 'attacker@upi' },
      staff: [{ id: 'u_waiter_a', role: 'Restaurant Owner', name: 'Waiter Hijack' }]
    }, { Authorization: 'Bearer ' + waiterAToken });
    assert.strictEqual(waiterSyncUpi.status, 200); // payload silently ignores owner/manager fields for Waiter
    const dbAfterWaiterSync = readDb();
    assert.strictEqual(dbAfterWaiterSync.restaurants.find(r => r.id === 'FL-A').upiId, 'tenanta@upi');
    assert.strictEqual(dbAfterWaiterSync.staff.find(s => s.id === 'u_waiter_a').role, 'Waiter');

    const waiterWelcome = await httpReq(port, 'POST', '/api/restaurant/staff/send-welcome', { staffId: 'u_waiter_a', email: 'waitera@example.com' }, { Authorization: 'Bearer ' + waiterAToken });
    assert.strictEqual(waiterWelcome.status, 403);

    const waiterOrderPatch = await httpReq(port, 'PATCH', '/api/store/orders/ORD-A-1/status', { status: 'Accepted' }, { Authorization: 'Bearer ' + waiterAToken });
    assert.strictEqual(waiterOrderPatch.status, 403);

    const caOrderPatch = await httpReq(port, 'PATCH', '/api/store/orders/ORD-A-1/status', { status: 'Accepted' }, { Authorization: 'Bearer ' + caAToken });
    assert.strictEqual(caOrderPatch.status, 403);

    // 5. Cross-Restaurant Tenant Isolation (IDOR)
    const crossTicketRead = await httpReq(port, 'GET', '/api/support/tickets', null, { Authorization: 'Bearer ' + ownerAToken });
    assert.strictEqual(crossTicketRead.status, 200);
    assert.ok(crossTicketRead.body.tickets.every(t => t.restId === 'FL-A'));
    assert.ok(!crossTicketRead.body.tickets.some(t => t.id === 'TKT-B-1'));

    const crossTicketReply = await httpReq(port, 'POST', '/api/support/tickets/TKT-B-1/reply', { text: 'hijack' }, { Authorization: 'Bearer ' + ownerAToken });
    assert.strictEqual(crossTicketReply.status, 403);

    const crossDeviceDel = await httpReq(port, 'DELETE', '/api/auth/devices/dev-b', null, { Authorization: 'Bearer ' + ownerAToken });
    assert.strictEqual(crossDeviceDel.status, 404);

    // 6. JWT Expiry, Forged Sig, ForceReset Scope, Cookie+CSRF, Device Revocation & Password Change Invalidation
    const expiredJwt = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder' }, process.env.JWT_SECRET, { expiresIn: -10 });
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + expiredJwt })).status, 401);

    const badSigJwt = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder' }, 'wrong_secret_key', { expiresIn: '1h' });
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + badSigJwt })).status, 401);

    const forceResetJti = 'jti-sec-test-1';
    const forceResetJwt = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder', forceReset: true, tokenScope: 'FORCE_RESET', jti: forceResetJti }, process.env.JWT_SECRET, { expiresIn: '15m' });
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + forceResetJwt })).status, 401);

    // Cookie + Double-Submit CSRF verification
    const cookieNoCsrf = await httpReq(port, 'DELETE', '/api/auth/devices/dev-b', null, { Cookie: `fitlite_auth_token=${ownerAToken}; fitlite_csrf=csrf123` });
    assert.strictEqual(cookieNoCsrf.status, 403);
    const cookieWithCsrf = await httpReq(port, 'DELETE', '/api/auth/devices/dev-b', null, { Cookie: `fitlite_auth_token=${ownerAToken}; fitlite_csrf=csrf123`, 'X-Fitlite-CSRF': 'csrf123' });
    assert.strictEqual(cookieWithCsrf.status, 404); // CSRF passed -> reached tenant-scoped 404

    // Single-use force reset + passwordChangedAt invalidation
    const issuedBeforeReset = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder', iat: Math.floor(Date.now() / 1000) - 5 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const resetOnce = await httpReq(port, 'POST', '/api/auth/set-new-password', { tempToken: forceResetJwt, newPassword: 'NewStrongPass!99' });
    assert.strictEqual(resetOnce.status, 200);
    // Replay same JTI must fail
    const resetReplay = await httpReq(port, 'POST', '/api/auth/set-new-password', { tempToken: forceResetJwt, newPassword: 'AnotherPass!99' });
    assert.strictEqual(resetReplay.status, 401);
    // Old token issued before passwordChangedAt must fail
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + issuedBeforeReset })).status, 401);

    // Device revocation invalidates device-bound token immediately
    const ownerAFreshToken = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder', deviceId: 'dev-a', iat: Math.floor(Date.now() / 1000) + 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + ownerAFreshToken })).status, 200);
    const revokeA = await httpReq(port, 'DELETE', '/api/auth/devices/dev-a', null, { Authorization: 'Bearer ' + ownerAFreshToken });
    assert.strictEqual(revokeA.status, 200);
    assert.strictEqual((await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + ownerAFreshToken })).status, 401);

    // 7. Staff login auto-migrates legacy plaintext mpin -> bcrypt & SA /api/state hides passwords
    const staffLoginOk = await httpReq(port, 'POST', '/api/staff/login', { identifier: 'EMP-W1', mpin: '4321' });
    assert.strictEqual(staffLoginOk.status, 200);
    const dbAfterStaffLogin = readDb();
    const wRec = dbAfterStaffLogin.staff.find(s => s.id === 'u_waiter_a');
    assert.strictEqual(wRec.mpin, undefined);
    assert.ok(String(wRec.mpinHash || '').startsWith('$2'));

    const saState = await httpReq(port, 'GET', '/api/state', null, { Authorization: 'Bearer ' + saToken });
    assert.strictEqual(saState.status, 200);
    assert.ok((saState.body.restaurants || []).every(r => !r.lastTempPassword && !r.supportPasswordEnc));

    // 8. Socket.IO EIO v4 Auth & Cross-Room Join Enforcement
    const unauthOpen = await httpReq(port, 'GET', '/socket.io/?EIO=4&transport=polling');
    assert.strictEqual(unauthOpen.status, 200);
    const unauthSid = JSON.parse(unauthOpen.raw.slice(1)).sid;
    await httpReq(port, 'POST', `/socket.io/?EIO=4&transport=polling&sid=${unauthSid}`, '40', { 'Content-Type': 'text/plain;charset=UTF-8' });
    const unauthErr = await httpReq(port, 'GET', `/socket.io/?EIO=4&transport=polling&sid=${unauthSid}`);
    assert.ok(unauthErr.raw.includes('SOCKET_AUTH_REQUIRED'), 'Expected SOCKET_AUTH_REQUIRED, got ' + unauthErr.raw);

    const forceOpen = await httpReq(port, 'GET', '/socket.io/?EIO=4&transport=polling', null, { Authorization: 'Bearer ' + forceResetJwt });
    assert.strictEqual(forceOpen.status, 200);
    const forceSid = JSON.parse(forceOpen.raw.slice(1)).sid;
    await httpReq(port, 'POST', `/socket.io/?EIO=4&transport=polling&sid=${forceSid}`, '40', { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: 'Bearer ' + forceResetJwt });
    const forceErr = await httpReq(port, 'GET', `/socket.io/?EIO=4&transport=polling&sid=${forceSid}`, null, { Authorization: 'Bearer ' + forceResetJwt });
    assert.ok(forceErr.raw.includes('44{'), 'Expected Socket.IO connect_error packet, got ' + forceErr.raw);

    const ownerACleanToken = jwt.sign({ id: 'u_owner_a', restId: 'FL-A', role: 'Co-Founder', iat: Math.floor(Date.now() / 1000) + 2 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const eioOpen = await httpReq(port, 'GET', '/socket.io/?EIO=4&transport=polling', null, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(eioOpen.status, 200);
    const sid = JSON.parse(eioOpen.raw.slice(1)).sid;
    await httpReq(port, 'POST', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, '40', { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: 'Bearer ' + ownerACleanToken });
    await httpReq(port, 'GET', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, null, { Authorization: 'Bearer ' + ownerACleanToken });
    await httpReq(port, 'POST', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, '42["join_restaurant","FL-B"]', { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: 'Bearer ' + ownerACleanToken });
    const roomErrPoll = await httpReq(port, 'GET', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, null, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.ok(roomErrPoll.raw.includes('UNAUTHORIZED_ROOM_JOIN'), 'Expected UNAUTHORIZED_ROOM_JOIN, got ' + roomErrPoll.raw);
    await httpReq(port, 'POST', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, '42["join_superadmin"]', { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: 'Bearer ' + ownerACleanToken });
    const saErrPoll = await httpReq(port, 'GET', `/socket.io/?EIO=4&transport=polling&sid=${sid}`, null, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.ok(saErrPoll.raw.includes('UNAUTHORIZED_SUPERADMIN_JOIN'), 'Expected UNAUTHORIZED_SUPERADMIN_JOIN, got ' + saErrPoll.raw);

    // 9. Cashfree Webhook Signature Verification, Replay Window & Idempotency
    const whPayload = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: {
          order_id: 'CF_ORD_SEC_1',
          order_amount: 1149,
          order_currency: 'INR',
          order_tags: { restId: 'FL-A', planId: 'PRO', billingCycle: 'monthly', type: 'PLAN', targetId: 'PRO' }
        }
      }
    });
    const noSigWh = await httpReq(port, 'POST', '/api/webhooks/cashfree', whPayload);
    assert.strictEqual(noSigWh.status, 401);

    const nowTs = String(Math.floor(Date.now() / 1000));
    const spoofWh = await httpReq(port, 'POST', '/api/webhooks/cashfree', whPayload, { 'x-webhook-timestamp': nowTs, 'x-webhook-signature': 'ZmFrZV9zaWduYXR1cmU=' });
    assert.strictEqual(spoofWh.status, 400);

    const staleTs = String(Math.floor((Date.now() - 20 * 60 * 1000) / 1000));
    const staleSig = crypto.createHmac('sha256', process.env.CASHFREE_WEBHOOK_SECRET).update(staleTs + whPayload).digest('base64');
    const staleWh = await httpReq(port, 'POST', '/api/webhooks/cashfree', whPayload, { 'x-webhook-timestamp': staleTs, 'x-webhook-signature': staleSig });
    assert.strictEqual(staleWh.status, 400);

    const validSig = crypto.createHmac('sha256', process.env.CASHFREE_WEBHOOK_SECRET).update(nowTs + whPayload).digest('base64');
    const validWh1 = await httpReq(port, 'POST', '/api/webhooks/cashfree', whPayload, { 'x-webhook-timestamp': nowTs, 'x-webhook-signature': validSig });
    assert.strictEqual(validWh1.status, 200);
    const receiptsAfter1 = readDb().receipts.length;

    const validWhDup = await httpReq(port, 'POST', '/api/webhooks/cashfree', whPayload, { 'x-webhook-timestamp': nowTs, 'x-webhook-signature': validSig });
    assert.strictEqual(validWhDup.status, 200);
    assert.strictEqual(readDb().receipts.length, receiptsAfter1); // Idempotent: no duplicate receipt

    // 10. Bill Settlement Server Subtotal Sanity & CSV Formula Neutralization
    const billRes = await httpReq(port, 'POST', '/api/bills/settle', {
      tableKey: 'T1',
      seatIdx: 0,
      method: 'Cash',
      grandTotal: 1, // tampered ₹1 instead of 2 * 240 = 480
      taxLabel: 'Non-GST'
    }, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(billRes.status, 200);
    assert.strictEqual(billRes.body.bill.total, 480);

    const csvRes = await httpReq(port, 'GET', '/api/history/export.csv', null, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(csvRes.status, 200);
    assert.ok(csvRes.raw.includes('"\'=cmd|calc!A0"') || csvRes.raw.includes("'=cmd|calc!A0"));
    assert.ok(csvRes.raw.includes("'+Cash"));

    // 11. Customer QR Ordering Server Pricing & HttpOnly Device Cookie
    const qrRes = await httpReq(port, 'POST', '/api/public/qr-order', {
      restId: 'FL-B',
      tableKey: 'T1',
      seatIdx: 0,
      guestName: 'QR Guest',
      items: [{ id: 'mB1', qty: 1, price: 1 }]
    });
    assert.strictEqual(qrRes.status, 200);
    const setCookies = Array.isArray(qrRes.headers['set-cookie']) ? qrRes.headers['set-cookie'].join('; ') : String(qrRes.headers['set-cookie'] || '');
    assert.ok(setCookies.includes('fitlite_qr_did=') && /HttpOnly/i.test(setCookies));
    const dbAfterQr = readDb();
    const addedItem = dbAfterQr.restaurants.find(r => r.id === 'FL-B').tables.T1.seats[0].items.slice(-1)[0];
    assert.strictEqual(addedItem.price, 150);

    // 12. Brute-Force Protection (Staff Login, Reset Password OTP, Customer OTP)
    for (let i = 0; i < 5; i++) {
      const r = await httpReq(port, 'POST', '/api/staff/login', { identifier: 'EMP-W1', mpin: '0000' });
      assert.strictEqual(r.status, 401);
    }
    const staffLocked = await httpReq(port, 'POST', '/api/staff/login', { identifier: 'EMP-W1', mpin: '4321' });
    assert.strictEqual(staffLocked.status, 429);

    for (let i = 0; i < 5; i++) {
      const r = await httpReq(port, 'POST', '/api/auth/reset-password', { email: 'ownera@example.com', otp: '111111', newPassword: 'Password!1' });
      assert.strictEqual(r.status, 400);
    }
    const pwdLocked = await httpReq(port, 'POST', '/api/auth/reset-password', { email: 'ownera@example.com', otp: '111111', newPassword: 'Password!1' });
    assert.strictEqual(pwdLocked.status, 429);

    for (let i = 0; i < 5; i++) {
      const r = await httpReq(port, 'POST', '/api/customer/auth/verify-otp', { mobile: '9911887766', otp: '999999', purpose: 'LOGIN' });
      assert.strictEqual(r.status, 400);
    }
    const custLocked = await httpReq(port, 'POST', '/api/customer/auth/verify-otp', { mobile: '9911887766', otp: '999999', purpose: 'LOGIN' });
    assert.strictEqual(custLocked.status, 429);

    // 13. Superadmin Pre-Login 6-Digit Security Gate & Targeted Promo Bypass Block
    const gateSt0 = await httpReq(port, 'GET', '/api/superadmin/gate/status');
    assert.strictEqual(gateSt0.status, 200);
    assert.strictEqual(gateSt0.body.unlocked, false);

    // Superadmin login & forgot-password MUST be blocked before unlocking 6-digit gate
    const saLoginBlocked = await httpReq(port, 'POST', '/api/auth/login', { identifier: 'superadmin@fitlite.local', password: process.env.SUPERADMIN_PASSWORD });
    assert.strictEqual(saLoginBlocked.status, 403);
    assert.strictEqual(saLoginBlocked.body.code, 'SA_GATE_REQUIRED');

    const ptLoginBlocked = await httpReq(port, 'POST', '/api/auth/login', { identifier: 'support-team@fitlite.local', password: 'Support!123' });
    assert.strictEqual(ptLoginBlocked.status, 403);
    assert.strictEqual(ptLoginBlocked.body.code, 'SA_GATE_REQUIRED');

    const saForgotBlocked = await httpReq(port, 'POST', '/api/auth/forgot-password', { email: 'superadmin@fitlite.local' });
    assert.strictEqual(saForgotBlocked.status, 403);
    assert.strictEqual(saForgotBlocked.body.code, 'SA_GATE_REQUIRED');

    // Wrong 6-digit codes reject (401) without revealing code
    const badGate = await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: '111111' });
    assert.strictEqual(badGate.status, 401);

    // Valid 6-digit code unlocks gate & issues HttpOnly cookie + gateToken
    const okGate = await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: process.env.SA_GATE_PIN });
    assert.strictEqual(okGate.status, 200);
    assert.strictEqual(okGate.body.unlocked, true);
    assert.ok(okGate.body.gateToken);
    const gateCookies = Array.isArray(okGate.headers['set-cookie']) ? okGate.headers['set-cookie'].join('; ') : String(okGate.headers['set-cookie'] || '');
    assert.ok(gateCookies.includes('fitlite_sa_gate=') && /HttpOnly/i.test(gateCookies));

    // Superadmin login succeeds once valid SA gate proof is supplied
    const saLoginOk = await httpReq(port, 'POST', '/api/auth/login', { identifier: 'superadmin@fitlite.local', password: process.env.SUPERADMIN_PASSWORD }, { 'X-SA-Gate-Token': okGate.body.gateToken });
    assert.strictEqual(saLoginOk.status, 200);
    assert.ok(saLoginOk.body.token);

    // Private targeted promo cannot be claimed by uninvited restaurant
    const dbOffer = readDb();
    dbOffer.offers = dbOffer.offers || [];
    dbOffer.offers.push({ code: 'VIPBONLY', planId: 'PRO', billingCycle: 'monthly', discountType: 'pct', discountValue: 50, active: true, targetRestIds: ['FL-B'] });
    writeDb(dbOffer);
    const claimSteal = await httpReq(port, 'POST', '/api/offers/claim', { code: 'VIPBONLY' }, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(claimSteal.status, 403);

    // Brute-force lockout on SA Gate (5 wrong attempts -> 429)
    for (let i = 0; i < 4; i++) {
      const r = await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: '000000' }, { 'X-Forwarded-For': '198.51.100.77' });
      assert.strictEqual(r.status, 401);
    }
    assert.strictEqual((await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: '000000' }, { 'X-Forwarded-For': '198.51.100.77' })).status, 401);
    assert.strictEqual((await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: process.env.SA_GATE_PIN }, { 'X-Forwarded-For': '198.51.100.77' })).status, 429);

    // 14. Payment Tampering Rejection on UPI Collect & Manual Pay
    const tamperedUpi = await httpReq(port, 'POST', '/api/subscriptions/upi-request', {
      type: 'PLAN', targetId: 'ENTERPRISE', billingCycle: 'monthly', amount: 1, customerUpiId: 'fraud@ybl'
    }, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(tamperedUpi.status, 400, 'Tampered ₹1 UPI collect request must be rejected');

    const tamperedManual = await httpReq(port, 'POST', '/api/subscriptions/pay', {
      type: 'PLAN', targetId: 'GROWTH', billingCycle: 'monthly', amount: 5, utr: 'TAMPER123456'
    }, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(tamperedManual.status, 400, 'Tampered ₹5 manual UTR payment must be rejected');

    const validUpi = await httpReq(port, 'POST', '/api/subscriptions/upi-request', {
      type: 'PLAN', targetId: 'STARTER', billingCycle: 'monthly', customerUpiId: 'honest@ybl'
    }, { Authorization: 'Bearer ' + ownerACleanToken });
    assert.strictEqual(validUpi.status, 200);
    assert.strictEqual(validUpi.body.request.amount, 349, 'Server must compute canonical ₹349 Starter price');

    // 15. Enforced CSP Header, Self-Hosted Vendor & Safe CSV Menu Import (Zero xlsx CVE)
    const rootRes = await httpReq(port, 'GET', '/', null);
    assert.strictEqual(rootRes.status, 200);
    const cspVal = String(rootRes.headers['content-security-policy'] || '');
    assert.ok(cspVal, 'Enforcing Content-Security-Policy header must be present');
    assert.ok(!rootRes.headers['content-security-policy-report-only'], 'Report-Only CSP must be upgraded to enforcing');
    const scriptDirective = cspVal.split(';').find(d => d.trim().startsWith('script-src')) || '';
    assert.ok(scriptDirective && !scriptDirective.includes("'unsafe-inline'"), 'script-src must not allow unsafe-inline');

    const { parseImportedMenuBuffer } = require('./menuImporter');
    const csvSample = Buffer.from('Dish Name,Price,Category,Veg\nPaneer Tikka,240,Starters,Veg\nChicken Biryani,320,Biryani,Non-Veg\n', 'utf8');
    const parsedMenu = await parseImportedMenuBuffer({ filename: 'menu.csv', mimeType: 'text/csv', buffer: csvSample });
    assert.strictEqual(parsedMenu.items.length, 2);
    assert.strictEqual(parsedMenu.items[0].price, 240);
    assert.strictEqual(parsedMenu.items[1].veg, false);

    // 16. Gzip Compression + Store Subdomain Admin Isolation
    const gzRes = await httpReq(port, 'GET', '/', null, { 'Accept-Encoding': 'gzip' });
    assert.strictEqual(gzRes.status, 200);
    assert.strictEqual(gzRes.headers['content-encoding'], 'gzip', 'Gzip compression must be enabled for large HTML/JS responses');

    const storeSaBlock = await httpReq(port, 'GET', '/superadmin', null, { Host: 'demo-resturent.getfood.store' });
    assert.strictEqual(storeSaBlock.status, 404, 'Customer store subdomain must never serve /superadmin');

    console.log('ALL_SECURITY_HARDENING_TESTS_PASSED (16/16 suites verified)');
  } finally {
    try { server.closeAllConnections && server.closeAllConnections(); } catch (_) {}
    server.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
