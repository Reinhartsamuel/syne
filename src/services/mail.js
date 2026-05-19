import nodemailer from 'nodemailer';

const smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com';
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpSecure = String(process.env.SMTP_SECURE || '') === 'true' || smtpPort === 465;
const smtpTlsServername = String(process.env.SMTP_TLS_SERVERNAME || '').trim();
const smtpAllowInsecure = String(process.env.SMTP_ALLOW_INSECURE || '').toLowerCase() === 'true';

const transporter = nodemailer.createTransport({
  host: smtpHost,
  port: smtpPort,
  secure: smtpSecure,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
  ...(smtpTlsServername || smtpAllowInsecure
    ? {
        tls: {
          ...(smtpTlsServername ? { servername: smtpTlsServername } : {}),
          ...(smtpAllowInsecure ? { rejectUnauthorized: false } : {}),
        },
      }
    : {}),
});

export async function sendEmail(to, subject, html) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log('Skipping email send (no credentials):', { to, subject });
    console.log('Content:', html);
    return;
  }

  try {
    const info = await transporter.sendMail({
      from: process.env.SMTP_FROM || '"Cuantum Support" <no-reply@cuantum.io>',
      to,
      subject,
      html,
    });
    console.log('Email sent: %s', info.messageId);
    return info;
  } catch (error) {
    console.error('Error sending email:', error);
    throw error;
  }
}
