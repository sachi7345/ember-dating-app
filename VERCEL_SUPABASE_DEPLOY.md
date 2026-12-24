# Deploy Ember on Vercel + Supabase (\$0 Free Tier, No Credit Card)

This stack gives you persistent **PostgreSQL**, **Storage** (public uploads + private KYC bucket), global CDN, and automatic HTTPS—with **zero credit card required**.

## Step 1: Create Free Supabase Project (2 min)
1. Sign up at **https://supabase.com** → **New Project** (choose **Mumbai `ap-south-1`** for fastest India speed).
2. Open **SQL Editor → New query**, paste the entire contents of [supabase-schema.sql](supabase-schema.sql), and click **Run**.
   - This creates all 5 locked-down RLS tables (`ember_meta`, `ember_users`, `ember_reports`, `ember_upi_payments`, `ember_verifications`) and both storage buckets (`ember-uploads` public, `ember-kyc-private` **private**).
3. Go to **Project Settings → API** and copy:
   - **Project URL** → `SUPABASE_URL`
   - **`service_role` secret key** → `SUPABASE_SERVICE_ROLE_KEY` *(keep secret—server-only!)*

## Step 2: Deploy on Vercel (2 min)
1. Sign in at **https://vercel.com** with your GitHub account.
2. Click **Add New → Project** → import **`sachi7345/ember-dating-app`**.
3. Leave Framework Preset as **Other** (Vercel reads [vercel.json](vercel.json) automatically).
4. Add these **Environment Variables** before clicking Deploy:

| Variable | Value | Required |
| :--- | :--- | :---: |
| `SUPABASE_URL` | `https://xxxx.supabase.co` | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | your `service_role` key | Yes |
| `SESSION_SECRET` | random 64-char hex string | Yes |
| `ADMIN_KEY` | strong custom admin key | Yes |
| `ENABLE_DEMO_MODE` | `true` (to test demo logins) or `false` (live launch) | Optional |
| `SHOW_SEED_PROFILES` | `true` or `false` | Optional |
| `UPI_MERCHANT_VPA` | e.g. `yourname@ybl` / `store@paytm` | Optional |
| `UPI_MERCHANT_NAME` | `Ember` | Optional |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` | Live Razorpay keys | Optional |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Live Stripe keys | Optional |
| `RESEND_API_KEY` / `EMAIL_FROM` | Email OTP / password reset | Optional |
| `MSG91_AUTH_KEY` / `MSG91_TEMPLATE_ID` | India SMS OTP | Optional |
| `CASHFREE_CLIENT_ID` / `CASHFREE_CLIENT_SECRET` / `CASHFREE_ENV` | Automated PAN KYC | Optional |

5. Click **Deploy**!

## Step 3: Verify Live
- **Healthcheck**: `https://<your-app>.vercel.app/healthz` → confirms `storage: "supabase-postgres"` and shows live integration flags.
- **App**: `https://<your-app>.vercel.app`
- **Admin Dashboard**: `https://<your-app>.vercel.app/admin.html` (enter your `ADMIN_KEY`).
- **Webhooks**: once live, point Razorpay to `https://<your-domain>/api/webhooks/razorpay` and Stripe to `https://<your-domain>/api/webhooks/stripe`.

*(Note: Real-time chat automatically switches from SSE to lightweight 3-second polling on Vercel serverless so messages, read receipts, and approvals stay fresh without timeouts.)*
