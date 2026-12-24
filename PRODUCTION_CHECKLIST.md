# Ember — Production Readiness Checklist

## Completed in This Repository
- [x] **ACID SQLite Storage (`storage.mjs`)**: Built-in `node:sqlite` (`WAL` mode) with automatic one-time migration from `data/db.json` and safe JSON fallback (`STORAGE_DRIVER=json`).
- [x] **Strict Static File Allowlist**: Blocks direct HTTP access to `server.mjs`, `storage.mjs`, `seed-profiles.mjs`, `package.json`, `.env*`, and `data/` (`403 Forbidden`).
- [x] **Security Headers**: `CSP`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `HSTS` when `NODE_ENV=production`.
- [x] **Production Secret Guard**: Server refuses to boot in `NODE_ENV=production` without a strong custom `ADMIN_KEY`.
- [x] **Compression & Caching**: Built-in `gzip` compression for HTML/CSS/JS/SVG/manifest + proper `Cache-Control` headers (`no-store` for API, 24h cache for static assets/uploads).
- [x] **Auth & Safety**: Salted `scrypt` password hashing, HMAC-signed `HttpOnly` + `SameSite=Lax` (+ `Secure` in prod) cookies, rate limiting (`429`), forgot/reset password flow, account deletion (`DELETE /api/me`), block/report queue.
- [x] **Observability & Lifecycle**: `GET /healthz` readiness probe, structured JSON request logs in production, graceful `SIGINT`/`SIGTERM` shutdown.
- [x] **PWA & SEO**: `manifest.webmanifest`, `sw.js`, `robots.txt`, and `assets/favicon.svg`.
- [x] **Container & Deploy Manifests**: `Dockerfile` (non-root user + `HEALTHCHECK`), `.dockerignore`, `render.yaml`, and `package.json`.
- [x] **Automated Smoke Test**: `npm test` (`scripts/smoke-test.mjs`).

## Required External Steps Before Going Public
These require your own accounts, domain, and credentials:
1. **Host & HTTPS Domain**: Deploy via [render.yaml](render.yaml) or [Dockerfile](Dockerfile) on Render / Railway / Fly.io / VPS behind Caddy or Nginx with TLS (`PUBLIC_URL=https://your-domain.com`).
2. **Secrets**: Set strong `SESSION_SECRET` and `ADMIN_KEY` environment variables (never commit `.env`).
3. **Live Payment Keys & Webhooks**:
   - **Razorpay (India / INR)**: Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`, and point the webhook to `https://your-domain.com/api/webhooks/razorpay`.
   - **Stripe (Global / USD)**: Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, and point the webhook to `https://your-domain.com/api/webhooks/stripe`.
4. **Horizontal Scaling (Multi-Instance)**: SQLite + local `uploads/` work great for a single server handling thousands of daily users. When scaling past one container, move data to **PostgreSQL**, pub/sub SSE events to **Redis**, and uploads to **S3 / Cloudflare R2**.
5. **Email / Phone OTP**: Wire an email/SMS provider (Resend, SES, MSG91, Twilio) into `/api/auth/forgot` and signup verification before accepting public signups.
6. **Legal & Compliance**: Have counsel review `legal.html` for India DPDP Act / GDPR compliance, age-verification expectations, and moderation response SLAs.
7. **Seed Cleanup**: Before public launch, remove/disable demo logins (`/api/auth/demo`) and replace the 3 remaining SVG fallback portraits (`ananya.svg`, `siddharth.svg`, `vikram.svg`) with real licensed/generated photos.
