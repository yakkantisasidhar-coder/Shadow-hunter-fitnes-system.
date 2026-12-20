import nodemailer from 'nodemailer';

export async function sendMail(to: string, subject: string, text: string, html?: string): Promise<boolean> {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || 'no-reply@shadowhunterfitness.com';

  if (!host || !user || !pass) {
    console.log(`[Email Service (Stub)] To: ${to} | Subject: ${subject}`);
    console.log(`[Email Service Body]: ${text}`);
    return true;
  }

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

    return true;
  } catch (err) {
    console.error('[Email Service Error]: Failed to send email via SMTP:', err);
    return false;
  }
}
