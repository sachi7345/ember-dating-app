// Automated pre-deploy smoke test for Ember.
// Usage: node scripts/smoke-test.mjs (defaults to http://localhost:4173)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function readEnvKey(name) {
  if (process.env[name]) return process.env[name];
  const envFile = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envFile)) return '';
  for (const raw of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = raw.match(new RegExp(`^${name}=(.*)$`));
    if (m) return m[1].trim();
  }
  return '';
}

const BASE = process.env.EMBER_TEST_URL || 'http://localhost:4173';
const ADMIN_KEY = readEnvKey('ADMIN_KEY') || 'ember-admin-2026';

function assert(cond, msg) {
  if (!cond) throw new Error(`SMOKE_FAIL: ${msg}`);
}

async function req(urlPath, opts = {}) {
  const res = await fetch(`${BASE}${urlPath}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

// 1. Healthcheck & security headers
const health = await req('/healthz');
assert(health.status === 200 && health.data.status === 'ok', 'Healthcheck failed');
assert(health.data.integrations && typeof health.data.integrations.emailOtp === 'boolean', 'Missing integrations in healthz');
assert(health.headers.get('x-content-type-options') === 'nosniff', 'Missing nosniff header');
assert(health.headers.get('x-frame-options') === 'DENY', 'Missing X-Frame-Options');
assert(Boolean(health.headers.get('content-security-policy')), 'Missing CSP header');

// 2. Static allowlist blocks private/source files
for (const secretPath of ['/server.mjs', '/storage.mjs', '/seed-profiles.mjs', '/package.json', '/.env.example', '/data/db.json', '/data/ember.sqlite']) {
  const r = await fetch(`${BASE}${secretPath}`);
  assert(r.status === 403, `Expected 403 for private path ${secretPath}, got ${r.status}`);
}

// 3. Public PWA & legal assets return 200
for (const pub of ['/', '/admin.html', '/legal.html', '/manifest.webmanifest', '/sw.js', '/robots.txt', '/assets/favicon.svg']) {
  const r = await fetch(`${BASE}${pub}`);
  assert(r.status === 200, `Expected 200 for ${pub}, got ${r.status}`);
}

// 4. Real signup opposite-gender check, boost, match blur, chat limit, read receipt, SSE, admin & delete
const ts = Date.now();
const mSign = await req('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: 'SmokeM', age: 28, gender: 'man', email: `sm_${ts}@local.test`, password: 'password123' }) });
const fSign = await req('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: 'SmokeF', age: 26, gender: 'woman', email: `sf_${ts}@local.test`, password: 'password123' }) });
assert(mSign.status === 201 && fSign.status === 201, 'Signups failed');
const mAuth = { Authorization: `Bearer ${mSign.data.token}` };
const fAuth = { Authorization: `Bearer ${fSign.data.token}` };

const md = await req('/api/discover', { headers: mAuth });
const fd = await req('/api/discover', { headers: fAuth });
assert(md.data.profiles.every((p) => p.gender === 'woman'), 'Male saw non-woman');
assert(fd.data.profiles.every((p) => p.gender === 'man'), 'Female saw non-man');

// Match 4 seed women to verify 3-match blur paywall + 3-chat paywall
for (const id of ['p1', 'p3', 'p5', 'p7']) {
  const sw = await req('/api/swipe', { method: 'POST', headers: mAuth, body: JSON.stringify({ targetId: id, action: 'like' }) });
  assert(sw.status === 200 && sw.data.matched, `Expected match with ${id}`);
  await new Promise((r) => setTimeout(r, 15));
}
const freeMatches = await req('/api/matches', { headers: mAuth });
assert(freeMatches.data.matches.filter((x) => !x.matchLocked).length === 3, 'Expected 3 unlocked matches');
assert(freeMatches.data.matches.filter((x) => x.matchLocked).length === 1, 'Expected 1 locked match');
assert((await req('/api/messages/p7', { headers: mAuth })).status === 402, 'Locked match GET must return 402');

for (const id of ['p1', 'p3', 'p5']) {
  assert((await req(`/api/messages/${id}`, { method: 'POST', headers: mAuth, body: JSON.stringify({ type: 'text', text: 'hi' }) })).status === 201, `Chat failed for ${id}`);
}
const upiIntent = await req('/api/billing/upi/create', { method: 'POST', headers: mAuth, body: JSON.stringify({ plan: 'quarterly', app: 'phonepe' }) });
assert(upiIntent.status === 200 && upiIntent.data.links.phonepe.startsWith('phonepe://pay?') && upiIntent.data.links.paytm.startsWith('paytmmp://pay?') && upiIntent.data.links.gpay.startsWith('tez://upi/pay?'), 'UPI deep links failed');

const checkout = await req('/api/billing/upi/submit', { method: 'POST', headers: mAuth, body: JSON.stringify({ plan: 'quarterly', app: 'phonepe', ref: upiIntent.data.ref }) });
assert(checkout.status === 200 && checkout.data.user.premium.active, 'UPI demo checkout failed');
assert((await req('/api/messages/p7', { method: 'POST', headers: mAuth, body: JSON.stringify({ type: 'text', text: 'unlocked' }) })).status === 201, '4th chat after upgrade failed');

// SSE check
const ac = new AbortController();
const sse = await fetch(`${BASE}/api/events?token=${encodeURIComponent(mSign.data.token)}`, { signal: ac.signal });
assert(sse.status === 200 && (sse.headers.get('content-type') || '').includes('text/event-stream'), 'SSE failed');
ac.abort();

// Admin protection check
assert((await req('/api/admin/overview', { headers: { 'x-admin-key': 'bad' } })).status === 401, 'Admin key guard failed');

// Identity / PAN KYC check: format validation, masking, private file auth, approve + raw purge
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const badPan = await req('/api/verification/submit', { method: 'POST', headers: mAuth, body: JSON.stringify({ method: 'pan', idNumber: 'BAD', docDataUrl: tinyPng }) });
assert(badPan.status === 400, 'Invalid PAN must return 400');

const kycSub = await req('/api/verification/submit', { method: 'POST', headers: mAuth, body: JSON.stringify({ method: 'pan', idNumber: 'ABCDE1234F', docDataUrl: tinyPng }) });
assert(kycSub.status === 202 && kycSub.data.user.verification.maskedId === 'XXXXXX234F', 'PAN masking/submit failed');

const adminOv = await req('/api/admin/overview', { headers: { 'x-admin-key': ADMIN_KEY } });
assert(adminOv.status === 200, 'Admin overview failed');
const kycRec = adminOv.data.verifications.find((v) => v.userId === mSign.data.user.id);
assert(kycRec && kycRec.hasDoc && kycRec.maskedId === 'XXXXXX234F', 'KYC record missing in admin overview');
assert((await fetch(`${BASE}/api/admin/kyc/${kycRec.id}/file/doc`)).status === 401, 'KYC file must reject unauthenticated access');
assert((await fetch(`${BASE}/api/admin/kyc/${kycRec.id}/file/doc`, { headers: { 'x-admin-key': ADMIN_KEY } })).status === 200, 'Admin must view KYC file');

const kycApp = await req(`/api/admin/kyc/${kycRec.id}/approve`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } });
assert(kycApp.status === 200, 'KYC approve failed');
assert((await fetch(`${BASE}/api/admin/kyc/${kycRec.id}/file/doc`, { headers: { 'x-admin-key': ADMIN_KEY } })).status === 404, 'Raw KYC file must be purged after approval');
const meAfterKyc = await req('/api/me', { headers: mAuth });
assert(meAfterKyc.data.user.verified === true, 'User should have verified=true after approval');

// OTP send + verify check (email demo fallback when Resend key is unset)
const otpSend = await req('/api/auth/otp/send', { method: 'POST', headers: mAuth, body: JSON.stringify({ channel: 'email', target: `sm_${ts}@local.test` }) });
assert(otpSend.status === 200 && otpSend.data.demoCode, 'OTP send failed');
const otpVerify = await req('/api/auth/otp/verify', { method: 'POST', headers: mAuth, body: JSON.stringify({ channel: 'email', target: `sm_${ts}@local.test`, code: otpSend.data.demoCode }) });
assert(otpVerify.status === 200 && otpVerify.data.verified === true, 'OTP verify failed');

// Cleanup
assert((await req('/api/me', { method: 'DELETE', headers: mAuth })).status === 200, 'Cleanup male failed');
assert((await req('/api/me', { method: 'DELETE', headers: fAuth })).status === 200, 'Cleanup female failed');

console.log(JSON.stringify({
  result: 'PRODUCTION_SMOKE_PASSED',
  storageDriver: health.data.storage,
  securityHeaders: true,
  sourceFilesBlocked403: true,
  pwaAssets200: true,
  oppositeGenderEnforced: true,
  matchAndChatPaywalls402: true,
  sseLive200: true,
  adminGuardVerified: true,
  kycMaskedAndPurgedVerified: true
}, null, 2));
