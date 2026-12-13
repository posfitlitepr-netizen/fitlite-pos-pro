/**
 * Fitly AI — Isolated Free Domain Assistant, Action Workflow & Human Team Handover
 * Modularized so it can be toggled off via globalFeatures.fitlyAi or removed cleanly.
 */

const ent = require('./entitlements');

const FITLY_AI_PROHIBITED_PATTERNS = [
  /\bsuper\s*admin\b/i,
  /\bsuperadmin\b/i,
  /\bplatform\s*(team|panel|portal|settings|config)\b/i,
  /\bother\s*(restaurant|outlet|hotel|client)s?\b/i,
  /\ball\s*(restaurant|outlet|user|database)s?\b/i,
  /\b(supabase|database|sql|env|\.env|secret|jwt|token|password\s*dump|approve\s*payment|verify\s*utr)\b/i,
  /\b(hack|bypass|override\s*billing|free\s*paid|admin\s*access)\b/i
];

const THEME_KEYWORDS = [
  { id: 'default', keys: ['default', 'classic', 'reset', 'normal', 'simple', 'plain', 'hatao', 'hata do', 'purani'] },
  { id: 'botanical', keys: ['botanical', 'breeze', 'green leaf', 'leaves', 'nature', 'green', 'leaf', 'paudhe'] },
  { id: 'aurora', keys: ['aurora', 'silk', 'prism', 'iris'] },
  { id: 'mandala', keys: ['mandala', 'lotus', 'floral', 'kamal'] },
  { id: 'noor', keys: ['noor', 'jade', 'emerald'] },
  { id: 'ambedkar', keys: ['ambedkar', 'bhimrao', 'babasaheb', 'baba saheb', 'bhim'] },
  { id: 'shivaji', keys: ['shivaji', 'sivaji', 'chhatrapati', 'chatrapati', 'swarajya', 'maharaj', 'raigad'] },
  { id: 'kalam', keys: ['kalam', 'abdul kalam', 'apj', 'missile'] },
  { id: 'buddha', keys: ['buddha', 'buddh', 'bodh gaya', 'gautam'] },
  { id: 'gandhi', keys: ['gandhi', 'bapu', 'mahatma', 'sabarmati', 'charkha'] },
  { id: 'bhagatsingh', keys: ['bhagat', 'bhagat singh', 'inquilab', 'shaheed'] },
  { id: 'patel', keys: ['patel', 'sardar', 'vallabhbhai', 'ekta'] },
  { id: 'lakshmibai', keys: ['lakshmibai', 'laxmibai', 'jhansi', 'rani'] },
  { id: 'savitribai', keys: ['savitribai', 'savitri', 'phule', 'jyoti'] },
  { id: 'tagore', keys: ['tagore', 'rabindranath', 'shantiniketan'] },
  { id: 'maharashtra', keys: ['maharashtra', 'maharastra', 'gateway of india', 'mumbai', 'sahyadri', 'pune'] },
  { id: 'rajasthan', keys: ['rajasthan', 'rajsthan', 'jaipur', 'pink city', 'hawa mahal'] },
  { id: 'punjab', keys: ['punjab', 'panjab', 'amritsar', 'golden temple', 'sarovar'] },
  { id: 'kashmir', keys: ['kashmir', 'kashmeer', 'dal lake', 'chinar', 'ladakh', 'himachal', 'shikara', 'pahad'] },
  { id: 'taj_up', keys: ['taj', 'tajmahal', 'taj mahal', 'agra', 'kashi', 'varanasi', 'ganga', 'up', 'uttar pradesh'] },
  { id: 'kerala', keys: ['kerala', 'kerla', 'backwater', 'alleppey', 'houseboat'] },
  { id: 'tamilnadu', keys: ['tamil', 'tamilnadu', 'tamil nadu', 'shore temple', 'kolam', 'madurai'] },
  { id: 'karnataka', keys: ['karnataka', 'mysore', 'hampi', 'bangalore'] },
  { id: 'odisha', keys: ['odisha', 'odisa', 'orissa', 'konark', 'puri', 'jagannath'] },
  { id: 'northeast', keys: ['northeast', 'north east', 'assam', 'kaziranga', 'tea garden', 'seven sisters'] },
  { id: 'hyderabad', keys: ['hyderabad', 'hydrabad', 'charminar', 'telangana', 'deccan', 'andhra'] },
  { id: 'goa', keys: ['goa', 'konkan', 'beach', 'coastal'] }
];

const THEME_TITLES = {
  default: 'Default Classic',
  botanical: 'Botanical Breeze',
  aurora: 'Aurora Silk',
  mandala: 'Lotus Mandala',
  noor: 'Noor Heritage',
  ambedkar: 'Bhimrao Heritage (Dr. B. R. Ambedkar)',
  shivaji: 'Swarajya Heritage (Chhatrapati Shivaji Maharaj)',
  kalam: 'Kalam Inspiration (Dr. A. P. J. Abdul Kalam)',
  buddha: 'Buddha Serenity',
  gandhi: 'Bapu Sabarmati (Mahatma Gandhi)',
  bhagatsingh: 'Inquilab Legacy (Shaheed Bhagat Singh)',
  patel: 'Ekta Iron Legacy (Sardar Patel)',
  lakshmibai: 'Jhansi Courage (Rani Lakshmibai)',
  savitribai: 'Jyoti Education Legacy (Savitribai Phule)',
  tagore: 'Shantiniketan Verse (Rabindranath Tagore)',
  maharashtra: 'Maharashtra Pride',
  rajasthan: 'Pink City Rajasthan',
  punjab: 'Golden Sarovar (Punjab)',
  kashmir: 'Dal Lake & Chinar (Kashmir)',
  taj_up: 'Taj & Kashi Ghats (UP)',
  kerala: 'Kerala Backwaters',
  tamilnadu: 'Dravidian Coast (Tamil Nadu)',
  karnataka: 'Mysore & Hampi (Karnataka)',
  odisha: 'Konark Sun & Puri (Odisha)',
  northeast: 'Northeast Tea Mist (Assam)',
  hyderabad: 'Deccan Charminar (Telangana)',
  goa: 'Konkan Coastline (Goa)'
};

function isPlatformUserRole(user) {
  const r = String(user?.role || '').trim();
  return r === 'Superadmin' || r === 'PlatformTeam';
}

function canUseWorkMode(user) {
  const r = String(user?.role || '').trim();
  if (r === 'Restaurant Owner' || r === 'Owner' || r === 'Counter Manager') return true;
  if (r === 'Co-Founder' && user?.permissions?.settings !== false) return true;
  return false;
}

function getThemeTitleById(themeId) {
  return THEME_TITLES[themeId] || themeId;
}

function findThemeFromText(text) {
  const clean = ` ${String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')} `;
  // Sort keys longest-first so "taj mahal" or "bhagat singh" wins cleanly over short prefixes
  const candidates = [];
  for (const item of THEME_KEYWORDS) {
    for (const k of item.keys) {
      candidates.push({ id: item.id, key: k });
    }
  }
  candidates.sort((a, b) => b.key.length - a.key.length);
  for (const c of candidates) {
    const escaped = c.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'i');
    if (rx.test(clean)) return c.id;
  }
  return null;
}

function getOutletSummaryContext(db, rest) {
  const sub = ent.resolveActiveSubscription(rest);
  const plan = ent.getPlanCatalog(db)[sub.planId] || ent.getPlanCatalog(db).FREE;
  const limits = ent.getEffectiveLimits(db, rest);
  const menu = Array.isArray(rest.menu) ? rest.menu : [];
  const outOfStockCount = menu.filter(m => m && (m.inStock === false || m.available === false)).length;

  const tablesObj = rest.tables && typeof rest.tables === 'object' ? rest.tables : {};
  const tableKeys = Object.keys(tablesObj).filter(k => k !== 'ONLINE');
  let activeTables = 0;
  let runningSeats = 0;
  tableKeys.forEach(k => {
    const t = tablesObj[k];
    const seats = t?.seats || {};
    let hasItems = false;
    Object.values(seats).forEach(seat => {
      if (seat && Array.isArray(seat.items) && seat.items.length > 0) {
        hasItems = true;
        runningSeats++;
      }
    });
    if (hasItems || String(t?.status || '').toLowerCase() === 'occupied') activeTables++;
  });

  const staffList = (db.staff || []).filter(s => s && s.restId === rest.id && s.role !== 'Restaurant Owner' && s.role !== 'Owner');
  const onDutyStaff = staffList.filter(s => s.onDuty);

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const bills = Array.isArray(rest.bills) ? rest.bills : (Array.isArray(db.bills) ? db.bills.filter(b => b.restId === rest.id) : []);
  const todayBills = bills.filter(b => {
    const d = String(b?.date || b?.createdAt || '').slice(0, 10);
    return d === todayStr;
  });
  let todaySales = 0;
  let todayCash = 0;
  let todayUpi = 0;
  todayBills.forEach(b => {
    const amt = Number(b?.total || b?.grandTotal || 0) || 0;
    todaySales += amt;
    if (/upi|online|qr/i.test(String(b?.paymentMethod || ''))) todayUpi += amt;
    else todayCash += amt;
  });

  const waRes = ent.hasFeature(db, rest, 'whatsappConnect');
  const themeRes = ent.hasFeature(db, rest, 'themeGallery');
  const curThemeId = rest.uiTheme?.themeId || 'default';
  const curThemeMode = rest.uiTheme?.mode === 'dark' ? 'dark' : 'light';

  let trialDaysLeft = null;
  if (sub.planId === 'FREE') {
    const expIso = sub.trialExpiresAt || rest.trialExpiresAt;
    if (expIso) {
      const diff = Date.parse(expIso) - Date.now();
      trialDaysLeft = Math.max(0, Math.ceil(diff / 86400000));
    } else {
      trialDaysLeft = 7;
    }
  }

  return {
    restId: rest.id,
    restName: rest.name || 'Your Restaurant',
    ownerName: rest.ownerName || 'Partner',
    email: rest.email || '',
    city: rest.city || '',
    address: rest.address || '',
    upiId: rest.upiId || '',
    gstin: rest.gstin || '',
    planId: sub.planId,
    planName: plan.name || sub.planId,
    billingCycle: sub.billingCycle || 'monthly',
    expiresAt: sub.expiresAt || null,
    trialDaysLeft,
    menuCount: menu.length,
    outOfStockCount,
    tableCount: tableKeys.length,
    activeTables,
    runningSeats,
    staffCount: staffList.length,
    staffNames: staffList.slice(0, 6).map(s => `${s.name} (${s.role})`),
    onDutyCount: onDutyStaff.length,
    todayBillsCount: todayBills.length,
    todaySales: Math.round(todaySales),
    todayCash: Math.round(todayCash),
    todayUpi: Math.round(todayUpi),
    currentThemeId: curThemeId,
    currentThemeName: getThemeTitleById(curThemeId),
    currentThemeMode: curThemeMode,
    limits,
    whatsappUnlocked: Boolean(waRes.allowed),
    whatsappLinked: Boolean(rest.waConfig?.connected || rest.whatsappConnected),
    allThemesUnlocked: Boolean(themeRes.allowed),
    scheduledDowngrade: sub.scheduledDowngrade || null
  };
}

function detectsProhibitedRequest(text) {
  const clean = String(text || '');
  return FITLY_AI_PROHIBITED_PATTERNS.some(rx => rx.test(clean));
}

function detectHumanTransferIntent(text) {
  const s = String(text || '').toLowerCase();
  return /\b(connect\s*(human|team|support|agent|person|admin)|talk\s*to\s*(human|team|someone|agent)|human\s*(support|help|chat)|insaan|real\s*person|customer\s*care|satisfied\s*nahi|not\s*satisfied|complaint\s*karna|team\s*se\s*baat|live\s*chat|support\s*team)\b/.test(s);
}

/**
 * Detects whether a message (even when sent in Chat Mode) is clearly asking Fitly AI
 * to PERFORM an authorized action (change theme, edit profile/UPI, add staff, cancel plan).
 */
function detectsActionIntent(text) {
  const s = String(text || '').toLowerCase();
  const hasActionVerb = /\b(change|badal|badlo|lagao|laga\s*do|laga\s*de|set|apply|karo|kardo|kar\s*do|kar\s*de|switch|update|edit|rename|add|create|banao|bana\s*do|rakh|rakho|hata|hatao|reset|cancel|downgrade|turn\s*(on|off)|enable|disable|chalu|band)\b/.test(s);

  const isThemeAction =
    (/\b(theme|themes|wallpaper|background|look|dark\s*mode|light\s*mode)\b/.test(s) && hasActionVerb) ||
    Boolean(findThemeFromText(s) && hasActionVerb);

  const isProfileAction = /\b(upi|restaurant\s*name|outlet\s*name|naam|address|pata|city|shehar|gst|gstin|profile)\b/.test(s) && hasActionVerb;
  const isStaffAction = /\b(staff|employee|waiter|cashier|chef|manager)\b/.test(s) && /\b(add|create|banao|bana\s*do|jodo|new|naya|banani)\b/.test(s);
  const isCancelAction = /\b(cancel\s*plan|downgrade|unsubscribe|stop\s*subscription|plan\s*band|plan\s*cancel)\b/.test(s);

  return isThemeAction || isProfileAction || isStaffAction || isCancelAction;
}

function buildPopularThemeQuickOptions(ctx) {
  if (!ctx.allThemesUnlocked) {
    return [
      { label: 'Botanical Breeze (Free)', value: 'Botanical Breeze theme lagao' },
      { label: 'Default Classic', value: 'Default Classic theme lagao' },
      { label: 'Dark Mode', value: `${ctx.currentThemeName} dark mode karo` },
      { label: 'Light Mode', value: `${ctx.currentThemeName} light mode karo` }
    ];
  }
  return [
    { label: 'Shivaji Maharaj', value: 'Shivaji theme apply karo' },
    { label: 'Rajasthan Pink City', value: 'Rajasthan theme apply karo' },
    { label: 'UP Taj & Kashi', value: 'Taj Mahal theme apply karo' },
    { label: 'Botanical Breeze', value: 'Botanical Breeze theme apply karo' },
    { label: 'Kerala Backwaters', value: 'Kerala theme apply karo' },
    { label: 'Dr. Ambedkar', value: 'Ambedkar theme apply karo' },
    { label: 'Dark Mode', value: `${ctx.currentThemeName} dark mode karo` },
    { label: 'Default Classic', value: 'Default Classic theme apply karo' }
  ];
}

function buildChatModeReply(text, db, rest, ctx) {
  const s = String(text || '').toLowerCase().trim();
  const legal = db.legalSettings || {};
  const supportEmail = legal.customerEmail || 'posfitlite.pr@gmail.com';
  const supportPhone = legal.supportPhone || '+91 7821960307';

  if (detectsProhibitedRequest(s)) {
    return {
      reply: `Access Prohibited: Yeh request blocked hai. Main sirf ${ctx.restName} (${ctx.restId}) ka dashboard aur aapki outlet settings hi dekh sakta hoon — Superadmin panel, database ya kisi aur restaurant ka data allowed nahi hai.`,
      thinkingDelayMs: 1400,
      thinkingStages: ['Checking access rules...']
    };
  }

  // Natural small talk (short, human, no brochure dump!)
  if (/^(hi+|hello+|hey+|namaste|hii+|hy|good\s*(morning|afternoon|evening)|kya hal|kaise ho|bhai|sun)\b/.test(s) && s.length < 36) {
    const note = ctx.planId === 'FREE' ? `Free Trial (${ctx.trialDaysLeft} din baaki)` : `${ctx.planName} Plan`;
    return {
      reply: `Namaste ${ctx.ownerName}! Bataiye aaj ${ctx.restName} ke liye kya karna hai?\nAbhi aapka outlet ${note} par hai aur ${ctx.activeTables}/${ctx.tableCount} tables running hain.`,
      thinkingDelayMs: 1100,
      thinkingStages: ['Checking outlet status...'],
      quickOptions: [
        { label: 'Aaj ki Sale?', value: 'Aaj kitni sale hui?' },
        { label: 'Theme Change Karo', value: 'Theme change karo' },
        { label: 'Refund Policy', value: 'Refund aur 7 day trial rule kya hai?' }
      ]
    };
  }

  if (/^(thanks|thank\s*you|shukriya|dhanyawad|ok+|okay|theek\s*hai|thik\s*hai|nice|good|great|badiya|badhiya|mast|done)\b/.test(s) && s.length < 28) {
    return {
      reply: `Bilkul ${ctx.ownerName}! Jab bhi kuch update karwana ho ya POS ke baare me poochhna ho, bas bol dena.`,
      thinkingDelayMs: 900,
      thinkingStages: ['Replying...']
    };
  }

  // Live Sales / Today Revenue / Bills Question
  if (/\b(sale|sales|revenue|kamai|earning|income|aaj\s*ka|today|kitne\s*bill|total\s*bill|business)\b/.test(s)) {
    return {
      reply: `Aaj (${ctx.restName}) me abhi tak **${ctx.todayBillsCount} bills** bane hain aur total sale **₹${ctx.todaySales}** hai (Cash: ₹${ctx.todayCash} | UPI/Online: ₹${ctx.todayUpi}).\n\nAbhi floor par ${ctx.activeTables}/${ctx.tableCount} tables par order chal rahe hain.`,
      thinkingDelayMs: 1800,
      thinkingStages: ['Checking today’s bills...', 'Calculating Cash & UPI totals...']
    };
  }

  // Live Outlet Details / My Profile / UPI / ID / Expiry
  if (/\b(my\s*(upi|id|plan|email|profile)|meri\s*(upi|id|theme|email)|rest\s*id|restaurant\s*id|kab\s*expire|validity|status\s*kya)\b/.test(s)) {
    const expStr = ctx.planId === 'FREE'
      ? `7-Day Free Trial (${ctx.trialDaysLeft} din baaki hain)`
      : `${ctx.planName} Plan${ctx.expiresAt ? ' (Valid till ' + new Date(ctx.expiresAt).toLocaleDateString('en-IN') + ')' : ''}`;
    return {
      reply: `${ctx.restName} (${ctx.restId}) ki current details:\n• Plan: ${expStr}\n• UPI ID: ${ctx.upiId || 'Abhi set nahi hai'}\n• Email: ${ctx.email || 'Not set'}\n• Current Theme: ${ctx.currentThemeName} (${ctx.currentThemeMode === 'dark' ? 'Dark' : 'Light'} Mode)`,
      thinkingDelayMs: 1700,
      thinkingStages: ['Reading outlet profile...'],
      quickOptions: [
        { label: 'UPI Update Karo', value: 'UPI ID update karo' },
        { label: 'Theme Badlo', value: 'Theme change karo' }
      ]
    };
  }

  // Refund, Cancellation & 7-Day Trial Auto-Erase Policy
  if (/\b(refund|money\s*back|paise\s*wapas|cancellation|7\s*day|trial\s*delete|erase|auto\s*delete)\b/.test(s)) {
    return {
      reply: `FitLite.Pro Refund aur Trial rules simple hain:\n1. Paid plans (${ctx.planId === 'FREE' ? 'Starter ₹349, Growth ₹649, Pro ₹1,149' : ctx.planName}) activate hone ke baad **non-refundable** hote hain.\n2. Plan cancel/downgrade karne par **3 din ka timer** milta hai — tab tak features chalte rehte hain aur aap cancel rok bhi sakte hain.\n3. Free Trial sirf **7 din** ka hota hai — Day 7 tak upgrade na ho toh outlet data permanently delete ho jaata hai.\n\nAgar payment kat gaya aur UTR verify karwana hai toh niche **"Connect Human"** dabayein.`,
      thinkingDelayMs: 2600,
      thinkingStages: ['Checking Refund & Trial Policy v2.0...']
    };
  }

  // Privacy / Legal / About
  if (/\b(privacy|policy|terms|conditions|data\s*security|about\s*us|company|ceo|legal|grievance|malik|founder)\b/.test(s)) {
    return {
      reply: `FitLite.Pro (${legal.registeredEntity || 'Smart Ads Tech / GetFood.store'}) ke founder & grievance officer **${legal.ceoName || 'Md Shabab Anwar'}** hain.\nAapke outlet (${ctx.restName}) ka poora menu, bills aur customer data isolated rehta hai — kisi aur restaurant ke saath share nahi hota.\nOfficial support: ${supportEmail} | ${supportPhone}`,
      thinkingDelayMs: 2200,
      thinkingStages: ['Checking FitLite.Pro v2.0 Legal Info...']
    };
  }

  // Theme List / Theme Info (when user is only asking about themes, NOT asking to change)
  if (/\b(theme|themes|dark\s*mode|light\s*mode|background|wallpaper)\b/.test(s)) {
    const accessLine = ctx.allThemesUnlocked
      ? `Aapke **${ctx.planName}** plan me sabhi **27 themes unlocked** hain.`
      : `Aapke Free Trial me **Botanical Breeze** aur **Default Classic** unlocked hain (baaki 25 Paid Plan ₹349/mo+ me khulte hain).`;
    return {
      reply: `Abhi aap **${ctx.currentThemeName} (${ctx.currentThemeMode === 'dark' ? 'Dark' : 'Light'} Mode)** par hain. ${accessLine}\n\nNiche kisi bhi theme par tap karein — main abhi apply kar dunga:`,
      thinkingDelayMs: 1800,
      thinkingStages: ['Checking current Theme UI...'],
      quickOptions: buildPopularThemeQuickOptions(ctx)
    };
  }

  // WhatsApp Connect & Image Bills
  if (/\b(whatsapp|wa\s*connect|qr\s*link|image\s*bill|auto\s*send|pairing)\b/.test(s)) {
    const waStatus = !ctx.whatsappUnlocked
      ? 'Yeh feature Starter (₹349/mo) ya higher plan par unlock hota hai.'
      : (ctx.whatsappLinked ? 'Aapka WhatsApp number already linked aur active hai!' : 'Plan par unlocked hai, lekin abhi number link nahi hua — sidebar me WhatsApp Connect kholkar QR/Pairing Code se link karein.');
    return {
      reply: `WhatsApp Connect: ${waStatus}\nBill settle karte hi customer ke WhatsApp par direct **Bill Receipt Image** chali jaati hai (Cash bills me aapki UPI QR bhi saath jaati hai).`,
      thinkingDelayMs: 2100,
      thinkingStages: ['Checking WhatsApp Connect status...']
    };
  }

  // Tables, QR Standees, Menu, Printing
  if (/\b(table|seat|qr|standee|print|bill|invoice|counter|pos|kot|gst|menu|dish|item)\b/.test(s)) {
    return {
      reply: `${ctx.restName} me abhi **${ctx.menuCount} menu items** (${ctx.outOfStockCount} out of stock) aur **${ctx.tableCount} tables** (${ctx.activeTables} occupied, ${ctx.runningSeats} active seats) hain.\n\n• **Counter POS** se table/seat-wise bill aur thermal/A4 print nikalein.\n• **Table QR** se 4x6 Paytm-style permanent standees download aur print karein.`,
      thinkingDelayMs: 2000,
      thinkingStages: ['Checking Tables, Menu & QR tools...']
    };
  }

  // Staff / Payroll / Attendance
  if (/\b(staff|employee|waiter|chef|manager|salary|payroll|attendance|punch|mpin|leave|permission)\b/.test(s)) {
    const namesPreview = ctx.staffNames.length ? ctx.staffNames.join(', ') : 'Abhi koi staff added nahi hai';
    return {
      reply: `Aapke outlet me abhi **${ctx.staffCount}/${ctx.limits.staffAccounts === Infinity ? '∞' : ctx.limits.staffAccounts}** staff accounts hain (${ctx.onDutyCount} on duty).\nTeam: ${namesPreview}.\n\nAgar naya staff add karna ho toh bas bolein **"Naya staff add karo"**.`,
      thinkingDelayMs: 1900,
      thinkingStages: ['Checking Staff roster...'],
      quickOptions: [
        { label: '+ Naya Staff Banao', value: 'Naya staff add karo' }
      ]
    };
  }

  // Plans & Pricing
  if (/\b(plan|plans|price|pricing|upgrade|starter|growth|pro|enterprise|upi|pay)\b/.test(s)) {
    return {
      reply: `Current plans (Yearly me ~17% bachat):\n• **Free Trial:** ₹0 / 7 din (100 visits, 3 tables, 1 theme)\n• **Starter:** ₹349/mo (1,000 visits, 10 tables, WhatsApp + all 27 Themes)\n• **Growth:** ₹649/mo (3,000 visits, 25 tables, Seat-Wise + Online Store)\n• **Pro Hotel:** ₹1,149/mo (75 tables, Waitlist, Payroll)\n• **Enterprise:** ₹2,649/mo (Unlimited + Multi-Outlet)\n\nUpgrade ke liye **Plans & Billing** me Company UPI (\`sn.tyres@ptaxis\`) par pay karke UTR daalein.`,
      thinkingDelayMs: 2300,
      thinkingStages: ['Checking active plans...']
    };
  }

  // Android APK & Web Version
  if (/\b(apk|android|mobile\s*app|play\s*store|version|update|download)\b/.test(s)) {
    return {
      reply: `Aap abhi **Web v2.4.0** use kar rahe hain. Android POS App website ke **Android App** page par Play Store-style card se download kar sakte hain (4.2★ rating, 563+ downloads, ~3.97 MB). Mobile app me future updates app ke andar hi 1–100% progress ke saath install ho jaate hain.`,
      thinkingDelayMs: 1800,
      thinkingStages: ['Checking Web & APK release info...']
    };
  }

  // Helpful smart fallback — NOT a robotic brochure!
  return {
    reply: `Main samajh nahi paaya ki aap exact kya poochna chahte hain — kya aap inme se koi cheez dekhna ya karwana chahte hain?`,
    thinkingDelayMs: 1400,
    thinkingStages: ['Thinking...'],
    quickOptions: [
      { label: 'Aaj ki Sale', value: 'Aaj kitni sale hui?' },
      { label: 'Theme Change Karo', value: 'Theme change karo' },
      { label: 'UPI / Profile Edit', value: 'Profile edit karo' },
      { label: '+ Naya Staff Banao', value: 'Naya staff add karo' },
      { label: 'Refund Policy', value: 'Refund policy kya hai?' }
    ]
  };
}

function handleWorkModeMessage(text, session, db, rest, user, ctx) {
  const raw = String(text || '').trim();
  const s = raw.toLowerCase();

  if (detectsProhibitedRequest(s)) {
    session.draftAction = null;
    return {
      reply: `Access Prohibited: Main sirf ${ctx.restName} (${ctx.restId}) ki apni settings hi edit kar sakta hoon.`,
      thinkingDelayMs: 1400,
      thinkingStages: ['Checking authorization...']
    };
  }
  if (!canUseWorkMode(user)) {
    session.draftAction = null;
    session.mode = 'chat';
    return {
      reply: `Sorry ${user?.name || 'Team Member'}, settings change karne ka access sirf **Restaurant Owner** ya **Counter Manager** ko hai. Aap Chat Mode me POS ke baare me poochh sakte hain.`,
      thinkingDelayMs: 1500,
      thinkingStages: ['Checking role permissions...']
    };
  }

  // Cancel any active Q&A draft
  if (session.draftAction && /^(cancel|nahi|mat|stop|rehne do|abort|no|chhodo)\b/i.test(s)) {
    session.draftAction = null;
    return {
      reply: `Theek hai, maine woh request cancel kar di hai. Koi change save nahi hua.`,
      thinkingDelayMs: 1100,
      thinkingStages: ['Cancelling draft...']
    };
  }

  // Detect if user jumped to a completely NEW Work Intent mid-draft (e.g., started profile edit, then clicked "Theme change karo")
  const draft = session.draftAction;
  const explicitlySwitchingIntent = draft && (
    (draft.type !== 'CHANGE_THEME' && /\b(theme|dark\s*mode|light\s*mode)\b/.test(s) && /\b(change|badlo|lagao|karo|apply|set|reset)\b/.test(s)) ||
    (draft.type !== 'CREATE_STAFF' && /\b(staff|employee)\b/.test(s) && /\b(add|create|banao)\b/.test(s)) ||
    (draft.type !== 'CANCEL_OR_DOWNGRADE_PLAN' && /\b(cancel\s*plan|downgrade)\b/.test(s))
  );
  if (explicitlySwitchingIntent) {
    session.draftAction = null;
  }

  // 1. Continue ongoing Q&A draft
  const activeDraft = session.draftAction;
  if (activeDraft) {
    if (activeDraft.type === 'EDIT_PROFILE') {
      if (activeDraft.awaiting === 'field') {
        if (/name|naam/i.test(s)) { activeDraft.params.field = 'name'; activeDraft.awaiting = 'value'; return { reply: `Naya **Restaurant Name** kya rakhna hai? (Current: ${rest.name || 'Not Set'})`, thinkingDelayMs: 1300, thinkingStages: ['Opening name field...'] }; }
        if (/upi/i.test(s)) { activeDraft.params.field = 'upiId'; activeDraft.awaiting = 'value'; return { reply: `Naya **UPI ID** batayein (jaise \`merchant@okaxis\`). Current: \`${rest.upiId || 'Not Set'}\``, thinkingDelayMs: 1300, thinkingStages: ['Opening UPI field...'] }; }
        if (/city|shehar/i.test(s)) { activeDraft.params.field = 'city'; activeDraft.awaiting = 'value'; return { reply: `Naya **City Name** likhein (Current: ${rest.city || 'Not Set'}):`, thinkingDelayMs: 1300, thinkingStages: ['Opening city field...'] }; }
        if (/address|pata/i.test(s)) { activeDraft.params.field = 'address'; activeDraft.awaiting = 'value'; return { reply: `Naya **Address** likhein:`, thinkingDelayMs: 1300, thinkingStages: ['Opening address field...'] }; }
        if (/gst/i.test(s)) { activeDraft.params.field = 'gstin'; activeDraft.awaiting = 'value'; return { reply: `Naya **GSTIN** number likhein:`, thinkingDelayMs: 1300, thinkingStages: ['Opening GSTIN field...'] }; }
        return {
          reply: `Profile me kya change karna hai? Niche se chunein:`,
          thinkingDelayMs: 1200,
          thinkingStages: ['Checking profile fields...'],
          quickOptions: [
            { label: 'UPI ID', value: 'UPI ID' },
            { label: 'Restaurant Name', value: 'Restaurant Name' },
            { label: 'City', value: 'City' },
            { label: 'Address', value: 'Address' },
            { label: 'GSTIN', value: 'GSTIN' }
          ]
        };
      }
      if (activeDraft.awaiting === 'value') {
        const val = raw.slice(0, 240).trim();
        if (activeDraft.params.field === 'upiId' && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(val)) {
          return {
            reply: `Yeh valid UPI ID nahi lag rahi (` + '`name@bank`' + ` jaisa hona chahiye). Dobara daalein ya "cancel" likhein:`,
            thinkingDelayMs: 1300,
            thinkingStages: ['Checking UPI format...']
          };
        }
        if (activeDraft.params.field === 'name' && val.length < 2) {
          return { reply: `Naam kam se kam 2 letters ka hona chahiye, dobara likhein:`, thinkingDelayMs: 1200, thinkingStages: ['Validating...'] };
        }
        const fieldLabel = { name: 'Restaurant Name', upiId: 'Billing UPI ID', city: 'City', address: 'Address', gstin: 'GSTIN' }[activeDraft.params.field] || activeDraft.params.field;
        const oldVal = rest[activeDraft.params.field] || '(Blank)';
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        const paramsOut = { field: activeDraft.params.field, value: val };
        session.draftAction = null;
        return {
          reply: `Done! Niche **Approve & Run** dabate hi **${fieldLabel}** save ho jayega:`,
          thinkingDelayMs: 2800,
          thinkingStages: ['Validating new detail...', 'Preparing permission card...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'EDIT_PROFILE',
            title: `Update ${fieldLabel}`,
            summaryLines: [
              `Outlet: ${ctx.restName} (${ctx.restId})`,
              `Old ${fieldLabel}: ${oldVal}`,
              `New ${fieldLabel}: ${val}`
            ],
            warningText: 'Aapki approval ke bina koi change save nahi hoga.',
            params: paramsOut
          }
        };
      }
    }

    if (activeDraft.type === 'CHANGE_THEME') {
      if (activeDraft.awaiting === 'theme') {
        const hasModeWord = /\bdark\b/.test(s) ? 'dark' : (/\blight\b/.test(s) ? 'light' : '');
        const picked = findThemeFromText(s) || (hasModeWord ? ctx.currentThemeId : null);
        if (!picked) {
          return {
            reply: `Mujhe theme naam nahi mila — niche se kisi par click karein ya theme ka naam likhein:`,
            thinkingDelayMs: 1500,
            thinkingStages: ['Searching 27 themes...'],
            quickOptions: buildPopularThemeQuickOptions(ctx)
          };
        }
        activeDraft.params.themeId = picked;
        if (hasModeWord) {
          activeDraft.params.mode = hasModeWord;
        } else {
          activeDraft.awaiting = 'mode';
          return {
            reply: `**${getThemeTitleById(picked)}** ko **Light Mode** me lagayein ya **Dark Mode** me?`,
            thinkingDelayMs: 1500,
            thinkingStages: ['Checking theme preview...'],
            quickOptions: [
              { label: 'Light Mode', value: 'Light Mode' },
              { label: 'Dark Mode', value: 'Dark Mode' }
            ]
          };
        }
      }
      if (activeDraft.awaiting === 'mode') {
        if (/dark|kala|night/i.test(s)) activeDraft.params.mode = 'dark';
        else if (/light|safed|day|haan|ok|apply|kar/i.test(s)) activeDraft.params.mode = 'light';
        else {
          return {
            reply: `Sirf batayein — **Light Mode** chahiye ya **Dark Mode**?`,
            thinkingDelayMs: 1200,
            thinkingStages: ['Waiting for mode choice...'],
            quickOptions: [
              { label: 'Light Mode', value: 'Light Mode' },
              { label: 'Dark Mode', value: 'Dark Mode' }
            ]
          };
        }
      }

      const tid = activeDraft.params.themeId;
      const tmode = activeDraft.params.mode || 'light';
      if (tid !== 'default' && tid !== 'botanical' && !ctx.allThemesUnlocked) {
        session.draftAction = null;
        return {
          reply: `**${getThemeTitleById(tid)}** Paid Plan theme hai — abhi aap **7-Day Free Trial** par hain jisme **Botanical Breeze** aur **Default Classic** free hain.\n\nStarter (₹349/mo) upgrade karte hi sabhi 27 themes khul jayengi, ya abhi Botanical Breeze try karein:`,
          thinkingDelayMs: 2400,
          thinkingStages: ['Checking theme plan lock...'],
          quickOptions: [
            { label: 'Botanical Breeze (Light)', value: 'Botanical Breeze light theme lagao' },
            { label: 'Botanical Breeze (Dark)', value: 'Botanical Breeze dark theme lagao' }
          ]
        };
      }
      const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
      session.draftAction = null;
      return {
        reply: `Sab ready hai! Confirm karte hi aapka POS bina koi order khoye **${getThemeTitleById(tid)}** par switch ho jayega:`,
        thinkingDelayMs: 2800,
        thinkingStages: ['Loading theme pack...', 'Preparing confirmation...'],
        confirmationRequest: {
          id: reqId,
          actionType: 'CHANGE_THEME',
          title: `Apply Theme: ${getThemeTitleById(tid)}`,
          summaryLines: [
            `Theme: ${getThemeTitleById(tid)}`,
            `Mode: ${tmode === 'dark' ? 'Dark Mode' : 'Light Mode'}`,
            `Active tables, cart & bills stay safe`
          ],
          warningText: 'Approve karne par hi theme live apply hogi.',
          params: { themeId: tid, mode: tmode }
        }
      };
    }

    if (activeDraft.type === 'CREATE_STAFF') {
      if (activeDraft.awaiting === 'name') {
        if (raw.length < 2) return { reply: `Staff ka poora naam likhein (kam se kam 2 letters):`, thinkingDelayMs: 1100, thinkingStages: ['Checking name...'] };
        activeDraft.params.name = raw.slice(0, 80);
        activeDraft.awaiting = 'role';
        return {
          reply: `**${activeDraft.params.name}** ka **Role** kya rahega?`,
          thinkingDelayMs: 1400,
          thinkingStages: ['Preparing role selection...'],
          quickOptions: [
            { label: 'Waiter', value: 'Waiter' },
            { label: 'Cashier', value: 'Cashier' },
            { label: 'Chef', value: 'Chef' },
            { label: 'Counter Manager', value: 'Counter Manager' }
          ]
        };
      }
      if (activeDraft.awaiting === 'role') {
        const roleMap = [
          { rx: /manager|counter/i, role: 'Counter Manager' },
          { rx: /cashier|bill/i, role: 'Cashier' },
          { rx: /chef|kitchen|cook/i, role: 'Chef' },
          { rx: /waiter|server|captain/i, role: 'Waiter' }
        ];
        const matched = roleMap.find(x => x.rx.test(s));
        activeDraft.params.role = matched ? matched.role : 'Waiter';
        activeDraft.awaiting = 'contact';
        return {
          reply: `Role **${activeDraft.params.role}** set kiya. Ab unka **10-digit Mobile Number** ya **Email ID** likhein:`,
          thinkingDelayMs: 1400,
          thinkingStages: ['Setting role permissions...']
        };
      }
      if (activeDraft.awaiting === 'contact') {
        const digits = raw.replace(/\D/g, '');
        const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
        if (!isEmail && !/^\d{10}$/.test(digits)) {
          return { reply: `Valid 10-digit Mobile Number ya Email ID likhein (ya "cancel"):`, thinkingDelayMs: 1200, thinkingStages: ['Validating contact...'] };
        }
        activeDraft.params.mobile = /^\d{10}$/.test(digits) ? digits : '';
        activeDraft.params.email = isEmail ? raw.toLowerCase() : '';
        activeDraft.awaiting = 'mpin';
        return {
          reply: `Ab login ke liye koi **4-digit MPIN** (jaise \`1234\`) batayein:`,
          thinkingDelayMs: 1300,
          thinkingStages: ['Preparing login MPIN...']
        };
      }
      if (activeDraft.awaiting === 'mpin') {
        const pin = raw.replace(/\D/g, '');
        if (!/^\d{4,6}$/.test(pin)) {
          return { reply: `MPIN 4 se 6 digits ka number hona chahiye (jaise 2580):`, thinkingDelayMs: 1100, thinkingStages: ['Checking MPIN...'] };
        }
        activeDraft.params.mpin = pin;
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        const p = { ...activeDraft.params };
        session.draftAction = null;
        return {
          reply: `Sab details mil gayi! Confirm karte hi **${p.name}** ka staff login ban jayega:`,
          thinkingDelayMs: 3200,
          thinkingStages: ['Checking staff quota...', 'Generating approval card...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'CREATE_STAFF',
            title: `Create Staff: ${p.name}`,
            summaryLines: [
              `Name: ${p.name}`,
              `Role: ${p.role}`,
              `Contact: ${p.mobile || p.email}`,
              `MPIN: ${'*'.repeat(p.mpin.length)}`
            ],
            warningText: 'Role ke hisaab se app permissions milengi. Confirm karein?',
            params: p
          }
        };
      }
    }

    if (activeDraft.type === 'CANCEL_OR_DOWNGRADE_PLAN') {
      if (activeDraft.awaiting === 'reason') {
        activeDraft.params.reason = raw.slice(0, 200);
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        session.draftAction = null;
        return {
          reply: `Downgrade request ready hai. Terms check karke confirm karein:`,
          thinkingDelayMs: 3400,
          thinkingStages: ['Checking active plan...', 'Preparing 3-day cooling-off timer...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'CANCEL_OR_DOWNGRADE_PLAN',
            title: `Schedule Downgrade (${ctx.planName} -> 7-Day Free Trial)`,
            summaryLines: [
              `Current Plan: ${ctx.planName}`,
              `3-Day Cooling-Off: Tab tak paid features chalu rahenge`,
              `After 3 Days: 7-Day Free Trial par shift hoga (No refund on used cycle)`
            ],
            warningText: 'Warning: Paid fees non-refundable hain aur Free Trial khatam hone par data erase ho sakta hai.',
            params: { reason: activeDraft.params.reason }
          }
        };
      }
    }
  }

  // 2. Start NEW Work Mode flows
  // Theme Change (supports explicit theme, dark/light mode, or asking user with clickable chips!)
  if (/\b(theme|themes|dark\s*mode|light\s*mode|wallpaper|background|look|rang)\b/.test(s) || Boolean(findThemeFromText(s))) {
    const hasDark = /\b(dark|kala|night)\b/.test(s);
    const hasLight = /\b(light|safed|day)\b/.test(s);
    const modePicked = hasDark ? 'dark' : (hasLight ? 'light' : '');
    const picked = findThemeFromText(s) || (modePicked ? ctx.currentThemeId : null);

    if (picked) {
      session.draftAction = { type: 'CHANGE_THEME', awaiting: modePicked ? 'mode' : 'mode', params: { themeId: picked, mode: modePicked } };
      if (!modePicked) {
        return {
          reply: `**${getThemeTitleById(picked)}** lagane ke liye **Light Mode** chahiye ya **Dark Mode**?`,
          thinkingDelayMs: 1700,
          thinkingStages: ['Finding theme in studio...'],
          quickOptions: [
            { label: 'Light Mode', value: 'Light Mode' },
            { label: 'Dark Mode', value: 'Dark Mode' }
          ]
        };
      }
      return handleWorkModeMessage(modePicked, session, db, rest, user, ctx);
    }

    session.draftAction = { type: 'CHANGE_THEME', awaiting: 'theme', params: {} };
    return {
      reply: `Bilkul! Kaunsi theme lagani hai? Niche se tap karein ya naam likhein:`,
      thinkingDelayMs: 1800,
      thinkingStages: ['Loading your 27 themes...'],
      quickOptions: buildPopularThemeQuickOptions(ctx)
    };
  }

  // Profile Edit
  if (/\b(profile|name|naam|upi|address|city|gst|gstin|outlet\s*detail)\b/.test(s)) {
    let preField = '';
    if (/\bupi\b/.test(s)) preField = 'upiId';
    else if (/\bgst|gstin\b/.test(s)) preField = 'gstin';
    else if (/\bcity|shehar\b/.test(s)) preField = 'city';
    else if (/\baddress|pata\b/.test(s)) preField = 'address';
    else if (/\bname|naam\b/.test(s)) preField = 'name';

    if (preField) {
      session.draftAction = { type: 'EDIT_PROFILE', awaiting: 'value', params: { field: preField } };
      const label = { name: 'Restaurant Name', upiId: 'UPI ID', city: 'City', address: 'Address', gstin: 'GSTIN' }[preField];
      return {
        reply: `Naya **${label}** batayein (abhi set hai: \`${rest[preField] || 'Blank'}\`):`,
        thinkingDelayMs: 1600,
        thinkingStages: ['Reading current profile...']
      };
    }
    session.draftAction = { type: 'EDIT_PROFILE', awaiting: 'field', params: {} };
    return {
      reply: `Profile me kya change karna hai?`,
      thinkingDelayMs: 1500,
      thinkingStages: ['Checking profile fields...'],
      quickOptions: [
        { label: 'UPI ID', value: 'UPI ID' },
        { label: 'Restaurant Name', value: 'Restaurant Name' },
        { label: 'City', value: 'City' },
        { label: 'Address', value: 'Address' },
        { label: 'GSTIN', value: 'GSTIN' }
      ]
    };
  }

  // Staff Create
  if (/\b(staff|employee|waiter|cashier|chef|team\s*member)\b/.test(s)) {
    if (ctx.limits.staffAccounts !== Infinity && ctx.staffCount >= ctx.limits.staffAccounts) {
      return {
        reply: `Aapke **${ctx.planName}** plan ki staff limit (${ctx.staffCount}/${ctx.limits.staffAccounts}) full ho chuki hai. Plans & Billing se upgrade karke aur staff jodein.`,
        thinkingDelayMs: 2000,
        thinkingStages: ['Checking staff quota...']
      };
    }
    session.draftAction = { type: 'CREATE_STAFF', awaiting: 'name', params: {} };
    return {
      reply: `Zaroor, naya staff banate hain (${ctx.staffCount}/${ctx.limits.staffAccounts === Infinity ? '∞' : ctx.limits.staffAccounts} used).\n\nStaff ka poora **Naam (Name)** likhein:`,
      thinkingDelayMs: 1800,
      thinkingStages: ['Starting staff setup...']
    };
  }

  // Plan Cancel / Downgrade
  if (/\b(cancel\s*plan|downgrade|unsubscribe|stop\s*subscription|plan\s*band|plan\s*cancel)\b/.test(s)) {
    if (ctx.planId === 'FREE') {
      return {
        reply: `Aap abhi **7-Day Free Trial** par hi hain (${ctx.trialDaysLeft} din baaki). Trial expire hone se pehle upgrade karne par data safe rehta hai.`,
        thinkingDelayMs: 1800,
        thinkingStages: ['Checking subscription...']
      };
    }
    if (ctx.scheduledDowngrade && ctx.scheduledDowngrade.status === 'PENDING') {
      return {
        reply: `Aapke account me pehle se **3-Day Downgrade Timer** chal raha hai (${new Date(ctx.scheduledDowngrade.effectiveAt).toLocaleDateString('en-IN')} ko active hoga).`,
        thinkingDelayMs: 1900,
        thinkingStages: ['Checking scheduled downgrade...']
      };
    }
    session.draftAction = { type: 'CANCEL_OR_DOWNGRADE_PLAN', awaiting: 'reason', params: {} };
    return {
      reply: `Plan cancel karne par **3 din ka cooling-off timer** chalega (koi refund nahi milega). Aage badhne ke liye chhota sa **reason** likhein:`,
      thinkingDelayMs: 2200,
      thinkingStages: ['Checking subscription policy...']
    };
  }

  // If user asked a general/data question while in Work Mode, answer it naturally instead of forcing Work menu!
  const chatAttempt = buildChatModeReply(text, db, rest, ctx);
  if (chatAttempt && !chatAttempt.reply.startsWith('Main samajh nahi paaya')) {
    return chatAttempt;
  }

  return {
    reply: `Main **Work Mode** me ready hoon — bataiye kya karna hai ya niche tap karein:`,
    thinkingDelayMs: 1400,
    thinkingStages: ['Checking available actions...'],
    quickOptions: [
      { label: 'Theme Change Karo', value: 'Theme change karo' },
      { label: 'UPI Update Karo', value: 'UPI ID update karo' },
      { label: '+ Staff Banao', value: 'Naya staff add karo' },
      { label: 'Plan Downgrade', value: 'Plan cancel karna hai' }
    ]
  };
}

function executeConfirmedWorkAction(reqPayload, db, rest, user) {
  if (!canUseWorkMode(user)) {
    return { ok: false, error: 'Only Restaurant Owner or Counter Manager can execute Work Mode changes.' };
  }
  const type = String(reqPayload?.actionType || '').trim();
  const params = reqPayload?.params || {};
  const nowIso = new Date().toISOString();

  if (type === 'EDIT_PROFILE') {
    const field = String(params.field || '').trim();
    const val = String(params.value || '').trim();
    const allowedFields = { name: 140, upiId: 120, city: 80, address: 300, gstin: 40 };
    if (!allowedFields[field]) return { ok: false, error: 'Invalid or prohibited profile field.' };
    if (field === 'name' && val.length < 2) return { ok: false, error: 'Restaurant name must be at least 2 characters.' };
    if (field === 'upiId' && val && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(val)) {
      return { ok: false, error: 'Invalid UPI ID format.' };
    }
    const cleanVal = field === 'gstin' ? val.toUpperCase().slice(0, 40) : val.slice(0, allowedFields[field]);
    rest[field] = cleanVal;
    if (rest.storeConfig && typeof rest.storeConfig === 'object') {
      if (field === 'name') rest.storeConfig.storeName = cleanVal;
      if (field === 'address') rest.storeConfig.address = cleanVal;
    }
    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = nowIso;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({ time: nowIso, actor: `Fitly AI (${user.name || user.role})`, action: `Updated ${field} for ${rest.name} (${rest.id})` });
    return {
      ok: true,
      actionType: type,
      clientEffect: { type: 'PROFILE_UPDATED', field, value: cleanVal },
      resultMessage: `Ho gaya! **${field === 'upiId' ? 'UPI ID' : field === 'name' ? 'Restaurant Name' : field}** update karke \`${cleanVal}\` save kar diya gaya hai.`
    };
  }

  if (type === 'CHANGE_THEME') {
    const themeId = String(params.themeId || 'default').trim();
    const mode = params.mode === 'dark' ? 'dark' : 'light';
    if (!THEME_KEYWORDS.some(t => t.id === themeId)) return { ok: false, error: 'Invalid theme selected.' };
    if (themeId !== 'default' && themeId !== 'botanical') {
      const check = ent.hasFeature(db, rest, 'themeGallery');
      if (!check.allowed) {
        return { ok: false, error: 'Paid plan required to unlock all 27 POS themes. Botanical Breeze is available on 7-Day Free Trial.' };
      }
    }
    rest.uiTheme = { themeId, mode };
    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = nowIso;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({ time: nowIso, actor: `Fitly AI (${user.name || user.role})`, action: `Applied Theme UI "${themeId}" (${mode}) for ${rest.id}` });
    return {
      ok: true,
      actionType: type,
      clientEffect: { type: 'APPLY_THEME', themeId, mode },
      resultMessage: `Done! **${getThemeTitleById(themeId)} (${mode === 'dark' ? 'Dark Mode' : 'Light Mode'})** abhi aapke dashboard par apply ho raha hai.`
    };
  }

  if (type === 'CREATE_STAFF') {
    const limits = ent.getEffectiveLimits(db, rest);
    const curStaffCount = (db.staff || []).filter(s => s.restId === rest.id && s.role !== 'Restaurant Owner' && s.role !== 'Owner').length;
    if (limits.staffAccounts !== Infinity && curStaffCount >= limits.staffAccounts) {
      return { ok: false, error: `Staff limit (${curStaffCount}/${limits.staffAccounts}) reached on current plan.` };
    }
    const name = String(params.name || '').trim().slice(0, 80);
    const role = ['Waiter', 'Cashier', 'Chef', 'Counter Manager'].includes(params.role) ? params.role : 'Waiter';
    const mobile = String(params.mobile || '').replace(/\D/g, '');
    const email = String(params.email || '').trim().toLowerCase();
    const mpin = String(params.mpin || '').replace(/\D/g, '');
    if (name.length < 2 || (!/^\d{10}$/.test(mobile) && !email.includes('@')) || !/^\d{4,6}$/.test(mpin)) {
      return { ok: false, error: 'Valid staff name, 10-digit mobile/email, and 4-6 digit MPIN are required.' };
    }
    const dup = (db.staff || []).some(s => (mobile && s.mobile === mobile) || (email && String(s.email || '').toLowerCase() === email));
    if (dup) {
      return { ok: false, error: 'A staff or user account with this mobile or email already exists.' };
    }
    const bcrypt = require('bcryptjs');
    const rolePerms = {
      Waiter: { counter: true, customer: false, menu: false, history: false, online_orders: false, staff: false, auth: false },
      Cashier: { counter: true, customer: true, menu: false, history: true, online_orders: true, staff: false, auth: false },
      Chef: { counter: false, customer: false, menu: true, history: false, online_orders: true, staff: false, auth: false },
      'Counter Manager': { counter: true, customer: true, menu: true, history: true, online_orders: true, staff: true, auth: false }
    }[role] || { counter: true };

    const newEmp = {
      id: 'STF-' + Date.now().toString(36).toUpperCase(),
      empId: 'EMP-' + (101 + curStaffCount),
      restId: rest.id,
      name,
      role,
      mobile,
      email,
      mpinHash: bcrypt.hashSync(mpin, 10),
      status: 'Active',
      onDuty: false,
      daysPresent: 0,
      salary: 0,
      customPerms: rolePerms,
      createdAt: nowIso
    };
    db.staff = db.staff || [];
    db.staff.push(newEmp);
    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = nowIso;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({ time: nowIso, actor: `Fitly AI (${user.name || user.role})`, action: `Created staff ${name} (${role}) for ${rest.id}` });
    return {
      ok: true,
      actionType: type,
      clientEffect: { type: 'STAFF_CREATED', staffId: newEmp.id },
      resultMessage: `Done! Staff **${name} (${role})** create ho gaya hai — ab woh ${mobile || email} aur apne MPIN se login kar sakte hain.`
    };
  }

  if (type === 'CANCEL_OR_DOWNGRADE_PLAN') {
    const sub = ent.resolveActiveSubscription(rest);
    if (sub.planId === 'FREE') {
      return { ok: false, error: 'Outlet is already on 7-Day Free Trial.' };
    }
    const effectiveAt = new Date(Date.now() + 3 * 86400000).toISOString();
    rest.subscription = rest.subscription || sub;
    rest.subscription.scheduledDowngrade = {
      status: 'PENDING',
      fromPlanId: sub.planId,
      toPlanId: 'FREE',
      requestedAt: nowIso,
      effectiveAt,
      reason: String(params.reason || 'Requested via Fitly AI').slice(0, 200),
      termsAcceptedAt: nowIso
    };
    rest.syncVersion = Number(rest.syncVersion || 1) + 1;
    rest.updatedAt = nowIso;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({ time: nowIso, actor: `Fitly AI (${user.name || user.role})`, action: `Scheduled 3-day downgrade (${sub.planId} -> FREE) for ${rest.id}` });
    return {
      ok: true,
      actionType: type,
      clientEffect: { type: 'DOWNGRADE_SCHEDULED', effectiveAt },
      resultMessage: `Done! **3-Day Downgrade Timer** set ho gaya hai (${new Date(effectiveAt).toLocaleDateString('en-IN')} ko Free Trial par shift hoga). Tab tak paid features chalu rahenge.`
    };
  }

  return { ok: false, error: 'Unknown Work Mode action.' };
}

module.exports = {
  isPlatformUserRole,
  canUseWorkMode,
  getOutletSummaryContext,
  detectsProhibitedRequest,
  detectHumanTransferIntent,
  detectsActionIntent,
  buildChatModeReply,
  handleWorkModeMessage,
  executeConfirmedWorkAction
};
