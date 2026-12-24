// Zero-dependency automated KYC adapter (Cashfree Verification API — PAN Verify).
// Returns null when keys are unset so server.mjs falls back to manual Admin KYC review.

export function getKycProviderStatus() {
  const configured = Boolean(process.env.CASHFREE_CLIENT_ID && process.env.CASHFREE_CLIENT_SECRET);
  return {
    cashfreeConfigured: configured,
    env: (process.env.CASHFREE_ENV || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox'
  };
}

export async function verifyPanWithCashfree({ pan, name }) {
  const clientId = process.env.CASHFREE_CLIENT_ID || '';
  const clientSecret = process.env.CASHFREE_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) {
    return null; // Not configured -> fall back to manual admin queue
  }

  const isProd = (process.env.CASHFREE_ENV || 'sandbox').toLowerCase() === 'production';
  const baseUrl = isProd
    ? 'https://api.cashfree.com/verification'
    : 'https://sandbox.cashfree.com/verification';

  const res = await fetch(`${baseUrl}/pan`, {
    method: 'POST',
    headers: {
      'x-client-id': clientId,
      'x-client-secret': clientSecret,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      pan: String(pan || '').toUpperCase().trim(),
      name: String(name || '').trim()
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Cashfree PAN verify failed (${res.status})`);
  }

  const valid = Boolean(data.valid === true || String(data.pan_status || '').toUpperCase() === 'VALID');
  return {
    provider: 'cashfree',
    valid,
    status: String(data.pan_status || (valid ? 'VALID' : 'INVALID')),
    registeredNameMatch: data.name_match_score ?? null,
    referenceId: data.reference_id || null
  };
}
