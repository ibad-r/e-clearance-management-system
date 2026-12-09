import nodemailer from "nodemailer";
import { z } from "zod";
import type { SignupMailer } from "./student-signup.contracts";
import { signupPolicy } from "./student-signup.contracts";
import { signupEmailSchema, signupOtpSchema } from "./student-signup.schemas";

type Environment = Record<string, string | undefined>;
export const fictionalMailpitRecipient = "99045040@students.riphah.edu.pk";
type MailConfig =
  | { mode: "mailpit"; from: string; recipient: string }
  | { mode: "smtp-test"; from: string; recipient: string; recipients: string[];
      mailpitFallback: boolean; host: string; port: 465 | 587; user: string; password: string };

function invalid(): never { throw new Error("Invalid Student signup mail configuration"); }

// No implicit SMTP defaults and no production delivery until approved.
export function readSignupMailConfig(env: Environment = process.env): MailConfig | undefined {
  const mode = env.STUDENT_SIGNUP_MAIL_MODE;
  if (!mode || mode === "disabled") return undefined;
  if (env.NODE_ENV !== "test" && env.NODE_ENV !== "development") return invalid();
  if (mode === "mailpit") return { mode, from: "signup@example.invalid", recipient: fictionalMailpitRecipient };
  if (mode !== "smtp-test") return invalid();
  const sender = z.email().safeParse(env.STUDENT_SIGNUP_SMTP_FROM);
  const rawInboxes = (env.STUDENT_SIGNUP_SMTP_TEST_INBOX ?? "")
    .split(",").map((item) => item.trim()).filter(Boolean);
  const parsedRecipients = rawInboxes.map((item) => signupEmailSchema.safeParse(item));
  const recipients = parsedRecipients.every((r) => r.success)
    ? parsedRecipients.map((r) => r.data)
    : [];
  const host = env.STUDENT_SIGNUP_SMTP_HOST;
  const port = env.STUDENT_SIGNUP_SMTP_PORT === "465" ? 465 : env.STUDENT_SIGNUP_SMTP_PORT === "587" ? 587 : undefined;
  const user = env.STUDENT_SIGNUP_SMTP_USER;
  const password = env.STUDENT_SIGNUP_SMTP_PASSWORD;
  const mailpitFallback = env.STUDENT_SIGNUP_MAILPIT_FALLBACK === "true";
  if (!sender.success || recipients.length === 0 || !host || !/^[A-Za-z0-9.-]+$/.test(host)
      || !port || !user || !password) return invalid();
  return { mode, from: sender.data, recipient: recipients[0]!, recipients, mailpitFallback, host, port, user, password };
}

type Message = { from: string; to: string; subject: string; text: string };
type Deliver = (message: Message, via: "smtp" | "mailpit") => Promise<void>;

export function createSignupMailer(config: MailConfig, injectedDeliver?: Deliver): SignupMailer {
  const deliver: Deliver = injectedDeliver ?? (async (message, via) => {
    const common = { logger: false as const, debug: false, connectionTimeout: 5000,
      greetingTimeout: 5000, socketTimeout: 10000, disableFileAccess: true, disableUrlAccess: true };
    const transport = via === "mailpit" || config.mode === "mailpit"
      ? nodemailer.createTransport({ ...common, host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true })
      : nodemailer.createTransport({ ...common, host: config.host, port: config.port,
        secure: config.port === 465, requireTLS: config.port === 587,
        tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
        auth: { user: config.user, pass: config.password } });
    try {
      const result = await transport.sendMail(message);
      if (result.accepted.length !== 1 || result.rejected.length !== 0) throw new Error("Mail not accepted");
    } finally { transport.close(); }
  });
  return {
    async sendOtp(email, otp) {
      const target = signupEmailSchema.safeParse(email);
      if (!target.success || target.data !== email || !signupOtpSchema.safeParse(otp).success) {
        throw new Error("Student signup delivery not permitted");
      }
      let via: "smtp" | "mailpit";
      if (config.mode === "mailpit") {
        if (email !== config.recipient) throw new Error("Student signup delivery not permitted");
        via = "mailpit";
      } else if (config.recipients.includes(email)) {
        via = "smtp";
      } else if (config.mailpitFallback) {
        via = "mailpit";
      } else {
        throw new Error("Student signup delivery not permitted");
      }
      try {
        await deliver({ from: via === "mailpit" && config.mode === "smtp-test" ? "signup@example.invalid" : config.from,
          to: email, subject: "E-Clearance Student signup verification",
          text: `Your Student signup verification code is ${otp}. It expires in ${signupPolicy.otpTtlMs / 60_000} minutes. If you did not request it, ignore this message. Do not share this code.` }, via);
      } catch { throw new Error("Student signup mail delivery failed"); }
    },
  };
}
