import nodemailer from 'nodemailer';

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveBaseAppUrl(originUrl) {
  const envUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl;
  const candidate = String(originUrl || '').trim().replace(/\/+$/, '');
  if (candidate && /^https?:\/\//i.test(candidate)) return candidate;
  return 'https://robuxora.vercel.app';
}

function buildWelcomeEmailContent({ name, email, signupMethod, appUrl }) {
  const safeName = String(name || 'Customer').trim() || 'Customer';
  const escapedName = escapeHtml(safeName);
  const escapedEmail = escapeHtml(email);
  const escapedMethod = escapeHtml(signupMethod === 'google' ? 'Google Sign-In' : 'Email & Password');
  const createdDate = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const instagramUrl = 'https://www.instagram.com/dellerora980?hvrq=MWw1amYwNWIwem90bg==';
  const telegramUrl = 'https://t.me/01764088123';

  const subject = 'Your RobuxOra account has been created';

  const text = [
    `Hello ${safeName},`,
    '',
    'Your account was created in RobuxOra.',
    '',
    'Account Details:',
    `- Email: ${email}`,
    `- Sign-up Method: ${signupMethod === 'google' ? 'Google Sign-In' : 'Email & Password'}`,
    `- Created On: ${createdDate}`,
    '',
    'What you can do next in RobuxOra:',
    '1. Verify your Roblox group membership in the Verification section to start your 15-day security hold.',
    '2. Browse verified Robux bundles, Game Passes, and Gift Cards in the Marketplace.',
    '3. Track your live order status and loyalty tier rewards from your account anytime.',
    '',
    'Security Reminder:',
    'RobuxOra never asks for your Roblox account password. Delivery is handled strictly via Roblox Group Payouts and verified orders.',
    '',
    `Visit RobuxOra: ${appUrl}`,
    `Need Help? Telegram: 01764088123 (${telegramUrl}) | Instagram: @dellerora980 (${instagramUrl})`,
    '',
    'Thank you for joining RobuxOra.',
    'RobuxOra Store Team',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your RobuxOra account has been created</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f4f5f7;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #e4e4e7;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background-color:#110f1b;padding:24px 28px;border-bottom:3px solid #764af1;">
              <div style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:-0.02em;">RobuxOra</div>
              <div style="font-size:12px;color:#c4b5fd;margin-top:4px;">Verified Roblox Group Payouts &amp; Marketplace</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.35;color:#0f172a;">Welcome, ${escapedName}</h1>
              <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
                Your account was created in <strong>RobuxOra</strong>. You can now verify your Roblox community membership, unlock loyalty rewards, and track every order from one account.
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;">
                <tr>
                  <td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#334155;">
                    <div><strong>Registered Gmail:</strong> ${escapedEmail}</div>
                    <div><strong>Sign-up Method:</strong> ${escapedMethod}</div>
                    <div><strong>Date Created:</strong> ${escapeHtml(createdDate)}</div>
                  </td>
                </tr>
              </table>

              <h2 style="margin:0 0 10px 0;font-size:15px;color:#0f172a;">Getting Started</h2>
              <ul style="margin:0 0 20px 0;padding-left:18px;font-size:13.5px;line-height:1.7;color:#475569;">
                <li><strong>Join &amp; Verify Community:</strong> Start your 15-day Roblox group hold with instant API verification.</li>
                <li><strong>Browse Marketplace:</strong> Explore Robux vaults, Game Passes, and Gift Cards with transparent BDT pricing.</li>
                <li><strong>Live Order Tracking:</strong> Follow confirmation and payout delivery updates directly inside My Orders.</li>
              </ul>

              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px 0;">
                <tr>
                  <td style="border-radius:999px;background-color:#764af1;">
                    <a href="${escapeHtml(appUrl)}" target="_blank" rel="noreferrer" style="display:inline-block;padding:11px 22px;font-size:13px;font-weight:600;color:#ffffff;text-decoration:none;">Open RobuxOra Store</a>
                  </td>
                </tr>
              </table>

              <div style="padding:12px 14px;background-color:#f5f3ff;border-left:3px solid #764af1;font-size:12.5px;line-height:1.55;color:#4c1d95;margin-bottom:18px;">
                <strong>Security Tip:</strong> RobuxOra will never ask for your Roblox account password. Always keep your account credentials private.
              </div>

              <p style="margin:0;font-size:12.5px;line-height:1.6;color:#64748b;">
                Need assistance? Reach our support team on
                <a href="${escapeHtml(telegramUrl)}" style="color:#6d28d9;text-decoration:underline;">Telegram (01764088123)</a>
                or
                <a href="${escapeHtml(instagramUrl)}" style="color:#6d28d9;text-decoration:underline;">Instagram (@dellerora980)</a>.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;font-size:11.5px;color:#64748b;line-height:1.5;">
              This is an automated account confirmation sent because a new RobuxOra profile was registered with ${escapedEmail}. If you did not create this account, you can safely ignore this message.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

export async function sendAccountCreatedWelcomeEmail({
  email,
  name,
  signupMethod = 'email',
  originUrl = '',
}) {
  const cleanTo = String(email || '').trim().toLowerCase();
  if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
    return { sent: false, skipped: true, reason: 'Invalid recipient email' };
  }

  const appUrl = resolveBaseAppUrl(originUrl);
  const { subject, text, html } = buildWelcomeEmailContent({
    name,
    email: cleanTo,
    signupMethod,
    appUrl,
  });

  const resendApiKey = String(process.env.RESEND_API_KEY || '').trim();
  const smtpUser = String(process.env.SMTP_USER || '').trim();
  const smtpPass = String(process.env.SMTP_PASS || '').trim();
  const smtpHost = String(process.env.SMTP_HOST || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT) || 465;
  const smtpSecure =
    process.env.SMTP_SECURE !== undefined
      ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
      : smtpPort === 465;
  const configuredFrom = String(process.env.SMTP_FROM || '').trim();

  if (smtpUser && smtpPass) {
    const fromEmail = configuredFrom || smtpUser;
    const fromHeader = fromEmail.includes('<') ? fromEmail : `RobuxOra <${fromEmail}>`;
    const replyTo = String(process.env.SMTP_REPLY_TO || smtpUser).trim();
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost || 'smtp.gmail.com',
        port: smtpPort,
        secure: smtpSecure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 6000,
      });

      const info = await transporter.sendMail({
        from: fromHeader,
        to: cleanTo,
        replyTo,
        subject,
        text,
        html,
        headers: {
          'X-Auto-Response-Suppress': 'OOF, AutoReply',
        },
      });
      return { sent: true, messageId: info?.messageId || '' };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'SMTP delivery failed';
      console.error('Welcome email SMTP error:', message);
      return { sent: false, skipped: false, reason: message };
    }
  }

  if (resendApiKey && configuredFrom) {
    try {
      const fromHeader = configuredFrom.includes('<')
        ? configuredFrom
        : `RobuxOra <${configuredFrom}>`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromHeader,
          to: [cleanTo],
          reply_to: String(process.env.SMTP_REPLY_TO || configuredFrom).trim(),
          subject,
          text,
          html,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error('Welcome email Resend error:', res.status, errText);
        return { sent: false, skipped: false, reason: `Resend HTTP ${res.status}` };
      }
      const data = await res.json().catch(() => ({}));
      return { sent: true, messageId: data?.id || '' };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Resend delivery failed';
      console.error('Welcome email Resend exception:', message);
      return { sent: false, skipped: false, reason: message };
    }
  }

  return {
    sent: false,
    skipped: true,
    reason: 'SMTP_USER/SMTP_PASS or RESEND_API_KEY/SMTP_FROM not configured',
  };
}
