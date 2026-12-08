// FitLite.Pro — Official 74 Email Templates & Inline-CSS Renderer
// Strictly 74 templates across 7 categories (12 + 13 + 9 + 14 + 11 + 7 + 8 = 74)
// No reseller, staff, payroll, customer order, or storage templates.

const BASE_URL = (process.env.APP_PUBLIC_URL || 'https://pos.getfood.store').replace(/\/+$/, '');
const SUPPORT_PHONE = '+91 7821960307';
const LEGACY_EXPIRED_EMAIL_RE = /^(?:customer|patner|partner|admin|you)@getfood\.store$/i;
const pickActiveEmail = (...vals) => {
  for (const v of vals) {
    const clean = String(v || '').trim();
    if (clean && clean.includes('@') && !LEGACY_EXPIRED_EMAIL_RE.test(clean)) return clean;
  }
  return 'posfitlite.pr@gmail.com';
};
const SUPPORT_EMAIL = pickActiveEmail(process.env.BREVO_SENDER_EMAIL, process.env.CUSTOMER_EMAIL, process.env.PARTNER_EMAIL);
const WELCOME_GUIDE_HTML = `
  <div style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.65;">
    Your workspace for <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) is now live and ready for counter POS billing, kitchen KOTs, and table QR ordering.
  </div>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin:0 0 16px;">
    <div style="font-size:12px;font-weight:800;letter-spacing:0.6px;text-transform:uppercase;color:#b45309;margin:0 0 12px;">
      🚀 Complete New Owner Quick-Start Guide (4 Easy Steps)
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="76" style="vertical-align:top;padding-right:12px;"><img src="${BASE_URL}/step-1-menu.jpg" alt="Setup Menu" width="72" height="54" style="display:block;border-radius:8px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13.5px;font-weight:700;color:#0f172a;margin-bottom:3px;">Step 1: Add Your Menu, Prices &amp; GST Slabs</div>
              <div style="font-size:12.5px;color:#475569;line-height:1.5;">Open <strong>Menu Builder</strong> to add Veg/Non-Veg items, categories, dish images, and select Non-GST, 5%, 12%, or 18% tax. <a href="${BASE_URL}/?go=menu" style="color:#d97706;font-weight:700;text-decoration:none;">Open Menu &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="76" style="vertical-align:top;padding-right:12px;"><img src="${BASE_URL}/format-fine-dine.png" alt="Table QR Ordering" width="72" height="54" style="display:block;border-radius:8px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13.5px;font-weight:700;color:#0f172a;margin-bottom:3px;">Step 2: Print Table QR Codes (Seat 1–4 Separate Billing)</div>
              <div style="font-size:12.5px;color:#475569;line-height:1.5;">Download permanent QRs for every table. Each guest picks their own seat so stranger bills never mix. <a href="${BASE_URL}/?go=tables" style="color:#d97706;font-weight:700;text-decoration:none;">Manage Tables &amp; QR &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="76" style="vertical-align:top;padding-right:12px;"><img src="${BASE_URL}/step-2-billing.jpg" alt="Counter POS & UPI" width="72" height="54" style="display:block;border-radius:8px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13.5px;font-weight:700;color:#0f172a;margin-bottom:3px;">Step 3: Setup Business Profile, UPI QR &amp; Counter POS</div>
              <div style="font-size:12.5px;color:#475569;line-height:1.5;">Add your GSTIN, Address, Logo, and Merchant UPI ID to print scannable UPI QRs on 80mm thermal &amp; WhatsApp bills. <a href="${BASE_URL}/?go=profile" style="color:#d97706;font-weight:700;text-decoration:none;">Complete Profile &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:10px 0 2px;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="76" style="vertical-align:top;padding-right:12px;"><img src="${BASE_URL}/step-3-staff.jpg" alt="Staff & Kitchen KOT" width="72" height="54" style="display:block;border-radius:8px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13.5px;font-weight:700;color:#0f172a;margin-bottom:3px;">Step 4: Add Waiters, Kitchen Chef, Cashier &amp; CA</div>
              <div style="font-size:12.5px;color:#475569;line-height:1.5;">Create role-based MPIN logins for your team and share the Staff App (<a href="${BASE_URL}/staff" style="color:#d97706;font-weight:700;text-decoration:none;">pos.getfood.store/staff</a>) for live KOT &amp; attendance. <a href="${BASE_URL}/?go=staff" style="color:#d97706;font-weight:700;text-decoration:none;">Add Staff &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
    </table>
  </div>
  <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px 14px;font-size:12.5px;color:#78350f;line-height:1.55;">
    <strong>Need 1-on-1 Onboarding Help?</strong> Email <a href="mailto:${SUPPORT_EMAIL}" style="color:#92400e;font-weight:700;">${SUPPORT_EMAIL}</a> or call <strong>${SUPPORT_PHONE}</strong>. Visit our <a href="${BASE_URL}/faq" style="color:#92400e;font-weight:700;">Quick Help &amp; FAQs</a> anytime.
  </div>
`;

const CATEGORIES = [
  { id: 'account', label: '01. Account & Authentication', count: 12 },
  { id: 'subscription', label: '02. Subscription & Plans', count: 13 },
  { id: 'payments', label: '03. Payments & Transactions', count: 9 },
  { id: 'marketing', label: '04. Marketing & Promotional', count: 14 },
  { id: 'maintenance', label: '05. Maintenance & System Alerts', count: 11 },
  { id: 'restaurant', label: '06. Restaurant & Outlet Management', count: 7 },
  { id: 'support', label: '07. Support & Help', count: 8 }
];

function t(id, category, name, icon, active, eventKey, subject, heading, bodyHtml, ctaText, ctaUrl, variables = []) {
  return {
    id,
    category,
    name,
    icon,
    isMarketing: category === 'marketing',
    defaultActive: !!active,
    eventKey: eventKey || null,
    subject,
    heading,
    greeting: 'Hello, {{user_name}}!',
    bodyHtml,
    ctaText,
    ctaUrl,
    variables: Array.from(new Set(['user_name', 'restaurant_name', ...variables]))
  };
}

const OFFICIAL_EMAIL_TEMPLATES = [
  // === 01. ACCOUNT & AUTHENTICATION — 12 TEMPLATES ===
  t('acc_welcome', 'account', 'Welcome Email', '🎉', true, 'AUTH_SIGNUP',
    'Welcome to FitLite.Pro — {{restaurant_name}} Setup & Quick-Start Guide!',
    'Welcome to FitLite.Pro!',
    WELCOME_GUIDE_HTML,
    'Open Your POS Dashboard', `${BASE_URL}/?go=counter`, ['restaurant_id']),
  t('acc_email_verify', 'account', 'Email Verification', '✉️', true, 'AUTH_SEND_CODE',
    'Verify Your Email Address — FitLite.Pro',
    'Verify Your Email Address',
    'Please enter the one-time verification code below to confirm your email address for <strong>{{restaurant_name}}</strong>.<br/><br/><div style="background:#fffbeb;border:1px dashed #f59e0b;border-radius:10px;padding:16px;text-align:center;"><div style="font-size:11px;font-weight:700;letter-spacing:0.8px;color:#b45309;text-transform:uppercase;margin-bottom:6px;">One-Time Verification Code</div><div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#0f172a;font-family:monospace;">{{otp_code}}</div><div style="font-size:11px;color:#78350f;margin-top:6px;">Valid for 10 minutes &middot; Do not share this code with anyone</div></div>',
    'Open FitLite.Pro', `${BASE_URL}/?go=counter`, ['otp_code']),
  t('acc_email_verified', 'account', 'Email Verified Successfully', '✅', true, 'AUTH_EMAIL_VERIFIED',
    'Your Email is Verified — FitLite.Pro',
    'Email Verified Successfully',
    'Thank you! Your email address for <strong>{{restaurant_name}}</strong> has been verified. You now have full access to your FitLite.Pro dashboard and security alerts.',
    'Go to Dashboard', `${BASE_URL}/?go=counter`),
  t('acc_forgot_password', 'account', 'Forgot Password', '🔐', true, 'AUTH_FORGOT_PASSWORD',
    'Password Reset Verification Code — FitLite.Pro',
    'Reset Your Password',
    'We received a request to reset the password for your FitLite.Pro account (<strong>{{restaurant_name}}</strong>). Enter the 6-digit OTP below within 10 minutes:<br/><br/><div style="background:#fffbeb;border:1px dashed #f59e0b;border-radius:10px;padding:16px;text-align:center;"><div style="font-size:11px;font-weight:700;letter-spacing:0.8px;color:#b45309;text-transform:uppercase;margin-bottom:6px;">Password Reset OTP</div><div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#0f172a;font-family:monospace;">{{otp_code}}</div><div style="font-size:11px;color:#78350f;margin-top:6px;">Valid for 10 minutes &middot; Never share this code with anyone</div></div>',
    'Reset Password', `${BASE_URL}/?go=counter`, ['otp_code']),
  t('acc_password_reset', 'account', 'Password Reset Successful', '🛡️', true, 'AUTH_PASSWORD_RESET',
    'Your FitLite.Pro Password Was Reset',
    'Password Reset Successful',
    'Your password for <strong>{{restaurant_name}}</strong> has been successfully reset. For your security, passwords are never shown in emails. If you did not make this change, contact our support team immediately.',
    'Login Now', `${BASE_URL}/?go=counter`),
  t('acc_password_changed', 'account', 'Password Changed', '🔑', true, 'AUTH_PASSWORD_CHANGED',
    'Security Notice: Password Changed on FitLite.Pro',
    'Password Changed',
    'This is a confirmation that the password for your FitLite.Pro account (<strong>{{restaurant_name}}</strong>) was recently updated. If this was not you, please reset your password immediately.',
    'Review Account Security', `${BASE_URL}/?go=profile`),
  t('acc_new_device', 'account', 'New Device Login', '💻', true, 'AUTH_NEW_DEVICE',
    'New Device Login Detected — FitLite.Pro',
    'New Device Login',
    'A new device ({{device_info}}) signed into your <strong>{{restaurant_name}}</strong> account on {{event_time}}. If this was you, no action is needed. Otherwise, revoke the device from Linked Devices.',
    'Manage Linked Devices', `${BASE_URL}/?go=devices`, ['device_info', 'event_time']),
  t('acc_suspicious_login', 'account', 'Suspicious Login Alert', '🚨', false, 'AUTH_SUSPICIOUS_LOGIN',
    'Urgent: Suspicious Login Attempt Detected — FitLite.Pro',
    'Suspicious Login Alert',
    'We detected an unusual sign-in attempt on your <strong>{{restaurant_name}}</strong> account from {{device_info}} at {{event_time}}. Please verify your recent activity and update your password if needed.',
    'Secure Your Account', `${BASE_URL}/?go=devices`, ['device_info', 'event_time']),
  t('acc_suspended', 'account', 'Account Suspended', '⛔', true, 'ACCOUNT_SUSPENDED',
    'Important: Your FitLite.Pro Account Has Been Suspended',
    'Account Suspended',
    'Your FitLite.Pro account for <strong>{{restaurant_name}}</strong> has been temporarily suspended. Reason: <strong>{{reason}}</strong>. Please reach out to our support team to resolve this promptly.',
    'Contact Support', `${BASE_URL}/contact`, ['reason']),
  t('acc_reactivated', 'account', 'Account Reactivated', '🔓', true, 'ACCOUNT_REACTIVATED',
    'Good News: Your FitLite.Pro Account is Active Again',
    'Account Reactivated',
    'Your FitLite.Pro account for <strong>{{restaurant_name}}</strong> has been reactivated. All your menu items, bills, and workspace data are intact and ready to use.',
    'Open Dashboard', `${BASE_URL}/`),
  t('acc_deletion_request', 'account', 'Account Deletion Request', '🗑️', false, 'ACCOUNT_DELETION_REQUEST',
    'Account Deletion Request Received — FitLite.Pro',
    'Account Deletion Request',
    'We have received a request to permanently delete the FitLite.Pro account for <strong>{{restaurant_name}}</strong>. If you did not submit this request, please contact support immediately to cancel it.',
    'Contact Support', `${BASE_URL}/contact`),
  t('acc_deleted', 'account', 'Account Deleted', '👋', false, 'ACCOUNT_DELETED',
    'Your FitLite.Pro Account Has Been Deleted',
    'Account Deleted',
    'Your FitLite.Pro account for <strong>{{restaurant_name}}</strong> has been permanently deleted as requested. Thank you for trying FitLite.Pro — you are always welcome back anytime.',
    'Visit FitLite.Pro', `${BASE_URL}/`),

  // === 02. SUBSCRIPTION & PLANS — 13 TEMPLATES ===
  t('sub_trial_activated', 'subscription', 'Free Trial Activated', '✨', false, 'SUB_TRIAL_ACTIVATED',
    'Your FitLite.Pro Free Trial is Now Active!',
    'Free Trial Activated',
    'Welcome to your free trial of <strong>{{plan_name}}</strong> for <strong>{{restaurant_name}}</strong>! Explore premium POS, QR ordering, and multi-device features until <strong>{{expiry_date}}</strong>.',
    'Explore Premium Features', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date']),
  t('sub_trial_expiring', 'subscription', 'Free Trial Expiring', '⏳', false, 'SUB_TRIAL_EXPIRING',
    'Your FitLite.Pro Free Trial Expires Soon',
    'Free Trial Expiring Soon',
    'Your free trial of <strong>{{plan_name}}</strong> for <strong>{{restaurant_name}}</strong> expires on <strong>{{expiry_date}}</strong>. Upgrade now to keep uninterrupted access to your premium tools.',
    'Upgrade Plan', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date']),
  t('sub_trial_expired', 'subscription', 'Free Trial Expired', '⌛', false, 'SUB_TRIAL_EXPIRED',
    'Your FitLite.Pro Free Trial Has Ended',
    'Free Trial Expired',
    'Your free trial for <strong>{{restaurant_name}}</strong> has ended and your workspace has safely moved to the Free Forever plan with all your data preserved. Upgrade anytime to restore premium features.',
    'View Plans', `${BASE_URL}/?go=plans`, ['plan_name']),
  t('sub_activated', 'subscription', 'Subscription Activated', '🚀', true, 'SUB_ACTIVATED',
    'Subscription Activated: {{plan_name}} Plan — FitLite.Pro',
    'Subscription Activated!',
    'Your <strong>{{plan_name}}</strong> ({{billing_cycle}}) subscription for <strong>{{restaurant_name}}</strong> is now active. All included features and limits have been unlocked immediately.',
    'View My Plan', `${BASE_URL}/?go=plans`, ['plan_name', 'billing_cycle', 'expiry_date']),
  t('sub_renewal_reminder', 'subscription', 'Subscription Renewal Reminder', '🔔', false, 'SUB_RENEWAL_REMINDER',
    'Renewal Reminder: Your {{plan_name}} Plan Renews on {{expiry_date}}',
    'Subscription Renewal Reminder',
    'A friendly reminder that your <strong>{{plan_name}}</strong> subscription for <strong>{{restaurant_name}}</strong> is due for renewal on <strong>{{expiry_date}}</strong>. Renew early to avoid any interruption.',
    'Renew Subscription', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date', 'amount']),
  t('sub_renewed', 'subscription', 'Subscription Renewed', '🔄', false, 'SUB_RENEWED',
    'Subscription Renewed: {{plan_name}} — FitLite.Pro',
    'Subscription Renewed!',
    'Thank you! Your <strong>{{plan_name}}</strong> subscription for <strong>{{restaurant_name}}</strong> has been renewed through <strong>{{expiry_date}}</strong>.',
    'View Billing', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date', 'amount']),
  t('sub_expired', 'subscription', 'Subscription Expired', '⚠️', false, 'SUB_EXPIRED',
    'Action Required: Your {{plan_name}} Subscription Has Expired',
    'Subscription Expired',
    'Your <strong>{{plan_name}}</strong> subscription for <strong>{{restaurant_name}}</strong> expired on <strong>{{expiry_date}}</strong>. Your data is safe — renew now to restore all paid plan features.',
    'Renew Now', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date']),
  t('sub_upgraded', 'subscription', 'Plan Upgraded', '⬆️', true, 'SUB_UPGRADED',
    'Plan Upgraded to {{plan_name}} — FitLite.Pro',
    'Plan Upgraded Successfully!',
    'Congratulations! <strong>{{restaurant_name}}</strong> has been upgraded to the <strong>{{plan_name}}</strong> plan. Your expanded limits and features are live right now.',
    'View Upgraded Plan', `${BASE_URL}/?go=plans`, ['plan_name', 'billing_cycle']),
  t('sub_downgraded', 'subscription', 'Plan Downgraded', '⬇️', true, 'SUB_DOWNGRADED',
    'Plan Updated to {{plan_name}} — FitLite.Pro',
    'Plan Downgraded',
    'Your subscription for <strong>{{restaurant_name}}</strong> has been changed to the <strong>{{plan_name}}</strong> plan. All existing bills and menu records remain safely stored.',
    'View Plan Details', `${BASE_URL}/?go=plans`, ['plan_name']),
  t('sub_cancelled', 'subscription', 'Subscription Cancelled', '📋', true, 'SUB_CANCELLED',
    'Subscription Cancellation Confirmed — FitLite.Pro',
    'Subscription Cancelled',
    'Your <strong>{{plan_name}}</strong> subscription for <strong>{{restaurant_name}}</strong> has been set to cancel at the end of your current billing period (<strong>{{expiry_date}}</strong>). You can reactivate anytime.',
    'Manage Subscription', `${BASE_URL}/?go=plans`, ['plan_name', 'expiry_date']),
  t('sub_addon_purchased', 'subscription', 'Add-on Purchase Successful', '🧩', false, 'SUB_ADDON_PURCHASED',
    'Add-on Activated: {{addon_name}} — FitLite.Pro',
    'Add-on Purchase Successful!',
    'Your add-on <strong>{{addon_name}}</strong> for <strong>{{restaurant_name}}</strong> has been activated and added to your workspace capacity.',
    'View Plans & Add-ons', `${BASE_URL}/?go=plans`, ['addon_name', 'amount']),
  t('sub_usage_warning', 'subscription', 'Usage Limit Warning', '📊', false, 'SUB_USAGE_WARNING',
    'Heads Up: You Are Approaching Your {{plan_name}} Plan Limit',
    'Usage Limit Warning',
    '<strong>{{restaurant_name}}</strong> has reached <strong>{{usage_percent}}%</strong> of its monthly limit on the <strong>{{plan_name}}</strong> plan. Upgrade anytime for higher capacity.',
    'Upgrade Plan', `${BASE_URL}/?go=plans`, ['plan_name', 'usage_percent']),
  t('sub_usage_reached', 'subscription', 'Usage Limit Reached', '🚦', false, 'SUB_USAGE_REACHED',
    'Monthly Limit Reached on {{plan_name}} — FitLite.Pro',
    'Usage Limit Reached',
    '<strong>{{restaurant_name}}</strong> has reached 100% of its monthly quota on the <strong>{{plan_name}}</strong> plan. Upgrade your plan now to continue uninterrupted service.',
    'Upgrade Now', `${BASE_URL}/?go=plans`, ['plan_name']),

  // === 03. PAYMENTS & TRANSACTIONS — 9 TEMPLATES ===
  t('pay_success', 'payments', 'Payment Successful', '💳', true, 'PAYMENT_SUCCESS',
    'Payment Received (₹{{amount}}) — FitLite.Pro',
    'Payment Successful!',
    'We have received your payment of <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong> — <strong>{{plan_name}}</strong> plan.',
    'View Billing History', `${BASE_URL}/?go=plans`, ['amount', 'transaction_id', 'plan_name']),
  t('pay_failed', 'payments', 'Payment Failed', '❌', true, 'PAYMENT_FAILED',
    'Payment Could Not Be Verified — FitLite.Pro',
    'Payment Failed',
    'Your payment attempt of <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong> could not be completed. Reason: {{reason}}.',
    'Retry Payment', `${BASE_URL}/?go=plans`, ['amount', 'transaction_id', 'reason']),
  t('pay_pending', 'payments', 'Payment Pending', '🕒', true, 'PAYMENT_PENDING',
    'Payment Under Verification (₹{{amount}}) — FitLite.Pro',
    'Payment Pending Verification',
    'Your payment submission of <strong>₹{{amount}}</strong> (UTR/Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong> is currently being verified. We will notify you once approved.',
    'Check Payment Status', `${BASE_URL}/?go=plans`, ['amount', 'transaction_id']),
  t('pay_invoice', 'payments', 'Payment Invoice', '🧾', false, 'PAYMENT_INVOICE',
    'Invoice {{invoice_id}} for {{restaurant_name}} — FitLite.Pro',
    'Your FitLite.Pro Invoice',
    'Your invoice <strong>{{invoice_id}}</strong> for <strong>₹{{amount}}</strong> ({{plan_name}} — {{billing_cycle}}) is ready in your FitLite.Pro Billing &amp; Subscription section.',
    'View Invoice', `${BASE_URL}/?go=plans`, ['invoice_id', 'amount', 'plan_name', 'billing_cycle']),
  t('pay_receipt', 'payments', 'Payment Receipt', '📄', true, 'PAYMENT_RECEIPT',
    'Payment Receipt {{invoice_id}} (₹{{amount}}) — FitLite.Pro',
    'Payment Receipt',
    'Thank you for your payment! Receipt <strong>{{invoice_id}}</strong> for <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) has been generated for <strong>{{restaurant_name}}</strong>.',
    'Download Receipt', `${BASE_URL}/?go=plans`, ['invoice_id', 'amount', 'transaction_id']),
  t('pay_refund_requested', 'payments', 'Refund Requested', '📩', false, 'REFUND_REQUESTED',
    'Refund Request Received ({{transaction_id}}) — FitLite.Pro',
    'Refund Request Received',
    'We have received your refund request for <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong>. Our billing team will review it within 2 business days.',
    'View Refund Policy', `${BASE_URL}/refund-policy`, ['amount', 'transaction_id']),
  t('pay_refund_approved', 'payments', 'Refund Approved', '👍', false, 'REFUND_APPROVED',
    'Refund Approved (₹{{amount}}) — FitLite.Pro',
    'Refund Approved',
    'Your refund of <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong> has been approved and queued for transfer to your original payment method.',
    'View Billing Status', `${BASE_URL}/?go=plans`, ['amount', 'transaction_id']),
  t('pay_refund_rejected', 'payments', 'Refund Rejected', '🚫', false, 'REFUND_REJECTED',
    'Update on Your Refund Request ({{transaction_id}}) — FitLite.Pro',
    'Refund Request Declined',
    'After reviewing your refund request (Ref: <strong>{{transaction_id}}</strong>), we are unable to approve it per our Refund &amp; Cancellation Policy. Note: {{reason}}.',
    'Contact Billing Support', `${BASE_URL}/?go=support`, ['transaction_id', 'reason']),
  t('pay_refund_completed', 'payments', 'Refund Completed', '💚', false, 'REFUND_COMPLETED',
    'Refund Processed (₹{{amount}}) — FitLite.Pro',
    'Refund Completed',
    'Your refund of <strong>₹{{amount}}</strong> (Ref: <strong>{{transaction_id}}</strong>) for <strong>{{restaurant_name}}</strong> has been processed. Please allow 5–7 business days to reflect in your bank statement.',
    'View Billing History', `${BASE_URL}/?go=plans`, ['amount', 'transaction_id']),

  // === 04. MARKETING & PROMOTIONAL — 14 TEMPLATES ===
  t('mkt_promo_offer', 'marketing', 'Promotional Offer', '🎁', true, 'MKT_PROMO_OFFER',
    'Exclusive Offer for {{restaurant_name}} — Save with FitLite.Pro!',
    'Exclusive Promotional Offer!',
    'Upgrade <strong>{{restaurant_name}}</strong> today and enjoy <strong>{{discount_label}}</strong> on the <strong>{{plan_name}}</strong> plan using code <strong>{{offer_code}}</strong>.',
    'Claim Offer Now', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_festival_offer', 'marketing', 'Festival Offer', '🪔', true, 'MKT_FESTIVAL_OFFER',
    'Festive Special: {{discount_label}} OFF FitLite.Pro!',
    'Festive Special Offer!',
    'Celebrate this festive season with <strong>{{discount_label}}</strong> on FitLite.Pro <strong>{{plan_name}}</strong>! Apply code <strong>{{offer_code}}</strong> before <strong>{{valid_until}}</strong>.',
    'Claim Festive Offer', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_coupon_offer', 'marketing', 'Coupon Offer', '🎟️', true, 'MKT_COUPON_OFFER',
    'Your Exclusive Coupon Code {{offer_code}} — FitLite.Pro',
    'Special Coupon Unlocked!',
    'Here is a special coupon for <strong>{{restaurant_name}}</strong>: use <strong>{{offer_code}}</strong> at checkout to get <strong>{{discount_label}}</strong> on your next upgrade.',
    'Apply Coupon Now', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_special_discount', 'marketing', 'Special Discount', '🏷️', true, 'MKT_SPECIAL_DISCOUNT',
    'Limited-Time Discount: Save {{discount_label}} on FitLite.Pro',
    'Special Partner Discount!',
    'As a valued FitLite.Pro partner, <strong>{{restaurant_name}}</strong> qualifies for <strong>{{discount_label}}</strong> off the <strong>{{plan_name}}</strong> plan. Offer valid until <strong>{{valid_until}}</strong>.',
    'Unlock Discount', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_plan_upgrade_offer', 'marketing', 'Plan Upgrade Offer', '⚡', true, 'MKT_PLAN_UPGRADE_OFFER',
    'Upgrade {{restaurant_name}} to {{plan_name}} & Save {{discount_label}}',
    'Ready to Unlock More?',
    'Grow faster with custom branding, online store ordering, and multi-device POS. Upgrade <strong>{{restaurant_name}}</strong> to <strong>{{plan_name}}</strong> with code <strong>{{offer_code}}</strong>.',
    'Upgrade with Discount', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_festival_greetings', 'marketing', 'Festival Greetings', '✨', true, 'MKT_FESTIVAL_GREETINGS',
    'Warm Festive Wishes from the FitLite.Pro Team!',
    'Happy Festive Season!',
    'Wishing you, your family, and everyone at <strong>{{restaurant_name}}</strong> a joyful, prosperous, and busy festive season! Thank you for letting FitLite.Pro power your hospitality.',
    'Open Dashboard', `${BASE_URL}/?go=counter`),
  t('mkt_anniversary', 'marketing', 'Anniversary Greetings', '🎂', true, 'MKT_ANNIVERSARY',
    'Happy Anniversary with FitLite.Pro, {{restaurant_name}}!',
    'Celebrating Your Milestone!',
    'Thank you for being a trusted FitLite.Pro partner! We are proud to support <strong>{{restaurant_name}}</strong> and look forward to helping you serve even more happy guests this year.',
    'Visit Your Dashboard', `${BASE_URL}/?go=counter`),
  t('mkt_offer_expiring', 'marketing', 'Offer Expiring Soon', '⏰', true, 'MKT_OFFER_EXPIRING',
    'Last Chance: Offer {{offer_code}} Expires on {{valid_until}}!',
    'Your Offer is Expiring Soon!',
    'Do not miss out! Your exclusive <strong>{{discount_label}}</strong> offer (code <strong>{{offer_code}}</strong>) for <strong>{{restaurant_name}}</strong> ends on <strong>{{valid_until}}</strong>.',
    'Claim Before It Ends', `${BASE_URL}/?go=plans&claimOffer={{offer_code}}&plan={{plan_name}}&cycle={{billing_cycle}}`, ['offer_code', 'discount_label', 'plan_name', 'billing_cycle', 'valid_until']),
  t('mkt_partner_meeting', 'marketing', 'Partner Meeting Invitation', '🤝', true, 'MKT_PARTNER_MEETING',
    'You Are Invited: FitLite.Pro Partner Session',
    'Partner Meeting Invitation',
    'We would love to invite <strong>{{restaurant_name}}</strong> to our upcoming FitLite.Pro Partner Session on <strong>{{event_time}}</strong> to preview new features and share feedback.',
    'Confirm Attendance', `${BASE_URL}/contact`, ['event_time']),
  t('mkt_upcoming_version', 'marketing', 'Upcoming Version Alert', '🔭', true, 'MKT_UPCOMING_VERSION',
    'Coming Soon: FitLite.Pro {{version_name}}!',
    'Upcoming Version Alert',
    'Get ready! FitLite.Pro <strong>{{version_name}}</strong> is launching soon with faster billing performance, UI enhancements, and new hospitality controls.',
    'Preview What is New', `${BASE_URL}/`, ['version_name']),
  t('mkt_new_version', 'marketing', 'New Version Released', '🚀', true, 'MKT_NEW_VERSION',
    'Now Live: FitLite.Pro {{version_name}} Released!',
    'New Version Released!',
    'FitLite.Pro <strong>{{version_name}}</strong> is now available for <strong>{{restaurant_name}}</strong>! Open your dashboard to explore the latest improvements.',
    'Open Updated POS', `${BASE_URL}/`, ['version_name']),
  t('mkt_new_feature', 'marketing', 'New Feature Announcement', '🌟', true, 'MKT_NEW_FEATURE',
    'New Feature Live on FitLite.Pro: {{feature_name}}',
    'New Feature Announcement!',
    'We just launched <strong>{{feature_name}}</strong> on FitLite.Pro to make daily operations even smoother for <strong>{{restaurant_name}}</strong>. Try it inside your dashboard today.',
    'Try New Feature', `${BASE_URL}/`, ['feature_name']),
  t('mkt_important_announcement', 'marketing', 'Important Announcement', '📢', true, 'MKT_IMPORTANT_ANNOUNCEMENT',
    'Important Platform Announcement — FitLite.Pro',
    'Important Announcement',
    '{{announcement_body}}',
    'Open FitLite.Pro', `${BASE_URL}/`, ['announcement_body']),
  t('mkt_newsletter', 'marketing', 'Newsletter', '📰', true, 'MKT_NEWSLETTER',
    'FitLite.Pro Monthly Digest — Tips & Product Updates',
    'FitLite.Pro Partner Newsletter',
    'Catch up on this month\'s top hospitality growth tips, product enhancements, and upcoming features crafted for <strong>{{restaurant_name}}</strong>.',
    'Read More on FitLite.Pro', `${BASE_URL}/`),

  // === 05. MAINTENANCE & SYSTEM ALERTS — 11 TEMPLATES ===
  t('mnt_scheduled', 'maintenance', 'Scheduled Maintenance', '🛠️', true, 'MAINT_SCHEDULED',
    'Scheduled Maintenance Notice — FitLite.Pro',
    'Scheduled Maintenance',
    'Planned maintenance is scheduled for <strong>{{maintenance_window}}</strong>. Please settle open counter bills before the window begins. Your data remains completely safe.',
    'Check Dashboard', `${BASE_URL}/`, ['maintenance_window', 'subject']),
  t('mnt_reminder', 'maintenance', 'Maintenance Reminder', '⏰', false, 'MAINT_REMINDER',
    'Reminder: FitLite.Pro Maintenance Starts Soon',
    'Maintenance Reminder',
    'This is a reminder that scheduled FitLite.Pro maintenance will begin shortly (<strong>{{maintenance_window}}</strong>). Please save any open work.',
    'Open Dashboard', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_started', 'maintenance', 'Maintenance Started', '🔧', true, 'MAINT_STARTED',
    'Maintenance In Progress — FitLite.Pro',
    'Maintenance Has Started',
    'Scheduled maintenance (<strong>{{maintenance_window}}</strong>) is now underway. Our engineers are applying updates and will notify you as soon as service completes.',
    'Visit Status', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_extended', 'maintenance', 'Maintenance Extended', '⏱️', false, 'MAINT_EXTENDED',
    'Update: Maintenance Window Extended — FitLite.Pro',
    'Maintenance Extended',
    'Our ongoing maintenance window has been extended to <strong>{{maintenance_window}}</strong> to ensure a smooth rollout. Thank you for your patience.',
    'Open Dashboard', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_rescheduled', 'maintenance', 'Maintenance Rescheduled', '📅', false, 'MAINT_RESCHEDULED',
    'Maintenance Rescheduled to {{maintenance_window}} — FitLite.Pro',
    'Maintenance Rescheduled',
    'Our previously announced maintenance has been rescheduled to <strong>{{maintenance_window}}</strong>. No interruption will occur during the earlier window.',
    'View Dashboard', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_cancelled', 'maintenance', 'Maintenance Cancelled', '✅', true, 'MAINT_CANCELLED',
    'Maintenance Cancelled — Normal Operations Continue',
    'Maintenance Cancelled',
    'The scheduled maintenance window (<strong>{{maintenance_window}}</strong>) has been cancelled. FitLite.Pro continues operating normally with zero downtime.',
    'Open Dashboard', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_completed', 'maintenance', 'Maintenance Completed', '🎉', true, 'MAINT_COMPLETED',
    'Maintenance Completed — FitLite.Pro is Fully Operational',
    'Maintenance Completed!',
    'Scheduled maintenance has been completed successfully. All FitLite.Pro services for <strong>{{restaurant_name}}</strong> are fully operational.',
    'Open FitLite.Pro', `${BASE_URL}/`, ['maintenance_window']),
  t('mnt_emergency', 'maintenance', 'Emergency Maintenance', '🚨', false, 'MAINT_EMERGENCY',
    'Urgent: Emergency Maintenance Notice — FitLite.Pro',
    'Emergency Maintenance',
    'We are performing urgent emergency maintenance (<strong>{{maintenance_window}}</strong>) to protect platform stability. We apologize for the short notice and will update you shortly.',
    'Contact Support', `${BASE_URL}/contact`, ['maintenance_window']),
  t('mnt_interruption', 'maintenance', 'Service Interruption', '⚠️', false, 'SERVICE_INTERRUPTION',
    'Service Interruption Notice — FitLite.Pro',
    'Service Interruption',
    'Some outlets may currently experience brief slowness or connectivity issues. Our engineering team is actively resolving this as top priority.',
    'Contact Support', `${BASE_URL}/contact`),
  t('mnt_restored', 'maintenance', 'Service Restored', '💚', false, 'SERVICE_RESTORED',
    'Resolved: FitLite.Pro Services Fully Restored',
    'Service Restored',
    'The temporary service interruption has been fully resolved and all FitLite.Pro POS and cloud sync systems are operating normally.',
    'Open Dashboard', `${BASE_URL}/`),
  t('mnt_security_alert', 'maintenance', 'Security Alert', '🛡️', false, 'SECURITY_ALERT',
    'Important Security Alert — FitLite.Pro',
    'Platform Security Alert',
    'We are sharing an important security notice for <strong>{{restaurant_name}}</strong>: {{reason}}. Please review your account security settings.',
    'Review Security', `${BASE_URL}/`, ['reason']),

  // === 06. RESTAURANT & OUTLET MANAGEMENT — 7 TEMPLATES ===
  t('rest_account_created', 'restaurant', 'Restaurant Account Created', '🏪', true, 'REST_ACCOUNT_CREATED',
    'Restaurant Workspace Created: {{restaurant_name}} — FitLite.Pro',
    'Restaurant Account Created!',
    'Your restaurant workspace <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) has been created on FitLite.Pro. Sign in with your registered email to start configuring your menu and tables.',
    'Open Restaurant POS', `${BASE_URL}/`, ['restaurant_id']),
  t('rest_setup_completed', 'restaurant', 'Restaurant Setup Completed', '🎊', true, 'REST_SETUP_COMPLETED',
    'Setup Complete: {{restaurant_name}} is Ready to Bill!',
    'Restaurant Setup Completed!',
    'Awesome! <strong>{{restaurant_name}}</strong> is now configured and ready for live counter billing, KOT printing, and table management.',
    'Start Billing Now', `${BASE_URL}/`, ['restaurant_id']),
  t('rest_new_outlet', 'restaurant', 'New Outlet Created', '🏬', true, 'REST_OUTLET_CREATED',
    'New Outlet Onboarded: {{restaurant_name}} — FitLite.Pro Guide',
    'New Outlet Ready — Quick-Start Guide!',
    `<div style="margin:0 0 12px;color:#334155;font-size:14px;">Outlet <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) is active on the <strong>{{plan_name}}</strong> plan.</div>${WELCOME_GUIDE_HTML}`,
    'Open Outlet Dashboard', `${BASE_URL}/?go=counter`, ['restaurant_id', 'plan_name']),
  t('rest_outlet_suspended', 'restaurant', 'Outlet Suspended', '⛔', true, 'REST_OUTLET_SUSPENDED',
    'Outlet Suspended: {{restaurant_name}} — FitLite.Pro',
    'Outlet Suspended',
    'The outlet <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) has been temporarily suspended. Please contact our partner support team for assistance.',
    'Contact Support', `${BASE_URL}/contact`, ['restaurant_id']),
  t('rest_outlet_reactivated', 'restaurant', 'Outlet Reactivated', '✅', true, 'REST_OUTLET_REACTIVATED',
    'Outlet Reactivated: {{restaurant_name}} — FitLite.Pro',
    'Outlet Reactivated!',
    'Good news! Your outlet <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) is active again and ready for live POS operations.',
    'Open POS Dashboard', `${BASE_URL}/`, ['restaurant_id']),
  t('rest_profile_updated', 'restaurant', 'Restaurant Profile Updated', '📝', true, 'REST_PROFILE_UPDATED',
    'Profile Updated for {{restaurant_name}} — FitLite.Pro',
    'Restaurant Profile Updated',
    'Your business profile details (name, GSTIN, address, or UPI settings) for <strong>{{restaurant_name}}</strong> have been saved and synced to the cloud.',
    'View Settings', `${BASE_URL}/?go=profile`),
  t('rest_online_store_activated', 'restaurant', 'Online Store Activated', '🌐', true, 'REST_ONLINE_STORE_ACTIVATED',
    'Your Online Store is Live — {{restaurant_name}}!',
    'Online Store Activated!',
    'Congratulations! The online ordering storefront for <strong>{{restaurant_name}}</strong> is now live at <strong>{{store_url}}</strong>. Share your link with customers to accept direct commission-free orders.',
    'Manage Online Store', `${BASE_URL}/?go=online_store`, ['store_url']),

  // === 07. SUPPORT & HELP — 8 TEMPLATES ===
  t('sup_ticket_created', 'support', 'Support Ticket Created', '🎫', true, 'SUPPORT_TICKET_CREATED',
    'Support Ticket Received ({{ticket_id}}) — FitLite.Pro',
    'Support Ticket Created',
    'We have received your support request <strong>{{ticket_id}}</strong> regarding <strong>{{ticket_subject}}</strong>. Our support team will respond as soon as possible.',
    'View Support Ticket', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id', 'ticket_subject']),
  t('sup_ticket_assigned', 'support', 'Support Ticket Assigned', '👤', false, 'SUPPORT_TICKET_ASSIGNED',
    'Your Ticket {{ticket_id}} Has Been Assigned — FitLite.Pro',
    'Support Ticket Assigned',
    'Your support ticket <strong>{{ticket_id}}</strong> ({{ticket_subject}}) has been assigned to a FitLite.Pro specialist who is reviewing your request.',
    'Track Ticket', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id', 'ticket_subject']),
  t('sup_team_reply', 'support', 'Support Team Reply', '💬', true, 'SUPPORT_TEAM_REPLY',
    'New Reply on Ticket {{ticket_id}} — FitLite.Pro Support',
    'Support Team Replied',
    'Our support team posted a new reply on ticket <strong>{{ticket_id}}</strong>:<br/><br/><div style="background:#f8fafc;border-left:3px solid #f59e0b;padding:12px 14px;border-radius:6px;color:#334155;">{{reply_message}}</div>',
    'Reply in Dashboard', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id', 'reply_message']),
  t('sup_more_info', 'support', 'Additional Information Required', '❓', false, 'SUPPORT_MORE_INFO',
    'Action Needed on Ticket {{ticket_id}} — FitLite.Pro',
    'Additional Information Required',
    'To resolve your ticket <strong>{{ticket_id}}</strong> quickly, our team needs a little more detail: {{reply_message}}',
    'Respond to Ticket', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id', 'reply_message']),
  t('sup_ticket_resolved', 'support', 'Support Ticket Resolved', '✅', true, 'SUPPORT_TICKET_RESOLVED',
    'Ticket Resolved ({{ticket_id}}) — FitLite.Pro Support',
    'Support Ticket Resolved',
    'Your support ticket <strong>{{ticket_id}}</strong> ({{ticket_subject}}) has been marked as <strong>Resolved</strong>. If you still need help, simply reopen it from your dashboard.',
    'View Ticket', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id', 'ticket_subject']),
  t('sup_ticket_closed', 'support', 'Support Ticket Closed', '🔒', true, 'SUPPORT_TICKET_CLOSED',
    'Ticket Closed ({{ticket_id}}) — FitLite.Pro Support',
    'Support Ticket Closed',
    'Your support ticket <strong>{{ticket_id}}</strong> has been closed. Thank you for reaching out to FitLite.Pro Support.',
    'Open Support Desk', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id']),
  t('sup_ticket_reopened', 'support', 'Support Ticket Reopened', '🔓', true, 'SUPPORT_TICKET_REOPENED',
    'Ticket Reopened ({{ticket_id}}) — FitLite.Pro Support',
    'Support Ticket Reopened',
    'Your support ticket <strong>{{ticket_id}}</strong> has been reopened and our team has been notified to assist you further.',
    'View Ticket', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id']),
  t('sup_feedback_request', 'support', 'Customer Feedback Request', '⭐', false, 'SUPPORT_FEEDBACK_REQUEST',
    'How Did We Do on Ticket {{ticket_id}}? — FitLite.Pro',
    'Share Your Feedback',
    'We recently resolved your ticket <strong>{{ticket_id}}</strong>. We would love to hear how your experience was so we can continue improving FitLite.Pro Support.',
    'Share Feedback', `${BASE_URL}/?go=support&ticket={{ticket_id}}`, ['ticket_id'])
];

const ESSENTIAL_TEMPLATE_IDS = new Set([
  'acc_email_verify',
  'acc_forgot_password',
  'acc_password_reset',
  'acc_password_changed',
  'acc_suspended',
  'acc_reactivated'
]);

function escapeHtmlEmailVar(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Sanitize dynamic variables — NEVER expose passwords, MPINs, tokens, or secrets
const BLOCKED_VAR_KEYS = /pass|mpin|pin|secret|token|jwt|auth/i;
function interpolateText(str, vars = {}, escapeValues = true) {
  return String(str || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    if (BLOCKED_VAR_KEYS.test(key)) return '[REDACTED]';
    const val = vars[key];
    if (val === undefined || val === null || String(val).trim() === '') return '';
    return escapeValues ? escapeHtmlEmailVar(val) : String(val);
  });
}

function getCorporateEmailMeta(tpl) {
  const cat = String(tpl?.category || '').toLowerCase();
  const id = String(tpl?.id || '').toLowerCase();
  if (id === 'acc_welcome' || id === 'rest_new_outlet') {
    return {
      badge: 'PARTNER ONBOARDING',
      disclaimerTitle: 'Onboarding & Confidentiality Notice',
      disclaimerText: `This onboarding guide is intended for the registered business owner of FitLite.Pro. Need assistance? Contact ${SUPPORT_EMAIL}. Keep your account credentials confidential.`
    };
  }
  if (cat === 'account') {
    return {
      badge: 'SECURITY & ACCOUNT',
      disclaimerTitle: 'Security Disclaimer',
      disclaimerText: 'FitLite.Pro will never ask you for your OTP, password, MPIN, banking PIN, or UPI PIN via phone, email, or WhatsApp. Never share this verification code or security alert with anyone.'
    };
  }
  if (cat === 'subscription' || cat === 'payments') {
    return {
      badge: 'BILLING & SUBSCRIPTION',
      disclaimerTitle: 'Billing & Tax Disclaimer',
      disclaimerText: 'This is a system-generated transaction and subscription notification from FitLite.Pro valid without a physical signature. All plan renewals, taxes, and refunds are governed by our Terms & Conditions and Refund Policy.'
    };
  }
  if (cat === 'marketing') {
    return {
      badge: 'PARTNER OFFER',
      disclaimerTitle: 'Promotional Offer Disclaimer',
      disclaimerText: 'Promotional discounts are valid only until the specified expiry date or redemption limit on eligible plans when the stated coupon code is applied at checkout, and cannot be combined with other offers unless stated.'
    };
  }
  if (cat === 'maintenance') {
    return {
      badge: 'SYSTEM ADVISORY',
      disclaimerTitle: 'Service Window Disclaimer',
      disclaimerText: 'Maintenance timelines are stated in IST and may complete earlier or require brief extensions to preserve cloud database integrity. All outlet billing records remain encrypted and backed up.'
    };
  }
  return {
    badge: cat === 'support' ? 'PARTNER SUPPORT' : 'OFFICIAL NOTICE',
    disclaimerTitle: 'Confidentiality Disclaimer',
    disclaimerText: `This automated communication from FitLite.Pro is intended solely for the authorized recipient. If received in error, please delete this message and notify ${SUPPORT_EMAIL}.`
  };
}

function renderOfficialEmailHtml(tpl, vars = {}, extra = {}) {
  const safeVars = {
    user_name: vars.user_name || 'Partner',
    restaurant_name: vars.restaurant_name || 'Your Restaurant',
    restaurant_id: vars.restaurant_id || 'FL-101',
    plan_name: vars.plan_name || 'GROWTH',
    billing_cycle: vars.billing_cycle || 'monthly',
    amount: vars.amount || '499',
    transaction_id: vars.transaction_id || 'TXN-0001',
    invoice_id: vars.invoice_id || 'INV-1001',
    otp_code: vars.otp_code || '482910',
    offer_code: vars.offer_code || 'FITLITE25',
    discount_label: vars.discount_label || '25% OFF',
    valid_until: vars.valid_until || '31 Dec 2026',
    expiry_date: vars.expiry_date || '31 Dec 2026',
    ticket_id: vars.ticket_id || 'SUP-1001',
    ticket_subject: vars.ticket_subject || 'Support Inquiry',
    reply_message: vars.reply_message || 'Our team has updated your request.',
    maintenance_window: vars.maintenance_window || 'Tonight 2:00 AM – 3:00 AM IST',
    device_info: vars.device_info || 'Chrome on Desktop',
    event_time: vars.event_time || new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    reason: vars.reason || 'Policy or billing verification',
    addon_name: vars.addon_name || 'Extra Tables Pack',
    usage_percent: vars.usage_percent || '85',
    version_name: vars.version_name || 'v2.2.0',
    feature_name: vars.feature_name || 'Cloud Sync & Live POS',
    announcement_body: vars.announcement_body || 'We have an important update for your FitLite.Pro workspace.',
    store_url: vars.store_url || `${BASE_URL}/store`,
    ...vars
  };

  const subject = interpolateText(tpl.subject, safeVars, false);
  const heading = interpolateText(tpl.heading || tpl.name, safeVars, true);
  const greeting = interpolateText(tpl.greeting || 'Hello, {{user_name}}!', safeVars, true);
  const bodyHtml = interpolateText(tpl.bodyHtml || '', safeVars, true);
  const ctaText = interpolateText(tpl.ctaText || '', safeVars, true);
  const ctaUrl = interpolateText(tpl.ctaUrl || BASE_URL, {
    ...safeVars,
    offer_code: encodeURIComponent(String(safeVars.offer_code || '')),
    plan_name: encodeURIComponent(String(safeVars.plan_name || '')),
    billing_cycle: encodeURIComponent(String(safeVars.billing_cycle || 'monthly')),
    ticket_id: encodeURIComponent(String(safeVars.ticket_id || ''))
  }, false);

  const unsubHref = extra.unsubscribeUrl || safeVars.unsubscribe_url || '';
  const prefHref = extra.preferencesUrl || safeVars.preferences_url || '';
  const prefLinks = [];
  if (prefHref) prefLinks.push(`<a href="${escapeHtmlEmailVar(prefHref)}" style="color:#475569;text-decoration:underline;font-weight:600;">Manage Email Preferences</a>`);
  if (tpl.isMarketing && unsubHref) prefLinks.push(`<a href="${escapeHtmlEmailVar(unsubHref)}" style="color:#64748b;text-decoration:underline;">Unsubscribe</a>`);
  const unsubscribeRow = prefLinks.length
    ? `<p style="margin:10px 0 0;font-size:11px;color:#64748b;">${tpl.isMarketing ? 'Receiving promotional emails from FitLite.Pro' : 'Email updates from FitLite.Pro'} &middot; ${prefLinks.join(' &middot; ')}</p>`
    : '';

  const details = Array.isArray(extra.details) && extra.details.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin:0 0 18px;">
        ${extra.details.map(([k, v]) => `<tr><td style="padding:9px 14px;font-size:12px;color:#64748b;font-weight:600;border-bottom:1px solid #e2e8f0;width:38%;">${escapeHtmlEmailVar(k)}</td><td style="padding:9px 14px;font-size:13px;color:#0f172a;font-weight:700;border-bottom:1px solid #e2e8f0;">${escapeHtmlEmailVar(v)}</td></tr>`).join('')}
      </table>`
    : '';
  const codeAlreadyInBody = Boolean(extra.codeBox && bodyHtml.includes(escapeHtmlEmailVar(extra.codeBox)));
  const codeBoxHtml = (extra.codeBox && !codeAlreadyInBody)
    ? `<div style="margin:0 0 18px;padding:16px;background:#fffbeb;border:1px dashed #f59e0b;border-radius:10px;text-align:center;">
        ${extra.codeLabel ? `<div style="font-size:11px;color:#b45309;font-weight:700;letter-spacing:0.8px;margin-bottom:5px;text-transform:uppercase;">${escapeHtmlEmailVar(extra.codeLabel)}</div>` : ''}
        <div style="font-size:24px;font-weight:800;letter-spacing:3px;color:#0f172a;font-family:monospace;">${escapeHtmlEmailVar(extra.codeBox)}</div>
      </div>`
    : '';
  const corpMeta = getCorporateEmailMeta(tpl);
  const disclaimerTitle = escapeHtmlEmailVar(extra.disclaimerTitle || corpMeta.disclaimerTitle);
  const disclaimerText = escapeHtmlEmailVar(extra.disclaimerText || corpMeta.disclaimerText);
  const headerBadge = escapeHtmlEmailVar(extra.badge || corpMeta.badge);
  const resolvedBannerUrl = extra.bannerUrl || ((tpl.isMarketing || tpl.id === 'acc_welcome' || tpl.id === 'rest_new_outlet') ? `${BASE_URL}/hero-preview.jpg` : '');
  const bannerHtml = resolvedBannerUrl
    ? `<tr><td style="padding:0;background:#0f172a;"><img src="${escapeHtmlEmailVar(resolvedBannerUrl)}" alt="${heading}" style="width:100%;max-width:600px;max-height:240px;object-fit:cover;display:block;border:0;" /></td></tr>`
    : (extra.bannerCid
      ? `<tr><td style="padding:0;"><img src="cid:${escapeHtmlEmailVar(extra.bannerCid)}" alt="${heading}" style="width:100%;max-width:600px;display:block;border:0;" /></td></tr>`
      : '');
  const footerNoteHtml = extra.footerNote
    ? `<p style="margin:0 0 14px;color:#b45309;font-size:12.5px;font-weight:600;">${escapeHtmlEmailVar(extra.footerNote)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:20px 12px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="padding:18px 24px;background-color:#0f172a;text-align:left;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
          <td width="48" style="vertical-align:middle;"><img src="${BASE_URL}/icon-192.png" alt="FitLite.Pro" width="40" height="40" style="display:block;border-radius:10px;border:1px solid rgba(255,255,255,0.18);" /></td>
          <td style="vertical-align:middle;padding-left:10px;">
            <div style="font-size:21px;font-weight:800;letter-spacing:-0.3px;color:#ffffff;line-height:1.1;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
            <div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">Hospitality &amp; Restaurant Management SaaS</div>
          </td>
          <td style="vertical-align:middle;text-align:right;">
            <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#1e293b;border:1px solid #334155;color:#fbbf24;font-size:10.5px;font-weight:700;letter-spacing:0.4px;">${headerBadge}</span>
          </td>
        </tr></table>
      </td>
    </tr>
    <tr>
      <td style="height:3px;background-color:#f59e0b;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
    ${bannerHtml}
    <tr>
      <td style="padding:26px 26px 22px;background-color:#ffffff;">
        <div style="text-align:center;margin-bottom:14px;">
          <div style="display:inline-block;width:52px;height:52px;line-height:52px;border-radius:50%;background-color:#fef3c7;font-size:24px;text-align:center;">${tpl.icon || '✉️'}</div>
        </div>
        <h1 style="margin:0 0 16px;text-align:center;font-size:21px;font-weight:800;color:#0f172a;line-height:1.3;">${heading}</h1>
        <p style="margin:0 0 10px;font-size:15px;font-weight:700;color:#0f172a;">${greeting}</p>
        <div style="margin:0 0 18px;font-size:14px;line-height:1.65;color:#475569;">${bodyHtml}</div>
        ${codeBoxHtml}
        ${details}
        ${ctaText ? `<div style="margin:20px 0 22px;text-align:center;">
          <a href="${escapeHtmlEmailVar(ctaUrl)}" style="display:block;width:100%;box-sizing:border-box;background-color:#f59e0b;color:#111827;text-decoration:none;font-weight:700;font-size:15px;padding:14px 20px;border-radius:8px;text-align:center;">${ctaText}</a>
        </div>` : ''}
        ${footerNoteHtml}
        <p style="margin:0 0 14px;font-size:13.5px;line-height:1.6;color:#64748b;">If you need any assistance, reply to this email or contact our team at <a href="mailto:${escapeHtmlEmailVar(SUPPORT_EMAIL)}" style="color:#d97706;font-weight:600;text-decoration:none;">${escapeHtmlEmailVar(SUPPORT_EMAIL)}</a>.</p>
        <p style="margin:0;font-size:13.5px;line-height:1.6;color:#334155;">Warm regards,<br/><strong style="color:#0f172a;">FitLite.Pro Operations &amp; Support Team</strong></p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 24px 22px;background-color:#f8fafc;border-top:1px solid #e2e8f0;text-align:center;">
        <div style="background-color:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;margin:0 0 14px;text-align:left;">
          <div style="font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#475569;margin-bottom:3px;">${disclaimerTitle}</div>
          <div style="font-size:11px;line-height:1.5;color:#64748b;">${disclaimerText}</div>
        </div>
        <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#0f172a;">FitLite.Pro &mdash; Restaurant &amp; Hotel Management Software</p>
        <p style="margin:0 0 4px;font-size:12.5px;color:#475569;"><a href="mailto:${escapeHtmlEmailVar(SUPPORT_EMAIL)}" style="color:#0f172a;font-weight:600;text-decoration:none;">${escapeHtmlEmailVar(SUPPORT_EMAIL)}</a> &middot; ${SUPPORT_PHONE} &middot; <a href="${BASE_URL}" style="color:#475569;text-decoration:none;">${BASE_URL.replace(/^https?:\/\//, '')}</a></p>
        <p style="margin:0 0 10px;font-size:11px;color:#64748b;">Ground Floor 05, Sasar Market, Chande Village, Nande-Chande Road, Mulshi Taluka, Pune, Maharashtra &ndash; 412115, India</p>
        <div style="border-top:1px solid #e2e8f0;margin:0 0 10px;"></div>
        <p style="margin:0 0 8px;font-size:11.5px;color:#64748b;">
          <a href="${BASE_URL}/privacy-policy" style="color:#64748b;text-decoration:none;">Privacy Policy</a> &middot; <a href="${BASE_URL}/terms-and-conditions" style="color:#64748b;text-decoration:none;">Terms &amp; Conditions</a> &middot; <a href="${BASE_URL}/refund-policy" style="color:#64748b;text-decoration:none;">Refund Policy</a> &middot; <a href="${BASE_URL}/faq" style="color:#64748b;text-decoration:none;">Help &amp; FAQ</a>
        </p>
        <p style="margin:0;font-size:11px;color:#94a3b8;">&copy; 2026 FitLite.Pro. All rights reserved.</p>
        ${unsubscribeRow}
      </td>
    </tr>
  </table>
</body>
</html>`;

  const plainText = `${heading}\n\n${greeting}\n\n${bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n${ctaText ? `${ctaText}: ${ctaUrl}\n\n` : ''}${corpMeta.disclaimerTitle}: ${corpMeta.disclaimerText}\n\n${prefHref ? `Manage Email Preferences / Subscribe or Unsubscribe: ${prefHref}\n\n` : ''}Warm regards,\nFitLite.Pro Operations & Support Team\nEmail: ${SUPPORT_EMAIL} | Phone: ${SUPPORT_PHONE} | ${BASE_URL}`;
  return { subject, html, text: plainText };
}

function getMergedTemplates(db) {
  const saved = (db && db.emailTemplates && typeof db.emailTemplates === 'object') ? db.emailTemplates : {};
  return OFFICIAL_EMAIL_TEMPLATES.map(def => {
    const ov = saved[def.id] || {};
    const essential = ESSENTIAL_TEMPLATE_IDS.has(def.id);
    return {
      ...def,
      essential,
      enabled: essential ? true : (ov.enabled !== undefined ? !!ov.enabled : def.defaultActive),
      subject: ov.subject !== undefined ? ov.subject : def.subject,
      heading: ov.heading !== undefined ? ov.heading : def.heading,
      greeting: ov.greeting !== undefined ? ov.greeting : def.greeting,
      bodyHtml: ov.bodyHtml !== undefined ? ov.bodyHtml : def.bodyHtml,
      ctaText: ov.ctaText !== undefined ? ov.ctaText : def.ctaText,
      ctaUrl: ov.ctaUrl !== undefined ? ov.ctaUrl : def.ctaUrl,
      lastModifiedAt: ov.lastModifiedAt || null,
      lastModifiedBy: ov.lastModifiedBy || null,
      history: Array.isArray(ov.history) ? ov.history : []
    };
  });
}

function getTemplateById(db, id) {
  return getMergedTemplates(db).find(x => x.id === id) || null;
}

module.exports = {
  CATEGORIES,
  OFFICIAL_EMAIL_TEMPLATES,
  ESSENTIAL_TEMPLATE_IDS,
  renderOfficialEmailHtml,
  getMergedTemplates,
  getTemplateById,
  SUPPORT_PHONE
};
