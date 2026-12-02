import argon2 from "argon2";
import { describe, expect, it } from "vitest";
import { createStudentSignupService, signupStartResponse } from "./student-signup.service";
import { createSignupFixture } from "./student-signup.fixture";
import { signupPolicy, type SignupRosterRow } from "./student-signup.contracts";

const row: SignupRosterRow = {
  email: "000123@students.riphah.edu.pk", sapId: "000123", fullName: "Fictional Student",
  programCode: "DEMO-SE", programName: "Fictional Software Engineering", eligible: true, ready: true,
  registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8",
};
const password = "Fictional-password-123!";
function setup(rows = [row]) {
  const fixture = createSignupFixture(rows);
  let time = 1_800_000_000_000;
  const service = createStudentSignupService({ store: fixture.store, mailer: fixture.mailer,
    digestKey: Buffer.alloc(32, 7), now: () => time });
  const otp = () => {
    const last = fixture.sent.at(-1);
    if (!last) throw new Error("Expected fictional OTP delivery");
    return last.otp;
  };
  const verify = async () => {
    await service.start({ email: row.email });
    const verified = await service.verify({ email: row.email, otp: otp() });
    if (!verified) throw new Error("Expected fictional verification");
    return verified.signupProof;
  };
  const complete = (signupProof: string) => service.complete({ signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password });
  return { ...fixture, service, otp, verify, complete, advance: (ms: number) => { time += ms; } };
}

describe("Issue 40 signup service against fictional transactional fixtures", () => {
  it("normalizes email, sends OTP once and stores only its digest", async () => {
    const f = setup();
    expect(await f.service.start({ email: ` ${row.email.toUpperCase()} ` })).toEqual(signupStartResponse);
    expect(f.sent).toHaveLength(1);
    const challenge = f.snapshot().challenges.get(row.email);
    expect(challenge?.otpDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(challenge?.otpDigest).not.toBe(f.otp());
    expect(challenge?.sapId).toBe("000123");
  });
  it.each([{ ...row, eligible: false }, { ...row, ready: false }])("returns generic start without sending for unavailable roster", async unavailable => {
    const f = setup([unavailable]);
    expect(await f.service.start({ email: row.email })).toEqual(signupStartResponse);
    expect(f.sent).toHaveLength(0);
    expect(f.snapshot().challenges.size).toBe(0);
  });
  it("accepts a ready roster without optional profile fields and saves Student-entered fields", async () => {
    const f = setup([{ ...row, registrationNumber: null, fatherName: null, semester: null }]);
    const proof = await f.verify();
    await expect(f.service.complete({ signupProof: proof, password, confirmPassword: password })).rejects.toBeDefined();
    expect(f.snapshot().accounts.size).toBe(0);
    expect(f.snapshot().challenges.get(row.email)?.consumedAt).toBeNull();
    expect(await f.complete(proof)).not.toBeNull();
    expect(f.snapshot().accounts.get(row.email)).toMatchObject({ registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", sapId: "000123" });
  });
  it("returns the same response for unknown email", async () => {
    const f = setup([]);
    expect(await f.service.start({ email: row.email })).toEqual(signupStartResponse);
    expect(f.sent).toHaveLength(0);
  });
  it("rejects lookalike domains before sending", async () => {
    const f = setup();
    await expect(f.service.start({ email: row.email + ".invalid" })).rejects.toBeDefined();
    expect(f.sent).toHaveLength(0);
  });
  it("enforces cooldown and maximum sends", async () => {
    const f = setup();
    for (let i = 0; i < 4; i++) {
      await f.service.start({ email: row.email });
      await f.service.start({ email: row.email });
      f.advance(signupPolicy.resendCooldownMs);
    }
    expect(f.sent).toHaveLength(3);
    f.advance(signupPolicy.sendWindowMs);
    await f.service.start({ email: row.email });
    expect(f.sent).toHaveLength(4);
  });
  it("persists wrong attempts and locks even the correct code", async () => {
    const f = setup();
    await f.service.start({ email: row.email });
    const wrong = f.otp() === "000000" ? "000001" : "000000";
    for (let i = 0; i < signupPolicy.maxOtpAttempts; i++) expect(await f.service.verify({ email: row.email, otp: wrong })).toBeNull();
    expect(f.snapshot().challenges.get(row.email)?.failedAttempts).toBe(5);
    expect(await f.service.verify({ email: row.email, otp: f.otp() })).toBeNull();
    f.advance(signupPolicy.resendCooldownMs);
    await f.service.start({ email: row.email });
    expect(f.sent).toHaveLength(1);
  });
  it("rejects expired OTP", async () => {
    const f = setup();
    await f.service.start({ email: row.email });
    f.advance(signupPolicy.otpTtlMs);
    expect(await f.service.verify({ email: row.email, otp: f.otp() })).toBeNull();
  });
  it("issues proof only once and does not replace a live proof on resend", async () => {
    const f = setup();
    const proof = await f.verify();
    expect(proof).toMatch(/^[a-f0-9]{64}$/);
    expect(f.snapshot().challenges.get(row.email)?.proofDigest).not.toBe(proof);
    expect(await f.service.verify({ email: row.email, otp: f.otp() })).toBeNull();
    f.advance(signupPolicy.resendCooldownMs);
    await f.service.start({ email: row.email });
    expect(f.sent).toHaveLength(1);
  });
  it("rejects changed roster identity before verification", async () => {
    const f = setup();
    await f.service.start({ email: row.email });
    f.updateRoster({ ...row, sapId: "000124" });
    expect(await f.service.verify({ email: row.email, otp: f.otp() })).toBeNull();
  });
  it("creates a roster-bound account with Argon2 hash and consumes proof once", async () => {
    const f = setup();
    const proof = await f.verify();
    expect(await f.complete(proof)).not.toBeNull();
    const account = f.snapshot().accounts.get(row.email);
    expect(account).toMatchObject({ sapId: "000123", fullName: row.fullName, program: row.programName, fatherName: row.fatherName });
    expect(await argon2.verify(account?.passwordHash ?? "", password)).toBe(true);
    expect(await f.complete(proof)).toBeNull();
    expect(await f.service.start({ email: row.email })).toEqual(signupStartResponse);
    expect(f.sent).toHaveLength(1);
  });
  it("rejects expired proof without creating an account", async () => {
    const f = setup();
    const proof = await f.verify();
    f.advance(signupPolicy.proofTtlMs);
    expect(await f.complete(proof)).toBeNull();
    expect(f.snapshot().accounts.size).toBe(0);
  });
  it("rechecks readiness before completion", async () => {
    const f = setup();
    const proof = await f.verify();
    f.updateRoster({ ...row, ready: false });
    expect(await f.complete(proof)).toBeNull();
    expect(f.snapshot().accounts.size).toBe(0);
    expect(f.snapshot().challenges.get(row.email)?.consumedAt).toBeNull();
  });
  it("serializes concurrent completion in the fixture", async () => {
    const f = setup();
    const proof = await f.verify();
    const results = await Promise.all([f.complete(proof), f.complete(proof)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(f.snapshot().accounts.size).toBe(1);
  });
  it("rolls back account creation when challenge consumption fails", async () => {
    const f = setup();
    const proof = await f.verify();
    f.failNextConsumption(true);
    await expect(f.complete(proof)).rejects.toThrow("Fictional persistence failure");
    expect(f.snapshot().accounts.size).toBe(0);
    expect(f.snapshot().challenges.get(row.email)?.consumedAt).toBeNull();
    f.failNextConsumption(false);
    expect(await f.complete(proof)).not.toBeNull();
  });
  it("rejects a duplicate SAP ID across different emails", async () => {
    const alias = { ...row, email: "alias@students.riphah.edu.pk" };
    const f = setup([row, alias]);
    await f.complete(await f.verify());
    expect(await f.service.start({ email: alias.email })).toEqual(signupStartResponse);
    expect(f.sent).toHaveLength(1);
  });
});
