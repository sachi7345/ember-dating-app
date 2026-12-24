# Ember — Custom Domain, Webhook & Provider Setup Guide

Use this checklist once your app is live on Render (e.g. `https://ember-dating-app.onrender.com`).

## 1. Custom Domain + HTTPS (Render)
1. In **Render Dashboard → your service → Settings → Custom Domains**, add `ember.yourdomain.com` (or your apex domain `yourdomain.com`).
2. Add the DNS record at your registrar (Cloudflare / GoDaddy / Namecheap):
   - **Subdomain (`app.yourdomain.com`)**: `CNAME` → `<your-service>.onrender.com`
   - **Apex (`yourdomain.com`)**: `A` → Render IP shown in dashboard
3. Wait for Render to issue the automatic TLS/SSL certificate.
4. Update `PUBLIC_URL` in Render **Environment** to `https://app.yourdomain.com` (no trailing slash).

## 2. Payment Webhooks (Instant Subscription Unlock)
Add these exact URLs in your payment provider dashboards and copy each signing secret into Render **Environment**:

| Provider | Webhook URL | Events to Enable | Render Env Vars |
| :--- | :--- | :--- | :--- |
| **Razorpay** *(UPI / PhonePe / Paytm / GPay / Cards)* | `https://YOUR_DOMAIN/api/webhooks/razorpay` | `payment.captured` | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |
| **Stripe** *(Global / USD Cards)* | `https://YOUR_DOMAIN/api/webhooks/stripe` | `checkout.session.completed`, `customer.subscription.deleted` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| **Direct UPI (Manual)** | No webhook needed | Approve UTRs in `/admin.html` | `UPI_MERCHANT_VPA`, `UPI_MERCHANT_NAME` |

## 3. OTP Providers (Email & Phone)
| Channel | Provider | Render Env Vars |
| :--- | :--- | :--- |
| **Email OTP & Password Reset** | [Resend](https://resend.com) | `RESEND_API_KEY`, `EMAIL_FROM` (e.g. `Ember <no-reply@yourdomain.com>`) |
| **India SMS OTP** | [MSG91](https://msg91.com) | `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` (DLT-approved OTP template) |

*(Without these keys in development, codes return in the API response as `demoCode`. In `NODE_ENV=production`, `demoCode` is suppressed for security.)*

## 4. Automated PAN Verification (KYC)
| Provider | Endpoint Used | Render Env Vars |
| :--- | :--- | :--- |
| **Cashfree Verification** | `/verification/pan` | `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET`, `CASHFREE_ENV=sandbox|production` |

*(When configured, valid PAN submissions auto-approve immediately and purge raw photos right away. Without keys, submissions route to the private manual review queue in `/admin.html`.)*

## 5. Production Flags
Set these in Render **Environment** once you are ready to turn off demo features:
- `ENABLE_DEMO_MODE=false` (disables `/api/auth/demo` one-click logins)
- `SHOW_SEED_PROFILES=false` (optional — shows only real signed-up accounts)

## 6. Verify Live Integrations
Open `https://YOUR_DOMAIN/healthz` — it reports boolean status flags for every integration without exposing any secrets:
```json
{
  "status": "ok",
  "storage": "sqlite",
  "integrations": {
    "emailOtp": true,
    "smsOtp": true,
    "autoKyc": true,
    "razorpay": true,
    "stripe": false,
    "directUpi": true
  }
}
```
