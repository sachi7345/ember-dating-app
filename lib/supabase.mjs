// Zero-dependency Supabase PostgREST & Storage helper using built-in fetch.
// Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server (never exposed to clients).

const PUBLIC_BUCKET = process.env.SUPABASE_PUBLIC_BUCKET || 'ember-uploads';
const KYC_BUCKET = process.env.SUPABASE_KYC_BUCKET || 'ember-kyc-private';

function getConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) {
    throw new Error('SUPABASE_NOT_CONFIGURED');
  }
  return { url, key };
}

export function isSupabaseConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function authHeaders(key) {
  const headers = { apikey: key };
  // Legacy JWT service_role keys require Authorization: Bearer; modern sb_secret_ keys are not JWTs
  if (!key.startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

async function pgFetch(path, options = {}) {
  const { url, key } = getConfig();
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      ...authHeaders(key),
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase REST error ${res.status}: ${text.slice(0, 240)}`);
  }
  if (res.status === 204) return null;
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

export async function getMeta(key, fallback = null) {
  const rows = await pgFetch(`ember_meta?key=eq.${encodeURIComponent(key)}&select=value`);
  return rows && rows.length ? rows[0].value : fallback;
}

export async function setMeta(key, value) {
  await pgFetch('ember_meta?on_conflict=key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ key, value, updated_at: new Date().toISOString() })
  });
}

export async function listUsers() {
  const rows = await pgFetch('ember_users?select=data');
  return (rows || []).map((r) => r.data);
}

export async function getUserById(id) {
  const rows = await pgFetch(`ember_users?id=eq.${encodeURIComponent(id)}&select=data`);
  return rows && rows.length ? rows[0].data : null;
}

export async function getUserByEmail(email) {
  const rows = await pgFetch(`ember_users?email=eq.${encodeURIComponent(email.toLowerCase())}&select=data`);
  return rows && rows.length ? rows[0].data : null;
}

export async function upsertUser(user) {
  await pgFetch('ember_users?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      id: user.id,
      email: user.email.toLowerCase(),
      gender: user.gender,
      data: user,
      updated_at: new Date().toISOString()
    })
  });
}

export async function deleteUserById(id) {
  await pgFetch(`ember_users?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listReports() {
  const rows = await pgFetch('ember_reports?select=data&order=ts.desc');
  return (rows || []).map((r) => r.data);
}

export async function upsertReport(report) {
  await pgFetch('ember_reports?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: report.id, status: report.status, ts: report.ts, data: report })
  });
}

export async function listUpiPayments() {
  const rows = await pgFetch('ember_upi_payments?select=data&order=ts.desc');
  return (rows || []).map((r) => r.data);
}

export async function getUpiPaymentById(id) {
  const rows = await pgFetch(`ember_upi_payments?id=eq.${encodeURIComponent(id)}&select=data`);
  return rows && rows.length ? rows[0].data : null;
}

export async function upsertUpiPayment(payment) {
  await pgFetch('ember_upi_payments?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: payment.id, status: payment.status, ts: payment.ts, data: payment })
  });
}

export async function listVerifications() {
  const rows = await pgFetch('ember_verifications?select=data&order=ts.desc');
  return (rows || []).map((r) => r.data);
}

export async function getVerificationById(id) {
  const rows = await pgFetch(`ember_verifications?id=eq.${encodeURIComponent(id)}&select=data`);
  return rows && rows.length ? rows[0].data : null;
}

export async function upsertVerification(rec) {
  await pgFetch('ember_verifications?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      id: rec.id,
      user_id: rec.userId,
      status: rec.status,
      ts: rec.ts,
      data: rec
    })
  });
}

export async function uploadStorageObject({ bucket, objectPath, buffer, contentType }) {
  const { url, key } = getConfig();
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${objectPath}`, {
    method: 'POST',
    headers: {
      ...authHeaders(key),
      'Content-Type': contentType,
      'x-upsert': 'true'
    },
    body: buffer
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Storage upload failed (${res.status}): ${txt.slice(0, 200)}`);
  }
  return `${url}/storage/v1/object/public/${bucket}/${objectPath}`;
}

export async function downloadPrivateObject({ bucket = KYC_BUCKET, objectPath }) {
  const { url, key } = getConfig();
  const res = await fetch(`${url}/storage/v1/object/authenticated/${bucket}/${objectPath}`, {
    headers: {
      ...authHeaders(key)
    }
  });
  if (!res.ok) return null;
  const contentType = res.headers.get('content-type') || 'image/jpeg';
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, contentType };
}

export async function deletePrivateObject({ bucket = KYC_BUCKET, objectPath }) {
  if (!objectPath) return;
  const { url, key } = getConfig();
  await fetch(`${url}/storage/v1/object/${bucket}/${objectPath}`, {
    method: 'DELETE',
    headers: {
      ...authHeaders(key)
    }
  }).catch(() => {});
}

export { PUBLIC_BUCKET, KYC_BUCKET };
