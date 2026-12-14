// Centralized Subscription Entitlements, Usage Limits & 6-Level Permission Engine

const TRIAL_DAYS = 7;
const TRIAL_DURATION_MS = TRIAL_DAYS * 86400000;

const PLANS = {
  FREE: {
    id: 'FREE',
    name: '7-Day Free Trial',
    monthlyPrice: 0,
    yearlyPrice: 0,
    badge: '7-Day Trial',
    popular: false,
    limits: { monthlyVisits: 100, tables: 3, menuItems: Infinity, staffAccounts: 0, adminAccounts: 1, caAccounts: 0, desktopDevices: 1, outlets: 1, billThemes: 1, uiThemes: 1 },
    features: {
      counterPos: true, manualItemAdd: true, cashSettlement: true, counterUpi: true, gstBilling: true,
      staticTableQr: false, qrDownloadPrint: false, liveQrSync: false, dynamicUpiQr: false,
      seatWiseBilling: false, groupBillMerge: false, onlineOrdering: false,
      waitlist: false, fullHouseAlerts: false,
      staffManagement: false, attendanceKiosk: false, mpinAttendance: false, leaveManagement: false, salaryPayroll: false,
      coFounderAccess: false, caAccess: false,
      billHistory: true, itemizedBillViewer: true, advancedDateFilters: false, paymentModeFilters: false, stayDuration: false, csvExport: false,
      advancedRolePermissions: false, logoUpload: false, googleMapsLink: true, desktopQrLogin: true, remoteDeviceLogout: true,
      removeBranding: false, multiOutlet: false, prioritySupport: false,
      whatsappConnect: false, themeGallery: false
    }
  },
  STARTER: {
    id: 'STARTER',
    name: 'Starter',
    monthlyPrice: 349,
    yearlyPrice: 3490,
    badge: 'Save 17% Yearly',
    popular: false,
    limits: { monthlyVisits: 1000, tables: 10, menuItems: Infinity, staffAccounts: 3, adminAccounts: 1, caAccounts: 0, desktopDevices: 2, outlets: 1, billThemes: 4, uiThemes: 27 },
    features: {
      counterPos: true, manualItemAdd: true, cashSettlement: true, counterUpi: true, gstBilling: true,
      staticTableQr: true, qrDownloadPrint: true, liveQrSync: true, dynamicUpiQr: true,
      seatWiseBilling: false, groupBillMerge: false, onlineOrdering: false,
      waitlist: false, fullHouseAlerts: false,
      staffManagement: 'basic', attendanceKiosk: false, mpinAttendance: false, leaveManagement: false, salaryPayroll: false,
      coFounderAccess: false, caAccess: false,
      billHistory: true, itemizedBillViewer: true, advancedDateFilters: false, paymentModeFilters: true, stayDuration: false, csvExport: false,
      advancedRolePermissions: false, logoUpload: true, googleMapsLink: true, desktopQrLogin: true, remoteDeviceLogout: true,
      removeBranding: false, multiOutlet: false, prioritySupport: false,
      whatsappConnect: true, themeGallery: true
    }
  },
  GROWTH: {
    id: 'GROWTH',
    name: 'Growth',
    monthlyPrice: 649,
    yearlyPrice: 6490,
    badge: 'Most Popular',
    popular: true,
    limits: { monthlyVisits: 3000, tables: 25, menuItems: Infinity, staffAccounts: 10, adminAccounts: 2, caAccounts: 1, desktopDevices: 5, outlets: 1, billThemes: 8, uiThemes: 27 },
    features: {
      counterPos: true, manualItemAdd: true, cashSettlement: true, counterUpi: true, gstBilling: true,
      staticTableQr: true, qrDownloadPrint: true, liveQrSync: true, dynamicUpiQr: true,
      seatWiseBilling: true, groupBillMerge: true, onlineOrdering: true,
      waitlist: false, fullHouseAlerts: false,
      staffManagement: true, attendanceKiosk: true, mpinAttendance: true, leaveManagement: false, salaryPayroll: false,
      coFounderAccess: true, caAccess: true,
      billHistory: true, itemizedBillViewer: true, advancedDateFilters: true, paymentModeFilters: true, stayDuration: true, csvExport: true,
      advancedRolePermissions: false, logoUpload: true, googleMapsLink: true, desktopQrLogin: true, remoteDeviceLogout: true,
      removeBranding: true, multiOutlet: false, prioritySupport: false,
      whatsappConnect: true, themeGallery: true
    }
  },
  PRO: {
    id: 'PRO',
    name: 'Pro Hotel',
    monthlyPrice: 1149,
    yearlyPrice: 11490,
    badge: 'Full Operations',
    popular: false,
    limits: { monthlyVisits: 10000, tables: 75, menuItems: Infinity, staffAccounts: 30, adminAccounts: 5, caAccounts: 3, desktopDevices: 15, outlets: 1, billThemes: 12, uiThemes: 27 },
    features: {
      counterPos: true, manualItemAdd: true, cashSettlement: true, counterUpi: true, gstBilling: true,
      staticTableQr: true, qrDownloadPrint: true, liveQrSync: true, dynamicUpiQr: true,
      seatWiseBilling: true, groupBillMerge: true, onlineOrdering: true,
      waitlist: true, fullHouseAlerts: true,
      staffManagement: true, attendanceKiosk: true, mpinAttendance: true, leaveManagement: true, salaryPayroll: true,
      coFounderAccess: true, caAccess: true,
      billHistory: true, itemizedBillViewer: true, advancedDateFilters: true, paymentModeFilters: true, stayDuration: true, csvExport: true,
      advancedRolePermissions: true, logoUpload: true, googleMapsLink: true, desktopQrLogin: true, remoteDeviceLogout: true,
      removeBranding: true, multiOutlet: false, prioritySupport: true,
      whatsappConnect: true, themeGallery: true
    }
  },
  ENTERPRISE: {
    id: 'ENTERPRISE',
    name: 'Enterprise',
    monthlyPrice: 2649,
    yearlyPrice: 26490,
    badge: 'Unlimited Access',
    popular: false,
    limits: { monthlyVisits: Infinity, tables: Infinity, menuItems: Infinity, staffAccounts: Infinity, adminAccounts: Infinity, caAccounts: Infinity, desktopDevices: Infinity, outlets: Infinity, billThemes: Infinity, uiThemes: Infinity },
    features: {
      counterPos: true, manualItemAdd: true, cashSettlement: true, counterUpi: true, gstBilling: true,
      staticTableQr: true, qrDownloadPrint: true, liveQrSync: true, dynamicUpiQr: true,
      seatWiseBilling: true, groupBillMerge: true, onlineOrdering: true,
      waitlist: true, fullHouseAlerts: true,
      staffManagement: true, attendanceKiosk: true, mpinAttendance: true, leaveManagement: true, salaryPayroll: true,
      coFounderAccess: true, caAccess: true,
      billHistory: true, itemizedBillViewer: true, advancedDateFilters: true, paymentModeFilters: true, stayDuration: true, csvExport: true,
      advancedRolePermissions: true, logoUpload: true, googleMapsLink: true, desktopQrLogin: true, remoteDeviceLogout: true,
      removeBranding: true, multiOutlet: true, prioritySupport: true,
      whatsappConnect: true, themeGallery: true
    }
  }
};

const PLAN_ORDER = ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'];

const ADDONS = {
  extra_500_visits: { id: 'extra_500_visits', name: 'Extra 500 Visits', price: 79, recurring: false, resource: 'monthlyVisits', amount: 500 },
  extra_1000_visits: { id: 'extra_1000_visits', name: 'Extra 1,000 Visits', price: 149, recurring: false, resource: 'monthlyVisits', amount: 1000 },
  extra_5_tables: { id: 'extra_5_tables', name: 'Extra 5 Tables', price: 49, recurring: true, resource: 'tables', amount: 5 },
  extra_5_staff: { id: 'extra_5_staff', name: 'Extra 5 Staff Accounts', price: 79, recurring: true, resource: 'staffAccounts', amount: 5 },
  extra_1_ca: { id: 'extra_1_ca', name: 'Extra CA Account', price: 49, recurring: true, resource: 'caAccounts', amount: 1 },
  extra_100_menu: { id: 'extra_100_menu', name: 'Extra 100 Menu Items', price: 49, recurring: true, resource: 'menuItems', amount: 100 },
  extra_1_device: { id: 'extra_1_device', name: 'Extra Desktop Device', price: 29, recurring: true, resource: 'desktopDevices', amount: 1 }
};

function getPlanCatalog(db) {
  const catalog = {};
  for (const k of PLAN_ORDER) {
    const base = PLANS[k];
    const override = (db.planOverrides && db.planOverrides[k]) || {};
    catalog[k] = {
      ...base,
      monthlyPrice: override.monthlyPrice !== undefined ? override.monthlyPrice : base.monthlyPrice,
      yearlyPrice: override.yearlyPrice !== undefined ? override.yearlyPrice : base.yearlyPrice,
      limits: { ...base.limits, ...(override.limits || {}) },
      features: { ...base.features, ...(override.features || {}) }
    };
  }
  return catalog;
}

function ensureTrialMetadata(rest, nowIso) {
  if (!rest) return null;
  const now = nowIso ? new Date(nowIso) : new Date();
  if (!rest.subscription) {
    rest.subscription = {
      planId: rest.plan || 'FREE',
      status: 'ACTIVE',
      billingCycle: 'monthly',
      activatedAt: rest.createdAt || now.toISOString(),
      expiresAt: null,
      graceUntil: null
    };
  }
  const sub = rest.subscription;
  const planId = String(sub.planId || rest.plan || 'FREE').toUpperCase();
  if (planId === 'FREE' && (!sub.trialStartedAt || !sub.trialExpiresAt)) {
    const anchorMs = Date.parse(sub.trialStartedAt || rest.createdAt || '');
    const startMs = Number.isFinite(anchorMs) ? anchorMs : now.getTime();
    sub.trialStartedAt = new Date(startMs).toISOString();
    sub.trialExpiresAt = new Date(startMs + TRIAL_DURATION_MS).toISOString();
  }
  return sub;
}

function isFreeTrialExpired(rest, nowIso) {
  if (!rest || rest.overrides?.exemptTrialDeletion) return false;
  const sub = ensureTrialMetadata(rest, nowIso);
  if (!sub || String(sub.planId || rest.plan || 'FREE').toUpperCase() !== 'FREE') return false;
  const expMs = Date.parse(sub.trialExpiresAt || '');
  const nowMs = nowIso ? new Date(nowIso).getTime() : Date.now();
  return Number.isFinite(expMs) && nowMs >= expMs;
}

// Enforce expiry & 3-day scheduled Free downgrade -> moves to 7-Day Free Trial (with 7-day deletion grace)
function resolveActiveSubscription(rest, nowIso) {
  const now = nowIso ? new Date(nowIso) : new Date();
  const sub = ensureTrialMetadata(rest, nowIso);
  if (!sub) return sub;
  if (sub.planId !== 'FREE' && sub.scheduledDowngrade && sub.scheduledDowngrade.status === 'PENDING' && sub.scheduledDowngrade.effectiveAt) {
    const effAt = new Date(sub.scheduledDowngrade.effectiveAt);
    if (!Number.isNaN(effAt.getTime()) && now >= effAt) {
      sub.planId = sub.scheduledDowngrade.targetPlanId || 'FREE';
      rest.plan = sub.planId;
      sub.status = 'ACTIVE';
      sub.billingCycle = 'monthly';
      sub.expiresAt = null;
      sub.graceUntil = null;
      sub.downgradedAt = now.toISOString();
      sub.trialStartedAt = now.toISOString();
      sub.trialExpiresAt = new Date(now.getTime() + TRIAL_DURATION_MS).toISOString();
      sub.scheduledDowngrade = {
        ...sub.scheduledDowngrade,
        status: 'COMPLETED',
        completedAt: now.toISOString()
      };
      return sub;
    }
  }
  if (sub.planId !== 'FREE' && sub.expiresAt) {
    const exp = new Date(sub.expiresAt);
    const graceEnd = sub.graceUntil ? new Date(sub.graceUntil) : exp;
    if (now > graceEnd) {
      sub.planId = 'FREE';
      rest.plan = 'FREE';
      sub.status = 'ACTIVE';
      sub.billingCycle = 'monthly';
      sub.expiresAt = null;
      sub.downgradedAt = now.toISOString();
      sub.trialStartedAt = now.toISOString();
      sub.trialExpiresAt = new Date(now.getTime() + TRIAL_DURATION_MS).toISOString();
    }
  }
  return sub;
}

// 6-Level Permission Priority:
// 1. Security & suspension
// 2. Global feature availability (cashfree & whatsapp globally disabled)
// 3. Explicit Super Admin per-restaurant restrictions
// 4. Approved restaurant-specific overrides
// 5. Subscription plan permissions
// 6. Active add-on limits (handled in getEffectiveLimits)
function hasFeature(db, rest, featureKey, nowIso) {
  if (!rest || rest.status === 'Banned' || rest.status === 'Suspended') {
    return { allowed: false, reason: 'ACCOUNT_SUSPENDED', globallyDisabled: false };
  }
  if (db.globalFeatures && db.globalFeatures[featureKey] === false) {
    return { allowed: false, reason: 'GLOBALLY_DISABLED', globallyDisabled: true };
  }
  if (rest.restrictions && rest.restrictions[featureKey] === true) {
    return { allowed: false, reason: 'ADMIN_RESTRICTED', globallyDisabled: false };
  }
  if (rest.overrides && rest.overrides[featureKey] === true) {
    return { allowed: true, reason: 'OVERRIDE', globallyDisabled: false };
  }
  const sub = resolveActiveSubscription(rest, nowIso);
  const catalog = getPlanCatalog(db);
  const plan = sub.planId === 'CUSTOM' ? (catalog.ENTERPRISE || catalog.PRO) : (catalog[sub.planId] || catalog.FREE);
  const val = plan.features[featureKey];
  if (val) return { allowed: val, reason: 'PLAN', globallyDisabled: false };
  return { allowed: false, reason: 'PLAN_LOCKED', minPlan: getMinimumPlanForFeature(db, featureKey), globallyDisabled: false };
}

function getMinimumPlanForFeature(db, featureKey) {
  const catalog = getPlanCatalog(db);
  for (const pid of PLAN_ORDER) {
    if (catalog[pid].features[featureKey]) return pid;
  }
  return 'ENTERPRISE';
}

function getEffectiveLimits(db, rest, nowIso) {
  const sub = resolveActiveSubscription(rest, nowIso);
  const catalog = getPlanCatalog(db);
  const plan = sub.planId === 'CUSTOM' ? (catalog.ENTERPRISE || catalog.PRO) : (catalog[sub.planId] || catalog.FREE);
  const baseLimits = { ...plan.limits };
  const customLimits = rest.customLimits || {};
  for (const [k, v] of Object.entries(customLimits)) {
    if (v === 'Unlimited') baseLimits[k] = Infinity;
    else if (v !== undefined && v !== null && Number.isFinite(Number(v))) baseLimits[k] = Number(v);
  }
  // Apply active add-ons ONLY for paid subscriptions
  if (sub.planId !== 'FREE' && Array.isArray(rest.activeAddons)) {
    const now = nowIso ? new Date(nowIso) : new Date();
    for (const a of rest.activeAddons) {
      if (a.expiresAt && new Date(a.expiresAt) < now) continue;
      if (baseLimits[a.resource] !== Infinity) {
        baseLimits[a.resource] = (baseLimits[a.resource] || 0) + a.amount;
      }
    }
  }
  return baseLimits;
}

// Monthly visit reservation & completion (1 completed session = 1 visit)
function checkAndReserveVisit(db, rest, sessionObj, nowIso) {
  const limits = getEffectiveLimits(db, rest, nowIso);
  const cap = limits.monthlyVisits;
  if (cap === Infinity) return { ok: true, warningLevel: null };
  const used = rest.usage.completedVisits + rest.usage.reservedVisits;
  if (sessionObj.visitReserved || sessionObj.items.length > 0) {
    // Existing session never interrupted
    return { ok: true, warningLevel: getUsageWarning(used, cap) };
  }
  if (used >= cap) {
    return { ok: false, error: 'MONTHLY_VISIT_LIMIT_REACHED', used, cap };
  }
  rest.usage.reservedVisits += 1;
  sessionObj.visitReserved = true;
  const nextUsed = rest.usage.completedVisits + rest.usage.reservedVisits;
  return { ok: true, warningLevel: getUsageWarning(nextUsed, cap) };
}

function completeVisit(rest, sessionObj) {
  if (sessionObj.visitReserved) {
    rest.usage.reservedVisits = Math.max(0, rest.usage.reservedVisits - 1);
    sessionObj.visitReserved = false;
  }
  if (!sessionObj.visitCompleted) {
    rest.usage.completedVisits += 1;
    sessionObj.visitCompleted = true;
  }
}

function releaseCancelledVisit(rest, sessionObj) {
  if (sessionObj.visitReserved) {
    rest.usage.reservedVisits = Math.max(0, rest.usage.reservedVisits - 1);
    sessionObj.visitReserved = false;
  }
}

function getUsageWarning(used, cap) {
  if (!cap || cap === Infinity) return null;
  const pct = (used / cap) * 100;
  if (pct >= 100) return '100%';
  if (pct >= 90) return '90%';
  if (pct >= 75) return '75%';
  return null;
}

// Manual Payment & Verification Workflow
function submitPaymentRequest(db, restId, { type, targetId, billingCycle, amount, expectedAmount, offerCode, utr, customerUpiId, gateway, screenshotName, screenshotDataUrl }) {
  const effectiveUpi = (db.companyPayment && db.companyPayment.upiId)
    ? String(db.companyPayment.upiId).trim()
    : 'sn.tyres@ptaxis';
  const cleanUtr = String(utr || '').trim().toUpperCase();
  const cleanCustUpi = String(customerUpiId || '').trim().toLowerCase().slice(0, 80);
  if (!cleanUtr || cleanUtr.length < 6) {
    return { ok: false, error: 'Valid UTR / Transaction Reference is required.' };
  }
  const dup = db.paymentRequests.find(p => p.utr === cleanUtr);
  if (dup) {
    return { ok: false, error: 'Duplicate UTR / Transaction Reference already submitted.' };
  }
  let safeScreenshot = '';
  const rawSs = String(screenshotDataUrl || '').trim();
  const ssMatch = rawSs.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
  if (ssMatch && rawSs.length <= 800000) {
    try {
      const ssBuf = Buffer.from(ssMatch[2], 'base64');
      const isJpg = ssBuf.length > 4 && ssBuf[0] === 0xff && ssBuf[1] === 0xd8 && ssBuf[2] === 0xff;
      const isPng = ssBuf.length > 4 && ssBuf[0] === 0x89 && ssBuf[1] === 0x50 && ssBuf[2] === 0x4e && ssBuf[3] === 0x47;
      const isWebp = ssBuf.length > 12 && ssBuf.slice(0, 4).toString('ascii') === 'RIFF' && ssBuf.slice(8, 12).toString('ascii') === 'WEBP';
      if (isJpg || isPng || isWebp) safeScreenshot = rawSs;
    } catch {}
  }
  const canonicalExpected = Number.isFinite(Number(expectedAmount)) && Number(expectedAmount) > 0
    ? Number(expectedAmount)
    : Number(amount);
  const reqObj = {
    id: 'PAYREQ-' + (1001 + db.paymentRequests.length),
    restId,
    type, // 'PLAN' | 'ADDON'
    targetId, // planId or addonId
    billingCycle: billingCycle || 'monthly',
    amount: canonicalExpected,
    expectedAmount: canonicalExpected,
    offerCode: String(offerCode || '').toUpperCase().trim(),
    utr: cleanUtr,
    customerUpiId: cleanCustUpi,
    upiId: effectiveUpi,
    gateway: String(gateway || (cleanCustUpi ? 'UPI Collect + UTR' : 'Company UPI')).slice(0, 40),
    screenshotName: String(screenshotName || '').slice(0, 120),
    screenshotDataUrl: safeScreenshot,
    status: 'Pending Verification',
    createdAt: new Date().toISOString()
  };
  db.paymentRequests.unshift(reqObj);
  return { ok: true, request: reqObj };
}

function approvePaymentRequest(db, requestId, adminNote) {
  const reqObj = db.paymentRequests.find(p => p.id === requestId);
  if (!reqObj) return { ok: false, error: 'Payment request not found.' };
  if (reqObj.status !== 'Pending Verification') return { ok: false, error: 'Request already processed.' };
  const rest = db.restaurants.find(r => r.id === reqObj.restId);
  if (!rest) return { ok: false, error: 'Restaurant not found.' };
  if (reqObj.expectedAmount && Number(reqObj.amount || 0) + 1 < Number(reqObj.expectedAmount)) {
    return { ok: false, error: 'Submitted payment amount does not match required plan fee.' };
  }

  const now = new Date();
  if (reqObj.type === 'PLAN') {
    const prevPlanId = (rest.subscription && rest.subscription.planId) || rest.plan || 'FREE';
    const exp = new Date(now);
    if (reqObj.billingCycle === 'yearly') exp.setFullYear(exp.getFullYear() + 1);
    else exp.setMonth(exp.getMonth() + 1);
    rest.plan = reqObj.targetId;
    rest.subscription = {
      planId: reqObj.targetId,
      status: 'ACTIVE',
      billingCycle: reqObj.billingCycle,
      activatedAt: now.toISOString(),
      expiresAt: reqObj.targetId === 'FREE' ? null : exp.toISOString(),
      trialStartedAt: reqObj.targetId === 'FREE' ? now.toISOString() : null,
      trialExpiresAt: reqObj.targetId === 'FREE' ? new Date(now.getTime() + TRIAL_DURATION_MS).toISOString() : null,
      graceUntil: null,
      scheduledDowngrade: null
    };
    if (reqObj.targetId === 'FREE') {
      rest.trialStartedAt = rest.subscription.trialStartedAt;
      rest.trialExpiresAt = rest.subscription.trialExpiresAt;
    } else {
      delete rest.trialStartedAt;
      delete rest.trialExpiresAt;
      if (rest.restrictions) {
        delete rest.restrictions.themeGallery;
        delete rest.restrictions.whatsappConnect;
      }
    }
    rest.pendingPlanWelcome = {
      id: 'PW-' + Date.now().toString(36).toUpperCase(),
      planId: reqObj.targetId,
      prevPlanId,
      source: 'superadmin_approval',
      activatedAt: now.toISOString()
    };
  } else if (reqObj.type === 'ADDON') {
    if (rest.subscription.planId === 'FREE') {
      return { ok: false, error: 'Add-ons are available only for paid subscriptions.' };
    }
    const addon = ADDONS[reqObj.targetId];
    if (!addon) return { ok: false, error: 'Invalid add-on.' };
    const exp = new Date(now);
    exp.setMonth(exp.getMonth() + 1);
    rest.activeAddons = rest.activeAddons || [];
    rest.activeAddons.push({ ...addon, activatedAt: now.toISOString(), expiresAt: exp.toISOString() });
  }

  reqObj.status = 'Approved';
  reqObj.verifiedAt = now.toISOString();
  reqObj.adminNote = adminNote || 'Verified & approved';
  if (reqObj.offerCode && Array.isArray(db.offers)) {
    const off = db.offers.find(o => String(o?.code || '').toUpperCase() === String(reqObj.offerCode).toUpperCase());
    if (off) {
      off.redeemedByRestIds = Array.isArray(off.redeemedByRestIds) ? off.redeemedByRestIds : [];
      if (!off.redeemedByRestIds.includes(rest.id)) {
        off.redeemedByRestIds.push(rest.id);
        off.claimsCount = Number(off.claimsCount || 0) + 1;
      }
    }
    if (rest.pendingOfferCode && String(rest.pendingOfferCode).toUpperCase() === String(reqObj.offerCode).toUpperCase()) {
      rest.pendingOfferCode = null;
    }
  }

  const receipt = {
    id: 'RCPT-' + (5001 + db.receipts.length),
    restId: rest.id,
    restName: rest.name,
    type: reqObj.type,
    targetId: reqObj.targetId,
    amount: reqObj.amount,
    utr: reqObj.utr,
    issuedAt: now.toISOString()
  };
  db.receipts.unshift(receipt);
  db.notifications.unshift({
    id: 'N-' + Date.now(),
    restId: rest.id,
    title: 'Payment Verified & Activated',
    message: `Your payment (${reqObj.utr}) for ${reqObj.targetId} is approved. Receipt ${receipt.id} generated.`,
    createdAt: now.toISOString(),
    read: false
  });
  db.auditLogs.unshift({ time: now.toISOString(), actor: 'Superadmin', action: `Approved ${reqObj.id} (${reqObj.utr}) for ${rest.id}` });
  return { ok: true, request: reqObj, receipt };
}

function rejectPaymentRequest(db, requestId, reason) {
  const reqObj = db.paymentRequests.find(p => p.id === requestId);
  if (!reqObj) return { ok: false, error: 'Payment request not found.' };
  if (reqObj.status !== 'Pending Verification') return { ok: false, error: 'Request already processed.' };
  reqObj.status = 'Rejected';
  reqObj.verifiedAt = new Date().toISOString();
  reqObj.adminNote = reason || 'UTR not matched in bank statement';
  db.notifications.unshift({
    id: 'N-' + Date.now(),
    restId: reqObj.restId,
    title: 'Payment Verification Rejected',
    message: `Payment ${reqObj.utr} was rejected: ${reqObj.adminNote}`,
    createdAt: new Date().toISOString(),
    read: false
  });
  db.auditLogs.unshift({ time: new Date().toISOString(), actor: 'Superadmin', action: `Rejected ${reqObj.id} (${reqObj.utr})` });
  return { ok: true, request: reqObj };
}

module.exports = {
  PLANS, PLAN_ORDER, ADDONS, TRIAL_DAYS, TRIAL_DURATION_MS,
  getPlanCatalog, resolveActiveSubscription, ensureTrialMetadata, isFreeTrialExpired,
  hasFeature, getMinimumPlanForFeature,
  getEffectiveLimits, checkAndReserveVisit, completeVisit, releaseCancelledVisit,
  submitPaymentRequest, approvePaymentRequest, rejectPaymentRequest
};
