# Ember — Full-Stack Dating & Casual Connection Web App

Zero-dependency full-stack Node.js dating app (`server.mjs`) with persistent atomic JSON storage (`data/db.json`), media uploads (`uploads/`), real-time SSE chat, strict opposite-gender matching, INR/USD monetization, and an Admin moderation dashboard.

## Features
- **Auth & Security**: Salted `scrypt` password hashing, persistent `sessionSecret`, HMAC-signed tokens, rate limiting (`429`), forgot/reset password flow, `.env` auto-loader, account deletion (`DELETE /api/me`), and blocked HTTP access to `.env` & `data/db.json`.
- **Real User-to-User Opposite-Gender Matching**:
  - Real signed-up accounts appear in opposite-gender feeds alongside seeded profiles (`Male` → Women only, `Female` → Men only).
  - Mutual likes create real matches across both accounts instantly.
  - Haversine distance when users enable **Use My Location**.
- **Real-Time Messaging (SSE)**:
  - Instant message delivery, live typing indicators, online presence, and blue double-tick read receipts (`✓✓`) over `GET /api/events`.
  - Voice notes (`MediaRecorder` → `/api/upload`), photo sharing in chat, and up to 4 profile photos + interest tag picker.
- **Ember Plus Monetization**:
  - Free users: 3 distinct people chat limit (`402 PAYWALL_LIMIT`), blurred/server-redacted **Likes You**, and 1 free 30-min **Boost**.
  - Ember Plus (`INR ₹` & `USD $`): Monthly (`₹499` / `$14.99`), Quarterly (`₹1,199` / `$32.97`), Yearly (`₹2,999` / `$83.88`).
  - **UPI Payments (PhonePe, Paytm, GPay, BHIM)**: default INR payment option with real `phonepe://`, `paytmmp://`, `tez://upi/`, and `upi://` deep links, merchant UPI ID copy, and UTR verification queue in `/admin.html` (set `UPI_MERCHANT_VPA` and `UPI_MERCHANT_NAME` in `.env`).
  - Live **Stripe** & **Razorpay** adapters + HMAC-verified webhook endpoints (`/api/webhooks/stripe`, `/api/webhooks/razorpay`), with safe Demo Mode when keys are unset.
- **Identity & Face Verification (KYC Queue)**:
  - Users can verify via **Live Face Selfie** (browser webcam with oval guide or upload), **PAN Card** (format-validated and stored masked as `XXXXXX234F`), or **Government ID** (Driving Licence, Passport, Voter ID, Masked Aadhaar).
  - Files are stored privately in `DATA_DIR/kyc_private/` (blocked from public HTTP), viewable only with `ADMIN_KEY` in `/admin.html`, and **automatically deleted after approval/rejection**. Approving grants the blue **Verified ✓** badge in real time over SSE.
- **Moderation & Legal**:
  - Admin dashboard at `/admin.html` (default local `ADMIN_KEY`: `ember-admin-2026`) with metrics, safety reports queue, grant/revoke Plus, and user deletion.
  - Terms of Service & Privacy Policy at `/legal.html`.
- **Inclusive**: Open to adults 18+ of every religion, ethnicity, and background.

## Run Locally
```powershell
node server.mjs
```
- **App**: http://localhost:4173
- **Admin**: http://localhost:4173/admin.html
- **Terms & Privacy**: http://localhost:4173/legal.html
- **Demo logins**: `male@ember.demo` / `female@ember.demo` (`password123`)
