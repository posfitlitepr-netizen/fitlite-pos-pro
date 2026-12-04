# FitLite.Pro — Wildcard Subdomain DNS & SSL Deployment Guide (`*.pos.getfood.store`)

> **Isolation Rule:** Configure only `pos.getfood.store` and `*.pos.getfood.store`. Do **NOT** modify root `getfood.store` A/AAAA records, MX records, SPF, DKIM, DMARC, or existing email services.

## 1. Wildcard DNS Setup
In your DNS provider (Cloudflare / Route53 / GoDaddy / Hostinger):
1. Add an `A` (or `CNAME`) record for `pos`:
   - **Type:** `A` | **Name:** `pos` | **Value:** `<YOUR_SERVER_PUBLIC_IP>`
2. Add a wildcard `A` (or `CNAME`) record for `*.pos`:
   - **Type:** `A` | **Name:** `*.pos` | **Value:** `<YOUR_SERVER_PUBLIC_IP>`
   - Examples resolved automatically: `royalhotel.pos.getfood.store`, `smartadstech.pos.getfood.store`.

## 2. Wildcard SSL Certificate (Let's Encrypt DNS-01)
Wildcard certificates (`*.pos.getfood.store`) require DNS-01 verification:
```bash
sudo certbot certonly --manual --preferred-challenges dns \
  -d "pos.getfood.store" -d "*.pos.getfood.store"
```
Follow the TXT record prompt for `_acme-challenge.pos.getfood.store` (or use your DNS provider's Certbot plugin for auto-renewal).

## 3. Nginx Reverse Proxy Configuration
Preserve the original `Host` and `X-Forwarded-Host` headers so `server.js` (`resolveStoreTenant`) identifies each restaurant subdomain:
```nginx
server {
    listen 443 ssl http2;
    server_name pos.getfood.store *.pos.getfood.store;

    ssl_certificate     /etc/letsencrypt/live/pos.getfood.store/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pos.getfood.store/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

## 4. Environment Variables (`.env`)
- `PORT=3000`
- `JWT_SECRET=<64-char-random-secret>`
- `CASHFREE_APP_ID=...` / `CASHFREE_SECRET_KEY=...` / `CASHFREE_ENV=production`
- **Customer Mobile OTP Dependency:** Set `SMS_OTP_PROVIDER=msg91` (with `MSG91_AUTH_KEY`) or `SMS_OTP_PROVIDER=twilio` (with `TWILIO_ACCOUNT_SID` & `TWILIO_AUTH_TOKEN`) after owner approval. If unconfigured, customer registration strictly refuses to bypass mobile verification.
