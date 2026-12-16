/**
 * PROJECT ANWAR — Modular Google Auth (Login / Signup) & 1-Click Google Drive Backup
 * Self-contained module: deleting this file + removing [ANWAR_START]...[ANWAR_END] blocks
 * cleanly removes Project ANWAR without impacting any core FitLite.Pro functionality.
 */

function registerAnwarModule(ctx) {
  const {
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
  } = ctx;

  const usedStateNonces = new Set();
  const oneTimeExchangeCodes = new Map();
  let _testHttpOverride = null;

  function setTestGoogleTransport(fn) {
    if (process.env.NODE_ENV === 'test') _testHttpOverride = fn;
  }

  function deriveEncKey() {
    return crypto.createHash('sha256').update(`anwar_enc_v1:${String(JWT_SECRET)}`).digest();
  }

  function encryptSecret(plainText) {
    const raw = String(plainText || '');
    if (!raw) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveEncKey(), iv);
    const enc = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
  }

  function decryptSecret(blob) {
    const parts = String(blob || '').split('.');
    if (parts.length !== 3) return '';
    try {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const enc = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', deriveEncKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  function resolveGoogleCredentials(db) {
    const envId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    const envSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const cfg = db?.anwarConfig && typeof db.anwarConfig === 'object' ? db.anwarConfig : {};
    const dbId = String(cfg.clientId || '').trim();
    const dbSecret = cfg.clientSecretEnc ? decryptSecret(cfg.clientSecretEnc) : '';
    const clientId = envId || dbId;
    const clientSecret = envSecret || dbSecret;
    return {
      clientId,
      clientSecret,
      configured: Boolean(clientId && clientSecret),
      source: envId && envSecret ? 'env' : (dbId && dbSecret ? 'superadmin_settings' : 'none')
    };
  }

  function resolveOriginForRequest(req) {
    const host = String(req.get('host') || '').trim();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    if (/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
      return `${proto === 'https' ? 'https' : 'http'}://${host}`;
    }
    const pub = String(process.env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    if (pub) return pub;
    return `${proto}://${host}`;
  }

  function resolveRedirectUri(req) {
    const explicit = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
    const host = String(req.get('host') || '').trim();
    if (explicit && !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) return explicit;
    return `${resolveOriginForRequest(req)}/api/anwar/google/callback`;
  }

  function signOAuthState(payload) {
    const data = Buffer.from(JSON.stringify({
      ...payload,
      nonce: crypto.randomBytes(12).toString('base64url'),
      exp: Date.now() + 10 * 60 * 1000
    }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', deriveEncKey()).update(data).digest('base64url');
    return `${data}.${sig}`;
  }

  function verifyOAuthState(rawState) {
    const parts = String(rawState || '').split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    const expected = crypto.createHmac('sha256', deriveEncKey()).update(data).digest('base64url');
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return null;
    }
    try {
      const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
      if (!parsed || !parsed.nonce || !parsed.exp || Date.now() > Number(parsed.exp)) return null;
      if (usedStateNonces.has(parsed.nonce)) return null;
      usedStateNonces.add(parsed.nonce);
      if (usedStateNonces.size > 2000) {
        const first = usedStateNonces.values().next().value;
        if (first) usedStateNonces.delete(first);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async function googleFetchJson(url, options = {}) {
    if (_testHttpOverride) {
      return _testHttpOverride(url, options);
    }
    const resp = await fetch(url, options);
    const data = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, data };
  }

  function getDriveEntry(db, restId) {
    if (!db || !restId || !db.anwarDriveVault || typeof db.anwarDriveVault !== 'object') return null;
    return db.anwarDriveVault[restId] || null;
  }

  function setDriveEntry(db, restId, entry) {
    if (!db || !restId) return;
    if (!db.anwarDriveVault || typeof db.anwarDriveVault !== 'object') db.anwarDriveVault = {};
    db.anwarDriveVault[restId] = entry;
  }

  function delDriveEntry(db, restId) {
    if (!db || !restId || !db.anwarDriveVault) return;
    delete db.anwarDriveVault[restId];
  }

  async function refreshDriveAccessToken(db, rest, creds) {
    const drv = getDriveEntry(db, rest.id);
    if (!drv) throw new Error('Google Drive is not connected.');
    const curAccess = decryptSecret(drv.accessTokenEnc);
    const curRefresh = decryptSecret(drv.refreshTokenEnc);
    const expMs = Number(drv.expiresAt || 0);
    if (curAccess && expMs > Date.now() + 60 * 1000) {
      return curAccess;
    }
    if (!curRefresh) {
      throw new Error('Google Drive refresh token expired. Please reconnect Google Drive in 1 click.');
    }
    const body = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: curRefresh,
      grant_type: 'refresh_token'
    });
    const tokRes = await googleFetchJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    if (!tokRes.ok || !tokRes.data?.access_token) {
      throw new Error(tokRes.data?.error_description || 'Could not refresh Google Drive session. Please reconnect.');
    }
    drv.accessTokenEnc = encryptSecret(tokRes.data.access_token);
    drv.expiresAt = Date.now() + (Number(tokRes.data.expires_in || 3600) * 1000);
    return tokRes.data.access_token;
  }

  async function ensureDriveBackupFolder(accessToken, db, rest) {
    const drv = getDriveEntry(db, rest.id);
    const existingId = String(drv?.folderId || '').trim();
    if (existingId) {
      const checkRes = await googleFetchJson(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existingId)}?fields=id,name,trashed`,
        { headers: { Authorization: 'Bearer ' + accessToken } }
      );
      if (checkRes.ok && checkRes.data?.id && !checkRes.data?.trashed) {
        return checkRes.data.id;
      }
    }
    const folderName = `FitLite.Pro Backups (${rest.id})`;
    const createRes = await googleFetchJson('https://www.googleapis.com/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    if (!createRes.ok || !createRes.data?.id) {
      throw new Error(createRes.data?.error?.message || 'Failed to create FitLite Backups folder in Google Drive.');
    }
    if (drv) {
      drv.folderId = createRes.data.id;
      drv.folderName = folderName;
    }
    return createRes.data.id;
  }

  async function uploadBackupJsonToDrive(accessToken, folderId, fileName, jsonStr) {
    const boundary = 'anwar_drive_boundary_' + crypto.randomBytes(8).toString('hex');
    const meta = JSON.stringify({
      name: fileName,
      mimeType: 'application/json',
      parents: folderId ? [folderId] : undefined
    });
    const multipartBody = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      meta,
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      jsonStr,
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const upRes = await googleFetchJson(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,webViewLink,createdTime',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + accessToken,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body: multipartBody
      }
    );
    if (!upRes.ok || !upRes.data?.id) {
      throw new Error(upRes.data?.error?.message || 'Google Drive upload failed.');
    }
    return upRes.data;
  }

  function buildSanitizedRestaurantBackup(rest, db) {
    const restStaff = (db.staff || [])
      .filter(s => s && s.restId === rest.id)
      .map(s => {
        const { mpinHash, passwordHash, mpin, ...safeStaff } = s;
        return safeStaff;
      });
    const restCustomers = (db.customers || [])
      .filter(c => c && c.restId === rest.id)
      .map(c => {
        const { mpinHash, passwordHash, ...safeCust } = c;
        return safeCust;
      });
    return {
      backupSchema: 'fitlite-anwar-backup-v1',
      project: 'ANWAR',
      exportedAt: new Date().toISOString(),
      restaurantId: rest.id,
      profile: {
        id: rest.id,
        name: rest.name || '',
        city: rest.city || '',
        address: rest.address || '',
        mobile: rest.mobile || '',
        email: rest.email || '',
        taxMode: rest.taxMode || 'Non-GST',
        customGstRate: rest.customGstRate || 0,
        gstin: rest.gstin || '',
        upiId: rest.upiId || '',
        billTheme: rest.billTheme || 'minimal'
      },
      menu: Array.isArray(rest.menu) ? rest.menu : [],
      tables: rest.tables || {},
      waitlist: Array.isArray(rest.waitlist) ? rest.waitlist : [],
      billHistory: Array.isArray(rest.billHistory) ? rest.billHistory : [],
      onlineOrders: Array.isArray(rest.onlineOrders) ? rest.onlineOrders : [],
      inventory: Array.isArray(rest.inventory) ? rest.inventory : [],
      storeConfig: rest.storeConfig || {},
      staff: restStaff,
      customers: restCustomers
    };
  }

  function canAccessAnwarBackup(user) {
    if (!user || user.restId === 'PLATFORM') return false;
    return ['Restaurant Owner', 'Owner', 'Counter Manager', 'Manager', 'Admin'].includes(String(user.role || ''));
  }

  function formatBackupSummary(b) {
    return {
      id: b.id,
      fileName: b.fileName,
      target: b.target || 'local',
      driveFileId: b.driveFileId || '',
      driveWebLink: b.driveWebLink || '',
      sizeBytes: Number(b.sizeBytes || 0),
      menuCount: Number(b.menuCount || 0),
      billsCount: Number(b.billsCount || 0),
      ordersCount: Number(b.ordersCount || 0),
      createdAt: b.createdAt,
      createdBy: b.createdBy || 'Owner'
    };
  }

  // 1. Public capability check (NEVER exposes clientSecret)
  app.get('/api/anwar/config', (req, res) => {
    const db = readDb();
    const creds = resolveGoogleCredentials(db);
    res.json({
      ok: true,
      project: 'ANWAR',
      googleAuthConfigured: creds.configured,
      driveBackupConfigured: creds.configured,
      configSource: creds.source,
      redirectUri: resolveRedirectUri(req)
    });
  });

  // 2. Superadmin OAuth setup (read masked / save encrypted)
  app.get('/api/anwar/superadmin/google-config', authMiddleware, requireSuperadmin, (req, res) => {
    const db = readDb();
    const creds = resolveGoogleCredentials(db);
    const maskedId = creds.clientId ? `${creds.clientId.slice(0, 12)}...${creds.clientId.slice(-16)}` : '';
    res.json({
      ok: true,
      project: 'ANWAR',
      configured: creds.configured,
      source: creds.source,
      clientIdMasked: maskedId,
      clientId: creds.source === 'superadmin_settings' ? creds.clientId : '',
      hasSecret: Boolean(creds.clientSecret),
      redirectUri: resolveRedirectUri(req)
    });
  });

  app.put('/api/anwar/superadmin/google-config', authMiddleware, requireSuperadmin, (req, res) => {
    const clientId = String(req.body?.clientId || '').trim();
    const clientSecret = String(req.body?.clientSecret || '').trim();
    if (!clientId || !clientSecret) {
      return res.status(400).json({ ok: false, error: 'Both Google Client ID and Client Secret are required.' });
    }
    const db = readDb();
    db.anwarConfig = {
      clientId,
      clientSecretEnc: encryptSecret(clientSecret),
      updatedAt: new Date().toISOString(),
      updatedBy: req.user.email || 'Superadmin'
    };
    writeDb(db);
    flushPersistence().catch(() => {});
    res.json({ ok: true, configured: true, source: 'superadmin_settings', redirectUri: resolveRedirectUri(req) });
  });

  // 3. Google OAuth URL for Restaurant Login / Signup
  app.get('/api/anwar/google/auth-url', (req, res) => {
    const db = readDb();
    const creds = resolveGoogleCredentials(db);
    const mode = String(req.query?.mode || 'login').toLowerCase() === 'signup' ? 'signup' : 'login';
    if (!creds.configured) {
      return res.status(200).json({
        ok: false,
        configured: false,
        error: 'Google OAuth Client ID & Secret are not configured yet on server. Add GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in Railway or Superadmin Storage Settings.',
        redirectUri: resolveRedirectUri(req)
      });
    }
    const redirectUri = resolveRedirectUri(req);
    const state = signOAuthState({ purpose: 'auth', mode, origin: resolveOriginForRequest(req) });
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state
    });
    res.json({
      ok: true,
      configured: true,
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
    });
  });

  // 4. Google Drive OAuth Connect URL (Authenticated Restaurant Owner / Manager)
  app.post('/api/anwar/drive/connect-url', authMiddleware, (req, res) => {
    if (!canAccessAnwarBackup(req.user)) {
      return res.status(403).json({ ok: false, error: 'Only Restaurant Owner or Manager can connect Google Drive Backup.' });
    }
    const db = readDb();
    const creds = resolveGoogleCredentials(db);
    if (!creds.configured) {
      return res.status(200).json({
        ok: false,
        configured: false,
        error: 'Google OAuth Client ID & Secret are not configured yet on server. Add GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET first.',
        redirectUri: resolveRedirectUri(req)
      });
    }
    const redirectUri = resolveRedirectUri(req);
    const state = signOAuthState({
      purpose: 'drive',
      restId: req.user.restId,
      userId: req.user.id,
      origin: resolveOriginForRequest(req)
    });
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent',
      state
    });
    res.json({
      ok: true,
      configured: true,
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
    });
  });

  // 5. Shared OAuth Callback Handler (Auth Login/Signup + Drive Connect)
  app.get('/api/anwar/google/callback', async (req, res) => {
    const errParam = String(req.query?.error || '').trim();
    const code = String(req.query?.code || '').trim();
    const stateObj = verifyOAuthState(req.query?.state);
    if (!stateObj) {
      return res.redirect('/?anwar_error=' + encodeURIComponent('Google authentication session expired or invalid. Please try again.'));
    }
    if (errParam) {
      return res.redirect('/?anwar_error=' + encodeURIComponent(`Google sign-in cancelled (${errParam}).`));
    }
    if (!code) {
      return res.redirect('/?anwar_error=' + encodeURIComponent('Missing Google authorization code.'));
    }

    const db = readDb();
    const creds = resolveGoogleCredentials(db);
    if (!creds.configured) {
      return res.redirect('/?anwar_error=' + encodeURIComponent('Google OAuth is not configured on the server.'));
    }

    try {
      const redirectUri = resolveRedirectUri(req);
      const tokenBody = new URLSearchParams({
        code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      });
      const tokRes = await googleFetchJson('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString()
      });
      if (!tokRes.ok || !tokRes.data?.access_token) {
        const msg = tokRes.data?.error_description || 'Google token exchange failed.';
        return res.redirect('/?anwar_error=' + encodeURIComponent(msg));
      }

      const infoRes = await googleFetchJson('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: 'Bearer ' + tokRes.data.access_token }
      });
      const gEmail = String(infoRes.data?.email || '').trim().toLowerCase();
      const gName = String(infoRes.data?.name || gEmail.split('@')[0] || 'Restaurant Owner').trim();
      const emailVerified = Boolean(infoRes.data?.email_verified);
      if (!infoRes.ok || !gEmail || !emailVerified) {
        return res.redirect('/?anwar_error=' + encodeURIComponent('Verified Google email address is required.'));
      }

      if (stateObj.purpose === 'drive') {
        const rest = (db.restaurants || []).find(r => r.id === stateObj.restId);
        if (!rest) {
          return res.redirect('/?anwar_error=' + encodeURIComponent('Restaurant account not found for Google Drive linking.'));
        }
        const prev = getDriveEntry(db, rest.id) || {};
        const prevRefresh = prev.refreshTokenEnc || '';
        setDriveEntry(db, rest.id, {
          connected: true,
          driveEmail: gEmail,
          googleSub: String(infoRes.data?.sub || ''),
          accessTokenEnc: encryptSecret(tokRes.data.access_token),
          refreshTokenEnc: tokRes.data.refresh_token ? encryptSecret(tokRes.data.refresh_token) : prevRefresh,
          expiresAt: Date.now() + (Number(tokRes.data.expires_in || 3600) * 1000),
          folderId: prev.folderId || '',
          folderName: prev.folderName || `FitLite.Pro Backups (${rest.id})`,
          connectedAt: new Date().toISOString()
        });
        db.auditLogs = db.auditLogs || [];
        db.auditLogs.unshift({
          time: new Date().toISOString(),
          actor: `${rest.name} (${gEmail})`,
          action: `[ANWAR] Connected Google Drive Cloud Backup (${gEmail}) for ${rest.id}`
        });
        writeDb(db);
        flushPersistence().catch(() => {});
        return res.redirect('/?anwar_drive=connected');
      }

      // Purpose === 'auth' (Google Login or Signup)
      const saBlocked = (db.staff || []).some(s =>
        s && String(s.email || '').toLowerCase() === gEmail && (s.role === 'Superadmin' || s.role === 'PlatformTeam' || s.restId === 'PLATFORM')
      );
      if (saBlocked) {
        return res.redirect('/?anwar_error=' + encodeURIComponent('Admin & Platform Team accounts must sign in via /superadmin with security access code.'));
      }

      let user = (db.staff || []).find(s => s && String(s.email || '').toLowerCase() === gEmail && s.restId !== 'PLATFORM');
      let rest = user ? (db.restaurants || []).find(r => r.id === user.restId) : null;
      let isNewSignup = false;

      if (user && (user.status === 'On Hold' || user.status === 'Inactive')) {
        return res.redirect('/?anwar_error=' + encodeURIComponent(`Account is currently ${user.status}. Contact support.`));
      }

      if (!user || !rest) {
        // Create verified Restaurant + Owner account via Google Sign-In
        isNewSignup = true;
        let restId = 'FL-' + crypto.randomInt(100000, 999999);
        while ((db.restaurants || []).some(r => r.id === restId)) {
          restId = 'FL-' + crypto.randomInt(100000, 999999);
        }
        const now = new Date().toISOString();
        const istToday = getIstDateStr();
        const restName = `${gName.split(' ')[0]}'s Kitchen`.slice(0, 60);
        rest = {
          id: restId,
          name: restName,
          city: 'India',
          address: '',
          mobile: '',
          email: gEmail,
          googleAuthSub: String(infoRes.data?.sub || ''),
          authProvider: 'google',
          plan: 'FREE',
          status: 'Active',
          verificationStatus: 'Verified',
          setupStatus: 'Setup Completed',
          createdAt: now,
          lastLoginAt: now,
          subscription: {
            planId: 'FREE',
            billingCycle: 'monthly',
            status: 'Trial',
            trialStartedAt: now,
            trialExpiresAt: new Date(Date.now() + ent.TRIAL_DURATION_MS).toISOString()
          },
          usage: { completedVisits: 0, reservedVisits: 0, cycleStart: istToday, monthKey: istToday.slice(0, 7) },
          customLimits: {},
          restrictions: {},
          overrides: {},
          activeAddons: [],
          taxMode: 'GST 5%',
          customGstRate: 0,
          billTheme: 'minimal',
          menu: [],
          tables: buildDefaultTables(),
          waitlist: [],
          billHistory: [],
          onlineOrders: [],
          inventory: [],
          onboardingCompleted: false
        };
        rest.storeConfig = defaultStoreConfig(rest);
        clearOwnerSupportPassword(rest);

        user = {
          id: 'u-' + Date.now() + '-' + crypto.randomInt(100, 999),
          restId,
          name: gName,
          email: gEmail,
          mobile: '',
          mpinHash: bcrypt.hashSync(crypto.randomBytes(24).toString('base64url'), 10),
          role: 'Restaurant Owner',
          authProvider: 'google',
          salary: 0,
          daysPresent: 0,
          leaves: 0,
          inTime: '—',
          outTime: '—',
          onDuty: false,
          status: 'Active',
          createdAt: now
        };
        db.restaurants = db.restaurants || [];
        db.staff = db.staff || [];
        db.restaurants.unshift(rest);
        db.staff.push(user);
        db.auditLogs = db.auditLogs || [];
        db.auditLogs.unshift({
          time: now,
          actor: gEmail,
          action: `[ANWAR] Google OAuth registered outlet ${rest.name} (${restId})`
        });
        io.to('superadmin').emit('restaurant_updated', {
          restId,
          action: 'registered',
          name: rest.name,
          planId: 'FREE',
          setupStatus: 'Setup Completed',
          verificationStatus: 'Verified',
          updatedAt: now,
          source: 'anwar_google_oauth'
        });
        sendOfficialTemplateEmail(db, 'acc_welcome', {
          to: gEmail,
          channel: 'customer',
          dedupeKey: `welcome:${restId}:${gEmail}`,
          vars: { user_name: user.name, restaurant_name: rest.name, restaurant_id: restId }
        }).catch(() => {});
      } else {
        if (rest.status === 'Suspended' || rest.status === 'Banned' || rest.status === 'Deleted') {
          return res.redirect('/?anwar_error=' + encodeURIComponent(`Your outlet account is ${rest.status}. Contact support.`));
        }
        ent.ensureTrialMetadata(rest);
        if (ent.isFreeTrialExpired(rest)) {
          purgeRestaurantData(db, rest.id);
          writeDb(db);
          flushPersistence().catch(() => {});
          return res.redirect('/?anwar_error=' + encodeURIComponent('Your 7-day Free Trial expired and account was removed. Please sign up again.'));
        }
        rest.lastLoginAt = new Date().toISOString();
        evaluateLoginSecurityRisk(db, rest, req, 'login_success', { method: 'google_oauth', actorId: user.id });
      }

      writeDb(db);
      flushPersistence().catch(() => {});

      const sub = ent.resolveActiveSubscription(rest);
      const tokenPayload = {
        id: user.id,
        restId: user.restId,
        email: user.email || gEmail,
        mobile: user.mobile || '',
        role: user.role,
        name: user.name,
        plan: sub.planId || 'FREE',
        authProvider: 'google',
        jti: crypto.randomUUID()
      };
      const token = jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '7d' });
      const exchangeCode = crypto.randomBytes(24).toString('base64url');
      oneTimeExchangeCodes.set(exchangeCode, {
        exp: Date.now() + 90 * 1000,
        isNewSignup,
        token,
        user: {
          id: user.id,
          empId: user.empId || user.id,
          restId: user.restId,
          name: user.name,
          email: user.email || gEmail,
          mobile: user.mobile || '',
          role: user.role,
          permissions: user.customPerms || user.permissions || undefined
        },
        restaurant: {
          id: rest.id,
          name: rest.name,
          status: rest.status || 'Active',
          plan: sub.planId || 'FREE',
          subscription: rest.subscription,
          activeVersion: rest.activeVersion || 'v2.0.0'
        }
      });
      return res.redirect(`/?anwar_auth_code=${encodeURIComponent(exchangeCode)}${isNewSignup ? '&anwar_new=1' : ''}`);
    } catch (err) {
      return res.redirect('/?anwar_error=' + encodeURIComponent(err.message || 'Google authentication error.'));
    }
  });

  // 6. Single-Use Exchange Endpoint (redeems temporary code -> issues HttpOnly cookie + JSON session)
  app.post('/api/anwar/google/exchange', (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (!code || !oneTimeExchangeCodes.has(code)) {
      return res.status(401).json({ ok: false, error: 'Google login session expired. Please try again.' });
    }
    const entry = oneTimeExchangeCodes.get(code);
    oneTimeExchangeCodes.delete(code);
    if (!entry || Date.now() > entry.exp) {
      return res.status(401).json({ ok: false, error: 'Google login code expired.' });
    }
    issueSessionCookies(req, res, entry.token, false);
    res.json({
      ok: true,
      token: entry.token,
      user: entry.user,
      restaurant: entry.restaurant,
      isNewSignup: entry.isNewSignup
    });
  });

  // 7. Backup & Google Drive Status (Strict Tenant Isolation, ZERO token exposure)
  app.get('/api/anwar/backup/status', authMiddleware, (req, res) => {
    if (!canAccessAnwarBackup(req.user)) {
      return res.status(403).json({ ok: false, error: 'Backup access requires Restaurant Owner or Manager role.' });
    }
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });
    const creds = resolveGoogleCredentials(db);
    const drv = getDriveEntry(db, rest.id) || {};
    const list = Array.isArray(rest.anwarBackups) ? rest.anwarBackups : [];
    res.json({
      ok: true,
      project: 'ANWAR',
      googleConfigured: creds.configured,
      driveConnected: Boolean(drv.connected && drv.accessTokenEnc),
      driveEmail: drv.driveEmail || '',
      folderName: drv.folderName || `FitLite.Pro Backups (${rest.id})`,
      connectedAt: drv.connectedAt || '',
      lastBackupAt: list[0]?.createdAt || '',
      backups: list.map(formatBackupSummary)
    });
  });

  // 8. 1-Click Create Backup (Uploads to Google Drive if connected + saves downloadable snapshot)
  app.post('/api/anwar/backup/create', authMiddleware, async (req, res) => {
    if (!canAccessAnwarBackup(req.user)) {
      return res.status(403).json({ ok: false, error: 'Backup access requires Restaurant Owner or Manager role.' });
    }
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });

    const targetMode = String(req.body?.target || 'auto').toLowerCase();
    const payload = buildSanitizedRestaurantBackup(rest, db);
    const jsonStr = JSON.stringify(payload, null, 2);
    const nowIso = new Date().toISOString();
    const istStamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const backupId = 'BKP-' + crypto.randomInt(100000, 999999);
    const fileName = `fitlite-backup-${rest.id}-${istStamp}.json`;

    let target = 'local';
    let driveFileId = '';
    let driveWebLink = '';
    let driveWarning = '';

    const creds = resolveGoogleCredentials(db);
    const drv = getDriveEntry(db, rest.id);
    if (targetMode !== 'local' && drv?.connected && creds.configured) {
      try {
        const accessToken = await refreshDriveAccessToken(db, rest, creds);
        const folderId = await ensureDriveBackupFolder(accessToken, db, rest);
        const uploaded = await uploadBackupJsonToDrive(accessToken, folderId, fileName, jsonStr);
        target = 'google_drive';
        driveFileId = String(uploaded.id || '');
        driveWebLink = String(uploaded.webViewLink || '');
      } catch (err) {
        driveWarning = err.message || 'Google Drive upload failed; saved local backup snapshot instead.';
      }
    }

    const record = {
      id: backupId,
      fileName,
      target,
      driveFileId,
      driveWebLink,
      sizeBytes: Buffer.byteLength(jsonStr, 'utf8'),
      menuCount: payload.menu.length,
      billsCount: payload.billHistory.length,
      ordersCount: payload.onlineOrders.length,
      createdAt: nowIso,
      createdBy: req.user.name || req.user.role,
      snapshotJson: jsonStr.length <= 2 * 1024 * 1024 ? jsonStr : ''
    };

    rest.anwarBackups = Array.isArray(rest.anwarBackups) ? rest.anwarBackups : [];
    rest.anwarBackups.unshift(record);
    if (rest.anwarBackups.length > 15) rest.anwarBackups.length = 15;

    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: nowIso,
      actor: req.user.name || rest.name,
      action: `[ANWAR] Created ${target === 'google_drive' ? 'Google Drive' : 'Local'} backup ${backupId} (${rest.id})`
    });
    writeDb(db);
    flushPersistence().catch(() => {});

    res.json({
      ok: true,
      backup: formatBackupSummary(record),
      driveWarning: driveWarning || undefined,
      payload
    });
  });

  // 9. Download Snapshot JSON (Strict Tenant Ownership)
  app.get('/api/anwar/backup/:backupId/download', authMiddleware, (req, res) => {
    if (!canAccessAnwarBackup(req.user)) {
      return res.status(403).json({ ok: false, error: 'Unauthorized backup access.' });
    }
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });
    const bid = String(req.params.backupId || '').trim();
    const rec = (rest.anwarBackups || []).find(b => b.id === bid);
    if (!rec) return res.status(404).json({ ok: false, error: 'Backup record not found.' });

    const outJson = rec.snapshotJson || JSON.stringify(buildSanitizedRestaurantBackup(rest, db), null, 2);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${rec.fileName || (bid + '.json')}"`);
    res.send(outJson);
  });

  // 10. Safe Restore from Backup JSON (Owner Only, Non-Destructive to Billing/Subscription/Auth)
  app.post('/api/anwar/backup/restore', authMiddleware, (req, res) => {
    if (!req.user || req.user.restId === 'PLATFORM' || !['Restaurant Owner', 'Owner'].includes(String(req.user.role || ''))) {
      return res.status(403).json({ ok: false, error: 'Only Restaurant Owner can restore a backup.' });
    }
    const rawBackup = req.body?.backup || req.body;
    if (!rawBackup || rawBackup.backupSchema !== 'fitlite-anwar-backup-v1') {
      return res.status(400).json({ ok: false, error: 'Invalid FitLite ANWAR backup file format.' });
    }
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });

    if (Array.isArray(rawBackup.menu)) rest.menu = rawBackup.menu.slice(0, 2000);
    if (Array.isArray(rawBackup.inventory)) rest.inventory = rawBackup.inventory.slice(0, 2000);
    if (rawBackup.storeConfig && typeof rawBackup.storeConfig === 'object') {
      const { slug, ...safeCfg } = rawBackup.storeConfig;
      rest.storeConfig = { ...(rest.storeConfig || {}), ...safeCfg };
    }
    if (rawBackup.profile && typeof rawBackup.profile === 'object') {
      if (rawBackup.profile.address) rest.address = String(rawBackup.profile.address).slice(0, 300);
      if (rawBackup.profile.billTheme) rest.billTheme = String(rawBackup.profile.billTheme).slice(0, 40);
    }

    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: new Date().toISOString(),
      actor: req.user.name || rest.name,
      action: `[ANWAR] Restored menu & store config from backup snapshot for ${rest.id}`
    });
    writeDb(db);
    flushPersistence().catch(() => {});
    res.json({
      ok: true,
      restoredMenuCount: (rest.menu || []).length,
      restoredInventoryCount: (rest.inventory || []).length
    });
  });

  // 11. Disconnect Google Drive
  app.post('/api/anwar/drive/disconnect', authMiddleware, (req, res) => {
    if (!canAccessAnwarBackup(req.user)) {
      return res.status(403).json({ ok: false, error: 'Unauthorized action.' });
    }
    const db = readDb();
    const rest = (db.restaurants || []).find(r => r.id === req.user.restId);
    if (!rest) return res.status(404).json({ ok: false, error: 'Restaurant not found.' });
    delDriveEntry(db, rest.id);
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      time: new Date().toISOString(),
      actor: req.user.name || rest.name,
      action: `[ANWAR] Disconnected Google Drive Backup for ${rest.id}`
    });
    writeDb(db);
    flushPersistence().catch(() => {});
    res.json({ ok: true });
  });

  return { setTestGoogleTransport };
}

module.exports = { registerAnwarModule };
