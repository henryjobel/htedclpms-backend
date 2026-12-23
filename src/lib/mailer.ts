import nodemailer from "nodemailer";

export class SmtpNotConfiguredError extends Error {
  constructor(missing: string[]) {
    super(`Email sending is not configured. Missing: ${missing.join(", ")}`);
    this.name = "SmtpNotConfiguredError";
  }
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
}) {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim();
  const fromName = process.env.SMTP_FROM_NAME?.trim() || "HET Real Estate & Construction";
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = ["true", "1", "yes"].includes(String(process.env.SMTP_SECURE || "").toLowerCase());

  const missing = [
    !host && "SMTP_HOST",
    !user && "SMTP_USER",
    !pass && "SMTP_PASS",
    !fromEmail && "SMTP_FROM_EMAIL",
  ].filter(Boolean) as string[];
  if (missing.length) throw new SmtpNotConfiguredError(missing);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("SMTP_PORT must be a valid port number");
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });

  return transporter.sendMail({
    from: { name: fromName, address: fromEmail! },
    to: params.to,
    subject: params.subject,
    text: params.text,
    replyTo: params.replyTo,
  });
}
