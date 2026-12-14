const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { Resvg } = require('@resvg/resvg-js');

const FONT_DIR = path.join(__dirname, 'node_modules', 'dejavu-fonts-ttf', 'ttf');
const FONT_FILES = [
  'DejaVuSans.ttf',
  'DejaVuSans-Bold.ttf',
  'DejaVuSansMono.ttf',
  'DejaVuSansMono-Bold.ttf'
]
  .map(f => path.join(FONT_DIR, f))
  .filter(p => fs.existsSync(p));

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapText(text, maxChars) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w.length > maxChars ? w.slice(0, maxChars - 1) + '…' : w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w.length > maxChars ? w.slice(0, maxChars - 1) + '…' : w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function resolvePaymentPresentation(bill = {}) {
  const methodRaw = String(bill.method || 'Cash').trim();
  const methodLower = methodRaw.toLowerCase();
  const statusRaw = String(bill.paymentStatus || '').trim();
  const statusLower = statusRaw.toLowerCase();

  const isCashfree = /cashfree/i.test(methodLower);
  const isCashLike = !isCashfree && /\bcash\b|\bcod\b|cash on delivery|pay at counter|unpaid|pre-bill|proforma/i.test(methodLower);
  const isOnlineLike = isCashfree || /upi|razorpay|online|card|netbanking|wallet|gpay|phonepe|paytm/i.test(methodLower);

  const explicitlyPaid = /paid|success|settled|verified|completed/i.test(statusLower);
  const explicitlyFailed = /fail|declined|cancel|error/i.test(statusLower);
  const explicitlyRefunded = /refund/i.test(statusLower);
  const explicitlyPending = /pending|unpaid|due|awaiting|created|initiated/i.test(statusLower);

  if (isCashLike && !explicitlyPaid) {
    return {
      kind: 'cash_qr',
      badgeText: /cod|delivery/i.test(methodLower) ? 'CASH ON DELIVERY • QR AVAILABLE' : 'CASH BILL • SCAN QR TO PAY UPI',
      badgeBg: '#e0f2fe',
      badgeBorder: '#7dd3fc',
      badgeColor: '#0369a1',
      statusText: statusRaw || 'Cash / Pay via UPI QR',
      showQr: true,
      qrHeading: 'Prefer UPI? Scan & Pay Now',
      qrSub: 'Pay via GPay, PhonePe, Paytm or any UPI app'
    };
  }

  if (isCashLike && explicitlyPaid) {
    return {
      kind: 'cash_paid_qr',
      badgeText: 'CASH PAID • UPI QR INCLUDED',
      badgeBg: '#dcfce7',
      badgeBorder: '#86efac',
      badgeColor: '#166534',
      statusText: 'Paid (Cash)',
      showQr: true,
      qrHeading: 'Instant UPI QR Reference',
      qrSub: 'Scan with any UPI app if paying digitally'
    };
  }

  if (explicitlyFailed) {
    return {
      kind: 'online_failed',
      badgeText: 'PAYMENT FAILED • RETRY VIA QR',
      badgeBg: '#ffe4e6',
      badgeBorder: '#fda4af',
      badgeColor: '#be123c',
      statusText: statusRaw || 'Payment Failed',
      showQr: true,
      qrHeading: 'Online Payment Failed — Pay via UPI QR',
      qrSub: 'Complete payment securely using any UPI app'
    };
  }

  if (explicitlyRefunded) {
    return {
      kind: 'online_refunded',
      badgeText: 'PAYMENT REFUNDED',
      badgeBg: '#f1f5f9',
      badgeBorder: '#cbd5e1',
      badgeColor: '#334155',
      statusText: statusRaw || 'Refunded',
      showQr: false,
      qrHeading: '',
      qrSub: ''
    };
  }

  if (explicitlyPending || (/pre-bill|proforma/i.test(methodLower) && !explicitlyPaid)) {
    return {
      kind: 'online_pending',
      badgeText: `ONLINE PAYMENT PENDING (${methodRaw.toUpperCase()})`,
      badgeBg: '#fef3c7',
      badgeBorder: '#fcd34d',
      badgeColor: '#92400e',
      statusText: statusRaw || 'Pending Payment',
      showQr: true,
      qrHeading: 'Complete Payment — Scan UPI QR',
      qrSub: 'Pay directly via GPay, PhonePe, Paytm or BHIM'
    };
  }

  // Online / UPI settled & paid
  return {
    kind: 'online_paid',
    badgeText: `PAYMENT PAID ✓ (${methodRaw.toUpperCase()})`,
    badgeBg: '#dcfce7',
    badgeBorder: '#86efac',
    badgeColor: '#166534',
    statusText: statusRaw || `Paid via ${methodRaw}`,
    showQr: false,
    qrHeading: 'Payment Confirmed',
    qrSub: isOnlineLike ? `Paid via ${methodRaw} • No balance due` : 'Payment verified • Thank you!'
  };
}

async function generateUpiQrInnerSvg(upiUri, size = 136) {
  const rawSvg = await QRCode.toString(upiUri, {
    type: 'svg',
    margin: 1,
    width: size,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  const viewBoxMatch = rawSvg.match(/viewBox="([^"]+)"/);
  const pathMatch = rawSvg.match(/<path[\s\S]*?\/>/g) || [];
  const vb = viewBoxMatch ? viewBoxMatch[1] : '0 0 33 33';
  return `<svg width="${size}" height="${size}" viewBox="${vb}">${pathMatch.join('')}</svg>`;
}

function buildWhatsAppBillCaption(bill = {}) {
  const rName = String(bill.restaurantName || 'FitLite.Pos').trim();
  const custName = String(bill.customerName || '').trim();
  const total = Number(bill.total ?? bill.grandTotal ?? 0);
  const pres = resolvePaymentPresentation(bill);
  const lines = [
    `*${rName}* — Digital Bill *#${bill.id || 'LIVE'}*`,
    custName ? `Hello *${custName}*, thank you for your order!` : 'Thank you for your order!',
    `Total: *₹${total.toFixed(2)}* | Payment: *${pres.statusText}*`,
    pres.showQr && bill.upiId ? `Pay via UPI ID: *${bill.upiId}*` : null,
    bill.showPoweredBy !== false ? '_Powered by FitLite.Pos_' : null
  ].filter(Boolean);
  return lines.join('\n');
}

const BILL_THEME_STYLES = {
  minimal: {
    name: 'Minimalist Bistro',
    canvasBg: '#eef2f7', cardBg: '#ffffff', cardBorder: '#cbd5e1',
    hdrFrom: '#0f172a', hdrTo: '#1e293b', accFrom: '#059669', accMid: '#10b981', accTo: '#f97316',
    hdrTitle: '#ffffff', hdrSub: '#cbd5e1', hdrMeta: '#94a3b8', hdrAccentText: '#34d399',
    metaBg: '#f8fafc', metaBorder: '#e2e8f0', tblHeadBg: '#f1f5f9', tblRowAlt: '#f8fafc',
    totBg: '#0f172a', totLabel: '#f8fafc', totAmt: '#34d399', mono: false, prefix: ''
  },
  saffron: {
    name: 'Saffron Masala House',
    canvasBg: '#fff7ed', cardBg: '#fffdf9', cardBorder: '#fdba74',
    hdrFrom: '#9a3412', hdrTo: '#ea580c', accFrom: '#f59e0b', accMid: '#fb923c', accTo: '#ef4444',
    hdrTitle: '#ffffff', hdrSub: '#ffedd5', hdrMeta: '#fed7aa', hdrAccentText: '#fef08a',
    metaBg: '#fff7ed', metaBorder: '#fed7aa', tblHeadBg: '#ffedd5', tblRowAlt: '#fffaf5',
    totBg: '#9a3412', totLabel: '#ffffff', totAmt: '#fde047', mono: false, prefix: ''
  },
  espresso: {
    name: 'Artisan Espresso & Bakery',
    canvasBg: '#f5ebe0', cardBg: '#fffcf7', cardBorder: '#d6bc9d',
    hdrFrom: '#451a03', hdrTo: '#78350f', accFrom: '#d97706', accMid: '#f59e0b', accTo: '#92400e',
    hdrTitle: '#fffbeb', hdrSub: '#fde68a', hdrMeta: '#fcd34d', hdrAccentText: '#fde047',
    metaBg: '#fef8f0', metaBorder: '#eadbc8', tblHeadBg: '#f5ebe0', tblRowAlt: '#fdf9f3',
    totBg: '#451a03', totLabel: '#fffbeb', totAmt: '#fbbf24', mono: false, prefix: ''
  },
  eco: {
    name: 'Green Leaf Pure Veg',
    canvasBg: '#ecfccb', cardBg: '#ffffff', cardBorder: '#86efac',
    hdrFrom: '#14532d', hdrTo: '#15803d', accFrom: '#22c55e', accMid: '#84cc16', accTo: '#10b981',
    hdrTitle: '#ffffff', hdrSub: '#dcfce7', hdrMeta: '#bbf7d0', hdrAccentText: '#bef264',
    metaBg: '#f0fdf4', metaBorder: '#bbf7d0', tblHeadBg: '#dcfce7', tblRowAlt: '#f7fee7',
    totBg: '#14532d', totLabel: '#ffffff', totAmt: '#bef264', mono: false, prefix: ''
  },
  royal: {
    name: 'Royal Heritage Hotel',
    canvasBg: '#fef3c7', cardBg: '#fffdf5', cardBorder: '#f59e0b',
    hdrFrom: '#581c1c', hdrTo: '#7f1d1d', accFrom: '#b45309', accMid: '#f59e0b', accTo: '#fbbf24',
    hdrTitle: '#fef3c7', hdrSub: '#fde68a', hdrMeta: '#fcd34d', hdrAccentText: '#fde047',
    metaBg: '#fffbeb', metaBorder: '#fde68a', tblHeadBg: '#fef3c7', tblRowAlt: '#fffdf0',
    totBg: '#581c1c', totLabel: '#fef3c7', totAmt: '#fde047', mono: false, prefix: ''
  },
  emerald: {
    name: 'Emerald Fine Dine',
    canvasBg: '#ecfdf5', cardBg: '#ffffff', cardBorder: '#6ee7b7',
    hdrFrom: '#06351f', hdrTo: '#0b4f30', accFrom: '#10b981', accMid: '#34d399', accTo: '#ea580c',
    hdrTitle: '#ffffff', hdrSub: '#d1fae5', hdrMeta: '#a7f3d0', hdrAccentText: '#fde047',
    metaBg: '#f0fdf4', metaBorder: '#bbf7d0', tblHeadBg: '#d1fae5', tblRowAlt: '#f7fdf9',
    totBg: '#0b4f30', totLabel: '#ffffff', totAmt: '#6ee7b7', mono: false, prefix: ''
  },
  coastal: {
    name: 'Oceanic Coastal Bar',
    canvasBg: '#e0f2fe', cardBg: '#ffffff', cardBorder: '#7dd3fc',
    hdrFrom: '#0f172a', hdrTo: '#0369a1', accFrom: '#06b6d4', accMid: '#0ea5e9', accTo: '#14b8a6',
    hdrTitle: '#ffffff', hdrSub: '#bae6fd', hdrMeta: '#7dd3fc', hdrAccentText: '#5eead4',
    metaBg: '#f0f9ff', metaBorder: '#bae6fd', tblHeadBg: '#e0f2fe', tblRowAlt: '#f8fcff',
    totBg: '#0c4a6e', totLabel: '#ffffff', totAmt: '#67e8f9', mono: false, prefix: ''
  },
  indigo: {
    name: 'Corporate Bistro Invoice',
    canvasBg: '#e0e7ff', cardBg: '#ffffff', cardBorder: '#a5b4fc',
    hdrFrom: '#1e1b4b', hdrTo: '#1e40af', accFrom: '#3b82f6', accMid: '#6366f1', accTo: '#0ea5e9',
    hdrTitle: '#ffffff', hdrSub: '#dbeafe', hdrMeta: '#bfdbfe', hdrAccentText: '#93c5fd',
    metaBg: '#eff6ff', metaBorder: '#bfdbfe', tblHeadBg: '#dbeafe', tblRowAlt: '#f5f8ff',
    totBg: '#1e3a8a', totLabel: '#ffffff', totAmt: '#93c5fd', mono: false, prefix: ''
  },
  thermal: {
    name: 'Modern Cafe Thermal',
    canvasBg: '#e2e8f0', cardBg: '#ffffff', cardBorder: '#64748b',
    hdrFrom: '#18181b', hdrTo: '#27272a', accFrom: '#52525b', accMid: '#a1a1aa', accTo: '#52525b',
    hdrTitle: '#ffffff', hdrSub: '#e4e4e7', hdrMeta: '#d4d4d8', hdrAccentText: '#ffffff',
    metaBg: '#f4f4f5', metaBorder: '#d4d4d8', tblHeadBg: '#e4e4e7', tblRowAlt: '#fafafa',
    totBg: '#18181b', totLabel: '#ffffff', totAmt: '#ffffff', mono: true, prefix: '*** '
  },
  midnight: {
    name: 'Midnight Lounge & Grill',
    canvasBg: '#18181b', cardBg: '#ffffff', cardBorder: '#eab308',
    hdrFrom: '#09090b', hdrTo: '#27272a', accFrom: '#eab308', accMid: '#facc15', accTo: '#f59e0b',
    hdrTitle: '#fef08a', hdrSub: '#e4e4e7', hdrMeta: '#a1a1aa', hdrAccentText: '#facc15',
    metaBg: '#fafafa', metaBorder: '#e4e4e7', tblHeadBg: '#fef9c3', tblRowAlt: '#f8fafc',
    totBg: '#09090b', totLabel: '#fef08a', totAmt: '#facc15', mono: false, prefix: ''
  },
  rose: {
    name: 'Blush Patisserie & Dessert',
    canvasBg: '#ffe4e6', cardBg: '#fffdfd', cardBorder: '#fda4af',
    hdrFrom: '#881337', hdrTo: '#be123c', accFrom: '#f43f5e', accMid: '#fb7185', accTo: '#f59e0b',
    hdrTitle: '#ffffff', hdrSub: '#ffe4e6', hdrMeta: '#fecdd3', hdrAccentText: '#fde047',
    metaBg: '#fff1f2', metaBorder: '#fecdd3', tblHeadBg: '#ffe4e6', tblRowAlt: '#fff8f9',
    totBg: '#881337', totLabel: '#ffffff', totAmt: '#fecdd3', mono: false, prefix: ''
  },
  banquet: {
    name: 'Grand Banquet & Catering',
    canvasBg: '#ede9fe', cardBg: '#ffffff', cardBorder: '#c4b5fd',
    hdrFrom: '#3b0764', hdrTo: '#5b21b6', accFrom: '#a855f7', accMid: '#f59e0b', accTo: '#ec4899',
    hdrTitle: '#ffffff', hdrSub: '#ede9fe', hdrMeta: '#ddd6fe', hdrAccentText: '#fde047',
    metaBg: '#f5f3ff', metaBorder: '#ddd6fe', tblHeadBg: '#ede9fe', tblRowAlt: '#faf8ff',
    totBg: '#4c1d95', totLabel: '#ffffff', totAmt: '#fde047', mono: false, prefix: ''
  }
};

function resolveBillTheme(themeKey) {
  const k = String(themeKey || 'minimal').trim().toLowerCase();
  return BILL_THEME_STYLES[k] || BILL_THEME_STYLES.minimal;
}

async function renderBillReceiptPng(bill = {}) {
  const th = resolveBillTheme(bill.billTheme || bill.theme);
  const baseFont = th.mono ? 'DejaVu Sans Mono' : 'DejaVu Sans';
  const width = 720;
  const padX = 36;
  const cardX = 24;
  const cardW = width - cardX * 2;
  const innerX = cardX + 28;
  const innerW = cardW - 56;

  const rName = String(bill.restaurantName || 'FitLite.Pos').trim();
  const rAddr = String(bill.address || '').trim();
  const rPhone = String(bill.phone || '').trim();
  const rGstin = String(bill.gstin || '').trim();
  const rUpi = String(bill.upiId || '').trim();
  const billId = String(bill.id || 'LIVE').trim();
  const dateStr = String(bill.date || '').trim();
  const timeStr = String(bill.time || '').trim();
  const tableStr = String(bill.table || 'Counter').trim();
  const custName = String(bill.customerName || '').trim();
  const methodStr = String(bill.method || 'Cash').trim();
  const taxLabel = String(bill.taxLabel || 'GST').trim();

  const items = Array.isArray(bill.items) ? bill.items : [];
  const computedSub = items.reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 1), 0);
  const subtotal = Number(bill.subtotal ?? computedSub);
  const discount = Number(bill.discount || 0);
  const deliveryCharge = Number(bill.deliveryCharge || 0);
  const total = Number(bill.total ?? bill.grandTotal ?? Math.max(0, subtotal - discount + deliveryCharge));
  const isNonGst = /non-gst/i.test(taxLabel);
  const taxAmt = isNonGst ? 0 : Number(bill.tax ?? Math.max(0, total - Math.max(0, subtotal - discount) - deliveryCharge));

  const pres = resolvePaymentPresentation(bill);
  const hasQr = pres.showQr && Boolean(rUpi) && total > 0;
  const upiUri = hasQr ? `upi://pay?pa=${rUpi}&pn=${encodeURIComponent(rName)}&am=${total.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Bill ' + billId)}` : '';
  const qrInnerSvg = upiUri ? await generateUpiQrInnerSvg(upiUri, 132) : '';

  // Compute dynamic item rows
  const itemRows = [];
  let itemsBlockHeight = 40; // header row
  for (const it of items) {
    const qty = Number(it.qty || 1);
    const lineAmt = Number(it.price || 0) * qty;
    const nameLines = wrapText(it.name || 'Item', 30);
    const rowH = Math.max(36, nameLines.length * 20 + 16);
    itemRows.push({ qty, lineAmt, nameLines, rowH });
    itemsBlockHeight += rowH;
  }
  if (!itemRows.length) itemsBlockHeight += 42;

  const addrLines = rAddr ? wrapText(rAddr, 46).slice(0, 2) : [];
  const headerH = 112 + (addrLines.length ? addrLines.length * 18 + 6 : 0) + (rGstin || rPhone ? 20 : 0);

  let y = 24;
  const headerY = y;
  y += headerH;

  const metaCardY = y + 18;
  const metaCardH = custName ? 138 : 112;
  y = metaCardY + metaCardH + 16;

  const itemsY = y;
  y += itemsBlockHeight + 14;

  const summaryRowsCount = 1 + (discount > 0 ? 1 : 0) + (deliveryCharge > 0 ? 1 : 0) + 1; // Subtotal + discount? + deliv? + Tax
  const summaryH = summaryRowsCount * 28 + 68; // + Grand Total bar
  const summaryY = y;
  y += summaryH + 16;

  const payBoxY = y;
  const payBoxH = hasQr ? 168 : 74;
  y += payBoxH + 18;

  const footerY = y;
  const cardH = (footerY + 34) - 24;
  const totalHeight = cardH + 48;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}">`);
  parts.push(`<defs>
    <linearGradient id="hdrGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${th.hdrFrom}"/>
      <stop offset="100%" stop-color="${th.hdrTo}"/>
    </linearGradient>
    <linearGradient id="accentStrip" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${th.accFrom}"/>
      <stop offset="50%" stop-color="${th.accMid}"/>
      <stop offset="100%" stop-color="${th.accTo}"/>
    </linearGradient>
  </defs>`);

  // Canvas background
  parts.push(`<rect x="0" y="0" width="${width}" height="${totalHeight}" fill="${th.canvasBg}"/>`);
  // Main receipt card
  parts.push(`<rect x="${cardX}" y="24" width="${cardW}" height="${cardH}" rx="20" fill="${th.cardBg}" stroke="${th.cardBorder}" stroke-width="1.8"/>`);

  // Header block
  parts.push(`<path d="M ${cardX + 20} ${headerY} H ${cardX + cardW - 20} Q ${cardX + cardW} ${headerY} ${cardX + cardW} ${headerY + 20} V ${headerY + headerH} H ${cardX} V ${headerY + 20} Q ${cardX} ${headerY} ${cardX + 20} ${headerY} Z" fill="url(#hdrGrad)"/>`);
  parts.push(`<rect x="${cardX}" y="${headerY + headerH - 5}" width="${cardW}" height="5" fill="url(#accentStrip)"/>`);

  // Invoice badge top-right inside header
  const docTitle = isNonGst ? 'BILL OF SUPPLY' : 'TAX INVOICE';
  parts.push(`<rect x="${cardX + cardW - 186}" y="${headerY + 24}" width="158" height="32" rx="16" fill="#ffffff" fill-opacity="0.14" stroke="#ffffff" stroke-opacity="0.26"/>`);
  parts.push(`<text x="${cardX + cardW - 107}" y="${headerY + 45}" text-anchor="middle" font-family="${baseFont}" font-size="12" font-weight="bold" fill="${th.hdrTitle}">${escXml(docTitle)}</text>`);
  parts.push(`<text x="${cardX + cardW - 28}" y="${headerY + 79}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="18" font-weight="bold" fill="${th.hdrAccentText}">#${escXml(billId)}</text>`);

  // Restaurant Name + Address inside header
  let hy = headerY + 46;
  const rNameDisp = th.prefix ? `${th.prefix}${rName} ***` : rName;
  const rNameLines = wrapText(rNameDisp, 25).slice(0, 1);
  parts.push(`<text x="${innerX}" y="${hy}" font-family="${baseFont}" font-size="24" font-weight="bold" fill="${th.hdrTitle}">${escXml(rNameLines[0] || 'FitLite.Pos')}</text>`);
  hy += 24;
  for (const al of addrLines) {
    parts.push(`<text x="${innerX}" y="${hy}" font-family="${baseFont}" font-size="12.5" fill="${th.hdrSub}">${escXml(al)}</text>`);
    hy += 18;
  }
  if (rGstin || rPhone) {
    const subMeta = [rPhone ? `Ph: ${rPhone}` : '', rGstin ? `GSTIN: ${rGstin}` : ''].filter(Boolean).join('   |   ');
    parts.push(`<text x="${innerX}" y="${hy + 2}" font-family="${baseFont}" font-size="12" font-weight="bold" fill="${th.hdrMeta}">${escXml(subMeta)}</text>`);
  }

  // Meta & Payment Status Card
  parts.push(`<rect x="${innerX}" y="${metaCardY}" width="${innerW}" height="${metaCardH}" rx="14" fill="${th.metaBg}" stroke="${th.metaBorder}" stroke-width="1"/>`);
  // Status Pill
  parts.push(`<rect x="${innerX + 16}" y="${metaCardY + 14}" width="${innerW - 32}" height="30" rx="8" fill="${pres.badgeBg}" stroke="${pres.badgeBorder}" stroke-width="1"/>`);
  parts.push(`<text x="${innerX + innerW / 2}" y="${metaCardY + 34}" text-anchor="middle" font-family="DejaVu Sans" font-size="12.5" font-weight="bold" fill="${pres.badgeColor}">${escXml(pres.badgeText)}</text>`);

  let my = metaCardY + 66;
  if (custName) {
    parts.push(`<text x="${innerX + 16}" y="${my}" font-family="DejaVu Sans" font-size="14" font-weight="bold" fill="#0f172a">Customer: ${escXml(custName.slice(0, 34))}</text>`);
    my += 24;
  }
  parts.push(`<text x="${innerX + 16}" y="${my}" font-family="DejaVu Sans" font-size="13" fill="#475569">Order: <tspan font-weight="bold" fill="#0f172a">${escXml(tableStr.slice(0, 28))}</tspan></text>`);
  parts.push(`<text x="${innerX + innerW - 16}" y="${my}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="12.5" fill="#475569">${escXml([dateStr, timeStr].filter(Boolean).join(' '))}</text>`);
  my += 24;
  parts.push(`<text x="${innerX + 16}" y="${my}" font-family="DejaVu Sans" font-size="13" fill="#475569">Payment Mode: <tspan font-weight="bold" fill="#0f172a">${escXml(methodStr)}</tspan></text>`);
  parts.push(`<text x="${innerX + innerW - 16}" y="${my}" text-anchor="end" font-family="DejaVu Sans" font-size="12.5" font-weight="bold" fill="${pres.badgeColor}">${escXml(pres.statusText)}</text>`);

  // Items Table
  parts.push(`<rect x="${innerX}" y="${itemsY}" width="${innerW}" height="38" rx="8" fill="${th.tblHeadBg}"/>`);
  parts.push(`<text x="${innerX + 14}" y="${itemsY + 24}" font-family="${baseFont}" font-size="12" font-weight="bold" fill="#334155">ITEM</text>`);
  parts.push(`<text x="${innerX + innerW - 145}" y="${itemsY + 24}" text-anchor="middle" font-family="${baseFont}" font-size="12" font-weight="bold" fill="#334155">QTY</text>`);
  parts.push(`<text x="${innerX + innerW - 14}" y="${itemsY + 24}" text-anchor="end" font-family="${baseFont}" font-size="12" font-weight="bold" fill="#334155">AMOUNT</text>`);

  let iy = itemsY + 40;
  if (!itemRows.length) {
    parts.push(`<text x="${innerX + innerW / 2}" y="${iy + 24}" text-anchor="middle" font-family="${baseFont}" font-size="13" fill="#94a3b8">No itemized entries</text>`);
  } else {
    itemRows.forEach((row, idx) => {
      if (idx % 2 === 1) {
        parts.push(`<rect x="${innerX}" y="${iy}" width="${innerW}" height="${row.rowH}" rx="6" fill="${th.tblRowAlt}"/>`);
      }
      row.nameLines.forEach((nl, li) => {
        parts.push(`<text x="${innerX + 14}" y="${iy + 23 + li * 19}" font-family="${baseFont}" font-size="14" font-weight="bold" fill="#0f172a">${escXml(nl)}</text>`);
      });
      parts.push(`<text x="${innerX + innerW - 145}" y="${iy + 23}" text-anchor="middle" font-family="DejaVu Sans Mono" font-size="13.5" font-weight="bold" fill="#334155">${row.qty}x</text>`);
      parts.push(`<text x="${innerX + innerW - 14}" y="${iy + 23}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="14" font-weight="bold" fill="#0f172a">₹${row.lineAmt.toFixed(2)}</text>`);
      parts.push(`<line x1="${innerX + 8}" y1="${iy + row.rowH}" x2="${innerX + innerW - 8}" y2="${iy + row.rowH}" stroke="${th.metaBorder}" stroke-width="1"/>`);
      iy += row.rowH;
    });
  }

  // Summary + Grand Total
  let sy = summaryY + 18;
  parts.push(`<text x="${innerX + 12}" y="${sy}" font-family="${baseFont}" font-size="13.5" fill="#475569">Subtotal</text>`);
  parts.push(`<text x="${innerX + innerW - 12}" y="${sy}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="13.5" font-weight="bold" fill="#0f172a">₹${subtotal.toFixed(2)}</text>`);
  sy += 28;
  if (discount > 0) {
    parts.push(`<text x="${innerX + 12}" y="${sy}" font-family="${baseFont}" font-size="13.5" fill="#059669">Discount</text>`);
    parts.push(`<text x="${innerX + innerW - 12}" y="${sy}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="13.5" font-weight="bold" fill="#059669">-₹${discount.toFixed(2)}</text>`);
    sy += 28;
  }
  if (deliveryCharge > 0) {
    parts.push(`<text x="${innerX + 12}" y="${sy}" font-family="${baseFont}" font-size="13.5" fill="#475569">Delivery Fee</text>`);
    parts.push(`<text x="${innerX + innerW - 12}" y="${sy}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="13.5" font-weight="bold" fill="#0f172a">₹${deliveryCharge.toFixed(2)}</text>`);
    sy += 28;
  }
  parts.push(`<text x="${innerX + 12}" y="${sy}" font-family="${baseFont}" font-size="13.5" fill="#475569">Tax (${escXml(taxLabel)})</text>`);
  parts.push(`<text x="${innerX + innerW - 12}" y="${sy}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="13.5" font-weight="bold" fill="#0f172a">₹${taxAmt.toFixed(2)}</text>`);
  sy += 18;

  // Grand Total Pill
  parts.push(`<rect x="${innerX}" y="${sy}" width="${innerW}" height="52" rx="12" fill="${th.totBg}"/>`);
  parts.push(`<text x="${innerX + 18}" y="${sy + 32}" font-family="${baseFont}" font-size="17" font-weight="bold" fill="${th.totLabel}">GRAND TOTAL</text>`);
  parts.push(`<text x="${innerX + innerW - 18}" y="${sy + 33}" text-anchor="end" font-family="DejaVu Sans Mono" font-size="22" font-weight="bold" fill="${th.totAmt}">₹${total.toFixed(2)}</text>`);

  // Payment QR Block OR Online Paid Confirmation Block
  if (hasQr && qrInnerSvg) {
    parts.push(`<rect x="${innerX}" y="${payBoxY}" width="${innerW}" height="${payBoxH}" rx="16" fill="#ecfdf5" stroke="#6ee7b7" stroke-width="1.5"/>`);
    parts.push(`<rect x="${innerX + 14}" y="${payBoxY + 14}" width="140" height="140" rx="10" fill="#ffffff" stroke="#a7f3d0" stroke-width="1"/>`);
    parts.push(`<g transform="translate(${innerX + 18}, ${payBoxY + 18})">${qrInnerSvg}</g>`);
    const tx = innerX + 172;
    parts.push(`<text x="${tx}" y="${payBoxY + 42}" font-family="DejaVu Sans" font-size="16" font-weight="bold" fill="#065f46">${escXml(pres.qrHeading)}</text>`);
    parts.push(`<text x="${tx}" y="${payBoxY + 66}" font-family="DejaVu Sans" font-size="12.5" fill="#047857">${escXml(pres.qrSub)}</text>`);
    parts.push(`<rect x="${tx}" y="${payBoxY + 82}" width="${innerW - 190}" height="32" rx="8" fill="#ffffff" stroke="#a7f3d0"/>`);
    parts.push(`<text x="${tx + 12}" y="${payBoxY + 103}" font-family="DejaVu Sans Mono" font-size="12.5" font-weight="bold" fill="#0f172a">UPI ID: ${escXml(rUpi.slice(0, 32))}</text>`);
    parts.push(`<text x="${tx}" y="${payBoxY + 138}" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#064e3b">Amount: ₹${total.toFixed(2)}  •  GPay | PhonePe | Paytm</text>`);
  } else {
    const isPaid = pres.kind === 'online_paid';
    const boxBg = isPaid ? '#ecfdf5' : '#f8fafc';
    const boxStroke = isPaid ? '#86efac' : '#cbd5e1';
    const titleClr = isPaid ? '#166534' : '#334155';
    const subClr = isPaid ? '#15803d' : '#64748b';
    const headline = isPaid
      ? `Payment Paid ✓  •  ₹${total.toFixed(2)} Received`
      : `${pres.statusText}  •  Amount: ₹${total.toFixed(2)}`;
    const subline = isPaid
      ? (pres.qrSub || `Paid via ${methodStr} • Thank you for dining with us!`)
      : (rUpi ? `UPI ID: ${rUpi}` : `Mode: ${methodStr} • Pay at Counter`);
    parts.push(`<rect x="${innerX}" y="${payBoxY}" width="${innerW}" height="${payBoxH}" rx="14" fill="${boxBg}" stroke="${boxStroke}" stroke-width="1.5"/>`);
    parts.push(`<text x="${innerX + innerW / 2}" y="${payBoxY + 32}" text-anchor="middle" font-family="DejaVu Sans" font-size="15.5" font-weight="bold" fill="${titleClr}">${escXml(headline)}</text>`);
    parts.push(`<text x="${innerX + innerW / 2}" y="${payBoxY + 54}" text-anchor="middle" font-family="DejaVu Sans" font-size="12.5" fill="${subClr}">${escXml(subline)}</text>`);
  }

  // Footer
  const footerTxt = bill.showPoweredBy !== false
    ? 'Thank you for visiting!  •  Powered by FitLite.Pos'
    : 'Thank you for visiting!  •  Have a wonderful day!';
  parts.push(`<text x="${width / 2}" y="${footerY + 14}" text-anchor="middle" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#64748b">${escXml(footerTxt)}</text>`);
  parts.push(`</svg>`);

  const resvg = new Resvg(parts.join(''), {
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'DejaVu Sans'
    },
    fitTo: { mode: 'width', value: 1080 }
  });
  return resvg.render().asPng();
}

module.exports = {
  BILL_THEME_STYLES,
  resolveBillTheme,
  renderBillReceiptPng,
  buildWhatsAppBillCaption,
  resolvePaymentPresentation
};
