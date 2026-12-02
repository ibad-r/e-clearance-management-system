import { describe, expect, it } from "vitest";
import { signupStartSchema, signupVerifySchema, signupCompleteSchema } from "./student-signup.schemas";
import { createSignupDigests, generateSignupOtp, generateSignupProof, matchesSignupDigest, readSignupDigestKey } from "./student-signup.crypto";

// Fictional identifiers only; no mail is sent by these tests.
const email = "000123@students.riphah.edu.pk";
const proof = "a".repeat(64);
const password = "Fictional-password-123!";
const key = Buffer.alloc(32, 7);
const binding = { challengeId: "fixture-challenge", email, sapId: "000123" };

describe("Issue 40 signup input boundaries", () => {
  it("normalizes official Student email without altering leading zeros", () => {
    expect(signupStartSchema.parse({ email: "  000123@STUDENTS.RIPHAH.EDU.PK  " })).toEqual({ email });
  });
  it.each([
    "000123@riphah.edu.pk", "000123@students.riphah.edu.pk.example.com",
    "000123@fake-students.riphah.edu.pk", "000123@sub.students.riphah.edu.pk",
    "000123@students-riphah.edu.pk", "000123@gmail.com", "not-an-email",
    "000123@students.riphah.edu.pk.",
  ])("rejects nonofficial address %s", value => {
    expect(signupStartSchema.safeParse({ email: value }).success).toBe(false);
  });
  it("does not accept client-supplied identity or role", () => {
    expect(signupStartSchema.safeParse({ email, sapId: "000123", role: "STUDENT" }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ signupProof: proof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password, role: "SYSTEM_ADMIN" }).success).toBe(false);
  });
  it("preserves zero-prefixed OTPs as text", () => {
    expect(signupVerifySchema.parse({ email, otp: "001234" }).otp).toBe("001234");
  });
  it.each([123456, "12345", "1234567", "abc123", " 123456", "123456 "])("rejects invalid OTP %s", otp => {
    expect(signupVerifySchema.safeParse({ email, otp }).success).toBe(false);
  });
  it("accepts a well-formed proof and matching password", () => {
    expect(signupCompleteSchema.safeParse({ signupProof: proof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password }).success).toBe(true);
  });
  it("rejects mismatched password confirmation", () => {
    expect(signupCompleteSchema.safeParse({ signupProof: proof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password + "x" }).success).toBe(false);
  });
  it("rejects short and excessively long passwords", () => {
    for (const value of ["short", "x".repeat(129)]) {
      expect(signupCompleteSchema.safeParse({ signupProof: proof, password: value, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: value }).success).toBe(false);
    }
  });
  it("requires all three profile fields, rejects blank values and preserves text", () => {
    const valid = { signupProof: proof, password, confirmPassword: password,
      registrationNumber: " 0001 ", fatherName: "Fictional Parent", semester: "08" };
    expect(signupCompleteSchema.parse(valid).registrationNumber).toBe("0001");
    expect(signupCompleteSchema.parse(valid).semester).toBe("08");
    for (const key of ["registrationNumber", "fatherName", "semester"] as const) {
      expect(signupCompleteSchema.safeParse({ ...valid, [key]: " " }).success).toBe(false);
      expect(signupCompleteSchema.safeParse({ ...valid, [key]: undefined }).success).toBe(false);
    }
  });
  it("rejects malformed proof values", () => {
    expect(signupCompleteSchema.safeParse({ signupProof: "bad", password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password }).success).toBe(false);
  });
});

describe("Issue 40 signup cryptographic primitives", () => {
  it("generates six digit OTP strings", () => {
    for (let i = 0; i < 32; i++) expect(generateSignupOtp()).toMatch(/^[0-9]{6}$/);
  });
  it("generates 32-byte proof tokens", () => {
    expect(generateSignupProof()).toMatch(/^[a-f0-9]{64}$/);
  });
  it("binds OTP digest to challenge, exact email, SAP ID and code", () => {
    const d = createSignupDigests(key);
    const value = d.otp(binding, "001234");
    expect(value).toMatch(/^[a-f0-9]{64}$/);
    expect(value).toBe(d.otp(binding, "001234"));
    expect(value).not.toBe(d.otp({ ...binding, sapId: "123" }, "001234"));
    expect(value).not.toBe(d.otp({ ...binding, email: "other@students.riphah.edu.pk" }, "001234"));
    expect(value).not.toBe(d.otp({ ...binding, challengeId: "another" }, "001234"));
    expect(value).not.toBe(d.otp(binding, "001235"));
  });
  it("separates proof digests from OTP digests and uses a secret key", () => {
    const d = createSignupDigests(key);
    expect(d.proof(proof)).not.toBe(proof);
    expect(d.proof(proof)).not.toBe(d.otp(binding, proof));
    expect(d.proof(proof)).not.toBe(createSignupDigests(Buffer.alloc(32, 8)).proof(proof));
  });
  it("safely compares valid digests and rejects malformed lengths", () => {
    const value = createSignupDigests(key).otp(binding, "001234");
    expect(matchesSignupDigest(value, value)).toBe(true);
    expect(matchesSignupDigest(value, "0".repeat(64))).toBe(false);
    expect(matchesSignupDigest(value, "bad")).toBe(false);
    expect(matchesSignupDigest("z".repeat(64), "z".repeat(64))).toBe(false);
  });
  it("rejects weak or malformed key configuration", () => {
    expect(() => createSignupDigests(Buffer.alloc(31))).toThrow();
    expect(() => readSignupDigestKey("")).toThrow();
    expect(() => readSignupDigestKey("z".repeat(64))).toThrow();
    expect(readSignupDigestKey("ab".repeat(32))).toHaveLength(32);
  });
});
