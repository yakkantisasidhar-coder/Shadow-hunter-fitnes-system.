import nodemailer from 'nodemailer';

export function isEmailProviderConfigured(): boolean {
  const hasResend = Boolean((process.env.RESEND_API_KEY || '').trim());
  const hasSmtp = Boolean(
    (process.env.SMTP_HOST || '').trim() &&
    (process.env.SMTP_USER || '').trim() &&
    (process.env.SMTP_PASS || '').trim()
  );
  return hasResend || hasSmtp;
}

export function buildOtpEmailTemplate(otp: string, isResend = false): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = 'Your Shadow Hunter Fitness 6-Digit Verification Code';
  const intro = isResend
    ? 'You requested a new verification code for your Shadow Hunter Fitness System account.'
    : 'Welcome to Shadow Hunter Fitness System. Use the 6-digit code below to verify your email address.';
  const text = `${intro}\n\nYour verification code is: ${otp}\n\nThis code expires in 10 minutes. For your security, never share this code with anyone.\n\n— SHADOW HUNTER FITNESS SYSTEM`;
  const html = `
    <div style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#09080f;color:#e2e8f0;padding:32px 20px;">
      <div style="max-width:480px;margin:0 auto;background:#15131f;border:1px solid #2d2842;border-radius:16px;padding:28px;">
        <div style="font-size:12px;font-weight:800;letter-spacing:2px;color:#a78bfa;text-transform:uppercase;margin-bottom:8px;">
          SHADOW HUNTER FITNESS SYSTEM
        </div>
        <h2 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Verify Your Email Address</h2>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#cbd5e1;">${intro}</p>
        <div style="text-align:center;background:#0b0a12;border:1px solid #4c1d95;border-radius:12px;padding:18px;margin-bottom:20px;">
          <span style="font-family:monospace;font-size:32px;font-weight:900;letter-spacing:8px;color:#c4b5fd;">${otp}</span>
        </div>
        <p style="margin:0;font-size:12px;color:#94a3b8;">
          This code expires in <strong>10 minutes</strong>. Do not share it with anyone. If you did not request this code, you can safely ignore this email.
        </p>
      </div>
    </div>
  `.trim();

  return { subject, text, html };
}

export async function sendMail(to: string, subject: string, text: string, html?: string): Promise<boolean> {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const from = (process.env.EMAIL_FROM || process.env.SMTP_FROM || 'no-reply@shadowhunterfitness.com').trim();

  // 1. Prefer Resend HTTPS API when configured (avoids outbound SMTP port blocks on cloud hosts)
  if (resendApiKey) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          text,
          html: html || `<p>${text.replace(/\n/g, '<br/>')}</p>`
        })
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        console.error(`[Email Service Error]: Resend delivery failed (HTTP ${resp.status}). ${errBody.slice(0, 200)}`);
        return false;
      }
      console.log(`[Email Service]: Dispatched email via Resend to recipient domain '${to.split('@')[1] || 'unknown'}'.`);
      return true;
    } catch (err: any) {
      console.error('[Email Service Error]: Resend request error:', err?.message || 'Unknown error');
      return false;
    }
  }

  // 2. Fallback to SMTP via nodemailer when configured
  if (host && user && pass) {
    try {
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass }
      });

      await transporter.sendMail({
        from,
        to,
        subject,
        text,
        html: html || `<p>${text.replace(/\n/g, '<br/>')}</p>`
      });

      console.log(`[Email Service]: Dispatched email via SMTP to recipient domain '${to.split('@')[1] || 'unknown'}'.`);
      return true;
    } catch (err: any) {
      console.error('[Email Service Error]: Failed to send email via SMTP:', err?.message || 'Unknown error');
      return false;
    }
  }

  // 3. No provider configured: fail closed in production, never log OTPs or message bodies
  if (process.env.NODE_ENV === 'production') {
    console.error('[Email Service Error]: No email provider configured (set RESEND_API_KEY + EMAIL_FROM or SMTP_* env vars).');
    return false;
  }

  console.log(`[Email Service (Dev Stub)]: Suppressed outbound email | Subject: ${subject}`);
  return true;
}
