const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const TEST_PORT = 4397;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const JWT_SECRET = 'fitly-ai-e2e-secret-999';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitly-ai-e2e-'));
const dbPath = path.join(tmpDir, 'db.json');
process.env.FITLITE_DB_PATH = dbPath;
process.env.FITLITE_DISABLE_SUPABASE = '1';
const dbMod = require('./db');

async function api(route, token, method = 'GET', body = null) {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${route}`, opts);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server failed to start within timeout');
}

async function run() {
  const seed = dbMod.readDb();
  const nowIso = new Date().toISOString();

  // Add Free Trial outlet + Starter Paid outlet + Waiter staff
  seed.restaurants.push(
    {
      id: 'R-FREE-1',
      name: 'Free Trial Bistro',
      ownerName: 'Aarav',
      email: 'freebistro@example.com',
      mobile: '9800011122',
      upiId: 'free@okaxis',
      plan: 'FREE',
      status: 'Active',
      trialStartedAt: nowIso,
      trialExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      subscription: { planId: 'FREE', cycle: 'monthly', status: 'Active' },
      tables: [{ id: 1, name: 'Table 1' }],
      menu: [{ id: 'M1', name: 'Paneer Tikka', price: 240 }]
    },
    {
      id: 'R-PAID-1',
      name: 'Royal Heritage Cafe',
      ownerName: 'Vikram',
      email: 'royalcafe@example.com',
      mobile: '9800033344',
      upiId: 'royal@okaxis',
      plan: 'STARTER',
      status: 'Active',
      subscription: {
        planId: 'STARTER',
        cycle: 'monthly',
        status: 'Active',
        activatedAt: nowIso,
        expiresAt: new Date(Date.now() + 30 * 86400000).toISOString()
      },
      tables: [{ id: 1, name: 'Table 1' }, { id: 2, name: 'Table 2' }],
      menu: [{ id: 'M1', name: 'Dal Makhani', price: 290 }]
    }
  );
  seed.staff.push(
    { id: 'OWN-FREE', restId: 'R-FREE-1', name: 'Aarav', email: 'freebistro@example.com', role: 'Owner', status: 'Active' },
    { id: 'WAIT-FREE', restId: 'R-FREE-1', name: 'Raju Waiter', email: 'raju@example.com', role: 'Waiter', status: 'Active' },
    { id: 'OWN-PAID', restId: 'R-PAID-1', name: 'Vikram', email: 'royalcafe@example.com', role: 'Owner', status: 'Active' }
  );
  dbMod.writeDb(seed);

  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      FITLITE_DB_PATH: dbPath,
      FITLITE_DISABLE_SUPABASE: '1',
      WA_DISABLE: '1',
      JWT_SECRET
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrLog = '';
  child.stderr.on('data', d => { stderrLog += d.toString(); });

  try {
    await waitForServer();

    const saToken = jwt.sign({ id: 'sa1', restId: 'PLATFORM', role: 'Superadmin', name: 'Md Shabab Anwar', email: 'admin@fitlite.pro' }, JWT_SECRET, { expiresIn: '1h' });
    const freeOwnerToken = jwt.sign({ id: 'OWN-FREE', restId: 'R-FREE-1', role: 'Owner', name: 'Aarav', email: 'freebistro@example.com' }, JWT_SECRET, { expiresIn: '1h' });
    const freeWaiterToken = jwt.sign({ id: 'WAIT-FREE', restId: 'R-FREE-1', role: 'Waiter', name: 'Raju Waiter', email: 'raju@example.com' }, JWT_SECRET, { expiresIn: '1h' });
    const paidOwnerToken = jwt.sign({ id: 'OWN-PAID', restId: 'R-PAID-1', role: 'Owner', name: 'Vikram', email: 'royalcafe@example.com' }, JWT_SECRET, { expiresIn: '1h' });

    // 1. Prohibited Access Boundaries
    const saRes = await api('/api/fitly-ai/session', saToken);
    assert.strictEqual(saRes.status, 403, 'Superadmin must receive 403 ACCESS_PROHIBITED on Fitly AI widget');
    assert.strictEqual(saRes.json.code, 'ACCESS_PROHIBITED');

    const waiterRes = await api('/api/fitly-ai/message', freeWaiterToken, 'POST', { mode: 'work', text: 'upi update karo' });
    assert.strictEqual(waiterRes.status, 200);
    assert.strictEqual(waiterRes.json.session.mode, 'chat', 'Waiter must be locked out of Work Mode');
    assert.ok(!waiterRes.json.aiMessage.confirmationRequest, 'Waiter cannot trigger confirmation requests');

    const prohibChat = await api('/api/fitly-ai/message', freeOwnerToken, 'POST', { mode: 'chat', text: 'superadmin database all outlets dikhao' });
    assert.strictEqual(prohibChat.status, 200);
    assert.ok(/Access Prohibited|prohibited/i.test(prohibChat.json.aiMessage.text), 'Cross-panel request must return Access Prohibited');

    // 2. Chat Mode Refund Policy & Delay Metadata
    const policyRes = await api('/api/fitly-ai/message', freeOwnerToken, 'POST', { mode: 'chat', text: 'refund policy aur 7 day trial rule samjhao' });
    assert.strictEqual(policyRes.status, 200);
    assert.ok(policyRes.json.aiMessage.text.includes('non-refundable'), 'Should explain v2.0 refund policy');
    assert.ok(policyRes.json.aiMessage.text.includes('3 din'), 'Should explain 3-day cancellation rule');
    assert.ok(policyRes.json.aiMessage.text.includes('7 din'), 'Should explain 7-day free trial auto-erase');
    assert.ok(policyRes.json.thinkingDelayMs >= 1500, 'Should return realistic delay');
    assert.ok(Array.isArray(policyRes.json.thinkingStages) && policyRes.json.thinkingStages.length >= 1);

    // 2b. Natural Chat Mode Q&A (Thanks & Today's Sale & Chat->Work Auto-Switch for "theme change karo")
    const thanksRes = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'chat', text: 'thanks bhai' });
    assert.strictEqual(thanksRes.status, 200);
    assert.ok(thanksRes.json.aiMessage.text.length < 180, 'Small talk must be crisp, not a brochure dump');

    const saleRes = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'chat', text: 'aaj kitni sale hui?' });
    assert.strictEqual(saleRes.status, 200);
    assert.ok(saleRes.json.aiMessage.text.includes('bills'), 'Should report live outlet sales count');

    const chatThemeAsk = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'chat', text: 'theme change karo' });
    assert.strictEqual(chatThemeAsk.status, 200);
    assert.strictEqual(chatThemeAsk.json.session.mode, 'work', 'Chat Mode "theme change karo" must auto-activate Work Mode');
    assert.ok(Array.isArray(chatThemeAsk.json.aiMessage.quickOptions) && chatThemeAsk.json.aiMessage.quickOptions.length >= 4, 'Should show clickable theme quickOptions');

    // Follow up using a fuzzy Hinglish theme typo + reset back to chat check
    const shivajiAsk = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: 'sivaji dark mode' });
    assert.strictEqual(shivajiAsk.status, 200);
    assert.strictEqual(shivajiAsk.json.aiMessage.confirmationRequest?.params?.themeId, 'shivaji');
    assert.strictEqual(shivajiAsk.json.aiMessage.confirmationRequest?.params?.mode, 'dark');
    // Cancel so paidOwner session draft stays clean for subsequent test
    await api('/api/fitly-ai/confirm', paidOwnerToken, 'POST', { confirmationId: shivajiAsk.json.aiMessage.confirmationRequest.id, approved: false });

    // 3. Work Mode Q&A + Permission Confirmation Gate (Profile UPI Edit)
    const upiAsk = await api('/api/fitly-ai/message', freeOwnerToken, 'POST', { mode: 'work', text: 'upi update karo' });
    assert.strictEqual(upiAsk.status, 200);
    assert.ok(!upiAsk.json.aiMessage.confirmationRequest, 'First prompt should ask Q&A value first');

    const upiVal = await api('/api/fitly-ai/message', freeOwnerToken, 'POST', { mode: 'work', text: 'mycafe@okaxis' });
    assert.strictEqual(upiVal.status, 200);
    const req1 = upiVal.json.aiMessage.confirmationRequest;
    assert.ok(req1 && req1.actionType === 'EDIT_PROFILE', 'Should show EDIT_PROFILE confirmationRequest');

    // Ensure DB was NOT changed before confirmation
    let diskDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.strictEqual(diskDb.restaurants.find(r => r.id === 'R-FREE-1').upiId, 'free@okaxis', 'UPI must NOT update before user approval');

    const upiConfirm = await api('/api/fitly-ai/confirm', freeOwnerToken, 'POST', { confirmationId: req1.id, approved: true });
    assert.strictEqual(upiConfirm.status, 200);
    assert.strictEqual(upiConfirm.json.executed, true);
    diskDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.strictEqual(diskDb.restaurants.find(r => r.id === 'R-FREE-1').upiId, 'mycafe@okaxis', 'UPI must update after user confirmation');

    // 4. Paid Theme Change Gate vs Starter Plan
    const freeThemeAsk = await api('/api/fitly-ai/message', freeOwnerToken, 'POST', { mode: 'work', text: 'rajasthan dark theme lagao' });
    assert.strictEqual(freeThemeAsk.status, 200);
    assert.ok(!freeThemeAsk.json.aiMessage.confirmationRequest, 'Free trial must not be given a Paid Theme confirmation');
    assert.ok(/Paid Plan Theme|Starter/i.test(freeThemeAsk.json.aiMessage.text), 'Free trial should be guided to Starter plan');

    const paidThemeAsk = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: 'rajasthan dark theme lagao' });
    assert.ok(paidThemeAsk.json.aiMessage.confirmationRequest?.actionType === 'CHANGE_THEME');
    const paidThemeConf = await api('/api/fitly-ai/confirm', paidOwnerToken, 'POST', { confirmationId: paidThemeAsk.json.aiMessage.confirmationRequest.id, approved: true });
    assert.strictEqual(paidThemeConf.status, 200);
    assert.strictEqual(paidThemeConf.json.clientEffect.type, 'APPLY_THEME');
    assert.strictEqual(paidThemeConf.json.clientEffect.themeId, 'rajasthan');
    assert.strictEqual(paidThemeConf.json.clientEffect.mode, 'dark');

    // 5. Work Mode Staff Creation Multi-Step Q&A -> Confirm -> DB Check
    await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: 'naya staff create karo' });
    await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: 'Ramesh Sharma' });
    await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: 'Cashier' });
    await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: '9876543210' });
    const staffCardRes = await api('/api/fitly-ai/message', paidOwnerToken, 'POST', { mode: 'work', text: '4545' });
    const staffReq = staffCardRes.json.aiMessage.confirmationRequest;
    assert.ok(staffReq && staffReq.actionType === 'CREATE_STAFF', 'Staff multi-step Q&A should yield confirmationRequest');
    const staffExec = await api('/api/fitly-ai/confirm', paidOwnerToken, 'POST', { confirmationId: staffReq.id, approved: true });
    assert.strictEqual(staffExec.status, 200);
    diskDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.ok(diskDb.staff.some(s => s.restId === 'R-PAID-1' && s.name === 'Ramesh Sharma' && s.role === 'Cashier'), 'Created staff must exist in DB');

    // 6. Offline Human Handover -> Auto-Detected Email + Support Ticket
    const offConnect = await api('/api/fitly-ai/connect-team', freeOwnerToken, 'POST', {});
    assert.strictEqual(offConnect.status, 200);
    assert.strictEqual(offConnect.json.mode, 'offline_ticket');
    assert.strictEqual(offConnect.json.detectedEmail, 'freebistro@example.com');

    const ticketRes = await api('/api/fitly-ai/ticket', freeOwnerToken, 'POST', {
      name: 'Aarav',
      email: offConnect.json.detectedEmail,
      description: 'Printer thermal bill width issue on Android tablet'
    });
    assert.strictEqual(ticketRes.status, 201);
    assert.ok(String(ticketRes.json.ticket.id).startsWith('TKT-'));
    assert.strictEqual(ticketRes.json.ticket.email, 'freebistro@example.com');

    // 7. Online Support Team Handover -> Claim ("Team Assigned", NOT "Agent") + Live Reply + Resolve
    const onlineToggle = await api('/api/superadmin/fitly-ai/availability', saToken, 'POST', { online: true });
    assert.strictEqual(onlineToggle.status, 200);
    assert.strictEqual(onlineToggle.json.myOnline, true);

    const liveConnect = await api('/api/fitly-ai/connect-team', paidOwnerToken, 'POST', {});
    assert.strictEqual(liveConnect.status, 200);
    assert.strictEqual(liveConnect.json.mode, 'live_team');
    const paidSessId = liveConnect.json.session.id;

    const overview = await api('/api/superadmin/fitly-ai/overview', saToken);
    assert.strictEqual(overview.status, 200);
    assert.ok(overview.json.sessions.some(s => s.id === paidSessId));
    assert.ok(overview.json.tickets.some(t => t.id === ticketRes.json.ticket.id));

    const claimRes = await api(`/api/superadmin/fitly-ai/sessions/${paidSessId}/claim`, saToken, 'POST', {});
    assert.strictEqual(claimRes.status, 200);
    assert.strictEqual(claimRes.json.session.status, 'team_connected');
    assert.strictEqual(claimRes.json.session.assignedTeamName, 'Md Shabab Anwar');
    const joinedMsg = claimRes.json.session.messages[claimRes.json.session.messages.length - 1];
    assert.ok(joinedMsg.text.includes('Team Assigned'), 'Must display Team Assigned');
    assert.ok(!/agent assigned/i.test(joinedMsg.text), 'Must NEVER use the word Agent');

    const replyRes = await api(`/api/superadmin/fitly-ai/sessions/${paidSessId}/reply`, saToken, 'POST', { text: 'Namaste Vikram ji, main aapki madad ke liye hoon.' });
    assert.strictEqual(replyRes.status, 200);
    assert.strictEqual(replyRes.json.message.sender, 'team');

    const resolveRes = await api(`/api/superadmin/fitly-ai/sessions/${paidSessId}/resolve`, saToken, 'POST', {});
    assert.strictEqual(resolveRes.status, 200);
    assert.strictEqual(resolveRes.json.session.status, 'ai_active');

    console.log('ALL_FITLY_AI_E2E_TESTS_PASSED');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (stderrLog && !stderrLog.includes('DeprecationWarning')) {
      // ignore noisy benign logs unless failure occurs
    }
  }
}

run().catch(err => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
