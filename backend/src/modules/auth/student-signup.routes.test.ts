import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createStudentSignupRouter } from "./student-signup.routes";
import { createStudentSignupService, signupStartResponse } from "./student-signup.service";
import { createSignupFixture } from "./student-signup.fixture";
import type { SignupRosterRow } from "./student-signup.contracts";

const base = "/api/v1/auth/student/signup";
const row: SignupRosterRow = {
  email: "000123@students.riphah.edu.pk", sapId: "000123", fullName: "Fictional Student",
  programCode: "DEMO-SE", programName: "Fictional Software Engineering", eligible: true, ready: true,
  registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8",
};
const password = "Fictional-password-123!";
function setup(rows = [row]) {
  const fixture = createSignupFixture(rows);
  const service = createStudentSignupService({ store: fixture.store, mailer: fixture.mailer, digestKey: Buffer.alloc(32, 7) });
  const app = express();
  app.use(express.json());
  app.use(base, createStudentSignupRouter(service));
  return { ...fixture, app };
}

async function obtainProof(f: ReturnType<typeof setup>) {
  const start = await request(f.app).post(`${base}/start`).send({ email: row.email });
  expect(start.status).toBe(202);
  const last = f.sent.at(-1);
  if (!last) throw new Error("Expected fictional OTP");
  const verified = await request(f.app).post(`${base}/verify`).send({ email: row.email, otp: last.otp });
  expect(verified.status).toBe(200);
  expect(verified.body.signupProof).toMatch(/^[a-f0-9]{64}$/);
  expect(verified.body.expiresIn).toBe(600);
  expect(verified.headers["cache-control"]).toBe("no-store");
  return verified.body.signupProof as string;
}

describe("Student signup mounted HTTP contract (fictional store)", () => {
  it("normalizes eligible email and returns the same start response for unknown email", async () => {
    const f = setup();
    const known = await request(f.app).post(`${base}/start`).send({ email: ` ${row.email.toUpperCase()} ` });
    const unknown = await request(f.app).post(`${base}/start`).send({ email: "unknown@students.riphah.edu.pk" });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(signupStartResponse);
    expect(unknown.body).toEqual(known.body);
    expect(known.headers["cache-control"]).toBe("no-store");
    expect(f.sent).toHaveLength(1);
  });
  it("rejects lookalike domains and extra identity fields", async () => {
    const f = setup();
    for (const body of [{ email: row.email + ".invalid" }, { email: row.email, role: "SYSTEM_ADMIN" }]) {
      const response = await request(f.app).post(`${base}/start`).send(body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(f.sent).toHaveLength(0);
  });
  it("does not send to unready or ineligible roster addresses", async () => {
    for (const unavailable of [{ ...row, ready: false }, { ...row, eligible: false }]) {
      const f = setup([unavailable]);
      const result = await request(f.app).post(`${base}/start`).send({ email: row.email });
      expect(result.status).toBe(202);
      expect(result.body).toEqual(signupStartResponse);
      expect(f.sent).toHaveLength(0);
    }
  });
  it("uses the same invalid-code error for unknown and wrong codes", async () => {
    const f = setup();
    await request(f.app).post(`${base}/start`).send({ email: row.email });
    const wrong = f.sent.at(-1)?.otp === "000000" ? "000001" : "000000";
    const a = await request(f.app).post(`${base}/verify`).send({ email: row.email, otp: wrong });
    const b = await request(f.app).post(`${base}/verify`).send({ email: "unknown@students.riphah.edu.pk", otp: wrong });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body).toEqual(b.body);
    expect(a.body.error.code).toBe("INVALID_SIGNUP_CODE");
  });
  it("verifies OTP, completes signup, rejects proof replay and preserves SAP text", async () => {
    const f = setup();
    const signupProof = await obtainProof(f);
    const input = { signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password };
    const created = await request(f.app).post(`${base}/complete`).send(input);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ message: "Student signup completed. Sign in with your account." });
    expect(created.headers["cache-control"]).toBe("no-store");
    expect(f.snapshot().accounts.get(row.email)?.sapId).toBe("000123");
    const replay = await request(f.app).post(`${base}/complete`).send(input);
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("INVALID_SIGNUP_PROOF");
    expect(f.snapshot().accounts.size).toBe(1);
  });
  it("rejects password mismatch and does not consume a valid proof", async () => {
    const f = setup();
    const signupProof = await obtainProof(f);
    const rejected = await request(f.app).post(`${base}/complete`).send({ signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password + "x" });
    expect(rejected.status).toBe(400);
    expect(f.snapshot().accounts.size).toBe(0);
    expect(f.snapshot().challenges.get(row.email)?.consumedAt).toBeNull();
    expect((await request(f.app).post(`${base}/complete`).send({ signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password })).status).toBe(201);
  });
  it("permits only one successful concurrent completion", async () => {
    const f = setup();
    const signupProof = await obtainProof(f);
    const send = () => request(f.app).post(`${base}/complete`).send({ signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password });
    const responses = await Promise.all([send(), send()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
    expect(f.snapshot().accounts.size).toBe(1);
  });
  it("fails closed when no real adapter is configured", async () => {
    const app = express();
    app.use(express.json());
    app.use(base, createStudentSignupRouter());
    for (const [path, body] of [
      ["start", { email: row.email }],
      ["verify", { email: row.email, otp: "000123" }],
      ["complete", { signupProof: "a".repeat(64), password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password }],
    ] as const) {
      const response = await request(app).post(`${base}/${path}`).send(body);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("SIGNUP_UNAVAILABLE");
    }
  });
  it("sanitizes persistence failures and leaves account and proof unchanged", async () => {
    const f = setup();
    const signupProof = await obtainProof(f);
    f.failNextConsumption(true);
    const result = await request(f.app).post(`${base}/complete`).send({ signupProof, password, registrationNumber: "DEMO-REG-001", fatherName: "Fictional Parent", semester: "8", confirmPassword: password });
    expect(result.status).toBe(503);
    expect(result.body.error.code).toBe("SIGNUP_UNAVAILABLE");
    expect(JSON.stringify(result.body)).not.toContain("Fictional persistence failure");
    expect(f.snapshot().accounts.size).toBe(0);
    expect(f.snapshot().challenges.get(row.email)?.consumedAt).toBeNull();
  });
});
