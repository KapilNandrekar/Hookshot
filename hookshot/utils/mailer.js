const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: process.env.SMTP_SECURE === 'true',   // true for port 465, false for 587 (STARTTLS)
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  connectionTimeout: 10_000,                    // give up after 10 s instead of hanging
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
});

// Sends the verification email. It NEVER throws: SMTP problems are caught and reported as { ok: false }.
async function sendVerificationEmail(to, code) {
  try {
    const info = await transporter.sendMail({
      from: process.env.MAIL_FROM || `"Hookshot" <${process.env.SMTP_USER}>`,
      to,
      subject: 'Your Hookshot verification code',
      text: `Your Hookshot verification code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your Hookshot verification code is:</p>
             <p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>
             <p>It expires in 10 minutes. If you didn't sign up, ignore this email.</p>`,
    });

    const previewUrl = nodemailer.getTestMessageUrl(info);   // only exists for Ethereal
    if (previewUrl) console.log('[mail] preview:', previewUrl);
    return { ok: true };
  } catch (err) {
    console.error('[mail] failed to send verification email:', err.message);
    return { ok: false };
  }
}

module.exports = { sendVerificationEmail };