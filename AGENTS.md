# FitLite.Pos — Antigravity Production Engineering Spec

## Objective
Convert this working FitLite.Pos prototype (`public/index.html` + `server.js` + `db.js`) into a production-ready, multi-tenant Restaurant & Hotel Management SaaS.

## Core Modules & Production Requirements
1. **Authentication (Mobile + 4–6 Digit MPIN)**
   - Replace demo OTP (`4829`) with real WhatsApp Cloud API / SMS OTP verification on signup and MPIN reset (`Forgot MPIN?`).
   - Hash MPINs with `bcryptjs` / Argon2id and enforce rate-limiting (5 failed attempts -> 15-min lockout).
   - Issue scoped JWTs for 5 roles: `Co-Founder`, `Counter Manager`, `Waiter`, `Staff`, `CA`.
   - Block login and clock-in immediately when `staff.status === 'On Hold'`.

2. **Counter POS & Seat-Wise Billing (Zero Mix-Up)**
   - Every 4-seater table has 1 permanent static QR (`https://fitlite.pos/<tenant>/<tableId>`).
   - Customers select `Seat 1`–`Seat 4` when scanning QR so stranger bills never mix; Counter Manager can manually add items (`SOURCE_COUNTER`) or click `Merge Group Bill` for groups.
   - Real-time sync via `Socket.io` between Customer QR scans, Kitchen Display (KOT), and Counter POS.
   - Waitlist Queue with automated WhatsApp "Table Ready" alerts.

3. **GST / Non-GST Billing, UPI QR & Themes**
   - Top-bar & POS tax selector: `Non-GST (0%)`, `GST 5% (2.5% CGST + 2.5% SGST)`, `GST 12%`, `GST 18% (Hotel Specified Premises)`, and `Custom %`.
   - Restaurant Profile in Settings: Logo upload (stored in S3/Cloudinary or local uploads), Address, Google Maps Link, GSTIN, and Merchant UPI ID (`upi://pay?pa=...&am=...&cu=INR`) rendered as a scannable QR on every bill.
   - 3 Bill Themes (`Minimalist Bistro`, `Royal Heritage Hotel`, `Modern Cafe Thermal`) with HTML-to-PDF export and 80mm ESC/POS thermal print support.

4. **Razorpay & WhatsApp Cloud API**
   - Integrate Razorpay Orders API + HMAC-SHA256 webhook verification (`/api/webhooks/razorpay`) for online food orders and Table QR payments.
   - Integrate Meta WhatsApp Cloud API utility templates for automated PDF bill delivery, KOT alerts, waitlist alerts, and MPIN OTPs.

5. **Bill History, Staff Payroll & Subscription Plans**
   - Bill History with Today / 1W / 1M / 3M / 6M / 1Y / Custom Date filters, Payment Mode filter (`Cash`, `Counter UPI`, `Razorpay`), table stay duration, itemized receipt viewer, and CSV export (`/api/history/export.csv`).
   - Staff Attendance Kiosk (In-Time / Out-Time with MPIN), Leave tracking, Account Hold/Activate, pro-rata salary calculation, and interactive Role Permissions matrix.
   - 3 SaaS Plans (`Free ₹0/mo` with 100 visits/month limit & cron reset on 1st of month, `Growth ₹999/mo`, `Pro Hotel Suite ₹2,499/mo`) with Cancel & Reactivate/Resubscribe.

6. **Responsive UI**
   - Preserve the exact layout in `public/index.html`: Desktop Left Dark Sidebar (`>= 1024px`) and Mobile/Tablet Fixed Bottom Footer Navigation (`< 1024px`).

## Verification Steps for Antigravity Agent
- Run `npm install` and verify `node --check server.js db.js`.
- Start the server (`npm start`), test `/api/auth/login` with `6287554686` / `562000`, test `/api/orders/add`, `/api/bills/settle`, and `/api/history/export.csv`.
