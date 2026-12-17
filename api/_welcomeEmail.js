import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const BRAND_LOGO_FILENAME = '1796620573028_e1658ba0.jpg';
const DEFAULT_PUBLIC_ORIGIN = 'https://robux-ora.vercel.app';

function resolvePublicOriginUrl(originUrl) {
  const candidates = [
    originUrl,
    process.env.APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
    DEFAULT_PUBLIC_ORIGIN,
  ];

  for (const candidate of candidates) {
    const raw = String(candidate || '').trim().replace(/\/+$/, '');
    if (!raw || raw === 'MY_APP_URL') continue;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(raw)) continue;
    if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(raw)) {
      return raw.replace(/^http:\/\//i, 'https://');
    }
  }

  return DEFAULT_PUBLIC_ORIGIN;
}

function resolveLogoImgSrc(originUrl) {
  return `${resolvePublicOriginUrl(originUrl)}/assets/aistudio/${BRAND_LOGO_FILENAME}`;
}

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildBrandHeaderHtml(logoSrc) {
  const safeSrc = escapeHtml(logoSrc);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px 0;">
      <tr>
        <td style="vertical-align:middle;padding-right:12px;">
          <img src="${safeSrc}" alt="RobuxOra Logo" width="52" height="52" style="display:block;width:52px;height:52px;border-radius:50%;object-fit:cover;border:2px solid #e5e7eb;background-color:#ffffff;" />
        </td>
        <td style="vertical-align:middle;">
          <div style="font-size:17px;font-weight:700;line-height:1.2;color:#111827;">RobuxOra</div>
          <div style="font-size:12px;line-height:1.3;color:#6d28d9;font-weight:600;">Official Account Security</div>
        </td>
      </tr>
    </table>`;
}

function buildWelcomeEmailContent({ name, email, logoSrc }) {
  const safeName = String(name || 'Friend').trim() || 'Friend';
  const escapedName = escapeHtml(safeName);
  const escapedEmail = escapeHtml(email);

  const subject = `Big Congratulations, ${safeName}! Your RobuxOra account is ready`;

  const text = [
    `Big Congratulations, ${safeName}!`,
    '',
    `Your account has been created in RobuxOra with ${email}.`,
    'Welcome to RobuxOra.',
    '',
    'RobuxOra Team',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Big Congratulations! Welcome to RobuxOra</title>
</head>
<body style="margin:0;padding:24px 16px;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <div style="max-width:520px;margin:0 auto;border:1px solid #e5e7eb;border-radius:12px;padding:28px;">
    ${buildBrandHeaderHtml(logoSrc)}
    <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;color:#111827;">Big Congratulations, ${escapedName}!</h1>
    <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#374151;">
      Your account has been created in <strong>RobuxOra</strong> with <strong>${escapedEmail}</strong>.
    </p>
    <p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:#374151;">
      Welcome to RobuxOra.
    </p>
    <div style="font-size:13px;color:#6b7280;border-top:1px solid #f3f4f6;padding-top:14px;">
      RobuxOra Team
    </div>
  </div>
</body>
</html>`;

  return { subject, text, html };
}

function buildOtpEmailContent({ name, code, logoSrc }) {
  const safeName = String(name || 'there').trim() || 'there';
  const safeCode = String(code || '').trim();
  const escapedName = escapeHtml(safeName);
  const escapedCode = escapeHtml(safeCode);

  const subject = `Your RobuxOra Verification Code: ${safeCode}`;
  const text = [
    `Hello ${safeName},`,
    '',
    `Your RobuxOra Gmail verification code is: ${safeCode}`,
    '',
    'This code expires in 10 minutes. Enter it on RobuxOra to finish creating your account.',
    '',
    'RobuxOra Team',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RobuxOra Verification Code</title>
</head>
<body style="margin:0;padding:24px 16px;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <div style="max-width:520px;margin:0 auto;border:1px solid #e5e7eb;border-radius:12px;padding:28px;">
    ${buildBrandHeaderHtml(logoSrc)}
    <p style="margin:0 0 12px 0;font-size:15px;line-height:1.6;color:#111827;">Hello ${escapedName},</p>
    <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#374151;">
      Use this verification code to confirm your Gmail on RobuxOra:
    </p>
    <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#111827;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:14px 18px;text-align:center;margin:0 0 16px 0;">
      ${escapedCode}
    </div>
    <p style="margin:0 0 18px 0;font-size:13px;line-height:1.5;color:#6b7280;">
      This code expires in 10 minutes. If you did not request this, you can ignore this message.
    </p>
    <div style="font-size:13px;color:#6b7280;border-top:1px solid #f3f4f6;padding-top:14px;">
      RobuxOra Team
    </div>
  </div>
</body>
</html>`;

  return { subject, text, html };
}

function cleanEnvValue(value) {
  const trimmed = String(value || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

async function deliverDirectEmail({ to, subject, text, html }) {
  const cleanTo = String(to || '').trim().toLowerCase();
  if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
    return { sent: false, skipped: true, reason: 'Invalid recipient email' };
  }

  const resendApiKey = cleanEnvValue(process.env.RESEND_API_KEY);
  const smtpUser = cleanEnvValue(process.env.SMTP_USER);
  const rawSmtpPass = cleanEnvValue(process.env.SMTP_PASS);
  const smtpHost = cleanEnvValue(process.env.SMTP_HOST) || 'smtp.gmail.com';
  const isGmailSmtp = /gmail\.com|googlemail\.com/i.test(smtpHost);
  const smtpPass = isGmailSmtp ? rawSmtpPass.replace(/\s+/g, '') : rawSmtpPass;
  const smtpPort = Number(cleanEnvValue(process.env.SMTP_PORT)) || 465;
  const smtpSecureEnv = cleanEnvValue(process.env.SMTP_SECURE);
  const smtpSecure =
    smtpSecureEnv !== ''
      ? smtpSecureEnv.toLowerCase() === 'true'
      : smtpPort === 465;
  const configuredFrom = cleanEnvValue(process.env.SMTP_FROM);
  let lastErrorReason = '';

  if (smtpUser && smtpPass) {
    const fromEmail = configuredFrom || smtpUser;
    const fromHeader = fromEmail.includes('<') ? fromEmail : `RobuxOra <${fromEmail}>`;
    const replyTo = cleanEnvValue(process.env.SMTP_REPLY_TO) || smtpUser;
    const senderDomain = (fromEmail.split('@')[1] || 'gmail.com').replace(/[>\s]/g, '');
    const msgId = `<${Date.now()}.${crypto.randomBytes(8).toString('hex')}@${senderDomain}>`;
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 7000,
      });

      const info = await transporter.sendMail({
        from: fromHeader,
        to: cleanTo,
        replyTo,
        subject,
        text,
        html,
        messageId: msgId,
        headers: {
          'X-Entity-Ref-ID': crypto.randomBytes(8).toString('hex'),
        },
      });
      return { sent: true, messageId: info?.messageId || msgId };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'SMTP delivery failed';
      const isAuthRejected =
        message.includes('535') ||
        message.includes('5.7.8') ||
        /invalid login|username and password not accepted/i.test(message);
      lastErrorReason = isAuthRejected
        ? 'Gmail SMTP authentication failed (535). Please set SMTP_PASS to a valid 16-character Google App Password for SMTP_USER.'
        : message;
      console.warn('Email SMTP delivery warning:', lastErrorReason);
      if (!resendApiKey) {
        return {
          sent: false,
          skipped: false,
          reason: lastErrorReason,
          authFailed: isAuthRejected,
        };
      }
    }
  }

  if (resendApiKey && (configuredFrom || smtpUser)) {
    const resendFrom = configuredFrom || 'RobuxOra <onboarding@resend.dev>';
    try {
      const fromHeader = resendFrom.includes('<')
        ? resendFrom
        : `RobuxOra <${resendFrom}>`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromHeader,
          to: [cleanTo],
          reply_to: cleanEnvValue(process.env.SMTP_REPLY_TO) || configuredFrom || smtpUser,
          subject,
          text,
          html,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn('Email Resend warning:', res.status, errText);
        return { sent: false, skipped: false, reason: lastErrorReason || `Resend HTTP ${res.status}` };
      }
      const data = await res.json().catch(() => ({}));
      return { sent: true, messageId: data?.id || '' };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Resend delivery failed';
      console.warn('Email Resend exception:', message);
      return { sent: false, skipped: false, reason: lastErrorReason || message };
    }
  }

  return {
    sent: false,
    skipped: true,
    reason: lastErrorReason || 'SMTP_USER/SMTP_PASS or RESEND_API_KEY/SMTP_FROM not configured',
  };
}

export async function sendAccountCreatedWelcomeEmail({
  email,
  name,
  originUrl,
}) {
  const cleanTo = String(email || '').trim().toLowerCase();
  const logoSrc = resolveLogoImgSrc(originUrl);
  const { subject, text, html } = buildWelcomeEmailContent({
    name,
    email: cleanTo,
    logoSrc,
  });
  return deliverDirectEmail({ to: cleanTo, subject, text, html });
}

export async function sendGmailOtpVerificationEmail({
  email,
  name,
  code,
  originUrl,
}) {
  const cleanTo = String(email || '').trim().toLowerCase();
  const logoSrc = resolveLogoImgSrc(originUrl);
  const { subject, text, html } = buildOtpEmailContent({
    name,
    code,
    logoSrc,
  });
  return deliverDirectEmail({ to: cleanTo, subject, text, html });
}
