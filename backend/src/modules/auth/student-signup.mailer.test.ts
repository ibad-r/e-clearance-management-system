import { describe, expect, it, vi } from "vitest";
import { createSignupMailer, fictionalMailpitRecipient, readSignupMailConfig } from "./student-signup.mailer";
import { configureStudentSignup } from "./student-signup.wiring";
import { createSignupFixture } from "./student-signup.fixture";
import { createStudentSignupService } from "./student-signup.service";

const local = { NODE_ENV: "test", STUDENT_SIGNUP_MAIL_MODE: "mailpit" };
const smtp = { NODE_ENV: "test", STUDENT_SIGNUP_MAIL_MODE: "smtp-test",
  STUDENT_SIGNUP_SMTP_FROM: "sender@example.invalid", STUDENT_SIGNUP_SMTP_TEST_INBOX: fictionalMailpitRecipient,
  STUDENT_SIGNUP_SMTP_HOST: "smtp.example.invalid", STUDENT_SIGNUP_SMTP_PORT: "587",
  STUDENT_SIGNUP_SMTP_USER: "fictional", STUDENT_SIGNUP_SMTP_PASSWORD: "fictional-secret" };
function config(env: Record<string, string | undefined> = local) {
  const value = readSignupMailConfig(env);
  if (!value) throw new Error("Expected mail configuration");
  return value;
}

describe("Student signup mailer", () => {
  it("is disabled without explicit configuration", () => {
    expect(readSignupMailConfig({})).toBeUndefined();
    expect(readSignupMailConfig({ STUDENT_SIGNUP_MAIL_MODE: "disabled" })).toBeUndefined();
    expect(configureStudentSignup(undefined, local)).toBeUndefined();
  });
  it("rejects production and unknown mail modes", () => {
    expect(() => readSignupMailConfig({ ...local, NODE_ENV: "production" })).toThrow();
    expect(() => readSignupMailConfig({ ...local, STUDENT_SIGNUP_MAIL_MODE: "other" })).toThrow();
  });
  it("pins Mailpit delivery to the fictional recipient", () => {
    expect(config()).toEqual({ mode: "mailpit", from: "signup@example.invalid", recipient: fictionalMailpitRecipient });
  });
  it("requires an approved inbox, SMTP credentials and TLS port", () => {
    expect(readSignupMailConfig(smtp)).toMatchObject({ mode: "smtp-test", port: 587 });
    for (const bad of [{ STUDENT_SIGNUP_SMTP_PORT: "25" }, { STUDENT_SIGNUP_SMTP_TEST_INBOX: "x@example.invalid" }, { STUDENT_SIGNUP_SMTP_PASSWORD: "" }]) {
      expect(() => readSignupMailConfig({ ...smtp, ...bad })).toThrow("Invalid Student signup mail configuration");
    }
  });
  it("delivers a plain text six digit code only to the configured inbox", async () => {
    const send = vi.fn(async () => undefined);
    const mailer = createSignupMailer(config(), send);
    await mailer.sendOtp(fictionalMailpitRecipient, "001234");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: fictionalMailpitRecipient, text: expect.stringContaining("001234") }), "mailpit");
    await expect(mailer.sendOtp("other@students.riphah.edu.pk", "001234")).rejects.toThrow();
    await expect(mailer.sendOtp(fictionalMailpitRecipient, "12345")).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("routes allowlisted team inboxes to SMTP and other students to Mailpit when fallback is enabled", async () => {
    const send = vi.fn(async () => undefined);
    const cfg = config({
      ...smtp,
      STUDENT_SIGNUP_SMTP_TEST_INBOX: "56468@students.riphah.edu.pk,56462@students.riphah.edu.pk",
      STUDENT_SIGNUP_MAILPIT_FALLBACK: "true",
    });
    const mailer = createSignupMailer(cfg, send);
    await mailer.sendOtp("56462@students.riphah.edu.pk", "123456");
    await mailer.sendOtp("35216@students.riphah.edu.pk", "654321");
    expect(send).toHaveBeenNthCalledWith(1, expect.objectContaining({ to: "56462@students.riphah.edu.pk" }), "smtp");
    expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ to: "35216@students.riphah.edu.pk" }), "mailpit");
  });
  it("does not expose a raw transport exception", async () => {
    const mailer = createSignupMailer(config(), async () => { throw new Error("secret transport details"); });
    await expect(mailer.sendOtp(fictionalMailpitRecipient, "001234")).rejects.toThrow("Student signup mail delivery failed");
  });
  it("requires a valid HMAC key when a store and mailer are configured", () => {
    const f = createSignupFixture([]);
    expect(() => configureStudentSignup(f.store, local)).toThrow();
    expect(configureStudentSignup(f.store, { ...local, STUDENT_SIGNUP_HMAC_KEY: "ab".repeat(32) })).toBeDefined();
  });
});

// Opt-in real SMTP transport test: never contacts an institutional mail server.
it.skipIf(process.env.ISSUE40_RUN_MAILPIT !== "1")("delivers a generated signup OTP to local Mailpit and completes against fictional fixtures", async () => {
  const row = { email: fictionalMailpitRecipient, sapId: "99045040", fullName: "Fictional Mailpit Student",
    programCode: "DEMO-SE", programName: "Fictional SE", eligible: true, ready: true,
    registrationNumber: "DEMO-REG-40", fatherName: "Fictional Parent", semester: "8" };
  const f = createSignupFixture([row]);
  const mailer = createSignupMailer(config());
  let delivered: string | undefined;
  const service = createStudentSignupService({ store: f.store, digestKey: Buffer.alloc(32, 8),
    mailer: { async sendOtp(email, otp) { await mailer.sendOtp(email, otp); delivered = otp; } } });
  await service.start({ email: row.email });
  if (!delivered) throw new Error("Local Mailpit did not accept OTP delivery");
  const verified = await service.verify({ email: row.email, otp: delivered });
  if (!verified) throw new Error("Fictional OTP verification failed");
  const password = "Fictional-mailpit-password!";
  expect(await service.complete({ signupProof: verified.signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password })).not.toBeNull();
  expect(f.snapshot().accounts.get(row.email)?.sapId).toBe("99045040");
}, 20000);
