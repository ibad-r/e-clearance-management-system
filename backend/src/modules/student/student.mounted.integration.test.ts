import { randomBytes, randomInt, randomUUID } from "node:crypto";
import argon2 from "argon2";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../db/schema";
import { connectTestDatabase, type TestDatabaseConnection } from "../../db/test-database";
import { makeMockEvidence } from "../../db/demo/student-fixtures";
import { writeMockEvidence } from "../../db/demo/seed-students";
import { resolveStudentMockIssue } from "../../db/demo/student-demo-ops";
import { insertStudentAccount } from "../../db/student-signup-store";
import { fictionalMailpitRecipient } from "../auth/student-signup.mailer";

const mailpit = process.env.ISSUE45_RUN_MAILPIT === "1";
const base = "/api/v1/auth/student/signup";
const signupSap = "99045040";
const newSap = () => "99045" + String(randomInt(100000000, 999999999));
const partial = newSap();
const other = newSap();
const missing = newSap();
const ids = [partial, other, missing, ...(mailpit ? [signupSap] : [])];
const program = { code: "TEST45-HTTP-" + randomUUID().toUpperCase(), name: "Fictional HTTP " + randomUUID(), requiresLab: true, requiredDocuments: [] };
const fields = { registrationNumber: "000045", fatherName: "Fictional Parent", semester: "08" };
const submission = { ...fields, program: program.name, reason: "degree completed" };
const password = randomBytes(24).toString("base64url");
const byCode = (rows: { departmentCode: string; status: string }[]) => Object.fromEntries(rows.map(row => [row.departmentCode, row.status]));

type Mail = { ID: string; Subject: string; To: { Address: string }[] };
async function inbox(): Promise<Mail[]> {
  const response = await fetch("http://127.0.0.1:8025/api/v1/messages?limit=100", { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Local Mailpit inbox unavailable");
  const data = await response.json() as { messages: Mail[] };
  return data.messages;
}
async function readOtp(previous: Set<string>): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const message = (await inbox()).find(row => !previous.has(row.ID) && row.Subject === "E-Clearance Student signup verification" && row.To.some(to => to.Address === fictionalMailpitRecipient));
    if (message) {
      const response = await fetch("http://127.0.0.1:8025/api/v1/message/" + encodeURIComponent(message.ID), { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Local Mailpit message unavailable");
      const data = await response.json() as { Text: string };
      const otp = /verification code is (\d{6})\./.exec(data.Text)?.[1];
      if (!otp) throw new Error("Expected generated OTP in local email");
      return otp;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error("No new fictional signup email in Mailpit");
}

describe("Issue 45 mounted PostgreSQL Student flows", () => {
  let connection: TestDatabaseConnection | undefined;
  let app: Express;
  let loaded = false;
  let owned = false;
  beforeAll(async () => {
    connection = await connectTestDatabase();
    const url = process.env.TEST_DATABASE_URL;
    if (!url) throw new Error("Test database required");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("JWT_ACCESS_TTL_SECONDS", "900");
    vi.stubEnv("STUDENT_MOCK_CLEARANCE_ENABLED", "true");
    vi.stubEnv("STUDENT_SIGNUP_MAIL_MODE", mailpit ? "mailpit" : "disabled");
    vi.stubEnv("STUDENT_SIGNUP_HMAC_KEY", randomBytes(32).toString("hex"));
    const database = drizzle({ client: connection.client, schema: s });
    const hash = await argon2.hash(password);
    await database.transaction(async tx => {
      if ((await tx.select().from(s.mockStudents).where(inArray(s.mockStudents.sapId, ids))).length ||
          (await tx.select().from(s.studentProfiles).where(inArray(s.studentProfiles.sapId, ids))).length) throw new Error("Test fixture collision; do not overwrite saved data");
      await tx.insert(s.mockPrograms).values(program);
      for (const sapId of [partial, other, missing]) {
        const email = `${sapId}@student-demo.invalid`;
        await tx.insert(s.mockStudents).values({ sapId, email, fullName: "Fictional HTTP Student", programCode: program.code, eligible: true, fixtureScenario: "issue45-mounted", ...fields });
        await writeMockEvidence(tx, sapId, makeMockEvidence(sapId, program, sapId === partial ? ["FEE_DUES"] : [], sapId === partial ? "partial" : undefined));
        await insertStudentAccount(tx, { sapId, email, fullName: "Fictional HTTP Student", program: program.name, ...fields, passwordHash: hash });
      }
      await tx.delete(s.mockDepartmentRecords).where(and(eq(s.mockDepartmentRecords.sapId, missing), eq(s.mockDepartmentRecords.departmentCode, "LIBRARY")));
      if (mailpit) {
        await tx.insert(s.mockStudents).values({ sapId: signupSap, email: fictionalMailpitRecipient, fullName: "Fictional Mailpit Student", programCode: program.code, eligible: true });
        await writeMockEvidence(tx, signupSap, makeMockEvidence(signupSap, program, []));
      }
    });
    owned = true;
    app = (await import("../../app.js")).app;
    loaded = true;
  }, 30000);

  afterAll(async () => {
    try {
      if (connection && owned) {
        const db = drizzle({ client: connection.client, schema: s });
        await db.transaction(async tx => {
          const profiles = await tx.select().from(s.studentProfiles).where(inArray(s.studentProfiles.sapId, ids));
          const profileIds = profiles.map(p => p.id);
          if (profileIds.length) {
            const requests = await tx.select().from(s.studentRequests).where(inArray(s.studentRequests.studentProfileId, profileIds));
            const requestIds = requests.map(r => r.id);
            if (requestIds.length) {
              await tx.delete(s.studentRequestDepartments).where(inArray(s.studentRequestDepartments.requestId, requestIds));
              await tx.delete(s.studentRequests).where(inArray(s.studentRequests.id, requestIds));
            }
            await tx.delete(s.studentProfiles).where(inArray(s.studentProfiles.id, profileIds));
            await tx.delete(s.notifications).where(inArray(s.notifications.userId, profiles.map(p => p.userId)));
            await tx.delete(s.users).where(inArray(s.users.id, profiles.map(p => p.userId)));
          }
          await tx.delete(s.studentSignupChallenges).where(inArray(s.studentSignupChallenges.sapId, ids));
          await tx.delete(s.mockLibraryLoans).where(inArray(s.mockLibraryLoans.sapId, ids));
          await tx.delete(s.mockFeeChallans).where(inArray(s.mockFeeChallans.sapId, ids));
          await tx.delete(s.mockServiceHolds).where(inArray(s.mockServiceHolds.sapId, ids));
          await tx.delete(s.mockLabIssues).where(inArray(s.mockLabIssues.sapId, ids));
          await tx.delete(s.mockCoordinationDocs).where(inArray(s.mockCoordinationDocs.sapId, ids));
          await tx.delete(s.mockDepartmentRecords).where(inArray(s.mockDepartmentRecords.sapId, ids));
          await tx.delete(s.mockStudents).where(inArray(s.mockStudents.sapId, ids));
          await tx.delete(s.mockPrograms).where(eq(s.mockPrograms.code, program.code));
        });
      }
    } finally {
      try { if (loaded) await (await import("../../db/index.js")).pool.end(); }
      finally { await connection?.close(); vi.unstubAllEnvs(); }
    }
  }, 30000);

  async function login(identifier: { email: string } | { sapId: string }) {
    const result = await request(app).post("/api/v1/auth/login").send({ ...identifier, password });
    expect(result.status).toBe(200);
    const token = result.body.accessToken as string;
    if (!token) throw new Error("Missing JWT");
    return { token, userId: result.body.user.id as string };
  }
  it("pauses at Rs. 2,500, rejects another owner and completes after payment and recheck", async () => {
    const { token } = await login({ sapId: partial });
    const stranger = await login({ sapId: other });
    const created = await request(app).post("/api/v1/student/requests").set("Authorization", `Bearer ${token}`).send(submission);
    expect(created.status).toBe(201);
    const result = created.body.data;
    expect(byCode(result.departments)).toEqual({ LIBRARY: "CLEARED", FEE_DUES: "ACTION_REQUIRED", STUDENT_SERVICE: "WAITING", LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING" });
    expect(result.departments.find((row: { departmentCode: string }) => row.departmentCode === "FEE_DUES").remarks).toBe("Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office.");
    const path = `/api/v1/student/requests/${result.id}/recheck`;
    expect((await request(app).post(path).set("Authorization", `Bearer ${stranger.token}`)).status).toBe(404);
    const database = drizzle({ client: connection!.client, schema: s });
    expect(await database.select().from(s.mockCoordinationDocs).where(eq(s.mockCoordinationDocs.sapId, partial))).toHaveLength(0);
    expect(await resolveStudentMockIssue(database, partial, "pay-fee", "FEE-01")).toMatchObject({ changed: true });
    // An earlier new hold must block completion even after the original fee hold is resolved.
    await database.transaction(async tx => {
      await tx.update(s.mockLibraryLoans).set({ returnedAt: null }).where(eq(s.mockLibraryLoans.sapId, partial));
      await tx.update(s.mockDepartmentRecords).set({ version: 2, updatedAt: new Date() }).where(and(eq(s.mockDepartmentRecords.sapId, partial), eq(s.mockDepartmentRecords.departmentCode, "LIBRARY")));
    });
    const held = await request(app).post(path).set("Authorization", `Bearer ${token}`);
    expect(held.status).toBe(200);
    expect(byCode(held.body.data.departments).LIBRARY).toBe("ACTION_REQUIRED");
    expect(await resolveStudentMockIssue(database, partial, "return-book", "BOOK-01")).toMatchObject({ changed: true });
    for (let i = 0; i < 2; i++) {
      const checked = await request(app).post(path).set("Authorization", `Bearer ${token}`);
      expect(checked.status).toBe(200);
      expect(checked.body.data.status).toBe("COMPLETED");
      expect(byCode(checked.body.data.departments).COORDINATION_OFFICE).toBe("CLEARED");
    }
    const [saved] = await database.select().from(s.studentRequests).where(eq(s.studentRequests.id, result.id));
    expect(saved?.status).toBe("COMPLETED");
  }, 30000);

  it("rejects missing coverage without creating a partial request", async () => {
    const { token, userId } = await login({ sapId: missing });
    const created = await request(app).post("/api/v1/student/requests").set("Authorization", `Bearer ${token}`).send(submission);
    expect(created.status).toBe(503);
    expect(created.body.error.code).toBe("STUDENT_DATA_UNAVAILABLE");
    const database = drizzle({ client: connection!.client, schema: s });
    const [profile] = await database.select().from(s.studentProfiles).where(eq(s.studentProfiles.userId, userId));
    if (!profile) throw new Error("Missing test profile");
    expect(await database.select().from(s.studentRequests).where(eq(s.studentRequests.studentProfileId, profile.id))).toHaveLength(0);
  });

  it.skipIf(!mailpit)("receives an OTP via Mailpit, completes once concurrently and logs in using both identifiers", async () => {
    const previous = new Set((await inbox()).map(row => row.ID));
    const start = await request(app).post(`${base}/start`).send({ email: fictionalMailpitRecipient });
    expect(start.status).toBe(202);
    const otp = await readOtp(previous);
    const verified = await request(app).post(`${base}/verify`).send({ email: fictionalMailpitRecipient, otp });
    expect(verified.status).toBe(200);
    const signupProof = verified.body.signupProof as string;
    if (!signupProof) throw new Error("Signup proof missing");
    const payload = { signupProof, password, confirmPassword: password, ...fields };
    const submit = () => request(app).post(`${base}/complete`).send(payload);
    const responses = await Promise.all([submit(), submit()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
    expect((await submit()).status).toBe(400);
    const byEmail = await login({ email: fictionalMailpitRecipient });
    const bySap = await login({ sapId: signupSap });
    expect(byEmail.userId === bySap.userId).toBe(true);
    const profile = await request(app).get("/api/v1/student/profile").set("Authorization", `Bearer ${byEmail.token}`);
    expect(profile.status).toBe(200);
    expect(profile.body.data).toMatchObject({ sapId: signupSap, ...fields, program: program.name });
  }, 30000);
});
