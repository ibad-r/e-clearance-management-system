import nodemailer from "nodemailer";
import { employeeDemoRosterEntry } from "../../db/demo/employee-demo-data";
import { employeeDemoEnabled } from "../../db/demo/employee-demo-mode";

export function recoverySender(email: string) {
  const demoAlias = employeeDemoRosterEntry(email) !== undefined;
  const mode = process.env.PASSWORD_RECOVERY_MAIL_MODE;
  const production = process.env.NODE_ENV === "production";
  const local = mode === "mailpit" && process.env.NODE_ENV === "development";
  if (demoAlias && (!local || !employeeDemoEnabled())) return undefined;
  const host = process.env.PASSWORD_RECOVERY_SMTP_HOST;
  const user = process.env.PASSWORD_RECOVERY_SMTP_USER;
  const pass = process.env.PASSWORD_RECOVERY_SMTP_PASSWORD;
  const from = local ? "recovery@example.invalid" : process.env.PASSWORD_RECOVERY_SMTP_FROM;
  if (!local && !(mode === "smtp" && production && host && user && pass && from)) return undefined;
  return async (code: string) => {
    const transport = nodemailer.createTransport({
      host: local ? "127.0.0.1" : host,
      port: local ? 1025 : 465, secure: !local, ignoreTLS: local,
      auth: local ? undefined : { user: user!, pass: pass! },
      tls: { rejectUnauthorized: true }, logger: false, debug: false,
      disableFileAccess: true, disableUrlAccess: true,
      connectionTimeout: 3000, greetingTimeout: 3000, socketTimeout: 5000,
    });
    try {
      const result = await transport.sendMail({
        from, to: email, subject: "E-Clearance password reset",
        text: `Your password recovery code is ${code}. It expires in 5 minutes.`,
      });
      if (result.accepted.length !== 1 || result.rejected.length !== 0) throw new Error("Recovery delivery unavailable");
    } finally {
      transport.close();
    }
  };
}
