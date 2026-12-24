// Zero-dependency Email (Resend) & SMS (MSG91) OTP adapters.
// Uses built-in fetch; falls back gracefully to dev/demo mode when env keys are unset.

export function getNotificationStatus() {
  return {
    emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
    smsConfigured: Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID)
  };
}

export async function sendEmailOtp({ to, code, purpose = 'verification' }) {
  const apiKey = process.env.RESEND_API_KEY || '';
  const from = process.env.EMAIL_FROM || '';
  if (!apiKey || !from) {
    return { sent: false, provider: 'demo' };
  }

  const subject = purpose === 'reset'
    ? 'Ember — Password Reset Code'
    : 'Ember — Email Verification Code';
  const html = `
    <div style="font-family:Inter,Arial,sans-serif;padding:24px;color:#111;">
      <h2 style="margin:0 0 12px;">Your Ember code</h2>
      <p style="margin:0 0 16px;">Use the code below to complete your ${purpose === 'reset' ? 'password reset' : 'email verification'}:</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:4px;padding:14px 20px;background:#f4f4f6;border-radius:10px;display:inline-block;">${code}</div>
      <p style="margin:16px 0 0;font-size:12px;color:#666;">This code expires in 15 minutes. If you did not request it, ignore this email.</p>
    </div>
  `;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from, to: [to], subject, html })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `Resend email error (${res.status})`);
  }
  return { sent: true, provider: 'resend' };
}

export async function sendSmsOtp({ phone, code }) {
  const authKey = process.env.MSG91_AUTH_KEY || '';
  const templateId = process.env.MSG91_TEMPLATE_ID || '';
  if (!authKey || !templateId) {
    return { sent: false, provider: 'demo' };
  }

  const cleanPhone = String(phone).replace(/\D/g, '');
  const mobile = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

  const res = await fetch('https://control.msg91.com/api/v5/otp', {
    method: 'POST',
    headers: {
      authkey: authKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      template_id: templateId,
      mobile,
      otp: code
    })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `MSG91 SMS error (${res.status})`);
  }
  return { sent: true, provider: 'msg91' };
}
