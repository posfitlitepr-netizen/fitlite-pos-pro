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
  <div style="margin:0 0 12px;color:#334155;font-size:13.5px;line-height:1.55;">
    Your workspace for <strong>{{restaurant_name}}</strong> (ID: <strong>{{restaurant_id}}</strong>) is ready for counter POS, kitchen KOTs, and table QR ordering.
  </div>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin:0 0 12px;">
    <div style="font-size:11px;font-weight:800;letter-spacing:0.5px;text-transform:uppercase;color:#b45309;margin:0 0 8px;">
      Quick-Start Guide (4 Steps)
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="64" class="guide-thumb-cell" style="vertical-align:top;padding-right:10px;"><img src="${BASE_URL}/step-1-menu.jpg" alt="Menu" width="56" height="44" style="display:block;border-radius:6px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:2px;">1. Add Menu &amp; GST Slabs</div>
              <div style="font-size:12px;color:#475569;line-height:1.45;">Add Veg/Non-Veg dishes, photos &amp; tax slabs. <a href="${BASE_URL}/?go=menu" style="color:#d97706;font-weight:700;text-decoration:none;">Open Menu &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="64" class="guide-thumb-cell" style="vertical-align:top;padding-right:10px;"><img src="${BASE_URL}/format-fine-dine.png" alt="Table QR" width="56" height="44" style="display:block;border-radius:6px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:2px;">2. Print Table QR Codes</div>
              <div style="font-size:12px;color:#475569;line-height:1.45;">Seat 1&ndash;4 separate guest billing per table. <a href="${BASE_URL}/?go=tables" style="color:#d97706;font-weight:700;text-decoration:none;">Tables &amp; QR &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="64" class="guide-thumb-cell" style="vertical-align:top;padding-right:10px;"><img src="${BASE_URL}/step-2-billing.jpg" alt="Billing" width="56" height="44" style="display:block;border-radius:6px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:2px;">3. Setup Profile &amp; UPI QR</div>
              <div style="font-size:12px;color:#475569;line-height:1.45;">Add GSTIN, Logo &amp; UPI ID for 80mm bills. <a href="${BASE_URL}/?go=profile" style="color:#d97706;font-weight:700;text-decoration:none;">Profile &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 0 2px;vertical-align:top;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
            <td width="64" class="guide-thumb-cell" style="vertical-align:top;padding-right:10px;"><img src="${BASE_URL}/step-3-staff.jpg" alt="Staff App" width="56" height="44" style="display:block;border-radius:6px;object-fit:cover;border:1px solid #cbd5e1;" /></td>
            <td style="vertical-align:top;">
              <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:2px;">4. Add Waiters, Kitchen &amp; CA</div>
              <div style="font-size:12px;color:#475569;line-height:1.45;">Create MPIN logins &amp; share <a href="${BASE_URL}/staff" style="color:#d97706;font-weight:700;text-decoration:none;">Staff App</a>. <a href="${BASE_URL}/?go=staff" style="color:#d97706;font-weight:700;text-decoration:none;">Add Staff &rarr;</a></div>
            </td>
          </tr></table>
        </td>
      </tr>
    </table>
  </div>
  <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;font-size:12px;color:#78350f;line-height:1.5;">
    <strong>Onboarding Help:</strong> <a href="mailto:${SUPPORT_EMAIL}" style="color:#92400e;font-weight:700;text-decoration:none;">${SUPPORT_EMAIL}</a> &middot; ${SUPPORT_PHONE} &middot; <a href="${BASE_URL}/faq" style="color:#92400e;font-weight:700;">FAQs</a>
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
    'Your FitLite.Pro 7-Day Free Trial Has Ended',
    '7-Day Free Trial Expired',
    'Your 7-day free trial for <strong>{{restaurant_name}}</strong> has expired. Unupgraded trial accounts are automatically erased from our system after the 7-day period. Sign up again or choose a paid plan anytime.',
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

function getEmailStatusVisual(tpl) {
  const cat = String(tpl?.category || '').toLowerCase();
  const id = String(tpl?.id || '').toLowerCase();
  if (id.includes('suspended') || id.includes('failed') || id.includes('suspicious') || id.includes('expired') || id.includes('rejected') || id.includes('cancel') || id.includes('outage') || id.includes('dispute')) {
    return { bg: '#ef4444', fg: '#ffffff', glyph: '!' };
  }
  if (id.includes('verify') || id.includes('forgot') || id.includes('otp') || id.includes('warning') || id.includes('expir') || cat === 'maintenance') {
    return { bg: '#f59e0b', fg: '#111827', glyph: '!' };
  }
  if (cat === 'marketing' || id.includes('offer') || id.includes('promo') || id.includes('trial') || id.includes('gift')) {
    return { bg: '#0b162c', fg: '#fbbf24', glyph: '★' };
  }
  return { bg: '#10b981', fg: '#ffffff', glyph: '✓' };
}

function getDetailRowPrefix(label) {
  const l = String(label || '').toLowerCase();
  if (l.includes('email')) return '&#9993;';
  if (l.includes('date') || l.includes('time') || l.includes('updated') || l.includes('valid') || l.includes('expir') || l.includes('window')) return '&#128197;';
  if (l.includes('restaurant') || l.includes('outlet') || l.includes('store') || l.includes('workspace')) return '&#127978;';
  if (l.includes('plan') || l.includes('amount') || l.includes('pay') || l.includes('invoice') || l.includes('txn') || l.includes('order')) return '&#128179;';
  if (l.includes('device') || l.includes('terminal')) return '&#128187;';
  return '&#8226;';
}

function formatDetailValHtml(val) {
  const s = String(val ?? '');
  const esc = escapeHtmlEmailVar(s);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim())) {
    return `<a href="mailto:${esc}" style="color:#2563eb;text-decoration:underline;font-weight:700;">${esc}</a>`;
  }
  if (/^https?:\/\//i.test(s.trim())) {
    return `<a href="${esc}" style="color:#2563eb;text-decoration:underline;font-weight:700;">${esc}</a>`;
  }
  return esc;
}

function renderOfficialEmailHtml(tpl, vars = {}, extra = {}) {
  const safeVars = {
    user_name: vars.user_name || 'Partner',
    restaurant_name: vars.restaurant_name || 'Your Restaurant',
    restaurant_id: vars.restaurant_id || 'FL-101',
    plan_name: vars.plan_name || 'GROWTH',
    billing_cycle: vars.billing_cycle || 'monthly',
    amount: vars.amount || '649',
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
  const greeting = interpolateText(tpl.greeting || 'Hello {{user_name}},', safeVars, true);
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
    ? `<p style="margin:8px 0 0;font-size:11px;color:#64748b;">${tpl.isMarketing ? 'Receiving promotional emails from FitLite.Pro' : 'Email updates from FitLite.Pro'} &middot; ${prefLinks.join(' &middot; ')}</p>`
    : '';

  const detailsList = Array.isArray(extra.details) ? extra.details : [];
  const details = detailsList.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin:14px 0;table-layout:fixed;border-collapse:separate;border-spacing:0;">
        ${detailsList.map(([k, v], idx) => {
          const borderStyle = idx === detailsList.length - 1 ? '' : 'border-bottom:1px solid #e2e8f0;';
          return `<tr>
            <td class="detail-k" style="padding:10px 14px;font-size:12.5px;color:#475569;font-weight:500;${borderStyle}width:42%;word-break:break-word;vertical-align:middle;"><span style="color:#64748b;margin-right:6px;">${getDetailRowPrefix(k)}</span>${escapeHtmlEmailVar(k)}</td>
            <td class="detail-v" style="padding:10px 14px;font-size:13px;color:#0f172a;font-weight:700;${borderStyle}word-break:break-word;overflow-wrap:anywhere;vertical-align:middle;">${formatDetailValHtml(v)}</td>
          </tr>`;
        }).join('')}
      </table>`
    : '';
  const codeAlreadyInBody = Boolean(extra.codeBox && bodyHtml.includes(escapeHtmlEmailVar(extra.codeBox)));
  const codeBoxHtml = (extra.codeBox && !codeAlreadyInBody)
    ? `<div style="margin:14px 0;padding:14px 16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;text-align:center;">
        ${extra.codeLabel ? `<div style="font-size:11px;color:#475569;font-weight:700;letter-spacing:0.6px;margin-bottom:5px;text-transform:uppercase;">${escapeHtmlEmailVar(extra.codeLabel)}</div>` : ''}
        <div class="email-otp" style="font-size:26px;font-weight:800;letter-spacing:5px;color:#0b162c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;">${escapeHtmlEmailVar(extra.codeBox)}</div>
      </div>`
    : '';
  const statusVis = getEmailStatusVisual(tpl);
  const resolvedBannerUrl = extra.bannerUrl || ((tpl.isMarketing || tpl.id === 'acc_welcome' || tpl.id === 'rest_new_outlet') ? `${BASE_URL}/hero-preview.jpg` : '');
  const bannerHtml = resolvedBannerUrl
    ? `<tr><td style="padding:0;background:#0b162c;"><img class="email-hero" src="${escapeHtmlEmailVar(resolvedBannerUrl)}" alt="${heading}" width="580" style="width:100%;max-width:580px;max-height:165px;object-fit:cover;display:block;border:0;" /></td></tr>`
    : (extra.bannerCid
      ? `<tr><td style="padding:0;"><img class="email-hero" src="cid:${escapeHtmlEmailVar(extra.bannerCid)}" alt="${heading}" width="580" style="width:100%;max-width:580px;max-height:165px;object-fit:cover;display:block;border:0;" /></td></tr>`
      : '');
  const footerNoteHtml = extra.footerNote
    ? `<p style="margin:12px 0 0;color:#475569;font-size:13px;line-height:1.55;">${escapeHtmlEmailVar(extra.footerNote)}</p>`
    : '';
  const cleanHost = BASE_URL.replace(/^https?:\/\//, '');

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>
  @media only screen and (max-width: 600px) {
    .email-outer { padding: 10px 6px !important; }
    .email-hdr { padding: 13px 16px !important; }
    .email-body { padding: 20px 16px 18px !important; }
    .email-ftr { padding: 14px 14px 16px !important; }
    .email-h1 { font-size: 18px !important; }
    .email-otp { font-size: 22px !important; letter-spacing: 3px !important; }
    .email-hero { max-height: 135px !important; }
    .detail-k, .detail-v { padding: 8px 10px !important; font-size: 12px !important; }
    .guide-thumb-cell { width: 52px !important; padding-right: 8px !important; }
    .guide-thumb-cell img { width: 46px !important; height: 38px !important; }
  }
</style>
</head>
<body class="email-outer" style="margin:0;padding:18px 10px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,Arial,sans-serif;color:#1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;width:100%;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td class="email-hdr" style="padding:14px 22px;background-color:#0b162c;text-align:left;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
          <td width="38" style="vertical-align:middle;">
            <div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:8px;background-color:#10213f;border:1px solid #334155;font-weight:900;font-size:15px;letter-spacing:-0.5px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;"><span style="color:#ffffff;">F</span><span style="color:#f59e0b;">L</span></div>
          </td>
          <td style="vertical-align:middle;padding-left:10px;">
            <div style="font-size:17px;font-weight:800;letter-spacing:-0.2px;color:#ffffff;line-height:1.15;">FitLite.<span style="color:#f59e0b;">Pro</span></div>
            <div style="font-size:11px;color:#cbd5e1;margin-top:1px;">Restaurant &amp; Hotel POS</div>
          </td>
        </tr></table>
      </td>
    </tr>
    ${bannerHtml}
    <tr>
      <td class="email-body" style="padding:24px 24px 20px;background-color:#ffffff;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 14px;"><tr>
          <td width="30" style="vertical-align:middle;">
            <span style="display:inline-block;width:26px;height:26px;line-height:26px;border-radius:50%;background-color:${statusVis.bg};color:${statusVis.fg};font-size:14px;font-weight:800;text-align:center;">${statusVis.glyph}</span>
          </td>
          <td style="vertical-align:middle;padding-left:10px;">
            <h1 class="email-h1" style="margin:0;text-align:left;font-size:20px;font-weight:800;color:#0f172a;line-height:1.25;">${heading}</h1>
          </td>
        </tr></table>
        <p style="margin:0 0 10px;font-size:13.5px;font-weight:400;color:#334155;line-height:1.55;">${greeting}</p>
        <div style="margin:0 0 12px;font-size:13.5px;line-height:1.6;color:#334155;word-break:break-word;">${bodyHtml}</div>
        ${codeBoxHtml}
        ${details}
        ${footerNoteHtml}
        ${ctaText ? `<div style="margin:18px 0 18px;text-align:left;">
          <a href="${escapeHtmlEmailVar(ctaUrl)}" style="display:inline-block;background-color:#0b162c;color:#ffffff;text-decoration:none;font-weight:700;font-size:13.5px;padding:11px 22px;border-radius:8px;line-height:1.2;">${ctaText}${ctaText.includes('→') || ctaText.includes('&rarr;') ? '' : ' &rarr;'}</a>
        </div>` : ''}
        <p style="margin:14px 0 0;font-size:13px;line-height:1.55;color:#475569;">Regards,<br/><strong style="color:#0f172a;">The FitLite.Pro Team</strong></p>
      </td>
    </tr>
    <tr>
      <td class="email-ftr" style="padding:16px 18px 18px;background-color:#ffffff;border-top:1px solid #e2e8f0;text-align:center;">
        <p style="margin:0 0 6px;font-size:12px;color:#475569;text-align:center;"><strong style="color:#0f172a;">FitLite.Pro</strong> &mdash; Restaurant &amp; Hotel Management Software</p>
        <p style="margin:0 0 6px;font-size:11px;line-height:1.7;color:#64748b;text-align:center;"><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#127760;</span>&nbsp;<a href="${BASE_URL}" style="color:#2563eb;text-decoration:none;font-weight:500;">${cleanHost}</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9993;</span>&nbsp;<a href="mailto:${escapeHtmlEmailVar(SUPPORT_EMAIL)}" style="color:#2563eb;text-decoration:none;font-weight:500;">${escapeHtmlEmailVar(SUPPORT_EMAIL)}</a></span><span style="color:#cbd5e1;padding:0 6px;">|</span><span style="display:inline-block;white-space:nowrap;vertical-align:middle;"><span style="color:#64748b;">&#9742;</span>&nbsp;<a href="tel:+917821960307" style="color:#2563eb;text-decoration:none;font-weight:500;">+91&nbsp;7821960307</a></span></p>
        ${unsubscribeRow}
      </td>
    </tr>
  </table>
</body>
</html>`;

  const plainText = `${heading}\n\n${greeting}\n\n${bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n${ctaText ? `${ctaText}: ${ctaUrl}\n\n` : ''}${prefHref ? `Manage Email Preferences: ${prefHref}\n\n` : ''}Regards,\nThe FitLite.Pro Team\n${cleanHost} | ${SUPPORT_EMAIL} | ${SUPPORT_PHONE}`;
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
