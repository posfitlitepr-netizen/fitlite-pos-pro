/**
 * Fitly AI — Isolated Free Domain AI, Work Mode Confirmation & Human Team Handover Module
 * Cleanly modularized so the entire feature can be disabled via globalFeatures.fitlyAi or removed cleanly.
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
  { id: 'default', keys: ['default', 'classic', 'reset'] },
  { id: 'botanical', keys: ['botanical', 'breeze', 'green leaf', 'leaves', 'nature'] },
  { id: 'aurora', keys: ['aurora', 'silk', 'prism', 'iris'] },
  { id: 'mandala', keys: ['mandala', 'lotus', 'floral'] },
  { id: 'noor', keys: ['noor', 'jade', 'emerald'] },
  { id: 'ambedkar', keys: ['ambedkar', 'bhimrao', 'babasaheb'] },
  { id: 'shivaji', keys: ['shivaji', 'swarajya', 'maharaj', 'raigad'] },
  { id: 'kalam', keys: ['kalam', 'abdul kalam', 'missile'] },
  { id: 'buddha', keys: ['buddha', 'bodh gaya', 'gautam'] },
  { id: 'gandhi', keys: ['gandhi', 'bapu', 'mahatma', 'sabarmati', 'charkha'] },
  { id: 'bhagatsingh', keys: ['bhagat', 'bhagat singh', 'inquilab', 'shaheed'] },
  { id: 'patel', keys: ['patel', 'sardar', 'vallabhbhai', 'ekta'] },
  { id: 'lakshmibai', keys: ['lakshmibai', 'jhansi', 'rani'] },
  { id: 'savitribai', keys: ['savitribai', 'phule', 'jyoti'] },
  { id: 'tagore', keys: ['tagore', 'rabindranath', 'shantiniketan'] },
  { id: 'maharashtra', keys: ['maharashtra', 'gateway of india', 'mumbai', 'sahyadri'] },
  { id: 'rajasthan', keys: ['rajasthan', 'jaipur', 'pink city', 'hawa mahal'] },
  { id: 'punjab', keys: ['punjab', 'amritsar', 'golden temple', 'sarovar'] },
  { id: 'kashmir', keys: ['kashmir', 'dal lake', 'chinar', 'ladakh', 'himachal', 'shikara'] },
  { id: 'taj_up', keys: ['taj', 'taj mahal', 'agra', 'kashi', 'varanasi', 'ganga', 'up', 'uttar pradesh'] },
  { id: 'kerala', keys: ['kerala', 'backwater', 'alleppey', 'houseboat'] },
  { id: 'tamilnadu', keys: ['tamil', 'tamilnadu', 'tamil nadu', 'shore temple', 'kolam', 'madurai'] },
  { id: 'karnataka', keys: ['karnataka', 'mysore', 'hampi'] },
  { id: 'odisha', keys: ['odisha', 'konark', 'puri', 'jagannath'] },
  { id: 'northeast', keys: ['northeast', 'assam', 'kaziranga', 'tea', 'seven sisters'] },
  { id: 'hyderabad', keys: ['hyderabad', 'charminar', 'telangana', 'deccan', 'andhra'] },
  { id: 'goa', keys: ['goa', 'konkan', 'beach', 'coastal'] }
];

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

function getOutletSummaryContext(db, rest) {
  const sub = ent.resolveActiveSubscription(rest);
  const plan = ent.getPlanCatalog(db)[sub.planId] || ent.getPlanCatalog(db).FREE;
  const limits = ent.getEffectiveLimits(db, rest);
  const menuCount = Array.isArray(rest.menu) ? rest.menu.length : 0;
  const tableKeys = Object.keys(rest.tables || {}).filter(k => k !== 'ONLINE');
  const staffCount = (db.staff || []).filter(s => s.restId === rest.id && s.role !== 'Restaurant Owner' && s.role !== 'Owner').length;
  const waRes = ent.hasFeature(db, rest, 'whatsappConnect');
  const themeRes = ent.hasFeature(db, rest, 'themeGallery');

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
    city: rest.city || 'Pune',
    upiId: rest.upiId || '',
    planId: sub.planId,
    planName: plan.name || sub.planId,
    billingCycle: sub.billingCycle || 'monthly',
    expiresAt: sub.expiresAt || null,
    trialDaysLeft,
    menuCount,
    tableCount: tableKeys.length,
    staffCount,
    limits,
    whatsappUnlocked: Boolean(waRes.allowed),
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

function buildChatModeReply(text, db, rest, ctx) {
  const s = String(text || '').toLowerCase();
  const legal = db.legalSettings || {};
  const supportEmail = legal.customerEmail || 'posfitlite.pr@gmail.com';
  const supportPhone = legal.supportPhone || '+91 7821960307';

  // 1. Prohibited Check
  if (detectsProhibitedRequest(s)) {
    return {
      reply: `Sorry, yeh request **Access Prohibited** hai. Main **Fitly AI** hoon aur sirf **${ctx.restName} (${ctx.restId})** ke POS dashboard ki guidance aur authorized settings manage kar sakta hoon. Superadmin, platform settings, database ya kisi aur restaurant ka access strictly blocked hai.\n\nAgar aapko billing/account help chahiye toh niche **"Connect Support Team"** button dabayein.`,
      thinkingDelayMs: 2600,
      thinkingStages: ['Checking security boundaries...', 'Verifying access policy...']
    };
  }

  // 2. Greeting / Intro
  if (/^(hi|hello|hey|namaste|hii|hy|good\s*(morning|afternoon|evening)|kya hal|kaise ho)\b/.test(s.trim())) {
    const planNote = ctx.planId === 'FREE'
      ? `**7-Day Free Trial** (${ctx.trialDaysLeft} din bache hain)`
      : `**${ctx.planName}** plan`;
    return {
      reply: `Namaste **${ctx.ownerName}**! Main **Fitly AI** hoon, **${ctx.restName}** ka smart POS assistant.\n\nAbhi aapka outlet ${planNote} par active hai (${ctx.menuCount} menu items, ${ctx.tableCount} tables).\n\n• **Chat Mode:** Mujhse Menu, Tables, QR Standees, WhatsApp Image Bills, Themes, Staff, ya Refund/Privacy Policy ke baare me poochhein.\n• **Work Mode:** Mujhse bolkar apni Restaurant Profile edit, Theme change, Staff create ya Plan downgrade request karwa sakte hain (har kaam aapke permission ke baad hi hoga!).\n\nBataiye kaise madad karoon?`,
      thinkingDelayMs: 2200,
      thinkingStages: ['Reading your greeting...', 'Checking outlet status...']
    };
  }

  // 3. Refund, Cancellation & Trial Auto-Erase Policy
  if (/\b(refund|money\s*back|paise\s*wapas|cancel\s*plan|cancellation|downgrade|7\s*day|trial\s*delete|erase|auto\s*delete)\b/.test(s)) {
    return {
      reply: `**FitLite.Pro Refund & Trial Policy (v2.0):**\n\n1. **Subscription Payments:** Activated paid plans (\`Starter ₹349/mo\`, \`Growth ₹649/mo\`, \`Pro Hotel ₹1,149/mo\`, \`Enterprise ₹2,649/mo\`) aur resource add-ons activation ke baad **non-refundable** hote hain.\n2. **3-Day Cancellation / Downgrade Rule:** Paid plan cancel/downgrade karne par **3 din ka cooling-off timer** chalta hai — tab tak paid features active rehte hain aur aap timer khatam hone se pehle cancel rok bhi sakte hain.\n3. **7-Day Free Trial Auto-Erase:** ₹0 Free Trial sirf **7 din** ke liye valid hai. Agar Day 7 tak Paid Plan upgrade na ho, toh outlet aur saara POS data permanently delete ho jaata hai.\n\n*Agar aapka UPI payment kat gaya aur plan activate nahi hua ya duplicate payment ho gayi hai, toh niche **"Connect Support Team"** button dabayein — hamari team UTR verify karke madad karegi.*`,
      thinkingDelayMs: 5200,
      thinkingStages: ['Reading your question...', 'Reviewing Refund & Cancellation Policy v2.0...', 'Generating clear response...']
    };
  }

  // 4. Privacy Policy, Terms & About Us
  if (/\b(privacy|policy|terms|conditions|data\s*security|about\s*us|company|owner|ceo|contact|legal|grievance)\b/.test(s)) {
    return {
      reply: `**FitLite.Pro Legal, Privacy & Company Info (Verified v2.0):**\n\n• **Company:** FitLite.Pro — Powered by **GetFood.store** (${legal.registeredEntity || 'Smart Ads Tech / GetFood.store'})\n• **Founder / Grievance Officer:** ${legal.ceoName || 'Md Shabab Anwar'}\n• **Data Privacy:** Aapka menu, bills, staff aur customer data sirf **${ctx.restName}** ke isolated workspace me rehta hai aur kisi dusre restaurant se share nahi hota.\n• **Support Contacts:** Email **${supportEmail}** | Phone **${supportPhone}**\n\nPoori policies dekhne ke liye Website footer me **Privacy Policy**, **Terms & Conditions**, ya **About Us** open kar sakte hain.`,
      thinkingDelayMs: 4800,
      thinkingStages: ['Checking FitLite.Pro v2.0 Legal Docs...', 'Preparing policy summary...']
    };
  }

  // 5. Theme UI Guide
  if (/\b(theme|themes|dark\s*mode|light\s*mode|background|wallpaper|design|look)\b/.test(s)) {
    return {
      reply: `**Theme UI Studio Guide (27 Themes + Dark/Light Mode):**\n\nLeft sidebar me **Theme UI** par click karein:\n• Yahan **27 themes** hain — Historical Legends (Chhatrapati Shivaji Maharaj, Dr. Ambedkar, APJ Kalam, Mahatma Gandhi, Bhagat Singh, etc.), Indian Landmarks & States (Rajasthan, Punjab, Kashmir, UP Taj/Kashi, Kerala, Tamil Nadu, Assam, Goa, etc.) aur Classic/Floral.\n• **Live Preview:** Bina active order ya cart khoye kisi bhi theme ka preview dekh sakte hain.\n• **Aapka Access:** ${ctx.allThemesUnlocked ? 'Aap Paid Plan par hain — sabhi **27 themes unlocked** hain!' : 'Aap **7-Day Free Trial** par hain — `Default Classic` aur `Botanical Breeze` free hain; baaki sabhi 25 themes Paid Plan (₹349/mo+) par unlock hote hain.'}\n\nAgar chahein toh **Work Mode** me jaakar mujhe bolein: *"Rajasthan theme apply karo"*!`,
      thinkingDelayMs: 4200,
      thinkingStages: ['Checking Theme UI catalog...', 'Checking your plan unlock status...', 'Generating guide...']
    };
  }

  // 6. WhatsApp Connect & Image Bills
  if (/\b(whatsapp|wa\s*connect|qr\s*link|image\s*bill|auto\s*send|pairing)\b/.test(s)) {
    return {
      reply: `**WhatsApp Connect (Visual Image Bills + Payment QR):**\n\nLeft sidebar me **WhatsApp Connect** menu kholein:\n• **Status:** ${ctx.whatsappUnlocked ? 'Unlocked on your Paid Plan!' : 'Paid Plans (Starter ₹349/mo+) par available hai. Abhi aap 7-Day Free Trial par hain.'}\n• **Setup:** QR Code scan karke ya 8-digit mobile Pairing Code se apna business/personal WhatsApp link karein.\n• **Auto-Send Bill:** Counter POS par bill settle karte hi customer ke WhatsApp number par **PNG Bill Receipt Image** chali jaati hai — Cash bills me aapki **UPI QR** saath jaati hai aur Online payment par **Paid Status Badge** dikhta hai.`,
      thinkingDelayMs: 4600,
      thinkingStages: ['Checking WhatsApp Connect module...', 'Preparing setup guide...']
    };
  }

  // 7. Table QR, Seat-Wise Billing, Menu & Printing
  if (/\b(table|seat|qr|standee|print|bill|invoice|counter|pos|kot|gst|menu|dish|item)\b/.test(s)) {
    return {
      reply: `**${ctx.restName} — POS, Menu & Table QR Guide:**\n\n• **Counter POS (\`Tables & Counter\`):** Har table me **Seat 1–4** alag-alag billing ya **Group Merge** kar sakte hain (Growth+ plans par Seat-Wise unlocked hai). Abhi aapke outlet me **${ctx.tableCount} tables** aur **${ctx.menuCount} dishes** hain.\n• **Menu Manager (\`Menu\`):** Unlimited dishes add/edit karein, Veg/Non-Veg aur Out-of-Stock toggle karein.\n• **Paytm-Style 4x6 QR Standees (\`Table QR\`):** Har table ka permanent QR Standee PNG gallery/system me save aur print karein.\n• **Bill Printing:** Cash / Counter UPI settle ke baad clean white thermal/A4 bill print karein ya WhatsApp share karein.`,
      thinkingDelayMs: 4500,
      thinkingStages: ['Reading your outlet stats...', 'Checking POS & QR tools...', 'Generating walkthrough...']
    };
  }

  // 8. Staff, Attendance, MPIN & Payroll
  if (/\b(staff|employee|waiter|chef|manager|salary|payroll|attendance|punch|mpin|leave|permission)\b/.test(s)) {
    return {
      reply: `**Staff, Attendance & Payroll Guide:**\n\n• **Add Staff (\`Staff & Payroll\`):** Staff ko Name, Role (Waiter/Cashier/Chef/Manager), Email/Mobile, MPIN aur specific menu **Permissions** ke saath add karein — unhe app me wahi menus dikhenge jo aap allow karenge.\n• **Current Usage:** ${ctx.staffCount} / ${ctx.limits.staffAccounts === Infinity ? '∞ Unlimited' : ctx.limits.staffAccounts} staff accounts used.\n• **Work Mode Shortcut:** Aap **Work Mode** switch karke mujhse directly naya staff create bhi karwa sakte hain!`,
      thinkingDelayMs: 4000,
      thinkingStages: ['Checking Staff quota & permissions...', 'Generating instructions...']
    };
  }

  // 9. Plans & Upgrade Pricing
  if (/\b(plan|plans|price|pricing|upgrade|starter|growth|pro|enterprise|upi|pay)\b/.test(s)) {
    return {
      reply: `**FitLite.Pro Subscription Plans (+17% Yearly Discount):**\n\n• **7-Day Free Trial (₹0 / 7 days):** 100 visits, 3 tables, 1 free theme (\`Botanical Breeze\`). *7 din baad upgrade na karne par account auto-delete hota hai.*\n• **Starter (\`₹349/mo\` | \`₹3,490/yr\`):** 1,000 visits, 10 tables, WhatsApp Connect, all **27 Themes**, 3 staff, Table QR Standees.\n• **Growth (\`₹649/mo\` | \`₹6,490/yr\`) — Most Popular:** 3,000 visits, 25 tables, Seat-Wise Billing, Online Store, Attendance & CA CSV Export.\n• **Pro Hotel (\`₹1,149/mo\` | \`₹11,490/yr\`):** 10,000 visits, 75 tables, Waitlist, Payroll & Advanced Role Permissions.\n• **Enterprise (\`₹2,649/mo\` | \`₹26,490/yr\`):** Unlimited sab kuch + Multi-Outlet.\n\n**Plans & Billing** me jaakar Company UPI QR (\`sn.tyres@ptaxis\`) par pay karke UTR submit karein!`,
      thinkingDelayMs: 4900,
      thinkingStages: ['Checking active plans catalog...', 'Reading pricing & features...', 'Formatting comparison...']
    };
  }

  // 10. Android APK & Web Versions
  if (/\b(apk|android|mobile\s*app|play\s*store|version|update|download)\b/.test(s)) {
    return {
      reply: `**FitLite.Pro Android POS App & Web v2.4.0:**\n\n• **Web Dashboard:** Abhi aap **Web v2.4.0** par kaam kar rahe hain.\n• **Android POS APK:** Website ke **Android App** page par Play Store-style card se direct APK download kar sakte hain (**4.2★ rating**, **563+ downloads**, ~3.97 MB, latest + older version changelog available).\n• **In-App Auto-Updater:** Jab bhi naya APK release aata hai, mobile app 1%–100% animation ke saath app ke andar hi update install karta hai.`,
      thinkingDelayMs: 3600,
      thinkingStages: ['Checking app release details...', 'Generating answer...']
    };
  }

  // 11. Work Mode request mentioned inside Chat Mode
  if (/\b(edit\s*profile|change\s*theme|apply\s*theme|create\s*staff|add\s*staff|update\s*upi|rename\s*restaurant)\b/.test(s)) {
    return {
      reply: `Yeh kaam main directly kar sakta hoon! Upar **⚙️ Work Mode** par switch karein aur mujhe command dein (jaise *"Theme change karo"*, *"Restaurant UPI update karo"*, ya *"Naya staff add karo"*). Main pehle aapse details poochhunga aur **final permission request** ke baad hi change apply karunga!`,
      thinkingDelayMs: 2800,
      thinkingStages: ['Reading request...', 'Checking mode requirements...']
    };
  }

  // 12. Default Smart Context Overview
  return {
    reply: `Main **Fitly AI** hoon (\`Chat Mode\`). Aap mujhse **${ctx.restName}** ke kisi bhi module ke baare me poochh sakte hain:\n\n• **Menu, Tables & Seat-Wise Billing**\n• **Paytm-Style 4x6 Table QR Standees & Print**\n• **Theme UI (27 Heritage/State Themes + Dark Mode)**\n• **WhatsApp Connect (Image Bills + UPI QR)**\n• **Staff Creation, Attendance & Payroll**\n• **Plans, Pricing, Refund Policy & Privacy Terms**\n\nAgar aapko directly profile edit, theme change, staff create ya plan downgrade karwana ho, toh upar **⚙️ Work Mode** chunein — ya human help ke liye **"Connect Support Team"** button dabayein!`,
    thinkingDelayMs: 2500,
    thinkingStages: ['Thinking...', 'Preparing helpful options...']
  };
}

function findThemeFromText(text) {
  const s = String(text || '').toLowerCase();
  for (const item of THEME_KEYWORDS) {
    if (item.keys.some(k => s.includes(k))) return item.id;
  }
  return null;
}

function getThemeTitleById(themeId) {
  const names = {
    default: 'Default Classic', botanical: 'Botanical Breeze', aurora: 'Aurora Silk',
    mandala: 'Lotus Mandala', noor: 'Noor Heritage', ambedkar: 'Bhimrao Heritage (Dr. B. R. Ambedkar)',
    shivaji: 'Swarajya Heritage (Chhatrapati Shivaji Maharaj)', kalam: 'Kalam Inspiration (Dr. A. P. J. Abdul Kalam)',
    buddha: 'Buddha Serenity', gandhi: 'Bapu Sabarmati (Mahatma Gandhi)',
    bhagatsingh: 'Inquilab Legacy (Shaheed Bhagat Singh)', patel: 'Ekta Iron Legacy (Sardar Patel)',
    lakshmibai: 'Jhansi Courage (Rani Lakshmibai)', savitribai: 'Jyoti Education Legacy (Savitribai Phule)',
    tagore: 'Shantiniketan Verse (Rabindranath Tagore)', maharashtra: 'Maharashtra Pride',
    rajasthan: 'Pink City Rajasthan', punjab: 'Golden Sarovar (Punjab)', kashmir: 'Dal Lake & Chinar (Kashmir)',
    taj_up: 'Taj & Kashi Ghats (UP)', kerala: 'Kerala Backwaters', tamilnadu: 'Dravidian Coast (Tamil Nadu)',
    karnataka: 'Mysore & Hampi (Karnataka)', odisha: 'Konark Sun & Puri (Odisha)',
    northeast: 'Northeast Tea Mist (Assam)', hyderabad: 'Deccan Charminar (Telangana)',
    goa: 'Konkan Coastline (Goa)'
  };
  return names[themeId] || themeId;
}

function handleWorkModeMessage(text, session, db, rest, user, ctx) {
  const raw = String(text || '').trim();
  const s = raw.toLowerCase();

  // Strictly block prohibited panels / non-owner staff
  if (detectsProhibitedRequest(s)) {
    session.draftAction = null;
    return {
      reply: `**Access Prohibited:** Work Mode sirf **${ctx.restName} (${ctx.restId})** ki authorized settings manage kar sakta hai. Superadmin panel, database, billing override ya kisi doosre outlet par koi action strictly blocked hai.`,
      thinkingDelayMs: 2800,
      thinkingStages: ['Checking authorization...', 'Enforcing access boundary...']
    };
  }
  if (!canUseWorkMode(user)) {
    session.draftAction = null;
    return {
      reply: `Sorry **${user?.name || 'Team Member'}**, Work Mode me settings change karne ka access sirf **Restaurant Owner / Counter Manager** ko hai. Aap **Chat Mode** me POS guidance le sakte hain ya Owner se request kar sakte hain.`,
      thinkingDelayMs: 2600,
      thinkingStages: ['Checking staff permissions...']
    };
  }

  // Cancel any active draft if user says cancel/stop
  if (session.draftAction && /^(cancel|nahi|mat|stop|rehne do|abort|no)\b/i.test(s)) {
    session.draftAction = null;
    return {
      reply: `Theek hai! Maine woh pending request cancel kar di hai. Koi change nahi kiya gaya. Bataiye ab kya karna hai?`,
      thinkingDelayMs: 2100,
      thinkingStages: ['Cancelling draft action...']
    };
  }

  // Handle ongoing Q&A draft first!
  const draft = session.draftAction;
  if (draft) {
    if (draft.type === 'EDIT_PROFILE') {
      if (draft.awaiting === 'field') {
        if (/name|naam/i.test(s)) { draft.params.field = 'name'; draft.awaiting = 'value'; return { reply: `Great! Naya **Restaurant Name** kya rakhna hai?`, thinkingDelayMs: 2200, thinkingStages: ['Preparing field...'] }; }
        if (/upi/i.test(s)) { draft.params.field = 'upiId'; draft.awaiting = 'value'; return { reply: `Theek hai! Naya **UPI ID** enter karein (jaise \`merchant@okaxis\`):`, thinkingDelayMs: 2200, thinkingStages: ['Preparing UPI update...'] }; }
        if (/city|shehar/i.test(s)) { draft.params.field = 'city'; draft.awaiting = 'value'; return { reply: `Naya **City Name** batayein:`, thinkingDelayMs: 2200, thinkingStages: ['Preparing city update...'] }; }
        if (/address|pata/i.test(s)) { draft.params.field = 'address'; draft.awaiting = 'value'; return { reply: `Naya **Restaurant Address** type karein:`, thinkingDelayMs: 2200, thinkingStages: ['Preparing address update...'] }; }
        if (/gst/i.test(s)) { draft.params.field = 'gstin'; draft.awaiting = 'value'; return { reply: `Naya **GSTIN** number enter karein:`, thinkingDelayMs: 2200, thinkingStages: ['Preparing GSTIN update...'] }; }
        return {
          reply: `Aap profile me kya update karna chahte hain? Koi ek option type karein:\n• **Name**\n• **UPI ID**\n• **City**\n• **Address**\n• **GSTIN**`,
          thinkingDelayMs: 2400,
          thinkingStages: ['Checking profile fields...']
        };
      }
      if (draft.awaiting === 'value') {
        const val = raw.slice(0, 240).trim();
        if (draft.params.field === 'upiId' && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+$/.test(val)) {
          return {
            reply: `Yeh valid UPI ID format nahi lag raha (\`example@bank\` jaisa hona chahiye). Kripya sahi UPI ID enter karein ya **"cancel"** likhein:`,
            thinkingDelayMs: 2400,
            thinkingStages: ['Validating UPI ID...']
          };
        }
        if (draft.params.field === 'name' && val.length < 2) {
          return {
            reply: `Restaurant name kam se kam 2 characters ka hona chahiye. Dobara enter karein:`,
            thinkingDelayMs: 2200,
            thinkingStages: ['Validating name...']
          };
        }
        draft.params.value = val;
        const fieldLabel = { name: 'Restaurant Name', upiId: 'Billing UPI ID', city: 'City', address: 'Address', gstin: 'GSTIN' }[draft.params.field] || draft.params.field;
        const oldVal = rest[draft.params.field] || '(Blank)';
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        session.draftAction = null;
        return {
          reply: `Maine **${fieldLabel}** update karne ki request tayyar kar li hai. Kripya niche check karke **Approve & Execute** par click karein:`,
          thinkingDelayMs: 5500,
          thinkingStages: ['Validating profile details...', 'Preparing confirmation request...', 'Waiting for your permission...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'EDIT_PROFILE',
            title: `Update ${fieldLabel}`,
            summaryLines: [
              `Outlet: ${ctx.restName} (${ctx.restId})`,
              `Current ${fieldLabel}: ${oldVal}`,
              `New ${fieldLabel}: ${val}`
            ],
            warningText: 'Aapki approval ke bina koi profile change save nahi hoga.',
            params: { field: draft.params.field, value: val }
          }
        };
      }
    }

    if (draft.type === 'CHANGE_THEME') {
      if (draft.awaiting === 'theme') {
        const picked = findThemeFromText(s);
        if (!picked) {
          return {
            reply: `Mujhe theme samajh nahi aayi — kisi theme ka naam likhein jaise:\n• *Botanical Breeze* (Free Trial)\n• *Shivaji Maharaj*, *Ambedkar*, *Gandhi*, *Bhagat Singh*, *APJ Kalam*\n• *Rajasthan*, *Punjab*, *Kashmir*, *Kerala*, *Taj Mahal UP*, *Goa*, *Default Classic*`,
            thinkingDelayMs: 2600,
            thinkingStages: ['Searching 27 themes...']
          };
        }
        draft.params.themeId = picked;
        if (/\bdark\b/.test(s)) draft.params.mode = 'dark';
        else if (/\blight\b/.test(s)) draft.params.mode = 'light';
        else {
          draft.awaiting = 'mode';
          return {
            reply: `Bahut badhiya choice (**${getThemeTitleById(picked)}**)! Aap isse **Light Mode** me apply karna chahte hain ya **Dark Mode** me?`,
            thinkingDelayMs: 2500,
            thinkingStages: ['Checking theme artwork...', 'Confirming Light/Dark preference...']
          };
        }
      }
      if (draft.awaiting === 'mode') {
        draft.params.mode = /\bdark\b/.test(s) ? 'dark' : 'light';
      }
      const tid = draft.params.themeId;
      const tmode = draft.params.mode || 'light';
      if (tid !== 'default' && tid !== 'botanical' && !ctx.allThemesUnlocked) {
        session.draftAction = null;
        return {
          reply: `**${getThemeTitleById(tid)}** ek **Paid Plan Theme** hai. Abhi **${ctx.restName}** **7-Day Free Trial** par hai jisme **Default Classic** aur **Botanical Breeze** free hain.\n\n**Starter (₹349/mo)** ya higher plan upgrade karte hi sabhi 27 themes unlock ho jayengi — ya aap abhi *Botanical Breeze* try kar sakte hain!`,
          thinkingDelayMs: 4200,
          thinkingStages: ['Checking theme entitlement...', 'Verifying plan access...']
        };
      }
      const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
      session.draftAction = null;
      return {
        reply: `Theme request ready hai! Confirm karte hi 5-second setup animation ke saath aapka POS dashboard update ho jayega:`,
        thinkingDelayMs: 5200,
        thinkingStages: ['Preparing Theme UI package...', 'Checking mode & contrast...', 'Requesting your approval...'],
        confirmationRequest: {
          id: reqId,
          actionType: 'CHANGE_THEME',
          title: `Apply Theme: ${getThemeTitleById(tid)}`,
          summaryLines: [
            `Selected Theme: ${getThemeTitleById(tid)}`,
            `Appearance Mode: ${tmode === 'dark' ? 'Dark Mode' : 'Light Mode'}`,
            `Active orders & tables stay 100% safe`
          ],
          warningText: 'Approve karne ke baad hi theme aapke account me save hogi.',
          params: { themeId: tid, mode: tmode }
        }
      };
    }

    if (draft.type === 'CREATE_STAFF') {
      if (draft.awaiting === 'name') {
        if (raw.length < 2) return { reply: `Staff ka poora naam enter karein (kam se kam 2 letters):`, thinkingDelayMs: 2000, thinkingStages: ['Checking name...'] };
        draft.params.name = raw.slice(0, 80);
        draft.awaiting = 'role';
        return {
          reply: `Shukriya! **${draft.params.name}** ka **Role** kya rahega?\n(Jaise: \`Waiter\`, \`Cashier\`, \`Chef\`, ya \`Counter Manager\`)`,
          thinkingDelayMs: 2400,
          thinkingStages: ['Saving staff name...', 'Preparing role question...']
        };
      }
      if (draft.awaiting === 'role') {
        const roleMap = [
          { rx: /manager|counter/i, role: 'Counter Manager' },
          { rx: /cashier|bill/i, role: 'Cashier' },
          { rx: /chef|kitchen|cook/i, role: 'Chef' },
          { rx: /waiter|server|captain/i, role: 'Waiter' }
        ];
        const matched = roleMap.find(x => x.rx.test(s));
        draft.params.role = matched ? matched.role : 'Waiter';
        draft.awaiting = 'contact';
        return {
          reply: `Role **${draft.params.role}** set kar diya. Ab staff ka **10-digit Mobile Number** ya **Email ID** enter karein:`,
          thinkingDelayMs: 2500,
          thinkingStages: ['Checking role permissions...', 'Preparing contact question...']
        };
      }
      if (draft.awaiting === 'contact') {
        const digits = raw.replace(/\D/g, '');
        const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
        if (!isEmail && !/^\d{10}$/.test(digits)) {
          return {
            reply: `Kripya valid **10-digit Mobile Number** ya valid **Email ID** dein (ya \`cancel\` likhein):`,
            thinkingDelayMs: 2200,
            thinkingStages: ['Validating mobile/email...']
          };
        }
        draft.params.mobile = /^\d{10}$/.test(digits) ? digits : '';
        draft.params.email = isEmail ? raw.toLowerCase() : '';
        draft.awaiting = 'mpin';
        return {
          reply: `Ab is staff ke login ke liye ek **4-digit MPIN** (jaise \`1234\`) batayein:`,
          thinkingDelayMs: 2300,
          thinkingStages: ['Validating contact...', 'Preparing MPIN setup...']
        };
      }
      if (draft.awaiting === 'mpin') {
        const pin = raw.replace(/\D/g, '');
        if (!/^\d{4,6}$/.test(pin)) {
          return {
            reply: `MPIN 4 se 6 digits ka number hona chahiye (jaise \`2580\`). Dobara enter karein:`,
            thinkingDelayMs: 2200,
            thinkingStages: ['Validating MPIN...']
          };
        }
        draft.params.mpin = pin;
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        const p = { ...draft.params };
        session.draftAction = null;
        return {
          reply: `Saari staff details mil gayi hain! Niche confirm karte hi main **${p.name}** ka staff account create kar dunga:`,
          thinkingDelayMs: 6500,
          thinkingStages: ['Checking plan staff quota...', 'Preparing role access...', 'Generating approval card...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'CREATE_STAFF',
            title: `Create Staff: ${p.name}`,
            summaryLines: [
              `Name: ${p.name}`,
              `Role: ${p.role}`,
              `Login Contact: ${p.mobile || p.email}`,
              `Login MPIN: ${'*'.repeat(p.mpin.length)}`
            ],
            warningText: 'Staff ko uske role ke hisaab se POS permissions milengi. Confirm karein?',
            params: p
          }
        };
      }
    }

    if (draft.type === 'CANCEL_OR_DOWNGRADE_PLAN') {
      if (draft.awaiting === 'reason') {
        draft.params.reason = raw.slice(0, 200);
        const reqId = 'REQ-' + Date.now().toString(36).toUpperCase();
        session.draftAction = null;
        return {
          reply: `Maine aapki **3-Day Plan Downgrade Request** prepare kar li hai. Kripya terms padh kar confirm karein:`,
          thinkingDelayMs: 6800,
          thinkingStages: ['Checking active subscription...', 'Calculating 3-day cooling-off window...', 'Preparing final confirmation...'],
          confirmationRequest: {
            id: reqId,
            actionType: 'CANCEL_OR_DOWNGRADE_PLAN',
            title: `Schedule Downgrade (${ctx.planName} -> 7-Day Free Trial)`,
            summaryLines: [
              `Current Plan: ${ctx.planName}`,
              `Cooling-off Timer: 3 Days (Paid features stay ON during 3 days)`,
              `After 3 Days: Switches to 7-Day Free Trial (No refund for used cycle; can cancel downgrade anytime within 3 days)`
            ],
            warningText: 'Warning: Paid subscription fees non-refundable hain aur 7-Day Free Trial expiry par data auto-erase hota hai.',
            params: { reason: draft.params.reason }
          }
        };
      }
    }
  }

  // Start NEW Work Mode flows from user prompt!
  // 1. Profile Edit
  if (/\b(profile|name|naam|upi|address|city|gst|gstin|outlet\s*detail|edit\s*profile|update\s*profile)\b/.test(s)) {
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
        reply: `Bilkul! **${label}** update karne ke liye naya **${label}** batayein (abhi current value: \`${rest[preField] || 'Not Set'}\`):`,
        thinkingDelayMs: 3800,
        thinkingStages: ['Reading current restaurant profile...', 'Preparing edit step...']
      };
    }
    session.draftAction = { type: 'EDIT_PROFILE', awaiting: 'field', params: {} };
    return {
      reply: `Zaroor! Profile me aap kya edit karna chahte hain?\n• **Restaurant Name**\n• **UPI ID**\n• **City**\n• **Address**\n• **GSTIN**\n\nKisi ek ka naam likhein:`,
      thinkingDelayMs: 3600,
      thinkingStages: ['Opening profile settings...', 'Checking editable fields...']
    };
  }

  // 2. Theme Change
  if (/\b(theme|themes|dark\s*mode|light\s*mode|wallpaper|background|rang)\b/.test(s)) {
    const picked = findThemeFromText(s);
    if (picked) {
      const modePicked = /\bdark\b/.test(s) ? 'dark' : (/\blight\b/.test(s) ? 'light' : '');
      session.draftAction = { type: 'CHANGE_THEME', awaiting: modePicked ? 'confirm' : 'mode', params: { themeId: picked, mode: modePicked } };
      if (!modePicked) {
        return {
          reply: `**${getThemeTitleById(picked)}** select karne ke liye aap **Light Mode** chahte hain ya **Dark Mode**?`,
          thinkingDelayMs: 3400,
          thinkingStages: ['Locating theme in 27-pack studio...', 'Checking plan access...']
        };
      }
      // Run straight to confirmation!
      session.draftAction.awaiting = 'mode';
      return handleWorkModeMessage(modePicked, session, db, rest, user, ctx);
    }
    session.draftAction = { type: 'CHANGE_THEME', awaiting: 'theme', params: {} };
    return {
      reply: `Aap kaunsa Theme lagana chahte hain?\nKisi theme ka naam likhein jaise:\n• **Botanical Breeze** (Free Trial)\n• **Shivaji Maharaj**, **Dr. Ambedkar**, **APJ Kalam**, **Mahatma Gandhi**, **Bhagat Singh**\n• **Rajasthan**, **Punjab**, **Kashmir**, **Kerala**, **UP Taj/Kashi**, **Goa**, ya **Default Classic**`,
      thinkingDelayMs: 3600,
      thinkingStages: ['Loading Theme UI Studio...', 'Listing available themes...']
    };
  }

  // 3. Staff Create
  if (/\b(staff|employee|waiter|cashier|chef|add\s*staff|create\s*staff|team\s*member)\b/.test(s)) {
    if (ctx.limits.staffAccounts !== Infinity && ctx.staffCount >= ctx.limits.staffAccounts) {
      return {
        reply: `Aapke current **${ctx.planName}** plan par Staff limit (**${ctx.staffCount}/${ctx.limits.staffAccounts}**) poori ho chuki hai. Naya staff add karne ke liye **Plans & Billing** se upgrade karein (Starter par 3 staff, Growth par 10 staff milte hain)!`,
        thinkingDelayMs: 4200,
        thinkingStages: ['Checking staff quota...', 'Inspecting plan limits...']
      };
    }
    session.draftAction = { type: 'CREATE_STAFF', awaiting: 'name', params: {} };
    return {
      reply: `Chaliye naya staff account banate hain (${ctx.staffCount}/${ctx.limits.staffAccounts === Infinity ? '∞' : ctx.limits.staffAccounts} used).\n\n**Question 1:** Staff ka poora **Naam (Name)** kya hai?`,
      thinkingDelayMs: 3900,
      thinkingStages: ['Checking staff limit availability...', 'Starting guided staff setup...']
    };
  }

  // 4. Plan Cancel / Downgrade
  if (/\b(cancel\s*plan|downgrade|unsubscribe|stop\s*subscription|plan\s*band|plan\s*cancel)\b/.test(s)) {
    if (ctx.planId === 'FREE') {
      return {
        reply: `Aapka outlet abhi **7-Day Free Trial** par hi hai (koi paid plan active nahi hai). Dhyaan rahe ki 7-day trial khatam hone se pehle upgrade na karne par account automatically erase ho jaata hai.`,
        thinkingDelayMs: 3800,
        thinkingStages: ['Checking current subscription...', 'Verifying plan status...']
      };
    }
    if (ctx.scheduledDowngrade && ctx.scheduledDowngrade.status === 'PENDING') {
      return {
        reply: `Aapke outlet par pehle se **3-Day Downgrade Schedule** active hai (` + new Date(ctx.scheduledDowngrade.effectiveAt).toLocaleDateString('en-IN') + ` ko active hoga). Aap **Plans & Billing** me jaakar ise cancel karke paid plan rakh sakte hain.`,
        thinkingDelayMs: 4000,
        thinkingStages: ['Checking scheduled downgrade timer...']
      };
    }
    session.draftAction = { type: 'CANCEL_OR_DOWNGRADE_PLAN', awaiting: 'reason', params: {} };
    return {
      reply: `Aap abhi **${ctx.planName}** plan par hain. Plan cancel karne par **3 din ka cooling-off timer** shuru hota hai (no refund on active cycle).\n\nConfirmation request bhejne se pehle **chhota sa reason** likh dein (jaise *"Switching plan"* ya *"Testing"*):`,
      thinkingDelayMs: 4500,
      thinkingStages: ['Checking active subscription...', 'Reviewing cancellation policy...']
    };
  }

  // Fallback Work Mode Menu
  return {
    reply: `Main **Work Mode** me hoon! Aapke permission ke saath main **${ctx.restName}** ke liye yeh kaam kar sakta hoon:\n\n1. **Edit Restaurant Profile** (*"Restaurant UPI update karo"* ya *"Name change karo"*)\n2. **Change POS Theme** (*"Rajasthan Dark theme apply karo"*)\n3. **Create Staff Account** (*"Naya staff create karo"*)\n4. **Schedule Plan Downgrade** (*"Plan cancel karna hai"*)\n\nBataiye kaunsa kaam shuru karoon?`,
    thinkingDelayMs: 2800,
    thinkingStages: ['Ready in Work Mode...', 'Listing authorized actions...']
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
      resultMessage: `Done! **${field === 'upiId' ? 'UPI ID' : field === 'name' ? 'Restaurant Name' : field}** update ho gaya hai (\`${cleanVal}\`) aur live dashboard me save ho chuka hai.`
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
      resultMessage: `Theme **${getThemeTitleById(themeId)} (${mode === 'dark' ? 'Dark Mode' : 'Light Mode'})** apply ho rahi hai! Aapka koi bhi open order ya table data nahi jayega.`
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
      resultMessage: `Staff **${name} (${role})** successfully create ho gaya hai! Ab woh apne ${mobile || email} aur MPIN se login kar sakte hain.`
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
      resultMessage: `Done! **3-Day Cooling-Off Downgrade Timer** start ho gaya hai (` + new Date(effectiveAt).toLocaleDateString('en-IN') + ` ko Free Trial par switch hoga). Tab tak aapke saare paid features active rahenge aur aap chahein toh **Plans & Billing** se ise cancel bhi kar sakte hain.`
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
  buildChatModeReply,
  handleWorkModeMessage,
  executeConfirmedWorkAction
};
