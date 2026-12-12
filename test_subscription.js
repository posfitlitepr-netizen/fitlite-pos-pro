const assert = require('assert');
const ent = require('./entitlements');

function mockDb() {
  return {
    globalFeatures: { cashfree: false, whatsappAutomation: false },
    companyPayment: { upiId: 'fitlite@icici', name: 'FitLite.Pos Technologies' },
    planOverrides: {},
    paymentRequests: [],
    receipts: [],
    notifications: [],
    auditLogs: [],
    restaurants: [
      {
        id: 'FL-101', name: 'Free Cafe', status: 'Active',
        subscription: { planId: 'FREE', status: 'ACTIVE', billingCycle: 'monthly', activatedAt: '2026-12-01T00:00:00Z', expiresAt: null },
        usage: { completedVisits: 99, reservedVisits: 0 },
        restrictions: {}, overrides: {}, activeAddons: []
      },
      {
        id: 'FL-102', name: 'Enterprise Hotel', status: 'Active',
        subscription: { planId: 'ENTERPRISE', status: 'ACTIVE', billingCycle: 'yearly', activatedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-12-01T00:00:00Z' },
        usage: { completedVisits: 25000, reservedVisits: 0 },
        restrictions: {}, overrides: {}, activeAddons: []
      }
    ]
  };
}

// 1. Test all 5 plans exist with exact monthly & yearly pricing
assert.strictEqual(ent.PLAN_ORDER.length, 5);
assert.strictEqual(ent.PLANS.FREE.monthlyPrice, 0);
assert.strictEqual(ent.PLANS.STARTER.monthlyPrice, 349);
assert.strictEqual(ent.PLANS.STARTER.yearlyPrice, 3490);
assert.strictEqual(ent.PLANS.GROWTH.monthlyPrice, 649);
assert.strictEqual(ent.PLANS.GROWTH.yearlyPrice, 6490);
assert.strictEqual(ent.PLANS.PRO.monthlyPrice, 1149);
assert.strictEqual(ent.PLANS.PRO.yearlyPrice, 11490);
assert.strictEqual(ent.PLANS.ENTERPRISE.monthlyPrice, 2649);
assert.strictEqual(ent.PLANS.ENTERPRISE.yearlyPrice, 26490);
assert.strictEqual(ent.TRIAL_DAYS, 7);

// 2. Test globally disabled Cashfree & WhatsApp even for Enterprise
const db = mockDb();
const entRest = db.restaurants[1];
assert.strictEqual(ent.hasFeature(db, entRest, 'cashfree').allowed, false);
assert.strictEqual(ent.hasFeature(db, entRest, 'cashfree').globallyDisabled, true);
assert.strictEqual(ent.hasFeature(db, entRest, 'whatsappAutomation').allowed, false);
assert.strictEqual(ent.hasFeature(db, entRest, 'multiOutlet').allowed, true);

// 3. Test Free 7-day trial restrictions & lowest eligible plan recommendation (Theme UI gallery & WhatsApp Connect paid-only)
const freeRest = db.restaurants[0];
const qrCheck = ent.hasFeature(db, freeRest, 'staticTableQr');
assert.strictEqual(qrCheck.allowed, false);
assert.strictEqual(qrCheck.minPlan, 'STARTER');
const waCheck = ent.hasFeature(db, freeRest, 'whatsappConnect');
assert.strictEqual(waCheck.allowed, false);
assert.strictEqual(waCheck.minPlan, 'STARTER');
const themeCheck = ent.hasFeature(db, freeRest, 'themeGallery');
assert.strictEqual(themeCheck.allowed, false);
assert.strictEqual(themeCheck.minPlan, 'STARTER');
assert.strictEqual(ent.hasFeature(db, entRest, 'whatsappConnect').allowed, true);
assert.strictEqual(ent.hasFeature(db, entRest, 'themeGallery').allowed, true);
const payrollCheck = ent.hasFeature(db, freeRest, 'salaryPayroll');
assert.strictEqual(payrollCheck.allowed, false);
assert.strictEqual(payrollCheck.minPlan, 'PRO');

// 4. Test visit reservation (99 -> 100 allowed, 101 blocked, cancelled releases, existing session uninterrupted)
const s1 = { items: [], visitReserved: false, visitCompleted: false };
const r1 = ent.checkAndReserveVisit(db, freeRest, s1);
assert.strictEqual(r1.ok, true);
assert.strictEqual(r1.warningLevel, '100%');
const s2 = { items: [], visitReserved: false, visitCompleted: false };
const r2 = ent.checkAndReserveVisit(db, freeRest, s2);
assert.strictEqual(r2.ok, false);
// Cancelled order releases capacity
ent.releaseCancelledVisit(freeRest, s1);
const r3 = ent.checkAndReserveVisit(db, freeRest, s2);
assert.strictEqual(r3.ok, true);

// 5. Test Manual UPI Payment Verification & Duplicate UTR prevention & Add-on blocking on Free
const badAddon = ent.submitPaymentRequest(db, 'FL-101', { type: 'ADDON', targetId: 'extra_500_visits', amount: 79, utr: 'UTR123456' });
assert.strictEqual(badAddon.ok, true);
const approveAddonOnFree = ent.approvePaymentRequest(db, badAddon.request.id);
assert.strictEqual(approveAddonOnFree.ok, false); // Blocked on Free plan!

const planReq = ent.submitPaymentRequest(db, 'FL-101', { type: 'PLAN', targetId: 'GROWTH', billingCycle: 'monthly', amount: 649, utr: 'UTR999888' });
assert.strictEqual(planReq.ok, true);
// Duplicate UTR rejected
const dupReq = ent.submitPaymentRequest(db, 'FL-101', { type: 'PLAN', targetId: 'GROWTH', billingCycle: 'monthly', amount: 649, utr: 'utr999888' });
assert.strictEqual(dupReq.ok, false);
// Before approval, plan is still FREE
assert.strictEqual(freeRest.subscription.planId, 'FREE');
// Approve payment -> activates GROWTH + receipt + notification
const approved = ent.approvePaymentRequest(db, planReq.request.id);
assert.strictEqual(approved.ok, true);
assert.strictEqual(freeRest.subscription.planId, 'GROWTH');
assert.strictEqual(ent.hasFeature(db, freeRest, 'seatWiseBilling').allowed, true);
assert.strictEqual(db.receipts.length, 1);

// 6. Test expiry auto-downgrade to 7-day trial & 7-day trial expiration check
freeRest.subscription.expiresAt = '2026-01-01T00:00:00Z';
ent.resolveActiveSubscription(freeRest, '2026-12-02T00:00:00Z');
assert.strictEqual(freeRest.subscription.planId, 'FREE');
assert.strictEqual(ent.hasFeature(db, freeRest, 'seatWiseBilling').allowed, false);
assert.strictEqual(ent.isFreeTrialExpired(freeRest, '2026-12-05T00:00:00Z'), false);
assert.strictEqual(ent.isFreeTrialExpired(freeRest, '2026-12-10T00:00:00Z'), true);

// 7. Test Super Admin explicit restriction overrides Enterprise plan
entRest.restrictions.csvExport = true;
assert.strictEqual(ent.hasFeature(db, entRest, 'csvExport').allowed, false);
assert.strictEqual(ent.hasFeature(db, entRest, 'csvExport').reason, 'ADMIN_RESTRICTED');

console.log('ALL_SUBSCRIPTION_ENTITLEMENT_TESTS_PASSED');
