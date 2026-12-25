// Vercel Serverless Function router backed by Supabase PostgreSQL + Storage.
// Zero npm dependencies — uses built-in fetch + node:crypto.

import crypto from 'node:crypto';
import { SEED_PROFILES } from '../seed-profiles.mjs';
import { getNotificationStatus, sendEmailOtp, sendSmsOtp } from '../notifications.mjs';
import { getKycProviderStatus, verifyPanWithCashfree } from '../kyc-providers.mjs';
import * as sb from '../lib/supabase.mjs';

const FREE_CHAT_LIMIT = 3;
const FREE_MATCH_LIMIT = 3;
const BOOST_DURATION_MS = 30 * 60 * 1000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_USER_PHOTOS = 4;

const EXT_FROM_MIME = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav'
};

const PLAN_CATALOG = {
  INR: {
    currency: 'INR', symbol: '₹',
    plans: [
      { key: 'monthly', label: 'Monthly', amount: 499, displayPerMonth: '₹499', totalDisplay: '₹499', meta: 'Billed monthly · Flexible', days: 30, unitMinor: 49900, badge: '' },
      { key: 'quarterly', label: 'Quarterly', amount: 1199, displayPerMonth: '₹399', totalDisplay: '₹1,199', meta: '₹1,199 billed every 3 months', days: 90, unitMinor: 119900, badge: 'Save 20%', badgeType: 'popular' },
      { key: 'yearly', label: 'Yearly', amount: 2999, displayPerMonth: '₹249', totalDisplay: '₹2,999', meta: '₹2,999 billed annually', days: 365, unitMinor: 299900, badge: 'Best Value · Save 50%', badgeType: 'best' }
    ]
  },
  USD: {
    currency: 'USD', symbol: '$',
    plans: [
      { key: 'monthly', label: 'Monthly', amount: 14.99, displayPerMonth: '$14.99', totalDisplay: '$14.99', meta: 'Billed monthly · Flexible', days: 30, unitMinor: 1499, badge: '' },
      { key: 'quarterly', label: 'Quarterly', amount: 32.97, displayPerMonth: '$10.99', totalDisplay: '$32.97', meta: '$32.97 billed every 3 months', days: 90, unitMinor: 3297, badge: 'Save 27%', badgeType: 'popular' },
      { key: 'yearly', label: 'Yearly', amount: 83.88, displayPerMonth: '$6.99', totalDisplay: '$83.88', meta: '$83.88 billed annually', days: 365, unitMinor: 8388, badge: 'Best Value · Save 53%', badgeType: 'best' }
    ]
  }
};

function envBool(name, defaultVal) {
  const v = process.env[name];
  if (v === undefined || v === '') return defaultVal;
  return v.toLowerCase() !== 'false';
}

function getSessionSecret() {
  return process.env.SESSION_SECRET || 'ember-fallback-set-SESSION_SECRET';
}

function getAdminKey() {
  return process.env.ADMIN_KEY || '';
}

function isProd() {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(String(password), salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHex] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  return candidate.length === original.length && crypto.timingSafeEqual(candidate, original);
}

function signToken(userId) {
  const payload = Buffer.from(JSON.stringify({ uid: userId, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).uid || null;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function setSessionCookie(res, token) {
  const sec = isProd() ? '; Secure' : '';
  res.setHeader('Set-Cookie', `ember_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${sec}`);
}

function clearSessionCookie(res) {
  const sec = isProd() ? '; Secure' : '';
  res.setHeader('Set-Cookie', `ember_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${sec}`);
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readRawBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('FILE_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBody(req, limitBytes = 8 * 1024 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = await readRawBody(req, limitBytes);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

function defaultFilters() {
  return { minAge: 18, maxAge: 45, maxDistance: 50, intent: 'any', onlineOnly: false, verifiedOnly: false };
}

function makeRefCode(name) {
  const prefix = String(name || 'EMB').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3).padEnd(3, 'X');
  return `${prefix}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function makeFreshUser({ id, name, email, password, age, gender, city, intent, bio, referredBy = '' }) {
  return {
    id, name, email: email.toLowerCase(), passwordHash: hashPassword(password), age, gender,
    city: city || 'Mumbai', job: 'Member', intent: intent || 'Casual fun',
    bio: bio || 'Up for good banter, late-night coffee, and real chemistry.',
    interests: ['Coffee', 'Music', 'Travel'], avatarUrl: '', photos: [], location: null,
    filters: defaultFilters(), swipes: {}, swipeHistory: [], matches: [], messages: {},
    messagedPeople: [], blocked: [], currency: 'INR', boostUntil: 0, freeBoostsLeft: referredBy ? 2 : 1,
    referralCode: makeRefCode(name), referralCount: 0, referredBy,
    verified: false, verification: { status: 'none', method: null, docType: null, maskedId: '', reason: '', submittedAt: 0 },
    premium: { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null },
    createdAt: Date.now()
  };
}

function normalizeGender(val) {
  const v = String(val || '').toLowerCase();
  if (v === 'man' || v === 'male') return 'man';
  if (v === 'woman' || v === 'female') return 'woman';
  return null;
}

function getOppositeGender(g) { return g === 'man' ? 'woman' : 'man'; }
function isRealUserId(id) { return typeof id === 'string' && id.startsWith('u_'); }
function isBoostActive(u) { return Boolean(u.boostUntil && u.boostUntil > Date.now()); }
function isFreeBetaMode() {
  return envBool('FREE_BETA_MODE', false);
}

function hasPlusAccess(u) {
  return isFreeBetaMode() || isPremiumActive(u);
}

function isPremiumActive(u) {
  if (!u.premium || !u.premium.active) return false;
  if (u.premium.expiresAt && u.premium.expiresAt <= Date.now()) {
    u.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
    return false;
  }
  return true;
}

function maskIdNumber(raw) {
  const clean = String(raw || '').replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';
  return clean.length <= 4 ? 'X'.repeat(clean.length) : `${'X'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

function haversineKm(a, b) {
  if (!a || !b || typeof a.lat !== 'number' || typeof b.lat !== 'number') return null;
  const R = 6371;
  const r = (d) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.max(1, Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x))));
}

function toPublicProfile(target, viewer) {
  const dist = haversineKm(viewer?.location, target.location);
  const photos = target.photos?.length ? target.photos : target.avatarUrl ? [target.avatarUrl] : [target.gender === 'man' ? 'assets/rohan.jpg' : 'assets/aanya.jpg'];
  return {
    id: target.id, isRealUser: true, name: target.name, age: target.age, gender: target.gender,
    city: target.city || 'Nearby', distanceKm: dist !== null ? dist : 8, job: target.job || 'Ember Member',
    intent: target.intent || 'Casual fun', verified: Boolean(target.verified), online: true,
    boosted: isBoostActive(target),
    likesYou: Boolean(viewer && target.swipes && (target.swipes[viewer.id] === 'like' || target.swipes[viewer.id] === 'super')),
    accent: target.gender === 'man' ? 'linear-gradient(135deg, #3b82f6, #1d4ed8)' : 'linear-gradient(135deg, #ff7a59, #c9184a)',
    photos, bio: target.bio || 'New on Ember—say hi!', interests: target.interests?.length ? target.interests : ['Coffee', 'Music'],
    prompt: { q: 'What I am looking for', a: target.intent || 'Good conversation and real chemistry.' }
  };
}

function sanitizeUser(u) {
  const plus = isPremiumActive(u);
  const betaFree = isFreeBetaMode();
  const photos = Array.isArray(u.photos) ? u.photos : u.avatarUrl ? [u.avatarUrl] : [];
  const referralCode = u.referralCode || makeRefCode(u.name);
  return {
    id: u.id, name: u.name, email: u.email, age: u.age, gender: u.gender,
    lookingForGender: getOppositeGender(u.gender), city: u.city, job: u.job || 'Member',
    intent: u.intent, bio: u.bio, interests: u.interests || [], avatarUrl: u.avatarUrl || photos[0] || '',
    photos, locationSet: Boolean(u.location), filters: u.filters || defaultFilters(), currency: u.currency || 'INR',
    messagedPeople: u.messagedPeople || [], freeChatsUsed: (u.messagedPeople || []).length,
    freeChatLimit: FREE_CHAT_LIMIT, freeMatchLimit: FREE_MATCH_LIMIT,
    referralCode, referralCount: u.referralCount || 0, referredBy: u.referredBy || '',
    betaFree,
    verified: Boolean(u.verified),
    verification: u.verification || { status: u.verified ? 'verified' : 'none', method: null, docType: null, maskedId: '', reason: '', submittedAt: 0 },
    boostUntil: isBoostActive(u) ? u.boostUntil : 0, freeBoostsLeft: u.freeBoostsLeft ?? 1,
    premium: { ...u.premium, active: plus }, canUndo: (u.swipeHistory || []).length > 0
  };
}

function isUpiOnlyMode() {
  return envBool('UPI_ONLY_MODE', false);
}

function getGatewayStatus() {
  const upiOnly = isUpiOnlyMode();
  return {
    upiOnly,
    stripeConfigured: !upiOnly && Boolean(process.env.STRIPE_SECRET_KEY),
    stripeWebhookConfigured: !upiOnly && Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    razorpayConfigured: !upiOnly && Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    razorpayWebhookConfigured: !upiOnly && Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
    razorpayKeyId: upiOnly ? null : (process.env.RAZORPAY_KEY_ID || null),
    upiConfigured: Boolean(process.env.UPI_MERCHANT_VPA),
    upiMerchantVpa: process.env.UPI_MERCHANT_VPA || null,
    upiMerchantName: process.env.UPI_MERCHANT_NAME || 'Ember',
    demoAvailable: envBool('ENABLE_DEMO_MODE', true),
    ...getNotificationStatus(),
    ...getKycProviderStatus()
  };
}

function getFreeUnlockedMatchIds(u) {
  const ordered = [...(u.matches || [])].filter((m) => !(u.blocked || []).includes(m.id)).sort((a, b) => (a.matchedAt || 0) - (b.matchedAt || 0));
  return new Set(ordered.slice(0, FREE_MATCH_LIMIT).map((m) => m.id));
}

function buildMatchesPayload(u, allUsers) {
  const targetGender = getOppositeGender(u.gender);
  const plus = hasPlusAccess(u);
  const freeIds = plus ? null : getFreeUnlockedMatchIds(u);
  const out = [];
  for (const m of u.matches || []) {
    if ((u.blocked || []).includes(m.id)) continue;
    const seed = SEED_PROFILES.find((p) => p.id === m.id);
    const real = seed ? null : allUsers.find((x) => x.id === m.id);
    const profile = seed ? { ...seed, isRealUser: false, boosted: false } : (real ? toPublicProfile(real, u) : null);
    if (!profile || profile.gender !== targetGender) continue;
    const msgs = (u.messages || {})[m.id] || [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const matchLocked = !plus && !freeIds.has(m.id);
    const chatUnlocked = plus || (u.messagedPeople || []).includes(m.id) || (u.messagedPeople || []).length < FREE_CHAT_LIMIT;
    out.push({
      id: m.id, matchedAt: m.matchedAt, unread: Boolean(m.unread), messageCount: msgs.length,
      matchLocked, unlocked: !matchLocked && chatUnlocked, lastMessage: matchLocked ? null : last,
      profile: matchLocked
        ? { id: profile.id, locked: true, name: 'New Match', age: profile.age, intent: profile.intent, distanceKm: profile.distanceKm, accent: profile.accent, photos: [profile.photos[0]] }
        : profile
    });
  }
  return out;
}

function getAllCandidates(viewer, allUsers) {
  const targetGender = getOppositeGender(viewer.gender);
  const realC = allUsers.filter((u) => u.id !== viewer.id && u.gender === targetGender && !(u.blocked || []).includes(viewer.id)).map((u) => toPublicProfile(u, viewer));
  const seedC = envBool('SHOW_SEED_PROFILES', true)
    ? SEED_PROFILES.filter((p) => p.gender === targetGender).map((p) => ({ ...p, isRealUser: false, boosted: false }))
    : [];
  return [...realC, ...seedC].sort((a, b) => (a.boosted !== b.boosted ? (a.boosted ? -1 : 1) : (a.isRealUser !== b.isRealUser ? (a.isRealUser ? -1 : 1) : 0)));
}

function activateSub(u, { planKey, currency, gateway }) {
  const cat = PLAN_CATALOG[currency === 'USD' ? 'USD' : 'INR'];
  const plan = cat.plans.find((p) => p.key === planKey) || cat.plans[1];
  const now = Date.now();
  u.currency = cat.currency;
  u.premium = { active: true, plan: plan.key, currency: cat.currency, gateway: gateway || 'demo', activatedAt: now, expiresAt: now + plan.days * 86400000 };
  return plan;
}

function parseDataUrl(dataUrl, allowedRegex) {
  const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('INVALID_DATA_URL');
  const mimeType = match[1].toLowerCase().split(';')[0];
  const ext = EXT_FROM_MIME[mimeType];
  if (!ext || (allowedRegex && !allowedRegex.test(ext))) throw new Error('UNSUPPORTED_MEDIA_TYPE');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) throw new Error('FILE_TOO_LARGE');
  return { buffer, mimeType, ext };
}

function isAdmin(req) {
  const expected = getAdminKey();
  const given = req.headers['x-admin-key'] || '';
  if (!expected || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function getAuthToken(req, urlObj) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (urlObj.searchParams.get('token')) return urlObj.searchParams.get('token');
  return parseCookies(req).ember_session || '';
}

export default async function handler(req, res) {
  const urlObj = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';

  try {
    // Healthcheck
    if (method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, {
        status: sb.isSupabaseConfigured() ? 'ok' : 'missing_supabase_env',
        storage: 'supabase-postgres',
        runtime: 'vercel-serverless',
        demoMode: envBool('ENABLE_DEMO_MODE', true),
        freeBetaMode: isFreeBetaMode(),
        integrations: {
          supabase: sb.isSupabaseConfigured(),
          emailOtp: getNotificationStatus().emailConfigured,
          smsOtp: getNotificationStatus().smsConfigured,
          autoKyc: getKycProviderStatus().cashfreeConfigured,
          razorpay: !isUpiOnlyMode() && Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
          stripe: !isUpiOnlyMode() && Boolean(process.env.STRIPE_SECRET_KEY),
          directUpi: Boolean(process.env.UPI_MERCHANT_VPA),
          upiOnly: isUpiOnlyMode()
        }
      });
    }

    // SSE gracefully falls back to polling on serverless Vercel
    if (method === 'GET' && pathname === '/api/events') {
      res.setHeader('X-Ember-Realtime', 'poll');
      res.statusCode = 204;
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/plans') {
      const curr = urlObj.searchParams.get('currency') === 'USD' ? 'USD' : 'INR';
      return sendJson(res, 200, { ...PLAN_CATALOG[curr], freeChatLimit: FREE_CHAT_LIMIT, gateways: getGatewayStatus() });
    }

    if (!sb.isSupabaseConfigured()) {
      return sendJson(res, 503, { error: 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables.' });
    }

    // Public city waitlist endpoint
    if (method === 'POST' && pathname === '/api/waitlist') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const city = String(body.city || '').trim().slice(0, 50);
      const gender = normalizeGender(body.gender) || 'unspecified';
      if (!email || !email.includes('@')) return sendJson(res, 400, { error: 'Enter a valid email address.' });
      if (!city) return sendJson(res, 400, { error: 'Enter your city.' });
      const list = (await sb.getMeta('waitlist', [])) || [];
      if (list.some((w) => w.email === email)) {
        return sendJson(res, 200, { ok: true, alreadyJoined: true, message: 'You are already on the waitlist!' });
      }
      const entry = { id: `wl_${crypto.randomBytes(4).toString('hex')}`, email, city, gender, ts: Date.now() };
      list.unshift(entry);
      await sb.setMeta('waitlist', list.slice(0, 5000));
      return sendJson(res, 201, { ok: true, position: list.length, message: `You're #${list.length} on the ${city} waitlist!` });
    }

    // Auth routes
    if (method === 'POST' && pathname === '/api/auth/signup') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 30);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const age = Number(body.age);
      const gender = normalizeGender(body.gender);
      const refCode = String(body.refCode || '').trim().toUpperCase().slice(0, 12);
      if (!name || !email.includes('@') || password.length < 6 || !Number.isFinite(age) || age < 18 || !gender) {
        return sendJson(res, 400, { error: 'Please complete all fields (18+, valid email, 6+ char password, Male/Female).' });
      }
      if (await sb.getUserByEmail(email)) return sendJson(res, 409, { error: 'An account with this email already exists.' });

      let referredBy = '';
      if (refCode) {
        const allUsers = await sb.listUsers();
        const referrer = allUsers.find((u) => (u.referralCode || '').toUpperCase() === refCode);
        if (referrer) {
          referredBy = referrer.id;
          referrer.referralCount = (referrer.referralCount || 0) + 1;
          referrer.freeBoostsLeft = (referrer.freeBoostsLeft || 0) + 1;
          if (referrer.referralCount >= 2 && !isPremiumActive(referrer)) {
            const now = Date.now();
            referrer.premium = { active: true, plan: 'referral-7d', currency: 'INR', gateway: 'referral', activatedAt: now, expiresAt: now + 7 * 86400000 };
          }
          await sb.upsertUser(referrer);
        }
      }

      const user = makeFreshUser({ id: `u_${crypto.randomBytes(6).toString('hex')}`, name, email, password, age: Math.round(age), gender, city: body.city, intent: body.intent, bio: body.bio, referredBy });
      await sb.upsertUser(user);
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 201, { token, user: sanitizeUser(user), referralApplied: Boolean(referredBy) });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readBody(req);
      const user = await sb.getUserByEmail(String(body.email || '').trim().toLowerCase());
      if (!user || !verifyPassword(body.password || '', user.passwordHash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 200, { token, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/auth/demo') {
      if (!isAdmin(req) && !envBool('ENABLE_DEMO_MODE', false)) {
        return sendJson(res, 403, { error: 'Demo login is restricted to admins.' });
      }
      const body = await readBody(req);
      const gender = normalizeGender(body.gender) || 'man';
      const id = gender === 'man' ? 'u_demo_male' : 'u_demo_female';
      let user = await sb.getUserById(id);
      if (!user) {
        user = makeFreshUser({ id, name: gender === 'man' ? 'Rohan' : 'Priya', email: gender === 'man' ? 'male@ember.demo' : 'female@ember.demo', password: 'password123', age: gender === 'man' ? 27 : 25, gender });
        await sb.upsertUser(user);
      }
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 200, { token, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/auth/forgot') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const user = await sb.getUserByEmail(email);
      if (!user) return sendJson(res, 200, { ok: true, message: 'If that account exists, a reset code was sent.' });
      const tokens = (await sb.getMeta('resetTokens', {})) || {};
      const code = crypto.randomBytes(3).toString('hex').toUpperCase();
      tokens[email] = { code, expiresAt: Date.now() + 15 * 60 * 1000 };
      await sb.setMeta('resetTokens', tokens);
      const sent = await sendEmailOtp({ to: email, code, purpose: 'reset' });
      return sendJson(res, 200, { ok: true, ...(sent.sent || isProd() ? {} : { demoCode: code }), message: sent.sent ? 'Reset code emailed.' : 'Check your email provider configuration.' });
    }

    if (method === 'POST' && pathname === '/api/auth/reset') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const tokens = (await sb.getMeta('resetTokens', {})) || {};
      const rec = tokens[email];
      if (!rec || rec.expiresAt < Date.now() || rec.code !== String(body.code || '').trim().toUpperCase()) {
        return sendJson(res, 400, { error: 'Invalid or expired reset code.' });
      }
      if (String(body.newPassword || '').length < 6) return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      const user = await sb.getUserByEmail(email);
      if (!user) return sendJson(res, 404, { error: 'User not found.' });
      user.passwordHash = hashPassword(body.newPassword);
      delete tokens[email];
      await sb.setMeta('resetTokens', tokens);
      await sb.upsertUser(user);
      return sendJson(res, 200, { ok: true });
    }

    // Webhooks
    if (method === 'POST' && pathname === '/api/webhooks/stripe') {
      const secret = process.env.STRIPE_WEBHOOK_SECRET || '';
      const raw = await readRawBody(req);
      if (!secret) return sendJson(res, 400, { error: 'STRIPE_WEBHOOK_SECRET not configured.' });
      const parts = Object.fromEntries(String(req.headers['stripe-signature'] || '').split(',').map((p) => p.split('=')));
      const exp = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw.toString('utf8')}`).digest('hex');
      if (!parts.v1 || exp.length !== parts.v1.length || !crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(parts.v1))) {
        return sendJson(res, 400, { error: 'Invalid Stripe signature.' });
      }
      const ev = JSON.parse(raw.toString('utf8'));
      if (ev.type === 'checkout.session.completed' && ev.data?.object?.metadata?.userId) {
        const u = await sb.getUserById(ev.data.object.metadata.userId);
        if (u) { activateSub(u, { planKey: ev.data.object.metadata.plan || 'quarterly', currency: ev.data.object.metadata.currency || 'USD', gateway: 'stripe' }); await sb.upsertUser(u); }
      }
      return sendJson(res, 200, { received: true });
    }

    if (method === 'POST' && pathname === '/api/webhooks/razorpay') {
      const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
      const raw = await readRawBody(req);
      if (!secret) return sendJson(res, 400, { error: 'RAZORPAY_WEBHOOK_SECRET not configured.' });
      const sig = String(req.headers['x-razorpay-signature'] || '');
      const exp = crypto.createHmac('sha256', secret).update(raw).digest('hex');
      if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) {
        return sendJson(res, 400, { error: 'Invalid Razorpay signature.' });
      }
      const ev = JSON.parse(raw.toString('utf8'));
      const entity = ev.payload?.payment?.entity || {};
      if (ev.event === 'payment.captured' && entity.notes?.userId) {
        const u = await sb.getUserById(entity.notes.userId);
        if (u) { activateSub(u, { planKey: entity.notes.plan || 'quarterly', currency: entity.notes.currency || 'INR', gateway: 'razorpay' }); await sb.upsertUser(u); }
      }
      return sendJson(res, 200, { received: true });
    }

    // Admin routes
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return sendJson(res, 401, { error: 'Invalid admin key.' });

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const [users, reports, upiPayments, verifications, waitlist] = await Promise.all([
          sb.listUsers(), sb.listReports(), sb.listUpiPayments(), sb.listVerifications(), sb.getMeta('waitlist', [])
        ]);
        const wl = Array.isArray(waitlist) ? waitlist : [];
        const cityCounts = {};
        for (const u of users) {
          const c = String(u.city || 'Unknown').trim();
          cityCounts[c] = (cityCounts[c] || 0) + 1;
        }
        for (const w of wl) {
          const c = String(w.city || 'Unknown').trim();
          cityCounts[c] = (cityCounts[c] || 0) + 1;
        }
        const topCities = Object.entries(cityCounts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([city, count]) => ({ city, count }));

        return sendJson(res, 200, {
          metrics: {
            totalUsers: users.length,
            maleUsers: users.filter((u) => u.gender === 'man').length,
            femaleUsers: users.filter((u) => u.gender === 'woman').length,
            activeSubscribers: users.filter((u) => isPremiumActive(u)).length,
            totalMatches: users.reduce((s, u) => s + (u.matches || []).length, 0),
            totalMessages: users.reduce((s, u) => s + Object.values(u.messages || {}).reduce((a, l) => a + l.length, 0), 0),
            openReports: reports.filter((r) => r.status === 'open').length,
            pendingUpi: upiPayments.filter((p) => p.status === 'pending').length,
            pendingKyc: verifications.filter((v) => v.status === 'pending').length,
            waitlistCount: wl.length,
            onlineNow: users.length
          },
          funnel: {
            signups: users.length,
            withPhoto: users.filter((u) => (u.photos || []).length > 0 || Boolean(u.avatarUrl)).length,
            firstSwipe: users.filter((u) => Object.keys(u.swipes || {}).length > 0).length,
            firstMatch: users.filter((u) => (u.matches || []).length > 0).length,
            firstMessage: users.filter((u) => (u.messagedPeople || []).length > 0).length,
            referralsConverted: users.reduce((s, u) => s + (u.referralCount || 0), 0)
          },
          topCities,
          waitlist: wl.slice(0, 100),
          reports, upiPayments,
          verifications: verifications.map((v) => ({ id: v.id, userId: v.userId, userName: v.userName, userEmail: v.userEmail, method: v.method, docType: v.docType, maskedId: v.maskedId, hasSelfie: Boolean(v.selfiePath), hasDoc: Boolean(v.docPath), status: v.status, reason: v.reason || '', ts: v.ts })),
          users: users.map((u) => ({ id: u.id, name: u.name, age: u.age, email: u.email, gender: u.gender, freeChatsUsed: (u.messagedPeople || []).length, referralCount: u.referralCount || 0, premiumActive: isPremiumActive(u), premiumPlan: u.premium?.plan || null, boostActive: isBoostActive(u) }))
        });
      }

      const upiApp = pathname.match(/^\/api\/admin\/upi\/([^/]+)\/approve$/);
      if (upiApp && method === 'POST') {
        const rec = await sb.getUpiPaymentById(upiApp[1]);
        if (!rec) return sendJson(res, 404, { error: 'Not found' });
        const u = await sb.getUserById(rec.userId);
        if (u) { activateSub(u, { planKey: rec.plan, currency: 'INR', gateway: `upi:${rec.app}` }); await sb.upsertUser(u); }
        rec.status = 'approved'; rec.reviewedAt = Date.now(); await sb.upsertUpiPayment(rec);
        return sendJson(res, 200, { ok: true });
      }
      const upiRej = pathname.match(/^\/api\/admin\/upi\/([^/]+)\/reject$/);
      if (upiRej && method === 'POST') {
        const rec = await sb.getUpiPaymentById(upiRej[1]);
        if (!rec) return sendJson(res, 404, { error: 'Not found' });
        rec.status = 'rejected'; rec.reviewedAt = Date.now(); await sb.upsertUpiPayment(rec);
        return sendJson(res, 200, { ok: true });
      }
      const kycFile = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/file\/(selfie|doc)$/);
      if (kycFile && method === 'GET') {
        const rec = await sb.getVerificationById(kycFile[1]);
        const objPath = rec && (kycFile[2] === 'selfie' ? rec.selfiePath : rec.docPath);
        if (!objPath) return sendJson(res, 404, { error: 'File purged or missing.' });
        const dl = await sb.downloadPrivateObject({ objectPath: objPath });
        if (!dl) return sendJson(res, 404, { error: 'File not found.' });
        res.statusCode = 200; res.setHeader('Content-Type', dl.contentType); res.setHeader('Cache-Control', 'no-store');
        res.end(dl.buffer); return;
      }
      const kycApp = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/approve$/);
      if (kycApp && method === 'POST') {
        const rec = await sb.getVerificationById(kycApp[1]);
        if (!rec) return sendJson(res, 404, { error: 'Not found' });
        await Promise.all([sb.deletePrivateObject({ objectPath: rec.selfiePath }), sb.deletePrivateObject({ objectPath: rec.docPath })]);
        rec.selfiePath = ''; rec.docPath = ''; rec.status = 'verified'; rec.reviewedAt = Date.now();
        await sb.upsertVerification(rec);
        const u = await sb.getUserById(rec.userId);
        if (u) { u.verified = true; u.verification = { status: 'verified', method: rec.method, docType: rec.docType, maskedId: rec.maskedId, reason: '', submittedAt: rec.ts }; await sb.upsertUser(u); }
        return sendJson(res, 200, { ok: true });
      }
      const kycRej = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/reject$/);
      if (kycRej && method === 'POST') {
        const body = await readBody(req);
        const rec = await sb.getVerificationById(kycRej[1]);
        if (!rec) return sendJson(res, 404, { error: 'Not found' });
        await Promise.all([sb.deletePrivateObject({ objectPath: rec.selfiePath }), sb.deletePrivateObject({ objectPath: rec.docPath })]);
        rec.selfiePath = ''; rec.docPath = ''; rec.status = 'rejected'; rec.reason = String(body.reason || 'Please retry.').slice(0, 180);
        await sb.upsertVerification(rec);
        const u = await sb.getUserById(rec.userId);
        if (u) { u.verified = false; u.verification = { status: 'rejected', method: rec.method, docType: rec.docType, maskedId: rec.maskedId, reason: rec.reason, submittedAt: rec.ts }; await sb.upsertUser(u); }
        return sendJson(res, 200, { ok: true });
      }
      const repRes = pathname.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/);
      if (repRes && method === 'POST') {
        const reps = await sb.listReports();
        const r = reps.find((x) => x.id === repRes[1]);
        if (!r) return sendJson(res, 404, { error: 'Not found' });
        r.status = 'resolved'; await sb.upsertReport(r);
        return sendJson(res, 200, { ok: true });
      }
      const planSet = pathname.match(/^\/api\/admin\/users\/([^/]+)\/plan$/);
      if (planSet && method === 'POST') {
        const body = await readBody(req);
        const u = await sb.getUserById(planSet[1]);
        if (!u) return sendJson(res, 404, { error: 'Not found' });
        if (body.active) activateSub(u, { planKey: body.plan || 'quarterly', currency: u.currency || 'INR', gateway: 'admin' });
        else u.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
        await sb.upsertUser(u);
        return sendJson(res, 200, { ok: true });
      }
      const delU = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (delU && method === 'DELETE') {
        await sb.deleteUserById(delU[1]);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'Admin route not found.' });
    }

    // Authenticated routes
    const uid = verifyToken(getAuthToken(req, urlObj));
    const user = uid ? await sb.getUserById(uid) : null;
    if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });

    if (method === 'GET' && pathname === '/api/me') return sendJson(res, 200, { user: sanitizeUser(user), gateways: getGatewayStatus() });

    if (method === 'PATCH' && pathname === '/api/me') {
      const body = await readBody(req);
      if (body.name !== undefined) user.name = String(body.name).trim().slice(0, 30) || user.name;
      if (body.age !== undefined) { const a = Math.round(Number(body.age)); if (a >= 18 && a <= 99) user.age = a; }
      if (body.gender !== undefined) { const g = normalizeGender(body.gender); if (g) user.gender = g; }
      if (body.city !== undefined) user.city = String(body.city).trim().slice(0, 40);
      if (body.job !== undefined) user.job = String(body.job).trim().slice(0, 40);
      if (body.intent !== undefined) user.intent = String(body.intent).trim().slice(0, 40);
      if (body.bio !== undefined) user.bio = String(body.bio).trim().slice(0, 240);
      if (Array.isArray(body.interests)) user.interests = body.interests.map((x) => String(x).trim().slice(0, 24)).filter(Boolean).slice(0, 8);
      if (Array.isArray(body.photos)) { user.photos = body.photos.map(String).filter(Boolean).slice(0, MAX_USER_PHOTOS); user.avatarUrl = user.photos[0] || ''; }
      if (body.location && typeof body.location.lat === 'number') user.location = { lat: Number(body.location.lat.toFixed(4)), lng: Number(body.location.lng.toFixed(4)) };
      if (body.filters && typeof body.filters === 'object') {
        user.filters = { minAge: Math.max(18, Number(body.filters.minAge) || 18), maxAge: Math.min(60, Number(body.filters.maxAge) || 45), maxDistance: Math.max(2, Math.min(100, Number(body.filters.maxDistance) || 50)), intent: String(body.filters.intent || 'any'), onlineOnly: Boolean(body.filters.onlineOnly), verifiedOnly: Boolean(body.filters.verifiedOnly) };
      }
      await sb.upsertUser(user);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (method === 'DELETE' && pathname === '/api/me') {
      await sb.deleteUserById(user.id);
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/me/reset') {
      user.swipes = {}; user.swipeHistory = []; user.matches = []; user.messages = {}; user.messagedPeople = []; user.blocked = []; user.boostUntil = 0; user.freeBoostsLeft = 1;
      user.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null }; user.filters = defaultFilters();
      await sb.upsertUser(user);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/boost') {
      if (!isPremiumActive(user) && (user.freeBoostsLeft || 0) <= 0) return sendJson(res, 402, { code: 'PAYWALL_BOOST', error: 'Upgrade to Ember Plus for unlimited boosts.' });
      if (!isPremiumActive(user)) user.freeBoostsLeft = Math.max(0, (user.freeBoostsLeft || 0) - 1);
      user.boostUntil = Date.now() + BOOST_DURATION_MS;
      await sb.upsertUser(user);
      return sendJson(res, 200, { boostUntil: user.boostUntil, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/upload') {
      const body = await readBody(req);
      const { buffer, mimeType, ext } = parseDataUrl(body.dataUrl);
      const objectPath = `${user.id}/${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
      const publicUrl = await sb.uploadStorageObject({ bucket: sb.PUBLIC_BUCKET, objectPath, buffer, contentType: mimeType });
      return sendJson(res, 201, { url: publicUrl, mimeType, size: buffer.length });
    }

    if (method === 'POST' && pathname === '/api/verification/submit') {
      const body = await readBody(req, 12 * 1024 * 1024);
      const kycMethod = ['face', 'pan', 'govt_id'].includes(body.method) ? body.method : null;
      if (!kycMethod) return sendJson(res, 400, { error: 'Choose Face Selfie, PAN Card, or Govt ID.' });
      const rawId = String(body.idNumber || '').replace(/\s+/g, '').toUpperCase();
      if (kycMethod === 'pan' && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(rawId)) return sendJson(res, 400, { error: 'Enter a valid 10-character PAN (e.g. ABCDE1234F).' });
      const maskedId = maskIdNumber(rawId);

      // Automated PAN via Cashfree if configured
      if (kycMethod === 'pan') {
        const auto = await verifyPanWithCashfree({ pan: rawId, name: user.name }).catch((e) => ({ provider: 'cashfree', valid: false, error: e.message }));
        if (auto && auto.provider === 'cashfree') {
          const rec = { id: `kyc_${crypto.randomBytes(6).toString('hex')}`, userId: user.id, userName: user.name, userEmail: user.email, method: kycMethod, docType: 'PAN Card (Cashfree)', maskedId, selfiePath: '', docPath: '', status: auto.valid ? 'verified' : 'rejected', reason: auto.valid ? '' : (auto.error || 'Invalid PAN'), ts: Date.now() };
          await sb.upsertVerification(rec);
          user.verified = Boolean(auto.valid);
          user.verification = { status: rec.status, method: kycMethod, docType: rec.docType, maskedId, reason: rec.reason, submittedAt: rec.ts };
          await sb.upsertUser(user);
          return sendJson(res, auto.valid ? 200 : 400, { autoVerified: true, message: auto.valid ? 'PAN verified!' : rec.reason, user: sanitizeUser(user) });
        }
      }

      let selfiePath = '', docPath = '';
      if (body.selfieDataUrl) {
        const p = parseDataUrl(body.selfieDataUrl, /^\.(jpg|png|webp)$/);
        selfiePath = `${user.id}/selfie_${Date.now()}${p.ext}`;
        await sb.uploadStorageObject({ bucket: sb.KYC_BUCKET, objectPath: selfiePath, buffer: p.buffer, contentType: p.mimeType });
      }
      if (body.docDataUrl) {
        const p = parseDataUrl(body.docDataUrl, /^\.(jpg|png|webp)$/);
        docPath = `${user.id}/doc_${Date.now()}${p.ext}`;
        await sb.uploadStorageObject({ bucket: sb.KYC_BUCKET, objectPath: docPath, buffer: p.buffer, contentType: p.mimeType });
      }
      const docType = kycMethod === 'face' ? 'Live Selfie' : kycMethod === 'pan' ? 'PAN Card' : String(body.docType || 'Driving Licence').slice(0, 40);
      const rec = { id: `kyc_${crypto.randomBytes(6).toString('hex')}`, userId: user.id, userName: user.name, userEmail: user.email, method: kycMethod, docType, maskedId, selfiePath, docPath, status: 'pending', reason: '', ts: Date.now() };
      await sb.upsertVerification(rec);
      user.verification = { status: 'pending', method: kycMethod, docType, maskedId, reason: '', submittedAt: rec.ts };
      await sb.upsertUser(user);
      return sendJson(res, 202, { message: 'Submitted for verification! Raw files stay private and auto-delete after review.', user: sanitizeUser(user) });
    }

    if (method === 'GET' && pathname === '/api/discover') {
      const allUsers = await sb.listUsers();
      const f = user.filters || defaultFilters();
      const deck = getAllCandidates(user, allUsers).filter((p) => {
        if ((user.blocked || []).includes(p.id) || (user.swipes && user.swipes[p.id])) return false;
        if (p.age < f.minAge || p.age > f.maxAge || p.distanceKm > f.maxDistance) return false;
        if (f.intent !== 'any' && p.intent !== f.intent) return false;
        if (f.onlineOnly && !p.online) return false;
        if (f.verifiedOnly && !p.verified) return false;
        return true;
      });
      const likes = getAllCandidates(user, allUsers).filter((p) => p.likesYou && !(user.blocked || []).includes(p.id) && !(user.matches || []).some((m) => m.id === p.id) && (user.swipes || {})[p.id] !== 'pass');
      const matches = buildMatchesPayload(user, allUsers);
      return sendJson(res, 200, { profiles: deck, counts: { remaining: deck.length, likes: likes.length, matches: matches.length, unread: matches.filter((m) => m.unread).length }, lockedToGender: getOppositeGender(user.gender) });
    }

    if (method === 'GET' && pathname === '/api/likes') {
      const allUsers = await sb.listUsers();
      const raw = getAllCandidates(user, allUsers).filter((p) => p.likesYou && !(user.blocked || []).includes(p.id) && !(user.matches || []).some((m) => m.id === p.id) && (user.swipes || {})[p.id] !== 'pass');
      const plus = hasPlusAccess(user);
      return sendJson(res, 200, { unlocked: plus, profiles: plus ? raw : raw.map((p) => ({ id: p.id, locked: true, name: 'Someone likes you', age: p.age, intent: p.intent, distanceKm: p.distanceKm, accent: p.accent, photos: [p.photos[0]] })), lockedToGender: getOppositeGender(user.gender) });
    }

    if (method === 'GET' && pathname === '/api/matches') {
      const allUsers = await sb.listUsers();
      return sendJson(res, 200, { matches: buildMatchesPayload(user, allUsers), user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/swipe') {
      const body = await readBody(req);
      const targetId = String(body.targetId || '');
      const action = body.action;
      if (!['like', 'pass', 'super'].includes(action)) return sendJson(res, 400, { error: 'Invalid swipe action.' });
      const seed = SEED_PROFILES.find((p) => p.id === targetId);
      const other = seed ? null : await sb.getUserById(targetId);
      const target = seed ? { ...seed, isRealUser: false } : (other ? toPublicProfile(other, user) : null);
      if (!target || target.gender !== getOppositeGender(user.gender)) return sendJson(res, 403, { error: 'Not in your discovery pool.' });
      if (!user.swipes) user.swipes = {};
      user.swipes[targetId] = action;
      const matched = (action === 'like' || action === 'super') && (other ? (other.swipes && (other.swipes[user.id] === 'like' || other.swipes[user.id] === 'super')) : Boolean(target.likesYou));
      user.swipeHistory = [...(user.swipeHistory || []), { id: targetId, action, matched }];
      if (matched) {
        const now = Date.now();
        if (!(user.matches || []).some((m) => m.id === targetId)) { user.matches = [{ id: targetId, matchedAt: now, unread: true }, ...(user.matches || [])]; user.messages[targetId] = user.messages[targetId] || []; }
        if (other) { if (!(other.matches || []).some((m) => m.id === user.id)) { other.matches = [{ id: user.id, matchedAt: now, unread: true }, ...(other.matches || [])]; other.messages[user.id] = other.messages[user.id] || []; } await sb.upsertUser(other); }
      }
      await sb.upsertUser(user);
      return sendJson(res, 200, { matched, profile: target, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/swipe/undo') {
      const last = (user.swipeHistory || []).pop();
      if (!last) return sendJson(res, 400, { error: 'Nothing to undo.' });
      delete user.swipes[last.id];
      if (last.matched) user.matches = (user.matches || []).filter((m) => m.id !== last.id);
      await sb.upsertUser(user);
      return sendJson(res, 200, { restored: { id: last.id }, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/swipes/reset') {
      user.swipes = {}; user.swipeHistory = []; await sb.upsertUser(user);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (pathname.startsWith('/api/typing/') && method === 'POST') return sendJson(res, 200, { ok: true });

    if (method === 'POST' && pathname === '/api/safety/unmatch') {
      const { targetId } = await readBody(req);
      user.matches = (user.matches || []).filter((m) => m.id !== targetId);
      delete user.messages[targetId];
      await sb.upsertUser(user);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/safety/block') {
      const body = await readBody(req);
      const targetId = String(body.targetId || '');
      if (targetId && !(user.blocked || []).includes(targetId)) user.blocked = [...(user.blocked || []), targetId];
      user.matches = (user.matches || []).filter((m) => m.id !== targetId);
      delete user.messages[targetId];
      await sb.upsertUser(user);
      await sb.upsertReport({ id: `r_${crypto.randomBytes(5).toString('hex')}`, reporterId: user.id, reporterName: user.name, targetId, targetName: targetId, reason: String(body.reason || 'Reported via app').slice(0, 200), status: 'open', ts: Date.now() });
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    const msgMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
    if (msgMatch && method === 'GET') {
      const peerId = msgMatch[1];
      const seed = SEED_PROFILES.find((p) => p.id === peerId);
      const other = seed ? null : await sb.getUserById(peerId);
      const peer = seed ? { ...seed, isRealUser: false } : (other ? toPublicProfile(other, user) : null);
      if (!peer || peer.gender !== getOppositeGender(user.gender)) return sendJson(res, 404, { error: 'Match not found.' });
      if (!hasPlusAccess(user) && !getFreeUnlockedMatchIds(user).has(peerId)) {
        return sendJson(res, 402, { code: 'PAYWALL_MATCH_LIMIT', limit: FREE_MATCH_LIMIT, error: 'Upgrade to Ember Plus to view and message new matches.' });
      }
      const match = (user.matches || []).find((m) => m.id === peerId);
      if (match) match.unread = false;
      const list = (user.messages || {})[peerId] || [];
      const now = Date.now();
      const readIds = [];
      for (const m of list) { if (m.from === 'them' && !m.readAt) { m.readAt = now; readIds.push(m.id); } }
      if (readIds.length && other && Array.isArray((other.messages || {})[user.id])) {
        for (const om of other.messages[user.id]) { if (om.from === 'me' && readIds.includes(om.id) && !om.readAt) om.readAt = now; }
        await sb.upsertUser(other);
      }
      await sb.upsertUser(user);
      return sendJson(res, 200, { peer, messages: list, unlocked: hasPlusAccess(user) || (user.messagedPeople || []).includes(peerId) || (user.messagedPeople || []).length < FREE_CHAT_LIMIT, user: sanitizeUser(user) });
    }

    if (msgMatch && method === 'POST') {
      const peerId = msgMatch[1];
      const seed = SEED_PROFILES.find((p) => p.id === peerId);
      const other = seed ? null : await sb.getUserById(peerId);
      const peer = seed ? { ...seed, isRealUser: false } : (other ? toPublicProfile(other, user) : null);
      if (!peer || peer.gender !== getOppositeGender(user.gender)) return sendJson(res, 404, { error: 'Match not found.' });
      if (!hasPlusAccess(user) && !getFreeUnlockedMatchIds(user).has(peerId)) return sendJson(res, 402, { code: 'PAYWALL_MATCH_LIMIT', limit: FREE_MATCH_LIMIT, error: 'Upgrade to Ember Plus to reveal this match.' });
      const already = (user.messagedPeople || []).includes(peerId);
      if (!hasPlusAccess(user) && !already && (user.messagedPeople || []).length >= FREE_CHAT_LIMIT) {
        return sendJson(res, 402, { code: 'PAYWALL_LIMIT', limit: FREE_CHAT_LIMIT, error: 'Free limit reached (3/3 people). Upgrade to Ember Plus.' });
      }
      const body = await readBody(req);
      const type = ['text', 'voice', 'image'].includes(body.type) ? body.type : 'text';
      const now = Date.now();
      const msgId = `m_${crypto.randomBytes(5).toString('hex')}`;
      const outgoing = { id: msgId, from: 'me', type, text: String(body.text || '').trim().slice(0, 600), mediaUrl: String(body.mediaUrl || ''), durationSec: Number(body.durationSec) || 0, ts: now, readAt: seed ? now : null };
      user.messages[peerId] = [...(user.messages[peerId] || []), outgoing];
      if (!already) user.messagedPeople = [...(user.messagedPeople || []), peerId];

      if (other) {
        other.messages[user.id] = [...(other.messages[user.id] || []), { ...outgoing, from: 'them', readAt: null }];
        const om = (other.matches || []).find((m) => m.id === user.id); if (om) om.unread = true;
        await sb.upsertUser(other);
      } else if (seed) {
        // Serverless functions freeze after response, so record simulated reply synchronously
        const idx = user.messages[peerId].filter((m) => m.from === 'them').length;
        const replyText = type === 'voice' ? 'Love hearing your voice—tell me more!' : type === 'image' ? 'Great photo! Where was that taken?' : seed.replies[idx % seed.replies.length];
        user.messages[peerId].push({ id: `m_${crypto.randomBytes(5).toString('hex')}`, from: 'them', type: 'text', text: replyText, mediaUrl: '', durationSec: 0, ts: now + 500, readAt: null });
      }
      await sb.upsertUser(user);
      return sendJson(res, 201, { message: outgoing, user: sanitizeUser(user) });
    }

    // UPI Create & Submit
    if (method === 'POST' && pathname === '/api/billing/upi/create') {
      const body = await readBody(req);
      const plan = PLAN_CATALOG.INR.plans.find((p) => p.key === body.plan) || PLAN_CATALOG.INR.plans[1];
      const ref = `EMB${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const vpa = process.env.UPI_MERCHANT_VPA || 'demo-merchant@upi';
      const qs = new URLSearchParams({ pa: vpa, pn: process.env.UPI_MERCHANT_NAME || 'Ember', tr: ref, tn: `Ember Plus ${plan.label}`, am: plan.amount.toFixed(2), cu: 'INR' }).toString();
      return sendJson(res, 200, { live: Boolean(process.env.UPI_MERCHANT_VPA), ref, vpa, amount: plan.amount, plan, links: { upi: `upi://pay?${qs}`, phonepe: `phonepe://pay?${qs}`, paytm: `paytmmp://pay?${qs}`, gpay: `tez://upi/pay?${qs}` } });
    }

    if (method === 'POST' && pathname === '/api/billing/upi/submit') {
      const body = await readBody(req);
      const plan = PLAN_CATALOG.INR.plans.find((p) => p.key === body.plan) || PLAN_CATALOG.INR.plans[1];
      if (process.env.UPI_MERCHANT_VPA) {
        const utr = String(body.utr || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{8,24}$/.test(utr)) return sendJson(res, 400, { error: 'Enter a valid 8–24 character UTR number.' });
        const rec = { id: `up_${crypto.randomBytes(5).toString('hex')}`, userId: user.id, userName: user.name, userEmail: user.email, plan: plan.key, amount: plan.amount, app: body.app || 'upi', payerVpa: body.payerVpa || '', utr, ref: body.ref || '', status: 'pending', ts: Date.now() };
        await sb.upsertUpiPayment(rec);
        return sendJson(res, 202, { status: 'pending', message: 'UPI payment submitted! Unlocks once approved in Admin.', payment: rec });
      }
      const activated = activateSub(user, { planKey: plan.key, currency: 'INR', gateway: `upi-${body.app || 'upi'}-demo` });
      await sb.upsertUser(user);
      return sendJson(res, 200, { status: 'approved', mode: 'demo', plan: activated, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/checkout') {
      if (isUpiOnlyMode()) {
        return sendJson(res, 400, { code: 'PAYMENT_METHOD_DISABLED', error: 'Only UPI payments (PhonePe, Paytm, GPay, BHIM) are enabled right now.' });
      }
      const body = await readBody(req);
      const currency = body.currency === 'USD' ? 'USD' : 'INR';
      const plan = PLAN_CATALOG[currency].plans.find((p) => p.key === body.plan) || PLAN_CATALOG[currency].plans[1];
      const pubUrl = process.env.PUBLIC_URL || `https://${req.headers.host}`;
      if (body.gateway === 'stripe' && process.env.STRIPE_SECRET_KEY) {
        const params = new URLSearchParams({ mode: 'payment', success_url: `${pubUrl}/?stripe_session={CHECKOUT_SESSION_ID}`, cancel_url: `${pubUrl}/?payment=cancelled`, 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': String(plan.unitMinor), 'line_items[0][price_data][product_data][name]': `Ember Plus — ${plan.label}`, 'metadata[userId]': user.id, 'metadata[plan]': plan.key, 'metadata[currency]': currency });
        const sr = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: params.toString() });
        const s = await sr.json();
        if (!sr.ok) return sendJson(res, 502, { error: s.error?.message || 'Stripe error' });
        return sendJson(res, 200, { mode: 'stripe', checkoutUrl: s.url, sessionId: s.id });
      }
      if (body.gateway === 'razorpay' && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
        const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
        const rr = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: plan.unitMinor, currency, notes: { userId: user.id, plan: plan.key, currency } }) });
        const o = await rr.json();
        if (!rr.ok) return sendJson(res, 502, { error: o.error?.description || 'Razorpay error' });
        const orders = (await sb.getMeta('orders', {})) || {};
        orders[o.id] = { userId: user.id, plan: plan.key, currency };
        await sb.setMeta('orders', orders);
        return sendJson(res, 200, { mode: 'razorpay', keyId: process.env.RAZORPAY_KEY_ID, orderId: o.id, amount: o.amount, currency: o.currency, planLabel: plan.label });
      }
      const activated = activateSub(user, { planKey: plan.key, currency, gateway: 'demo' });
      await sb.upsertUser(user);
      return sendJson(res, 200, { mode: 'demo', plan: activated, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/razorpay/verify') {
      if (isUpiOnlyMode()) {
        return sendJson(res, 400, { code: 'PAYMENT_METHOD_DISABLED', error: 'Razorpay is disabled right now.' });
      }
      const secret = process.env.RAZORPAY_KEY_SECRET || '';
      const body = await readBody(req);
      const exp = crypto.createHmac('sha256', secret).update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`).digest('hex');
      if (!secret || exp !== body.razorpay_signature) return sendJson(res, 400, { error: 'Invalid payment signature.' });
      const orders = (await sb.getMeta('orders', {})) || {};
      const meta = orders[body.razorpay_order_id];
      if (!meta || meta.userId !== user.id) return sendJson(res, 404, { error: 'Order not found.' });
      activateSub(user, { planKey: meta.plan, currency: meta.currency, gateway: 'razorpay' });
      await sb.upsertUser(user);
      delete orders[body.razorpay_order_id]; await sb.setMeta('orders', orders);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/stripe/confirm') {
      if (isUpiOnlyMode()) {
        return sendJson(res, 400, { code: 'PAYMENT_METHOD_DISABLED', error: 'Stripe is disabled right now.' });
      }
      const secret = process.env.STRIPE_SECRET_KEY || '';
      if (!secret) return sendJson(res, 400, { error: 'Stripe is not configured.' });
      const body = await readBody(req);
      const sr = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(String(body.sessionId || ''))}`, {
        headers: { Authorization: `Bearer ${secret}` }
      });
      const session = await sr.json();
      if (!sr.ok || session.payment_status !== 'paid') return sendJson(res, 400, { error: 'Stripe payment not confirmed.' });
      activateSub(user, { planKey: session.metadata?.plan || 'quarterly', currency: session.metadata?.currency || 'USD', gateway: 'stripe' });
      await sb.upsertUser(user);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/cancel') {
      user.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
      await sb.upsertUser(user);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    return sendJson(res, 404, { error: 'API route not found.' });
  } catch (err) {
    console.error('Vercel API Error:', err);
    return sendJson(res, err.message === 'FILE_TOO_LARGE' ? 413 : 500, { error: err.message || 'Internal server error.' });
  }
}
