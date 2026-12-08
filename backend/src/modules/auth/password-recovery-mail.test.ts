import { afterEach, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import { recoverySender } from "./password-recovery-mail";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("never sends synthetic Employee aliases through production SMTP or an unverified demo", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PASSWORD_RECOVERY_MAIL_MODE", "smtp");
  vi.stubEnv("PASSWORD_RECOVERY_SMTP_HOST", "smtp.example.invalid");
  vi.stubEnv("PASSWORD_RECOVERY_SMTP_USER", "configured-user");
  vi.stubEnv("PASSWORD_RECOVERY_SMTP_PASSWORD", "configured-password");
  vi.stubEnv("PASSWORD_RECOVERY_SMTP_FROM", "service@example.invalid");
  expect(recoverySender("employee01@riphah.edu.pk")).toBeUndefined();
  expect(recoverySender("registered@riphah.edu.pk")).toBeTypeOf("function");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PASSWORD_RECOVERY_MAIL_MODE", "mailpit");
  vi.stubEnv("EMPLOYEE_DEMO_ENABLED", "false");
  expect(recoverySender("employee01@riphah.edu.pk")).toBeUndefined();
});

it("pins dev email to loopback and does not use configured external SMTP", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PASSWORD_RECOVERY_MAIL_MODE", "mailpit");
  vi.stubEnv("PASSWORD_RECOVERY_SMTP_HOST", "smtp.example.invalid");
  const sendMail = vi.fn().mockResolvedValue({ accepted: ["registered@example.invalid"], rejected: [] });
  const close = vi.fn();
  const factory = vi.spyOn(nodemailer, "createTransport").mockReturnValue({ sendMail, close } as never);
  await recoverySender("registered@example.invalid")!("000000");
  expect(factory).toHaveBeenCalledWith(expect.objectContaining({ host: "127.0.0.1", port: 1025, auth: undefined }));
  expect(close).toHaveBeenCalledTimes(1);
  vi.stubEnv("NODE_ENV", "production");
  expect(recoverySender("registered@example.invalid")).toBeUndefined();
});
