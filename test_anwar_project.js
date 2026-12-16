const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmpDb = path.join(os.tmpdir(), 'fitlite_anwar_test_' + Date.now() + '.json');
try { fs.unlinkSync(tmpDb); } catch (_) {}

process.env.NODE_ENV = 'test';
process.env.FITLITE_DB_PATH = tmpDb;
process.env.FITLITE_DISABLE_SUPABASE = '1';
process.env.SUPERADMIN_EMAIL = 'superadmin@fitlite.local';
process.env.SUPERADMIN_PASSWORD = 'TestSaPassword@2026!';
process.env.SA_GATE_PIN = '562000';
process.env.JWT_SECRET = 'anwar_test_jwt_secret_key_32_chars_min';
process.env.SESSION_SECRET = 'anwar_test_sess_secret_key_32_chars_min';
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;

const db = require('./db');
const { server, anwarModule } = require('./server');

function httpReq(port, method, reqPath, bodyObj = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr = bodyObj === null ? null : (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj));
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        ...(bodyStr !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        let parsed = data;
        try { parsed = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw: data });
      });
    });
    req.on('error', reject);
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

(async () => {
  await db.initDbFromSupabase();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  let currentGoogleEmail = 'newowner@gmail.com';
  let currentGoogleName = 'Anwar Kitchen Owner';
  let driveUploads = [];

  anwarModule.setTestGoogleTransport(async (url, opts) => {
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return {
        ok: true,
        status: 200,
        data: {
          access_token: 'mock_google_access_tok_' + currentGoogleEmail,
          refresh_token: 'mock_google_refresh_tok_' + currentGoogleEmail,
          expires_in: 3600
        }
      };
    }
    if (url.startsWith('https://www.googleapis.com/oauth2/v3/userinfo')) {
      return {
        ok: true,
        status: 200,
        data: {
          sub: 'sub_' + currentGoogleEmail,
          email: currentGoogleEmail,
          name: currentGoogleName,
          email_verified: true
        }
      };
    }
    if (url.startsWith('https://www.googleapis.com/drive/v3/files') && (!opts.method || opts.method === 'GET')) {
      return { ok: true, status: 200, data: { id: 'folder_anwar_123', name: 'FitLite.Pro Backups', trashed: false } };
    }
    if (url.startsWith('https://www.googleapis.com/drive/v3/files') && opts.method === 'POST') {
      return { ok: true, status: 200, data: { id: 'folder_anwar_123', name: 'FitLite.Pro Backups' } };
    }
    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
      driveUploads.push({ url, body: opts.body });
      return {
        ok: true,
        status: 200,
        data: {
          id: 'drv_file_' + driveUploads.length,
          name: 'fitlite-backup.json',
          webViewLink: 'https://drive.google.com/file/d/drv_file_' + driveUploads.length + '/view'
        }
      };
    }
    return { ok: false, status: 404, data: { error: 'Unknown mocked URL' } };
  });

  try {
    // 1. Before configuration: returns unconfigured cleanly without crashing
    const cfg0 = await httpReq(port, 'GET', '/api/anwar/config');
    assert.strictEqual(cfg0.status, 200);
    assert.strictEqual(cfg0.body.googleAuthConfigured, false);

    // 2. Superadmin gate + login
    const gateRes = await httpReq(port, 'POST', '/api/superadmin/gate/verify', { code: '562000' });
    assert.strictEqual(gateRes.status, 200);
    const gateCookie = (gateRes.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
    const saLogin = await httpReq(port, 'POST', '/api/auth/login', {
      email: 'superadmin@fitlite.local',
      password: 'TestSaPassword@2026!'
    }, { Cookie: gateCookie });
    assert.strictEqual(saLogin.status, 200);
    const saTok = saLogin.body.token;

    // 3. Superadmin saves Google OAuth credentials (encrypted at rest)
    const saveCfg = await httpReq(port, 'PUT', '/api/anwar/superadmin/google-config', {
      clientId: 'test-client-id-123.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-test-secret-xyz'
    }, { Authorization: 'Bearer ' + saTok });
    assert.strictEqual(saveCfg.status, 200);
    assert.strictEqual(saveCfg.body.configured, true);

    const diskDb = JSON.parse(fs.readFileSync(tmpDb, 'utf8'));
    assert.ok(diskDb.anwarConfig.clientSecretEnc && !JSON.stringify(diskDb).includes('GOCSPX-test-secret-xyz'), 'Client secret must be encrypted at rest');

    const cfgRead = await httpReq(port, 'GET', '/api/anwar/superadmin/google-config', null, { Authorization: 'Bearer ' + saTok });
    assert.strictEqual(cfgRead.status, 200);
    assert.strictEqual(cfgRead.body.hasSecret, true);
    assert.strictEqual(cfgRead.body.clientSecret, undefined);

    // 4. Forged state on OAuth callback rejected cleanly
    const badCb = await httpReq(port, 'GET', '/api/anwar/google/callback?code=fake&state=tampered.sig');
    assert.strictEqual(badCb.status, 302);
    assert.ok(badCb.headers.location.includes('anwar_error='), 'Forged state must redirect with error');

    // 5. Superadmin email blocked from Restaurant Google OAuth
    const authUrlRes = await httpReq(port, 'GET', '/api/anwar/google/auth-url?mode=login');
    assert.strictEqual(authUrlRes.status, 200);
    assert.strictEqual(authUrlRes.body.configured, true);
    const parsedAuth = new URL(authUrlRes.body.authUrl);
    const stSaTest = parsedAuth.searchParams.get('state');
    currentGoogleEmail = 'superadmin@fitlite.local';
    const saGoogleBlock = await httpReq(port, 'GET', `/api/anwar/google/callback?code=ok_code&state=${encodeURIComponent(stSaTest)}`);
    assert.strictEqual(saGoogleBlock.status, 302);
    assert.ok(saGoogleBlock.headers.location.includes('anwar_error='), 'Superadmin email must not login via Google OAuth');

    // 6. Replay of same state nonce rejected
    const replayState = await httpReq(port, 'GET', `/api/anwar/google/callback?code=ok_code&state=${encodeURIComponent(stSaTest)}`);
    assert.strictEqual(replayState.status, 302);
    assert.ok(replayState.headers.location.includes('anwar_error='));

    // 7. New restaurant Google Signup + Single-Use Exchange Code
    const authUrl2 = await httpReq(port, 'GET', '/api/anwar/google/auth-url?mode=signup');
    const stOwner = new URL(authUrl2.body.authUrl).searchParams.get('state');
    currentGoogleEmail = 'newowner@gmail.com';
    currentGoogleName = 'Spice Garden Owner';
    const cbSignup = await httpReq(port, 'GET', `/api/anwar/google/callback?code=g_code_1&state=${encodeURIComponent(stOwner)}`);
    assert.strictEqual(cbSignup.status, 302);
    const cbUrl = new URL('http://127.0.0.1' + cbSignup.headers.location);
    const exCode = cbUrl.searchParams.get('anwar_auth_code');
    assert.ok(exCode && exCode.length > 10);
    assert.ok(!cbSignup.headers.location.includes('eyJ'), 'Raw JWT must never appear in callback URL');

    const exRes = await httpReq(port, 'POST', '/api/anwar/google/exchange', { code: exCode });
    assert.strictEqual(exRes.status, 200);
    assert.ok(exRes.body.token);
    assert.strictEqual(exRes.body.isNewSignup, true);
    assert.strictEqual(exRes.body.user.email, 'newowner@gmail.com');
    const ownerTok = exRes.body.token;
    const ownerRestId = exRes.body.restaurant.id;

    // Exchange code cannot be replayed
    const exReplay = await httpReq(port, 'POST', '/api/anwar/google/exchange', { code: exCode });
    assert.strictEqual(exReplay.status, 401);

    // Non-superadmin blocked from Google OAuth config endpoint
    const nonSaCfg = await httpReq(port, 'PUT', '/api/anwar/superadmin/google-config', { clientId: 'x', clientSecret: 'y' }, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(nonSaCfg.status, 403);

    // 8. 1-Click Connect Google Drive + Backup Upload + No Secret Leakage
    const drvUrlRes = await httpReq(port, 'POST', '/api/anwar/drive/connect-url', {}, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(drvUrlRes.status, 200);
    assert.strictEqual(drvUrlRes.body.configured, true);
    const drvState = new URL(drvUrlRes.body.authUrl).searchParams.get('state');

    currentGoogleEmail = 'drivebackup@gmail.com';
    const drvCb = await httpReq(port, 'GET', `/api/anwar/google/callback?code=g_drv_code&state=${encodeURIComponent(drvState)}`);
    assert.strictEqual(drvCb.status, 302);
    assert.ok(drvCb.headers.location.includes('anwar_drive=connected'));

    const statusRes = await httpReq(port, 'GET', '/api/anwar/backup/status', null, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.body.driveConnected, true);
    assert.strictEqual(statusRes.body.driveEmail, 'drivebackup@gmail.com');
    assert.ok(!JSON.stringify(statusRes.body).includes('mock_google_access_tok'), 'Access tokens must never leak in API status');

    const bkpRes = await httpReq(port, 'POST', '/api/anwar/backup/create', {}, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(bkpRes.status, 200);
    assert.strictEqual(bkpRes.body.backup.target, 'google_drive');
    assert.strictEqual(bkpRes.body.backup.driveFileId, 'drv_file_1');
    assert.strictEqual(driveUploads.length, 1);

    // Download endpoint works for Owner A
    const dlA = await httpReq(port, 'GET', `/api/anwar/backup/${bkpRes.body.backup.id}/download`, null, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(dlA.status, 200);
    assert.strictEqual(dlA.body.backupSchema, 'fitlite-anwar-backup-v1');
    assert.strictEqual(dlA.body.restaurantId, ownerRestId);
    assert.ok(!JSON.stringify(dlA.body).includes('mpinHash'), 'Staff password hashes must be stripped from backups');

    // 9. Returning Google user logs back into exact same restaurant
    const authUrl3 = await httpReq(port, 'GET', '/api/anwar/google/auth-url?mode=login');
    const stOwnerLogin = new URL(authUrl3.body.authUrl).searchParams.get('state');
    currentGoogleEmail = 'newowner@gmail.com';
    const cbLogin2 = await httpReq(port, 'GET', `/api/anwar/google/callback?code=g_code_2&state=${encodeURIComponent(stOwnerLogin)}`);
    const exCode2 = new URL('http://127.0.0.1' + cbLogin2.headers.location).searchParams.get('anwar_auth_code');
    const exRes2 = await httpReq(port, 'POST', '/api/anwar/google/exchange', { code: exCode2 });
    assert.strictEqual(exRes2.status, 200);
    assert.strictEqual(exRes2.body.isNewSignup, false);
    assert.strictEqual(exRes2.body.restaurant.id, ownerRestId);

    // 10. Second tenant cannot download Owner A's backup
    const authUrl4 = await httpReq(port, 'GET', '/api/anwar/google/auth-url?mode=signup');
    const stOwnerB = new URL(authUrl4.body.authUrl).searchParams.get('state');
    currentGoogleEmail = 'otherbistro@gmail.com';
    const cbB = await httpReq(port, 'GET', `/api/anwar/google/callback?code=g_code_b&state=${encodeURIComponent(stOwnerB)}`);
    const exCodeB = new URL('http://127.0.0.1' + cbB.headers.location).searchParams.get('anwar_auth_code');
    const exResB = await httpReq(port, 'POST', '/api/anwar/google/exchange', { code: exCodeB });
    const tokB = exResB.body.token;
    const crossDl = await httpReq(port, 'GET', `/api/anwar/backup/${bkpRes.body.backup.id}/download`, null, { Authorization: 'Bearer ' + tokB });
    assert.strictEqual(crossDl.status, 404);

    // 11. Safe restore updates menu without overwriting subscription/plan
    const restoreRes = await httpReq(port, 'POST', '/api/anwar/backup/restore', {
      backup: {
        backupSchema: 'fitlite-anwar-backup-v1',
        menu: [{ id: 'm1', name: 'Anwar Biryani', category: 'Main', price: 299, veg: false, available: true }],
        inventory: [],
        storeConfig: { minOrder: 199 }
      }
    }, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(restoreRes.status, 200);
    assert.strictEqual(restoreRes.body.restoredMenuCount, 1);

    // 12. Disconnect Google Drive
    const discRes = await httpReq(port, 'POST', '/api/anwar/drive/disconnect', {}, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(discRes.status, 200);
    const statusAfterDisc = await httpReq(port, 'GET', '/api/anwar/backup/status', null, { Authorization: 'Bearer ' + ownerTok });
    assert.strictEqual(statusAfterDisc.body.driveConnected, false);

    console.log('ALL_PROJECT_ANWAR_TESTS_PASSED');
  } finally {
    anwarModule.setTestGoogleTransport(null);
    try { server.closeAllConnections && server.closeAllConnections(); } catch {}
    server.close();
    try { if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb); } catch {}
  }
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
