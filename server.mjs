import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SEED_PROFILES } from './seed-profiles.mjs';
import { createStorage } from './storage.mjs';
import { getNotificationStatus, sendEmailOtp, sendSmsOtp } from './notifications.mjs';
import { getKycProviderStatus, verifyPanWithCashfree } from './kyc-providers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Zero-dependency .env loader
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadDotEnv();

const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 4173;
const PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
const ADMIN_KEY = process.env.ADMIN_KEY || 'ember-admin-2026';

if (IS_PROD && (!process.env.ADMIN_KEY || process.env.ADMIN_KEY === 'ember-admin-2026')) {
  console.error('FATAL: Set a strong ADMIN_KEY env var before running with NODE_ENV=production.');
  process.exit(1);
}

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const UPI_MERCHANT_VPA = process.env.UPI_MERCHANT_VPA || '';
const UPI_MERCHANT_NAME = process.env.UPI_MERCHANT_NAME || 'Ember';
const UPI_ONLY_MODE = (process.env.UPI_ONLY_MODE ?? 'false').toLowerCase() === 'true';
const ENABLE_DEMO_MODE = (process.env.ENABLE_DEMO_MODE ?? (IS_PROD ? 'false' : 'true')).toLowerCase() !== 'false';
const SHOW_SEED_PROFILES = (process.env.SHOW_SEED_PROFILES ?? 'true').toLowerCase() !== 'false';

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, 'uploads'));
const KYC_DIR = path.join(DATA_DIR, 'kyc_private');
const STORAGE_DRIVER = (process.env.STORAGE_DRIVER || 'sqlite').toLowerCase();

const PUBLIC_FILES = new Set([
  'index.html', 'admin.html', 'legal.html', 'styles.css', 'app.js',
  'manifest.webmanifest', 'sw.js', 'robots.txt'
]);

const FREE_CHAT_LIMIT = 3;
const FREE_MATCH_LIMIT = 3;
const BOOST_DURATION_MS = 30 * 60 * 1000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_USER_PHOTOS = 4;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(KYC_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.mp4': 'audio/mp4',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon'
};

const EXT_FROM_MIME = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav'
};

const PLAN_CATALOG = {
  INR: {
    currency: 'INR',
    symbol: '₹',
    plans: [
      { key: 'monthly', label: 'Monthly', amount: 499, displayPerMonth: '₹499', totalDisplay: '₹499', meta: 'Billed monthly · Flexible', days: 30, unitMinor: 49900, badge: '' },
      { key: 'quarterly', label: 'Quarterly', amount: 1199, displayPerMonth: '₹399', totalDisplay: '₹1,199', meta: '₹1,199 billed every 3 months', days: 90, unitMinor: 119900, badge: 'Save 20%', badgeType: 'popular' },
      { key: 'yearly', label: 'Yearly', amount: 2999, displayPerMonth: '₹249', totalDisplay: '₹2,999', meta: '₹2,999 billed annually', days: 365, unitMinor: 299900, badge: 'Best Value · Save 50%', badgeType: 'best' }
    ]
  },
  USD: {
    currency: 'USD',
    symbol: '$',
    plans: [
      { key: 'monthly', label: 'Monthly', amount: 14.99, displayPerMonth: '$14.99', totalDisplay: '$14.99', meta: 'Billed monthly · Flexible', days: 30, unitMinor: 1499, badge: '' },
      { key: 'quarterly', label: 'Quarterly', amount: 32.97, displayPerMonth: '$10.99', totalDisplay: '$32.97', meta: '$32.97 billed every 3 months', days: 90, unitMinor: 3297, badge: 'Save 27%', badgeType: 'popular' },
      { key: 'yearly', label: 'Yearly', amount: 83.88, displayPerMonth: '$6.99', totalDisplay: '$83.88', meta: '$83.88 billed annually', days: 365, unitMinor: 8388, badge: 'Best Value · Save 53%', badgeType: 'best' }
    ]
  }
};

// Active SSE clients: Map<userId, Set<res>>
const sseClients = new Map();
// Rate limit buckets: Map<key, { count, resetAt }>
const rateBuckets = new Map();

function checkRateLimit(bucketKey, maxHits, windowMs) {
  const now = Date.now();
  let entry = rateBuckets.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(bucketKey, entry);
  }
  entry.count += 1;
  return entry.count <= maxHits;
}

function defaultFilters() {
  return {
    minAge: 18,
    maxAge: 45,
    maxDistance: 50,
    intent: 'any',
    onlineOnly: false,
    verifiedOnly: false
  };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHex] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

function makeFreshUser({ id, name, email, password, age, gender, city, intent, bio, avatarUrl }) {
  return {
    id,
    name,
    email: email.toLowerCase(),
    passwordHash: hashPassword(password),
    age,
    gender,
    city: city || 'Downtown',
    job: 'Member',
    intent: intent || 'Casual fun',
    bio: bio || 'Up for good banter, late-night drinks, and seeing where the spark goes.',
    interests: ['Coffee', 'Music', 'Travel'],
    avatarUrl: avatarUrl || '',
    photos: avatarUrl ? [avatarUrl] : [],
    location: null, // { lat, lng }
    filters: defaultFilters(),
    swipes: {},
    swipeHistory: [],
    matches: [],
    messages: {},
    messagedPeople: [],
    blocked: [],
    currency: 'INR',
    boostUntil: 0,
    freeBoostsLeft: 1,
    premium: {
      active: false,
      plan: null,
      currency: null,
      gateway: null,
      activatedAt: null,
      expiresAt: null
    },
    createdAt: Date.now()
  };
}

const storage = createStorage({ dataDir: DATA_DIR, driver: STORAGE_DRIVER, makeFreshUser });

function saveDb(database) {
  storage.save(database);
}

const db = storage.load();
const SESSION_SECRET = process.env.SESSION_SECRET || db.sessionSecret;

function signToken(userId) {
  const payload = Buffer.from(JSON.stringify({ uid: userId, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed.uid || null;
  } catch {
    return null;
  }
}

function emitToUser(userId, event, payload) {
  const clients = sseClients.get(userId);
  if (!clients || clients.size === 0) return;
  const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(chunk);
    } catch {
      clients.delete(res);
    }
  }
}

function isUserOnline(userId) {
  const set = sseClients.get(userId);
  return Boolean(set && set.size > 0);
}

function haversineKm(a, b) {
  if (!a || !b || typeof a.lat !== 'number' || typeof b.lat !== 'number') return null;
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.max(1, Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x))));
}

function getOppositeGender(gender) {
  return gender === 'man' ? 'woman' : 'man';
}

function isRealUserId(id) {
  return typeof id === 'string' && id.startsWith('u_');
}

function isPremiumActive(user) {
  if (!user.premium || !user.premium.active) return false;
  if (user.premium.expiresAt && user.premium.expiresAt <= Date.now()) {
    user.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
    saveDb(db);
    return false;
  }
  return true;
}

function isBoostActive(user) {
  return Boolean(user.boostUntil && user.boostUntil > Date.now());
}

function toPublicProfileFromUser(target, viewer) {
  const dist = haversineKm(viewer?.location, target.location);
  const photos = target.photos && target.photos.length
    ? target.photos
    : target.avatarUrl
      ? [target.avatarUrl]
      : [target.gender === 'man' ? 'assets/rohan.jpg' : 'assets/aanya.jpg'];
  return {
    id: target.id,
    isRealUser: true,
    name: target.name,
    age: target.age,
    gender: target.gender,
    city: target.city || 'Nearby',
    distanceKm: dist !== null ? dist : 8,
    job: target.job || 'Ember Member',
    intent: target.intent || 'Casual fun',
    verified: Boolean(target.verified),
    online: isUserOnline(target.id),
    boosted: isBoostActive(target),
    likesYou: Boolean(viewer && target.swipes && (target.swipes[viewer.id] === 'like' || target.swipes[viewer.id] === 'super')),
    accent: target.gender === 'man'
      ? 'linear-gradient(135deg, #3b82f6, #1d4ed8)'
      : 'linear-gradient(135deg, #ff7a59, #c9184a)',
    photos,
    bio: target.bio || 'New on Ember—say hi!',
    interests: target.interests && target.interests.length ? target.interests : ['Coffee', 'Music', 'Travel'],
    prompt: {
      q: 'What I am looking for',
      a: target.intent || 'Good conversation and real chemistry.'
    }
  };
}

function getProfileForViewer(targetId, viewer) {
  const seed = SEED_PROFILES.find((p) => p.id === targetId);
  if (seed) return { ...seed, isRealUser: false, boosted: false };
  const real = db.users.find((u) => u.id === targetId);
  if (real) return toPublicProfileFromUser(real, viewer);
  return null;
}

function sanitizeUser(user) {
  const plus = isPremiumActive(user);
  const photos = Array.isArray(user.photos) ? user.photos : (user.avatarUrl ? [user.avatarUrl] : []);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    age: user.age,
    gender: user.gender,
    lookingForGender: getOppositeGender(user.gender),
    city: user.city,
    job: user.job || 'Member',
    intent: user.intent,
    bio: user.bio,
    interests: user.interests || [],
    avatarUrl: user.avatarUrl || photos[0] || '',
    photos,
    locationSet: Boolean(user.location),
    filters: user.filters,
    currency: user.currency || 'INR',
    messagedPeople: user.messagedPeople || [],
    freeChatsUsed: (user.messagedPeople || []).length,
    freeChatLimit: FREE_CHAT_LIMIT,
    freeMatchLimit: FREE_MATCH_LIMIT,
    verified: Boolean(user.verified),
    verification: user.verification || { status: user.verified ? 'verified' : 'none', method: null, docType: null, maskedId: '', reason: '', submittedAt: 0 },
    boostUntil: isBoostActive(user) ? user.boostUntil : 0,
    freeBoostsLeft: user.freeBoostsLeft ?? 0,
    premium: {
      ...user.premium,
      active: plus
    },
    canUndo: (user.swipeHistory || []).length > 0
  };
}

function getAllCandidates(viewer) {
  const targetGender = getOppositeGender(viewer.gender);
  const realCandidates = db.users
    .filter((u) => u.id !== viewer.id && u.gender === targetGender && !(u.blocked || []).includes(viewer.id))
    .map((u) => toPublicProfileFromUser(u, viewer));
  const seedCandidates = SHOW_SEED_PROFILES
    ? SEED_PROFILES
        .filter((p) => p.gender === targetGender)
        .map((p) => ({ ...p, isRealUser: false, boosted: false }))
    : [];
  // Boosted profiles first, then real users, then seed profiles
  return [...realCandidates, ...seedCandidates].sort((a, b) => {
    if (a.boosted !== b.boosted) return a.boosted ? -1 : 1;
    if (a.isRealUser !== b.isRealUser) return a.isRealUser ? -1 : 1;
    return 0;
  });
}

function getDiscoverDeck(user) {
  const f = user.filters || defaultFilters();
  return getAllCandidates(user).filter((p) => {
    if ((user.blocked || []).includes(p.id)) return false;
    if (user.swipes && user.swipes[p.id]) return false;
    if (p.age < f.minAge || p.age > f.maxAge) return false;
    if (p.distanceKm > f.maxDistance) return false;
    if (f.intent && f.intent !== 'any' && p.intent !== f.intent) return false;
    if (f.onlineOnly && !p.online) return false;
    if (f.verifiedOnly && !p.verified) return false;
    return true;
  });
}

function getLikesYou(user) {
  return getAllCandidates(user).filter((p) => {
    if (!p.likesYou) return false;
    if ((user.blocked || []).includes(p.id)) return false;
    if ((user.matches || []).some((m) => m.id === p.id)) return false;
    if (user.swipes && user.swipes[p.id] === 'pass') return false;
    return true;
  });
}

function redactProfileForFreeLikes(p) {
  // Server-side blur protection: withhold name/city/bio until Ember Plus
  return {
    id: p.id,
    locked: true,
    name: 'Someone likes you',
    age: p.age,
    intent: p.intent,
    distanceKm: p.distanceKm,
    accent: p.accent,
    photos: [p.photos[0]]
  };
}

function getFreeUnlockedMatchIds(user) {
  const ordered = [...(user.matches || [])]
    .filter((m) => !(user.blocked || []).includes(m.id))
    .sort((a, b) => (a.matchedAt || 0) - (b.matchedAt || 0));
  return new Set(ordered.slice(0, FREE_MATCH_LIMIT).map((m) => m.id));
}

function isMatchLockedForUser(user, peerId) {
  if (isPremiumActive(user)) return false;
  return !getFreeUnlockedMatchIds(user).has(peerId);
}

function getMatchesPayload(user) {
  const targetGender = getOppositeGender(user.gender);
  const plus = isPremiumActive(user);
  const freeMatchIds = plus ? null : getFreeUnlockedMatchIds(user);
  const active = [];
  for (const m of user.matches || []) {
    if ((user.blocked || []).includes(m.id)) continue;
    const profile = getProfileForViewer(m.id, user);
    if (!profile || profile.gender !== targetGender) continue;
    const msgs = user.messages[m.id] || [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const matchLocked = !plus && !freeMatchIds.has(m.id);
    const chatUnlocked = plus || (user.messagedPeople || []).includes(m.id) || (user.messagedPeople || []).length < FREE_CHAT_LIMIT;
    active.push({
      id: m.id,
      matchedAt: m.matchedAt,
      unread: Boolean(m.unread),
      messageCount: msgs.length,
      matchLocked,
      unlocked: !matchLocked && chatUnlocked,
      lastMessage: matchLocked ? null : last,
      profile: matchLocked
        ? {
            id: profile.id,
            locked: true,
            name: 'New Match',
            age: profile.age,
            intent: profile.intent,
            distanceKm: profile.distanceKm,
            accent: profile.accent,
            photos: [profile.photos[0]]
          }
        : profile
    });
  }
  return active;
}

function getGatewayStatus() {
  return {
    upiOnly: UPI_ONLY_MODE,
    stripeConfigured: !UPI_ONLY_MODE && Boolean(STRIPE_SECRET_KEY),
    stripeWebhookConfigured: !UPI_ONLY_MODE && Boolean(STRIPE_WEBHOOK_SECRET),
    razorpayConfigured: !UPI_ONLY_MODE && Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET),
    razorpayWebhookConfigured: !UPI_ONLY_MODE && Boolean(RAZORPAY_WEBHOOK_SECRET),
    razorpayKeyId: UPI_ONLY_MODE ? null : (RAZORPAY_KEY_ID || null),
    upiConfigured: Boolean(UPI_MERCHANT_VPA),
    upiMerchantVpa: UPI_MERCHANT_VPA || null,
    upiMerchantName: UPI_MERCHANT_NAME,
    demoAvailable: ENABLE_DEMO_MODE,
    ...getNotificationStatus(),
    ...getKycProviderStatus()
  };
}

function buildUpiLinks({ vpa, merchantName, amount, note, ref }) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: merchantName,
    tr: ref,
    tn: note,
    am: String(amount),
    cu: 'INR'
  }).toString();
  return {
    upi: `upi://pay?${params}`,
    phonepe: `phonepe://pay?${params}`,
    paytm: `paytmmp://pay?${params}`,
    gpay: `tez://upi/pay?${params}`
  };
}

function activateSubscription(user, { planKey, currency, gateway }) {
  const cat = PLAN_CATALOG[currency] || PLAN_CATALOG.INR;
  const plan = cat.plans.find((p) => p.key === planKey) || cat.plans[1];
  const now = Date.now();
  user.currency = cat.currency;
  user.premium = {
    active: true,
    plan: plan.key,
    currency: cat.currency,
    gateway: gateway || 'demo',
    activatedAt: now,
    expiresAt: now + plan.days * 24 * 60 * 60 * 1000
  };
  saveDb(db);
  return plan;
}

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' https://api.razorpay.com https://checkout.razorpay.com; frame-src https://api.razorpay.com https://checkout.razorpay.com;"
  );
  if (IS_PROD) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(res, status, data) {
  applySecurityHeaders(res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function getAuthUser(req, urlObj = null) {
  const authHeader = req.headers.authorization || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) token = authHeader.slice(7).trim();
  else if (urlObj && urlObj.searchParams.get('token')) token = urlObj.searchParams.get('token');
  else token = parseCookies(req).ember_session || '';
  const uid = verifyToken(token);
  if (!uid) return null;
  return db.users.find((u) => u.id === uid) || null;
}

function readRawBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBody(req, limitBytes = 8 * 1024 * 1024) {
  const raw = await readRawBody(req, limitBytes);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('INVALID_JSON');
  }
}

function setSessionCookie(res, token) {
  const secure = IS_PROD ? '; Secure' : '';
  res.setHeader('Set-Cookie', `ember_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
}

function clearSessionCookie(res) {
  const secure = IS_PROD ? '; Secure' : '';
  res.setHeader('Set-Cookie', `ember_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function getPlanCatalog(currency) {
  return PLAN_CATALOG[currency === 'USD' ? 'USD' : 'INR'];
}

function saveDataUrlUpload(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) throw new Error('INVALID_DATA_URL');
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('INVALID_DATA_URL');
  const mimeType = match[1].toLowerCase().split(';')[0];
  const ext = EXT_FROM_MIME[mimeType];
  if (!ext) throw new Error('UNSUPPORTED_MEDIA_TYPE');
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) throw new Error('FILE_TOO_LARGE');
  const filename = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  return { url: `uploads/${filename}`, mimeType, size: buf.length };
}

function savePrivateKycImage(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new Error('UNSUPPORTED_MEDIA_TYPE');
  }
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) throw new Error('INVALID_DATA_URL');
  const mimeType = match[1].toLowerCase();
  const ext = EXT_FROM_MIME[mimeType];
  if (!ext || !ext.match(/^\.(jpg|png|webp)$/)) throw new Error('UNSUPPORTED_MEDIA_TYPE');
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) throw new Error('FILE_TOO_LARGE');
  const filename = `kyc_${Date.now()}_${crypto.randomBytes(8).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(KYC_DIR, filename), buf);
  return { filename, mimeType };
}

function purgeKycFiles(rec) {
  for (const key of ['selfieFile', 'docFile']) {
    if (rec && rec[key]) {
      const fp = path.join(KYC_DIR, path.basename(rec[key]));
      try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ignore */ }
      rec[key] = '';
    }
  }
}

function maskIdNumber(raw) {
  const clean = String(raw || '').replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';
  if (clean.length <= 4) return 'X'.repeat(clean.length);
  return `${'X'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

function normalizeGender(val) {
  const v = String(val || '').toLowerCase();
  if (v === 'man' || v === 'male') return 'man';
  if (v === 'woman' || v === 'female') return 'woman';
  return null;
}

function isAdminAuthorized(req) {
  const key = req.headers['x-admin-key'] || '';
  if (!key || key.length !== ADMIN_KEY.length) return false;
  return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY));
}

function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.split('=')));
  if (!parts.t || !parts.v1) return false;
  const signedPayload = `${parts.t}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
  if (expected.length !== parts.v1.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}

function deleteUserData(userId) {
  const idx = db.users.findIndex((u) => u.id === userId);
  if (idx === -1) return false;
  db.users.splice(idx, 1);
  for (const other of db.users) {
    if (other.swipes) delete other.swipes[userId];
    other.swipeHistory = (other.swipeHistory || []).filter((h) => h.id !== userId);
    other.matches = (other.matches || []).filter((m) => m.id !== userId);
    if (other.messages) delete other.messages[userId];
    other.messagedPeople = (other.messagedPeople || []).filter((id) => id !== userId);
    other.blocked = (other.blocked || []).filter((id) => id !== userId);
  }
  saveDb(db);
  return true;
}

// SSE stream handler
function handleEventsStream(req, res, urlObj) {
  const user = getAuthUser(req, urlObj);
  if (!user) return sendJson(res, 401, { error: 'Unauthorized' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ userId: user.id })}\n\n`);

  if (!sseClients.has(user.id)) sseClients.set(user.id, new Set());
  sseClients.get(user.id).add(res);

  const heartbeat = setInterval(() => {
    try { res.write(': keepalive\n\n'); } catch { clearInterval(heartbeat); }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const set = sseClients.get(user.id);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(user.id);
    }
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';
  const ip = req.socket.remoteAddress || 'local';

  try {
    // Live SSE stream
    if (method === 'GET' && pathname === '/api/events') {
      return handleEventsStream(req, res, urlObj);
    }

    // Stripe Webhook
    if (method === 'POST' && pathname === '/api/webhooks/stripe') {
      const raw = await readRawBody(req);
      if (!STRIPE_WEBHOOK_SECRET) return sendJson(res, 400, { error: 'STRIPE_WEBHOOK_SECRET not configured.' });
      const sig = req.headers['stripe-signature'] || '';
      if (!verifyStripeSignature(raw, sig, STRIPE_WEBHOOK_SECRET)) {
        return sendJson(res, 400, { error: 'Invalid Stripe signature.' });
      }
      const event = JSON.parse(raw.toString('utf8'));
      if (event.type === 'checkout.session.completed') {
        const s = event.data?.object || {};
        const u = db.users.find((x) => x.id === s.metadata?.userId);
        if (u) {
          activateSubscription(u, { planKey: s.metadata?.plan || 'quarterly', currency: s.metadata?.currency || 'USD', gateway: 'stripe' });
          emitToUser(u.id, 'subscription', sanitizeUser(u));
        }
      } else if (event.type === 'customer.subscription.deleted') {
        const sub = event.data?.object || {};
        const u = db.users.find((x) => x.id === sub.metadata?.userId);
        if (u) {
          u.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
          saveDb(db);
          emitToUser(u.id, 'subscription', sanitizeUser(u));
        }
      }
      return sendJson(res, 200, { received: true });
    }

    // Razorpay Webhook
    if (method === 'POST' && pathname === '/api/webhooks/razorpay') {
      const raw = await readRawBody(req);
      if (!RAZORPAY_WEBHOOK_SECRET) return sendJson(res, 400, { error: 'RAZORPAY_WEBHOOK_SECRET not configured.' });
      const sig = req.headers['x-razorpay-signature'] || '';
      const expected = crypto.createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
      if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        return sendJson(res, 400, { error: 'Invalid Razorpay webhook signature.' });
      }
      const event = JSON.parse(raw.toString('utf8'));
      const entity = event.payload?.payment?.entity || {};
      if (event.event === 'payment.captured' && entity.notes?.userId) {
        const u = db.users.find((x) => x.id === entity.notes.userId);
        if (u) {
          activateSubscription(u, { planKey: entity.notes.plan || 'quarterly', currency: entity.notes.currency || 'INR', gateway: 'razorpay' });
          emitToUser(u.id, 'subscription', sanitizeUser(u));
        }
      }
      return sendJson(res, 200, { received: true });
    }

    // Admin API
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(req)) return sendJson(res, 401, { error: 'Invalid admin key.' });

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const totalMessages = db.users.reduce((sum, u) => sum + Object.values(u.messages || {}).reduce((s, l) => s + l.length, 0), 0);
        const totalMatches = db.users.reduce((sum, u) => sum + (u.matches || []).length, 0);
        return sendJson(res, 200, {
          metrics: {
            totalUsers: db.users.length,
            maleUsers: db.users.filter((u) => u.gender === 'man').length,
            femaleUsers: db.users.filter((u) => u.gender === 'woman').length,
            activeSubscribers: db.users.filter((u) => isPremiumActive(u)).length,
            totalMatches,
            totalMessages,
            openReports: db.reports.filter((r) => r.status === 'open').length,
            pendingUpi: (db.upiPayments || []).filter((p) => p.status === 'pending').length,
            pendingKyc: (db.verifications || []).filter((v) => v.status === 'pending').length,
            onlineNow: sseClients.size
          },
          reports: [...db.reports].sort((a, b) => b.ts - a.ts),
          upiPayments: [...(db.upiPayments || [])].sort((a, b) => b.ts - a.ts),
          verifications: [...(db.verifications || [])].sort((a, b) => b.ts - a.ts).map((v) => ({
            id: v.id,
            userId: v.userId,
            userName: v.userName,
            userEmail: v.userEmail,
            method: v.method,
            docType: v.docType,
            maskedId: v.maskedId,
            hasSelfie: Boolean(v.selfieFile),
            hasDoc: Boolean(v.docFile),
            status: v.status,
            reason: v.reason || '',
            ts: v.ts
          })),
          users: db.users.map((u) => ({
            id: u.id,
            name: u.name,
            age: u.age,
            email: u.email,
            gender: u.gender,
            freeChatsUsed: (u.messagedPeople || []).length,
            premiumActive: isPremiumActive(u),
            premiumPlan: u.premium?.plan || null,
            boostActive: isBoostActive(u)
          }))
        });
      }

      const resolveMatch = pathname.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/);
      if (resolveMatch && method === 'POST') {
        const report = db.reports.find((r) => r.id === resolveMatch[1]);
        if (!report) return sendJson(res, 404, { error: 'Report not found.' });
        report.status = 'resolved';
        saveDb(db);
        return sendJson(res, 200, { ok: true });
      }

      const planMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/plan$/);
      if (planMatch && method === 'POST') {
        const body = await readBody(req);
        const u = db.users.find((x) => x.id === planMatch[1]);
        if (!u) return sendJson(res, 404, { error: 'User not found.' });
        if (body.active) activateSubscription(u, { planKey: body.plan || 'quarterly', currency: u.currency || 'INR', gateway: 'admin' });
        else {
          u.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
          saveDb(db);
        }
        emitToUser(u.id, 'subscription', sanitizeUser(u));
        return sendJson(res, 200, { ok: true });
      }

      const delMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (delMatch && method === 'DELETE') {
        const ok = deleteUserData(delMatch[1]);
        return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'User not found.' });
      }

      const upiApproveMatch = pathname.match(/^\/api\/admin\/upi\/([^/]+)\/approve$/);
      if (upiApproveMatch && method === 'POST') {
        const rec = (db.upiPayments || []).find((p) => p.id === upiApproveMatch[1]);
        if (!rec) return sendJson(res, 404, { error: 'UPI payment not found.' });
        const u = db.users.find((x) => x.id === rec.userId);
        if (!u) return sendJson(res, 404, { error: 'User not found.' });
        rec.status = 'approved';
        rec.reviewedAt = Date.now();
        activateSubscription(u, { planKey: rec.plan, currency: 'INR', gateway: `upi:${rec.app || 'upi'}` });
        emitToUser(u.id, 'subscription', sanitizeUser(u));
        return sendJson(res, 200, { ok: true });
      }

      const upiRejectMatch = pathname.match(/^\/api\/admin\/upi\/([^/]+)\/reject$/);
      if (upiRejectMatch && method === 'POST') {
        const rec = (db.upiPayments || []).find((p) => p.id === upiRejectMatch[1]);
        if (!rec) return sendJson(res, 404, { error: 'UPI payment not found.' });
        rec.status = 'rejected';
        rec.reviewedAt = Date.now();
        saveDb(db);
        return sendJson(res, 200, { ok: true });
      }

      // Admin KYC file viewer (private, authenticated via x-admin-key)
      const kycFileMatch = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/file\/(selfie|doc)$/);
      if (kycFileMatch && method === 'GET') {
        const rec = (db.verifications || []).find((v) => v.id === kycFileMatch[1]);
        if (!rec) return sendJson(res, 404, { error: 'Verification not found.' });
        const fn = kycFileMatch[2] === 'selfie' ? rec.selfieFile : rec.docFile;
        if (!fn) return sendJson(res, 404, { error: 'File no longer stored (purged after review).' });
        const full = path.join(KYC_DIR, path.basename(fn));
        if (!fs.existsSync(full)) return sendJson(res, 404, { error: 'File missing.' });
        applySecurityHeaders(res);
        const ext = path.extname(full).toLowerCase();
        const data = fs.readFileSync(full);
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': data.length });
        res.end(data);
        return;
      }

      const kycApproveMatch = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/approve$/);
      if (kycApproveMatch && method === 'POST') {
        const rec = (db.verifications || []).find((v) => v.id === kycApproveMatch[1]);
        if (!rec) return sendJson(res, 404, { error: 'Verification not found.' });
        const u = db.users.find((x) => x.id === rec.userId);
        if (!u) return sendJson(res, 404, { error: 'User not found.' });
        rec.status = 'verified';
        rec.reviewedAt = Date.now();
        purgeKycFiles(rec); // data minimization: delete raw ID/selfie after manual approval
        u.verified = true;
        u.verification = { status: 'verified', method: rec.method, docType: rec.docType, maskedId: rec.maskedId, reason: '', submittedAt: rec.ts };
        saveDb(db);
        emitToUser(u.id, 'verification', sanitizeUser(u));
        return sendJson(res, 200, { ok: true });
      }

      const kycRejectMatch = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/reject$/);
      if (kycRejectMatch && method === 'POST') {
        const body = await readBody(req);
        const rec = (db.verifications || []).find((v) => v.id === kycRejectMatch[1]);
        if (!rec) return sendJson(res, 404, { error: 'Verification not found.' });
        const reason = String(body.reason || 'Document or selfie was unclear. Please retry.').trim().slice(0, 180);
        rec.status = 'rejected';
        rec.reason = reason;
        rec.reviewedAt = Date.now();
        purgeKycFiles(rec);
        const u = db.users.find((x) => x.id === rec.userId);
        if (u) {
          u.verified = false;
          u.verification = { status: 'rejected', method: rec.method, docType: rec.docType, maskedId: rec.maskedId, reason, submittedAt: rec.ts };
          emitToUser(u.id, 'verification', sanitizeUser(u));
        }
        saveDb(db);
        return sendJson(res, 200, { ok: true });
      }
    }

    // Public plans endpoint
    if (method === 'GET' && pathname === '/api/plans') {
      const currency = urlObj.searchParams.get('currency') || 'INR';
      return sendJson(res, 200, {
        ...getPlanCatalog(currency),
        freeChatLimit: FREE_CHAT_LIMIT,
        gateways: getGatewayStatus()
      });
    }

    // Rate limit auth routes
    if (pathname.startsWith('/api/auth/') && !checkRateLimit(`auth:${ip}`, 40, 60 * 1000)) {
      res.setHeader('Retry-After', '60');
      return sendJson(res, 429, { error: 'Too many requests. Please wait a minute.' });
    }

    // Auth: Signup
    if (method === 'POST' && pathname === '/api/auth/signup') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 30);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const age = Number(body.age);
      const gender = normalizeGender(body.gender);
      if (!name) return sendJson(res, 400, { error: 'Please enter your first name.' });
      if (!email || !email.includes('@')) return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      if (password.length < 6) return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      if (!Number.isFinite(age) || age < 18 || age > 99) return sendJson(res, 400, { error: 'You must be 18 or older to join.' });
      if (!gender) return sendJson(res, 400, { error: 'Please select Male or Female.' });
      if (db.users.some((u) => u.email === email)) return sendJson(res, 409, { error: 'An account with this email already exists.' });

      const user = makeFreshUser({
        id: `u_${crypto.randomBytes(6).toString('hex')}`,
        name,
        email,
        password,
        age: Math.round(age),
        gender,
        city: String(body.city || 'Downtown').trim().slice(0, 40),
        intent: String(body.intent || 'Casual fun'),
        bio: String(body.bio || '').trim().slice(0, 240)
      });
      db.users.push(user);
      saveDb(db);
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 201, { token, user: sanitizeUser(user) });
    }

    // Auth: Login
    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const user = db.users.find((u) => u.email === email);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 200, { token, user: sanitizeUser(user) });
    }

    // Auth: Demo Login (restricted to admin key when ENABLE_DEMO_MODE=false)
    if (method === 'POST' && pathname === '/api/auth/demo') {
      if (!isAdminAuthorized(req) && !ENABLE_DEMO_MODE) {
        return sendJson(res, 403, { error: 'Demo login is restricted to admins.' });
      }
      const body = await readBody(req);
      const gender = normalizeGender(body.gender) || 'man';
      const demoId = gender === 'man' ? 'u_demo_male' : 'u_demo_female';
      let user = db.users.find((u) => u.id === demoId);
      if (!user) {
        user = makeFreshUser({
          id: demoId,
          name: gender === 'man' ? 'Rohan' : 'Priya',
          email: gender === 'man' ? 'male@ember.demo' : 'female@ember.demo',
          password: 'password123',
          age: gender === 'man' ? 27 : 25,
          gender
        });
        db.users.push(user);
        saveDb(db);
      }
      const token = signToken(user.id);
      setSessionCookie(res, token);
      return sendJson(res, 200, { token, user: sanitizeUser(user) });
    }

    // Auth: Password Reset Request & Confirm (sends via Resend when configured)
    if (method === 'POST' && pathname === '/api/auth/forgot') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const user = db.users.find((u) => u.email === email);
      if (!user) return sendJson(res, 200, { ok: true, message: 'If that account exists, a reset code was sent.' });
      const code = crypto.randomBytes(3).toString('hex').toUpperCase();
      db.resetTokens[email] = { code, expiresAt: Date.now() + 15 * 60 * 1000 };
      saveDb(db);
      const sent = await sendEmailOtp({ to: email, code, purpose: 'reset' });
      return sendJson(res, 200, {
        ok: true,
        provider: sent.provider,
        ...(sent.sent || IS_PROD ? {} : { demoCode: code }),
        message: sent.sent ? 'Reset code emailed to you.' : (IS_PROD ? 'If configured, a reset code was sent.' : 'Demo mode: use this code to reset your password.')
      });
    }

    // OTP send/verify (Email via Resend, Phone SMS via MSG91)
    if (method === 'POST' && pathname === '/api/auth/otp/send') {
      const body = await readBody(req);
      const channel = body.channel === 'phone' ? 'phone' : 'email';
      const target = String(body.target || '').trim().toLowerCase();
      if (!target) return sendJson(res, 400, { error: `Enter a valid ${channel}.` });
      const code = String(crypto.randomInt(100000, 999999));
      db.resetTokens[`otp:${channel}:${target}`] = { code, expiresAt: Date.now() + 15 * 60 * 1000 };
      saveDb(db);
      const sent = channel === 'phone'
        ? await sendSmsOtp({ phone: target, code })
        : await sendEmailOtp({ to: target, code, purpose: 'verification' });
      return sendJson(res, 200, {
        ok: true,
        channel,
        provider: sent.provider,
        ...(sent.sent || IS_PROD ? {} : { demoCode: code }),
        message: sent.sent ? `OTP sent via ${sent.provider}.` : (IS_PROD ? 'OTP provider not configured.' : 'Demo OTP generated.')
      });
    }

    if (method === 'POST' && pathname === '/api/auth/otp/verify') {
      const body = await readBody(req);
      const channel = body.channel === 'phone' ? 'phone' : 'email';
      const target = String(body.target || '').trim().toLowerCase();
      const code = String(body.code || '').trim();
      const key = `otp:${channel}:${target}`;
      const rec = db.resetTokens[key];
      if (!rec || rec.expiresAt < Date.now() || rec.code !== code) {
        return sendJson(res, 400, { error: 'Invalid or expired OTP.' });
      }
      delete db.resetTokens[key];
      const u = getAuthUser(req, urlObj);
      if (u) {
        if (channel === 'phone') { u.phoneVerified = true; u.phone = target; }
        else u.emailVerified = true;
      }
      saveDb(db);
      return sendJson(res, 200, { ok: true, verified: true, channel });
    }

    if (method === 'POST' && pathname === '/api/auth/reset') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim().toUpperCase();
      const newPassword = String(body.newPassword || '');
      const rec = db.resetTokens[email];
      if (!rec || rec.expiresAt < Date.now() || rec.code !== code) {
        return sendJson(res, 400, { error: 'Invalid or expired reset code.' });
      }
      if (newPassword.length < 6) return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      const user = db.users.find((u) => u.email === email);
      if (!user) return sendJson(res, 404, { error: 'User not found.' });
      user.passwordHash = hashPassword(newPassword);
      delete db.resetTokens[email];
      saveDb(db);
      return sendJson(res, 200, { ok: true, message: 'Password updated. You can now log in.' });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    // Authenticated user routes
    const user = getAuthUser(req, urlObj);
    if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });

    if (method === 'GET' && pathname === '/api/me') {
      return sendJson(res, 200, { user: sanitizeUser(user), gateways: getGatewayStatus() });
    }

    if (method === 'PATCH' && pathname === '/api/me') {
      const body = await readBody(req);
      if (body.name !== undefined) user.name = String(body.name).trim().slice(0, 30) || user.name;
      if (body.age !== undefined) {
        const age = Math.round(Number(body.age));
        if (Number.isFinite(age) && age >= 18 && age <= 99) user.age = age;
      }
      if (body.gender !== undefined) {
        const g = normalizeGender(body.gender);
        if (g) user.gender = g;
      }
      if (body.city !== undefined) user.city = String(body.city).trim().slice(0, 40);
      if (body.job !== undefined) user.job = String(body.job).trim().slice(0, 40);
      if (body.intent !== undefined) user.intent = String(body.intent).trim().slice(0, 40);
      if (body.bio !== undefined) user.bio = String(body.bio).trim().slice(0, 240);
      if (Array.isArray(body.interests)) {
        user.interests = body.interests.map((x) => String(x).trim().slice(0, 24)).filter(Boolean).slice(0, 8);
      }
      if (Array.isArray(body.photos)) {
        user.photos = body.photos.map((x) => String(x).trim()).filter(Boolean).slice(0, MAX_USER_PHOTOS);
        user.avatarUrl = user.photos[0] || '';
      } else if (body.avatarUrl !== undefined) {
        user.avatarUrl = String(body.avatarUrl).trim();
        if (user.avatarUrl) {
          user.photos = [user.avatarUrl, ...(user.photos || []).filter((p) => p !== user.avatarUrl)].slice(0, MAX_USER_PHOTOS);
        }
      }
      if (body.location && typeof body.location.lat === 'number' && typeof body.location.lng === 'number') {
        user.location = { lat: Number(body.location.lat.toFixed(4)), lng: Number(body.location.lng.toFixed(4)) };
      }
      if (body.currency === 'INR' || body.currency === 'USD') user.currency = body.currency;
      if (body.filters && typeof body.filters === 'object') {
        const f = body.filters;
        user.filters = {
          minAge: Math.max(18, Math.min(60, Number(f.minAge) || 18)),
          maxAge: Math.max(18, Math.min(60, Number(f.maxAge) || 45)),
          maxDistance: Math.max(2, Math.min(100, Number(f.maxDistance) || 50)),
          intent: String(f.intent || 'any'),
          onlineOnly: Boolean(f.onlineOnly),
          verifiedOnly: Boolean(f.verifiedOnly)
        };
      }
      saveDb(db);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (method === 'DELETE' && pathname === '/api/me') {
      deleteUserData(user.id);
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/me/reset') {
      user.swipes = {};
      user.swipeHistory = [];
      user.matches = [];
      user.messages = {};
      user.messagedPeople = [];
      user.blocked = [];
      user.boostUntil = 0;
      user.freeBoostsLeft = 1;
      user.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
      user.filters = defaultFilters();
      saveDb(db);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    // Activate 30-min Profile Boost
    if (method === 'POST' && pathname === '/api/boost') {
      const plus = isPremiumActive(user);
      if (!plus && (user.freeBoostsLeft || 0) <= 0) {
        return sendJson(res, 402, {
          code: 'PAYWALL_BOOST',
          error: 'You used your free boost. Upgrade to Ember Plus for unlimited boosts.'
        });
      }
      if (!plus) user.freeBoostsLeft = Math.max(0, (user.freeBoostsLeft || 0) - 1);
      user.boostUntil = Date.now() + BOOST_DURATION_MS;
      saveDb(db);
      return sendJson(res, 200, { boostUntil: user.boostUntil, user: sanitizeUser(user) });
    }

    // Media upload
    if (method === 'POST' && pathname === '/api/upload') {
      if (!checkRateLimit(`upload:${user.id}`, 30, 60 * 1000)) {
        return sendJson(res, 429, { error: 'Upload rate limit reached. Try again shortly.' });
      }
      const body = await readBody(req, 8 * 1024 * 1024);
      const saved = saveDataUrlUpload(body.dataUrl);
      return sendJson(res, 201, saved);
    }

    // Identity & Face Verification submission (private storage, masked ID)
    if (method === 'GET' && pathname === '/api/verification/status') {
      return sendJson(res, 200, {
        verified: Boolean(user.verified),
        verification: user.verification || { status: user.verified ? 'verified' : 'none', method: null, docType: null, maskedId: '', reason: '', submittedAt: 0 }
      });
    }

    if (method === 'POST' && pathname === '/api/verification/submit') {
      if (!checkRateLimit(`kyc:${user.id}`, 10, 60 * 1000)) {
        return sendJson(res, 429, { error: 'Too many verification attempts. Please wait a minute.' });
      }
      const body = await readBody(req, 12 * 1024 * 1024);
      const kycMethod = ['face', 'pan', 'govt_id'].includes(body.method) ? body.method : null;
      if (!kycMethod) return sendJson(res, 400, { error: 'Choose Face Selfie, PAN Card, or Govt ID.' });

      let docType = kycMethod === 'face' ? 'Live Selfie' : kycMethod === 'pan' ? 'PAN Card' : String(body.docType || 'Driving Licence').slice(0, 40);
      let rawId = String(body.idNumber || '').replace(/\s+/g, '').toUpperCase();

      if (kycMethod === 'pan') {
        if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(rawId)) {
          return sendJson(res, 400, { error: 'Enter a valid 10-character PAN format (e.g. ABCDE1234F).' });
        }
      }
      if (kycMethod === 'face' && !body.selfieDataUrl) {
        return sendJson(res, 400, { error: 'Please capture or upload a clear selfie.' });
      }
      if ((kycMethod === 'pan' || kycMethod === 'govt_id') && !body.docDataUrl) {
        return sendJson(res, 400, { error: 'Please upload a clear photo of your ID.' });
      }

      const selfieSaved = body.selfieDataUrl ? savePrivateKycImage(body.selfieDataUrl) : null;
      const docSaved = body.docDataUrl ? savePrivateKycImage(body.docDataUrl) : null;
      const maskedId = maskIdNumber(rawId);

      // Automated PAN verification via Cashfree when configured
      if (kycMethod === 'pan') {
        const autoResult = await verifyPanWithCashfree({ pan: rawId, name: user.name }).catch((err) => ({ provider: 'cashfree', valid: false, error: err.message }));
        if (autoResult && autoResult.provider === 'cashfree') {
          const rec = {
            id: `kyc_${crypto.randomBytes(6).toString('hex')}`,
            userId: user.id,
            userName: user.name,
            userEmail: user.email,
            method: kycMethod,
            docType: 'PAN Card (Cashfree)',
            maskedId,
            selfieFile: '',
            docFile: '',
            status: autoResult.valid ? 'verified' : 'rejected',
            reason: autoResult.valid ? '' : (autoResult.error || `PAN status: ${autoResult.status}`),
            ts: Date.now()
          };
          if (selfieSaved) purgeKycFiles({ selfieFile: selfieSaved.filename });
          if (docSaved) purgeKycFiles({ docFile: docSaved.filename });
          if (!Array.isArray(db.verifications)) db.verifications = [];
          db.verifications.push(rec);
          user.verified = Boolean(autoResult.valid);
          user.verification = { status: rec.status, method: kycMethod, docType: rec.docType, maskedId, reason: rec.reason, submittedAt: rec.ts };
          saveDb(db);
          emitToUser(user.id, 'verification', sanitizeUser(user));
          return sendJson(res, autoResult.valid ? 200 : 400, {
            autoVerified: true,
            valid: autoResult.valid,
            message: autoResult.valid ? 'PAN verified automatically! Blue checkmark unlocked.' : rec.reason,
            user: sanitizeUser(user)
          });
        }
      }

      // Purge any earlier pending files for this user
      if (!Array.isArray(db.verifications)) db.verifications = [];
      for (const old of db.verifications) {
        if (old.userId === user.id && old.status === 'pending') {
          purgeKycFiles(old);
          old.status = 'superseded';
        }
      }

      const rec = {
        id: `kyc_${crypto.randomBytes(6).toString('hex')}`,
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        method: kycMethod,
        docType,
        maskedId,
        selfieFile: selfieSaved ? selfieSaved.filename : '',
        docFile: docSaved ? docSaved.filename : '',
        status: 'pending',
        reason: '',
        ts: Date.now()
      };
      db.verifications.push(rec);
      user.verification = {
        status: 'pending',
        method: kycMethod,
        docType,
        maskedId,
        reason: '',
        submittedAt: rec.ts
      };
      saveDb(db);
      return sendJson(res, 202, {
        message: 'Submitted for verification! Raw files stay private and are deleted after review.',
        user: sanitizeUser(user)
      });
    }

    // Discover
    if (method === 'GET' && pathname === '/api/discover') {
      const deck = getDiscoverDeck(user);
      const likesCount = getLikesYou(user).length;
      const matchesList = getMatchesPayload(user);
      return sendJson(res, 200, {
        profiles: deck,
        counts: {
          remaining: deck.length,
          likes: likesCount,
          matches: matchesList.length,
          unread: matchesList.filter((m) => m.unread).length
        },
        lockedToGender: getOppositeGender(user.gender)
      });
    }

    // Likes You (blurred/redacted on Free tier, unlocked on Ember Plus!)
    if (method === 'GET' && pathname === '/api/likes') {
      const raw = getLikesYou(user);
      const plus = isPremiumActive(user);
      return sendJson(res, 200, {
        unlocked: plus,
        profiles: plus ? raw : raw.map(redactProfileForFreeLikes),
        lockedToGender: getOppositeGender(user.gender)
      });
    }

    // Matches
    if (method === 'GET' && pathname === '/api/matches') {
      return sendJson(res, 200, { matches: getMatchesPayload(user), user: sanitizeUser(user) });
    }

    // Swipe (supports BOTH real users & seed profiles!)
    if (method === 'POST' && pathname === '/api/swipe') {
      const body = await readBody(req);
      const targetId = String(body.targetId || '');
      const action = body.action;
      if (!['like', 'pass', 'super'].includes(action)) return sendJson(res, 400, { error: 'Invalid swipe action.' });

      const target = getProfileForViewer(targetId, user);
      if (!target || target.gender !== getOppositeGender(user.gender)) {
        return sendJson(res, 403, { error: 'This profile is not in your discovery pool.' });
      }
      if (user.swipes[targetId]) {
        return sendJson(res, 200, { matched: user.matches.some((m) => m.id === targetId), profile: target, user: sanitizeUser(user) });
      }

      user.swipes[targetId] = action;
      let matched = false;
      const otherUser = isRealUserId(targetId) ? db.users.find((u) => u.id === targetId) : null;

      if (action === 'like' || action === 'super') {
        if (otherUser) {
          matched = otherUser.swipes && (otherUser.swipes[user.id] === 'like' || otherUser.swipes[user.id] === 'super');
          if (!matched) emitToUser(otherUser.id, 'like', { fromId: user.id });
        } else {
          matched = Boolean(target.likesYou);
        }
      }

      user.swipeHistory.push({ id: targetId, action, matched });
      if (matched) {
        const now = Date.now();
        if (!user.matches.some((m) => m.id === targetId)) {
          user.matches.unshift({ id: targetId, matchedAt: now, unread: true });
          if (!user.messages[targetId]) user.messages[targetId] = [];
        }
        if (otherUser) {
          if (!otherUser.matches.some((m) => m.id === user.id)) {
            otherUser.matches.unshift({ id: user.id, matchedAt: now, unread: true });
            if (!otherUser.messages[user.id]) otherUser.messages[user.id] = [];
          }
          emitToUser(otherUser.id, 'match', { profile: toPublicProfileFromUser(user, otherUser) });
        }
      }
      saveDb(db);
      return sendJson(res, 200, { matched, profile: target, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/swipe/undo') {
      const last = (user.swipeHistory || []).pop();
      if (!last) return sendJson(res, 400, { error: 'Nothing to undo.' });
      delete user.swipes[last.id];
      if (last.matched) {
        user.matches = user.matches.filter((m) => m.id !== last.id);
        const otherUser = isRealUserId(last.id) ? db.users.find((u) => u.id === last.id) : null;
        if (otherUser) otherUser.matches = otherUser.matches.filter((m) => m.id !== user.id);
      }
      saveDb(db);
      return sendJson(res, 200, { restored: getProfileForViewer(last.id, user), user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/swipes/reset') {
      user.swipes = {};
      user.swipeHistory = [];
      saveDb(db);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    // Typing indicator (real-time SSE)
    const typingMatch = pathname.match(/^\/api\/typing\/([^/]+)$/);
    if (typingMatch && method === 'POST') {
      const peerId = typingMatch[1];
      if (isRealUserId(peerId)) {
        emitToUser(peerId, 'typing', { fromId: user.id, ts: Date.now() });
      }
      return sendJson(res, 200, { ok: true });
    }

    // Safety: Unmatch & Block+Report (persists report in admin queue!)
    if (method === 'POST' && pathname === '/api/safety/unmatch') {
      const body = await readBody(req);
      const targetId = String(body.targetId || '');
      user.matches = user.matches.filter((m) => m.id !== targetId);
      delete user.messages[targetId];
      const otherUser = isRealUserId(targetId) ? db.users.find((u) => u.id === targetId) : null;
      if (otherUser) {
        otherUser.matches = otherUser.matches.filter((m) => m.id !== user.id);
        delete otherUser.messages[user.id];
      }
      saveDb(db);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/safety/block') {
      const body = await readBody(req);
      const targetId = String(body.targetId || '');
      const reason = String(body.reason || 'Reported via Safety menu').trim().slice(0, 200);
      if (targetId && !user.blocked.includes(targetId)) user.blocked.push(targetId);
      user.matches = user.matches.filter((m) => m.id !== targetId);
      delete user.messages[targetId];
      const target = getProfileForViewer(targetId, user);
      db.reports.push({
        id: `r_${crypto.randomBytes(5).toString('hex')}`,
        reporterId: user.id,
        reporterName: user.name,
        targetId,
        targetName: target ? target.name : targetId,
        reason,
        status: 'open',
        ts: Date.now()
      });
      saveDb(db);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    // Messages GET (enforces 3-match blur limit + marks incoming as read)
    const msgMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
    if (msgMatch && method === 'GET') {
      const peerId = msgMatch[1];
      const peer = getProfileForViewer(peerId, user);
      if (!peer || peer.gender !== getOppositeGender(user.gender)) return sendJson(res, 404, { error: 'Match not found.' });
      if (isMatchLockedForUser(user, peerId)) {
        return sendJson(res, 402, {
          code: 'PAYWALL_MATCH_LIMIT',
          limit: FREE_MATCH_LIMIT,
          error: `Free accounts can view up to ${FREE_MATCH_LIMIT} matches. Upgrade to Ember Plus to reveal and message new matches.`
        });
      }
      const match = user.matches.find((m) => m.id === peerId);
      if (match) match.unread = false;
      const list = user.messages[peerId] || [];
      const now = Date.now();
      let changed = Boolean(match);
      const readIds = [];
      for (const msg of list) {
        if (msg.from === 'them' && !msg.readAt) {
          msg.readAt = now;
          readIds.push(msg.id);
          changed = true;
        }
      }
      if (readIds.length > 0 && isRealUserId(peerId)) {
        const other = db.users.find((u) => u.id === peerId);
        if (other && Array.isArray(other.messages[user.id])) {
          for (const om of other.messages[user.id]) {
            if (om.from === 'me' && readIds.includes(om.id) && !om.readAt) om.readAt = now;
          }
          emitToUser(peerId, 'read', { peerId: user.id, readIds, readAt: now });
        }
      }
      if (changed) saveDb(db);
      return sendJson(res, 200, {
        peer,
        messages: list,
        unlocked: isPremiumActive(user) || user.messagedPeople.includes(peerId) || user.messagedPeople.length < FREE_CHAT_LIMIT,
        user: sanitizeUser(user)
      });
    }

    // Messages POST (server-enforced 3-person limit + real user delivery OR simulated seed reply!)
    if (msgMatch && method === 'POST') {
      const peerId = msgMatch[1];
      const peer = getProfileForViewer(peerId, user);
      if (!peer || peer.gender !== getOppositeGender(user.gender)) return sendJson(res, 404, { error: 'Match not found.' });
      if (!user.matches.some((m) => m.id === peerId)) return sendJson(res, 403, { error: 'You must match before messaging.' });
      if (isMatchLockedForUser(user, peerId)) {
        return sendJson(res, 402, {
          code: 'PAYWALL_MATCH_LIMIT',
          limit: FREE_MATCH_LIMIT,
          error: `Free accounts can view up to ${FREE_MATCH_LIMIT} matches. Upgrade to Ember Plus to reveal and message new matches.`
        });
      }

      const alreadyMessaged = user.messagedPeople.includes(peerId);
      const allowed = isPremiumActive(user) || alreadyMessaged || user.messagedPeople.length < FREE_CHAT_LIMIT;
      if (!allowed) {
        return sendJson(res, 402, {
          code: 'PAYWALL_LIMIT',
          limit: FREE_CHAT_LIMIT,
          error: `Free accounts can only message ${FREE_CHAT_LIMIT} people. Upgrade to Ember Plus to message ${peer.name}.`
        });
      }

      const body = await readBody(req);
      const type = ['text', 'voice', 'image'].includes(body.type) ? body.type : 'text';
      const text = String(body.text || '').trim().slice(0, 600);
      const mediaUrl = body.mediaUrl ? String(body.mediaUrl).trim() : '';
      const durationSec = Number(body.durationSec) || 0;
      if (type === 'text' && !text) return sendJson(res, 400, { error: 'Message cannot be empty.' });
      if ((type === 'voice' || type === 'image') && !mediaUrl) return sendJson(res, 400, { error: 'Missing media URL.' });

      const now = Date.now();
      const msgId = `m_${crypto.randomBytes(5).toString('hex')}`;
      const outgoing = { id: msgId, from: 'me', type, text, mediaUrl, durationSec, ts: now, readAt: null };

      if (!user.messages[peerId]) user.messages[peerId] = [];
      user.messages[peerId].push(outgoing);
      if (!alreadyMessaged) user.messagedPeople.push(peerId);

      const otherUser = isRealUserId(peerId) ? db.users.find((u) => u.id === peerId) : null;
      if (otherUser) {
        // Real user-to-user instant SSE delivery
        const incoming = { id: msgId, from: 'them', type, text, mediaUrl, durationSec, ts: now, readAt: null };
        if (!otherUser.messages[user.id]) otherUser.messages[user.id] = [];
        otherUser.messages[user.id].push(incoming);
        const om = otherUser.matches.find((m) => m.id === user.id);
        if (om) om.unread = true;
        saveDb(db);
        emitToUser(otherUser.id, 'message', { peerId: user.id, message: incoming, fromName: user.name });
      } else {
        // Seed profile simulated read receipt + typing + reply via SSE
        saveDb(db);
        const seed = SEED_PROFILES.find((p) => p.id === peerId);
        const replyIdx = user.messages[peerId].filter((m) => m.from === 'them').length;
        const defaultReply = seed ? seed.replies[replyIdx % seed.replies.length] : 'Hey there!';
        const replyText = type === 'voice'
          ? 'Love hearing your voice—tell me more!'
          : type === 'image'
            ? 'Whoa, great photo! Where was that taken?'
            : defaultReply;
        const userId = user.id;

        setTimeout(() => {
          const u = db.users.find((x) => x.id === userId);
          if (!u || (u.blocked || []).includes(peerId) || !u.matches.some((m) => m.id === peerId)) return;
          const targetMsg = (u.messages[peerId] || []).find((m) => m.id === msgId);
          if (targetMsg && !targetMsg.readAt) {
            targetMsg.readAt = Date.now();
            saveDb(db);
            emitToUser(userId, 'read', { peerId, readIds: [msgId], readAt: targetMsg.readAt });
          }
          emitToUser(userId, 'typing', { fromId: peerId, ts: Date.now() });
        }, 600);

        setTimeout(() => {
          const u = db.users.find((x) => x.id === userId);
          if (!u || (u.blocked || []).includes(peerId) || !u.matches.some((m) => m.id === peerId)) return;
          const reply = { id: `m_${crypto.randomBytes(5).toString('hex')}`, from: 'them', type: 'text', text: replyText, mediaUrl: '', durationSec: 0, ts: Date.now(), readAt: null };
          if (!u.messages[peerId]) u.messages[peerId] = [];
          u.messages[peerId].push(reply);
          const m = u.matches.find((x) => x.id === peerId);
          if (m) m.unread = true;
          saveDb(db);
          emitToUser(userId, 'message', { peerId, message: reply, fromName: peer.name });
        }, 1450);
      }

      return sendJson(res, 201, { message: outgoing, user: sanitizeUser(user) });
    }

    // Billing
    if (method === 'POST' && pathname === '/api/billing/checkout') {
      if (UPI_ONLY_MODE) {
        return sendJson(res, 400, { code: 'PAYMENT_METHOD_DISABLED', error: 'Only UPI payments (PhonePe, Paytm, GPay, BHIM) are enabled right now.' });
      }
      if (!checkRateLimit(`bill:${user.id}`, 15, 60 * 1000)) return sendJson(res, 429, { error: 'Too many checkout attempts.' });
      const body = await readBody(req);
      const currency = body.currency === 'USD' ? 'USD' : 'INR';
      const cat = getPlanCatalog(currency);
      const plan = cat.plans.find((p) => p.key === body.plan) || cat.plans[1];
      const requestedGateway = String(body.gateway || 'demo').toLowerCase();

      if (requestedGateway === 'stripe' && STRIPE_SECRET_KEY) {
        const params = new URLSearchParams({
          mode: 'payment',
          success_url: `${PUBLIC_URL}/?stripe_session={CHECKOUT_SESSION_ID}`,
          cancel_url: `${PUBLIC_URL}/?payment=cancelled`,
          'line_items[0][quantity]': '1',
          'line_items[0][price_data][currency]': currency.toLowerCase(),
          'line_items[0][price_data][unit_amount]': String(plan.unitMinor),
          'line_items[0][price_data][product_data][name]': `Ember Plus — ${plan.label}`,
          'metadata[userId]': user.id,
          'metadata[plan]': plan.key,
          'metadata[currency]': currency
        });
        const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString()
        });
        const session = await stripeRes.json();
        if (!stripeRes.ok) return sendJson(res, 502, { error: session.error?.message || 'Stripe checkout failed.' });
        return sendJson(res, 200, { mode: 'stripe', checkoutUrl: session.url, sessionId: session.id });
      }

      if (requestedGateway === 'razorpay' && RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET) {
        const auth = Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64');
        const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: plan.unitMinor,
            currency,
            receipt: `ember_${user.id}_${Date.now()}`.slice(0, 40),
            notes: { userId: user.id, plan: plan.key, currency }
          })
        });
        const order = await rzpRes.json();
        if (!rzpRes.ok) return sendJson(res, 502, { error: order.error?.description || 'Razorpay order failed.' });
        db.orders[order.id] = { userId: user.id, plan: plan.key, currency, createdAt: Date.now() };
        saveDb(db);
        return sendJson(res, 200, { mode: 'razorpay', keyId: RAZORPAY_KEY_ID, orderId: order.id, amount: order.amount, currency: order.currency, planLabel: plan.label });
      }

      const activated = activateSubscription(user, { planKey: plan.key, currency, gateway: 'demo' });
      return sendJson(res, 200, { mode: 'demo', plan: activated, user: sanitizeUser(user) });
    }

    // Direct UPI intent link creation (PhonePe / Paytm / GPay / BHIM)
    if (method === 'POST' && pathname === '/api/billing/upi/create') {
      if (!checkRateLimit(`bill:${user.id}`, 20, 60 * 1000)) return sendJson(res, 429, { error: 'Too many payment attempts.' });
      const body = await readBody(req);
      const cat = getPlanCatalog('INR');
      const plan = cat.plans.find((p) => p.key === body.plan) || cat.plans[1];
      const appName = ['phonepe', 'paytm', 'gpay', 'bhim', 'upi'].includes(body.app) ? body.app : 'upi';
      const ref = `EMB${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const vpa = UPI_MERCHANT_VPA || 'demo-merchant@upi';
      const links = buildUpiLinks({
        vpa,
        merchantName: UPI_MERCHANT_NAME,
        amount: plan.amount.toFixed(2),
        note: `Ember Plus ${plan.label} (${ref})`,
        ref
      });
      return sendJson(res, 200, {
        live: Boolean(UPI_MERCHANT_VPA),
        ref,
        app: appName,
        vpa,
        merchantName: UPI_MERCHANT_NAME,
        plan,
        amount: plan.amount,
        currency: 'INR',
        links
      });
    }

    // Submit UPI UTR / transaction reference for verification (or auto-demo when UPI_MERCHANT_VPA is unset)
    if (method === 'POST' && pathname === '/api/billing/upi/submit') {
      const body = await readBody(req);
      const cat = getPlanCatalog('INR');
      const plan = cat.plans.find((p) => p.key === body.plan) || cat.plans[1];
      const appName = ['phonepe', 'paytm', 'gpay', 'bhim', 'upi'].includes(body.app) ? body.app : 'upi';
      const payerVpa = String(body.payerVpa || '').trim().slice(0, 80);
      const utr = String(body.utr || '').trim().toUpperCase().slice(0, 32);
      const ref = String(body.ref || `EMB_${Date.now()}`).trim().slice(0, 40);

      if (UPI_MERCHANT_VPA) {
        if (!/^[A-Z0-9]{8,24}$/.test(utr)) {
          return sendJson(res, 400, { error: 'Enter a valid 8–24 character UPI UTR / reference number.' });
        }
        const record = {
          id: `up_${crypto.randomBytes(5).toString('hex')}`,
          userId: user.id,
          userName: user.name,
          userEmail: user.email,
          plan: plan.key,
          amount: plan.amount,
          app: appName,
          payerVpa,
          utr,
          ref,
          status: 'pending',
          ts: Date.now()
        };
        if (!Array.isArray(db.upiPayments)) db.upiPayments = [];
        db.upiPayments.push(record);
        saveDb(db);
        return sendJson(res, 202, {
          status: 'pending',
          message: 'UPI payment submitted for verification! Ember Plus will unlock as soon as the UTR is confirmed.',
          payment: record
        });
      }

      // Demo mode when UPI_MERCHANT_VPA is not configured
      const activated = activateSubscription(user, { planKey: plan.key, currency: 'INR', gateway: `upi-${appName}-demo` });
      return sendJson(res, 200, {
        status: 'approved',
        mode: 'demo',
        plan: activated,
        user: sanitizeUser(user)
      });
    }

    if (method === 'POST' && pathname === '/api/billing/razorpay/verify') {
      if (!RAZORPAY_KEY_SECRET) return sendJson(res, 400, { error: 'Razorpay is not configured.' });
      const body = await readBody(req);
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;
      const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
      if (expected !== razorpay_signature) return sendJson(res, 400, { error: 'Invalid payment signature.' });
      const orderMeta = db.orders[razorpay_order_id];
      if (!orderMeta || orderMeta.userId !== user.id) return sendJson(res, 404, { error: 'Order not found.' });
      activateSubscription(user, { planKey: orderMeta.plan, currency: orderMeta.currency, gateway: 'razorpay' });
      delete db.orders[razorpay_order_id];
      saveDb(db);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/stripe/confirm') {
      if (!STRIPE_SECRET_KEY) return sendJson(res, 400, { error: 'Stripe is not configured.' });
      const body = await readBody(req);
      const sRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(String(body.sessionId || ''))}`, {
        headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` }
      });
      const session = await sRes.json();
      if (!sRes.ok || session.payment_status !== 'paid') return sendJson(res, 400, { error: 'Stripe payment not confirmed.' });
      activateSubscription(user, { planKey: session.metadata?.plan || 'quarterly', currency: session.metadata?.currency || 'USD', gateway: 'stripe' });
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/billing/cancel') {
      user.premium = { active: false, plan: null, currency: null, gateway: null, activatedAt: null, expiresAt: null };
      saveDb(db);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
    }

    return sendJson(res, 404, { error: 'API route not found.' });
  } catch (err) {
    if (err.message === 'INVALID_JSON') return sendJson(res, 400, { error: 'Invalid JSON payload.' });
    if (err.message === 'PAYLOAD_TOO_LARGE' || err.message === 'FILE_TOO_LARGE') return sendJson(res, 413, { error: 'File exceeds the 5 MB limit.' });
    if (err.message === 'UNSUPPORTED_MEDIA_TYPE') return sendJson(res, 415, { error: 'Unsupported media format.' });
    console.error('API Error:', err);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
}

function serveStaticFile(req, res, fullPath, ext, cacheControl) {
  fs.readFile(fullPath, (err, data) => {
    if (err) {
      applySecurityHeaders(res);
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    applySecurityHeaders(res);
    const mimeType = MIME[ext] || 'application/octet-stream';
    const compressible = /\.(html|css|js|svg|webmanifest|txt)$/.test(ext);
    const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (compressible && acceptGzip && data.length > 512) {
      const zipped = zlib.gzipSync(data);
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Encoding': 'gzip',
        'Cache-Control': cacheControl,
        Vary: 'Accept-Encoding',
        'Content-Length': zipped.length
      });
      res.end(zipped);
      return;
    }
    res.writeHead(200, {
      'Content-Type': mimeType,
      'Cache-Control': cacheControl,
      'Content-Length': data.length
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const start = Date.now();
  const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (IS_PROD) {
    res.on('finish', () => {
      console.log(JSON.stringify({ ts: new Date().toISOString(), method: req.method, path: urlObj.pathname, status: res.statusCode, ms: Date.now() - start }));
    });
  }

  if (req.method === 'GET' && urlObj.pathname === '/healthz') {
    const dbOk = storage.ping();
    return sendJson(res, dbOk ? 200 : 503, {
      status: dbOk ? 'ok' : 'degraded',
      storage: storage.driver,
      uptimeSec: Math.round(process.uptime()),
      users: db.users.length,
      onlineNow: sseClients.size,
      demoMode: ENABLE_DEMO_MODE,
      env: IS_PROD ? 'production' : 'development',
      integrations: {
        emailOtp: getNotificationStatus().emailConfigured,
        smsOtp: getNotificationStatus().smsConfigured,
        autoKyc: getKycProviderStatus().cashfreeConfigured,
        razorpay: !UPI_ONLY_MODE && Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET),
        stripe: !UPI_ONLY_MODE && Boolean(STRIPE_SECRET_KEY),
        directUpi: Boolean(UPI_MERCHANT_VPA),
        upiOnly: UPI_ONLY_MODE
      }
    });
  }

  if (urlObj.pathname.startsWith('/api/')) {
    handleApi(req, res, urlObj);
    return;
  }

  // Strict public allowlist: blocks server.mjs, storage.mjs, .env, data/, scripts/, package.json, etc.
  const rel = (urlObj.pathname === '/' ? 'index.html' : urlObj.pathname).replace(/^\/+/, '');
  const normalized = path.posix.normalize(rel);
  if (normalized.startsWith('..') || normalized.includes('\\')) {
    applySecurityHeaders(res);
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (PUBLIC_FILES.has(normalized)) {
    const fullPath = path.join(__dirname, normalized);
    return serveStaticFile(req, res, fullPath, path.extname(fullPath).toLowerCase(), 'no-cache');
  }
  if (normalized.startsWith('assets/')) {
    const fullPath = path.join(__dirname, normalized);
    if (!fullPath.startsWith(path.join(__dirname, 'assets'))) {
      applySecurityHeaders(res); res.writeHead(403); return res.end('Forbidden');
    }
    return serveStaticFile(req, res, fullPath, path.extname(fullPath).toLowerCase(), 'public, max-age=86400');
  }
  if (normalized.startsWith('uploads/')) {
    const fileOnly = path.basename(normalized);
    const fullPath = path.join(UPLOAD_DIR, fileOnly);
    return serveStaticFile(req, res, fullPath, path.extname(fullPath).toLowerCase(), 'public, max-age=86400');
  }

  applySecurityHeaders(res);
  res.writeHead(403);
  res.end('Forbidden');
});

server.listen(PORT, () => {
  console.log(`Ember running at http://localhost:${PORT} (env=${IS_PROD ? 'production' : 'development'}, storage=${storage.driver})`);
  console.log(`Healthcheck -> http://localhost:${PORT}/healthz`);
  console.log(`Admin dashboard -> http://localhost:${PORT}/admin.html`);
  console.log(`Gateways -> Stripe: ${STRIPE_SECRET_KEY ? 'LIVE' : 'Demo'} | Razorpay: ${RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET ? 'LIVE' : 'Demo'}`);
});

function shutdown(signal) {
  console.log(`\nReceived ${signal}, shutting down gracefully...`);
  for (const clients of sseClients.values()) {
    for (const res of clients) {
      try { res.end(); } catch { /* ignore */ }
    }
  }
  sseClients.clear();
  server.close(() => {
    try { storage.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
