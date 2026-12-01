import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "./schema";
import { connectTestDatabase, type TestDatabaseConnection } from "./test-database";
import { readMockRoster, readStudentMockData, type StudentMockTransaction } from "./student-mock";
import { createPostgresStudentSignupStore } from "./student-signup-store";
import { seedFixedStudents, seedPrivateStudentRoster } from "./demo/seed-students";
import { resetFixedStudent, resolveStudentMockIssue } from "./demo/student-demo-ops";
import { parseRosterCsv, parseSeedPolicy } from "./demo/student-roster";

const policy = parseSeedPolicy(JSON.stringify({
  programs: [{ code: "TEST39-CS", name: "Fictional CS", requiresLab: true, requiredDocuments: ["EXIT_FORM"] }],
  weights: [100, 0, 0, 0],
}));
const csv = [
  "name,sap_id,program,registration_number,father_name,semester",
  "Fictional Test Student,00039001,Fictional CS,REG-1,Fictional Parent,8",
  "Fictional Incomplete Student,00039002,Not specified,,,",
].join("\n");
const email = "00039001@students.riphah.edu.pk";
const sapId = "00039001";
const rollback = new Error("Fixture transaction rollback");

describe("Issue #39 PostgreSQL adapters", { concurrent: false }, () => {
  let connection: TestDatabaseConnection;
  beforeAll(async () => { connection = await connectTestDatabase(); });
  afterAll(async () => { await connection?.close(); });

  async function withRollback(test: (tx: StudentMockTransaction) => Promise<void>) {
    await drizzle({ client: connection.client, schema }).transaction(async (tx) => {
      await test(tx);
      throw rollback;
    }).catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
  }

  it("imports with exact SAP IDs, preserves seeded evidence, and detects missing coverage", async () => {
    await withRollback(async (tx) => {
      const rows = parseRosterCsv(csv, policy);
      await expect(seedPrivateStudentRoster(tx, rows, policy)).resolves.toEqual({
        inserted: 2, initialized: 0, existing: 0, programReview: 1, profileReview: 1,
      });
      expect(await readMockRoster(tx, { email })).toMatchObject({ sapId, ready: true, eligible: true });
      expect(await readStudentMockData(tx, "00039002")).toBeUndefined();
      await tx.delete(schema.mockLibraryLoans).where(eq(schema.mockLibraryLoans.sapId, sapId));
      await tx.insert(schema.mockFeeChallans).values({
        sapId, reference: "FUTURE", dueDate: "2099-01-01", amountPkr: 2500, paidPkr: 0,
      });
      expect(await readStudentMockData(tx, sapId)).toMatchObject({
        library: { pendingReturn: false, unpaidFineAmount: 0 }, feeDues: { outstandingAmount: 0 },
      });
      await expect(seedPrivateStudentRoster(tx, rows, policy)).resolves.toMatchObject({ inserted: 0, existing: 2 });
      expect(await tx.select().from(schema.mockLibraryLoans).where(eq(schema.mockLibraryLoans.sapId, sapId))).toHaveLength(0);
      await tx.delete(schema.mockDepartmentRecords).where(and(eq(schema.mockDepartmentRecords.sapId, sapId),
        eq(schema.mockDepartmentRecords.departmentCode, "LIBRARY")));
      expect(await readStudentMockData(tx, sapId)).toBeUndefined();
      const resolvedProgram = parseRosterCsv(csv.replace("Not specified", "Fictional CS"), policy);
      await expect(seedPrivateStudentRoster(tx, resolvedProgram, policy)).resolves.toMatchObject({ initialized: 1 });
      expect(await readStudentMockData(tx, "00039002")).toBeDefined();
    });
  });

  it("provisions 11 direct logins and fixes or resets exactly the selected mock fee", async () => {
    await withRollback(async (tx) => {
      const fixtures = await seedFixedStudents(tx, "fictional-test-password");
      expect(fixtures).toHaveLength(11);
      const allHolds = fixtures.find((row) => row.scenario === "all-holds")!;
      const partial = fixtures.find((row) => row.scenario === "partial-fee")!;
      const exempt = fixtures.find((row) => row.scenario === "lab-exempt")!;
      expect(await readStudentMockData(tx, allHolds.sapId)).toMatchObject({
        library: { pendingReturn: true }, studentService: { openHold: true },
        laboratory: { required: true, pendingItemReturn: true }, coordination: { requiredDocumentMissing: true },
      });
      expect(await readStudentMockData(tx, exempt.sapId)).toMatchObject({ laboratory: { required: false } });
      expect(await readStudentMockData(tx, partial.sapId)).toMatchObject({ feeDues: { outstandingAmount: 2500 } });
      await expect(resolveStudentMockIssue(tx, partial.sapId, "pay-fee", "FEE-01")).resolves.toMatchObject({ changed: true });
      await expect(resolveStudentMockIssue(tx, partial.sapId, "pay-fee", "FEE-01")).resolves.toMatchObject({ changed: false });
      await seedFixedStudents(tx, "fictional-test-password");
      const paid = await readStudentMockData(tx, partial.sapId);
      expect(paid?.feeDues.outstandingAmount).toBe(0);
      expect(paid?.coverage.find((r) => r.departmentCode === "FEE_DUES")?.version).toBe(2);
      await expect(resetFixedStudent(tx, sapId)).rejects.toThrow("fictional");
      await resetFixedStudent(tx, partial.sapId);
      expect(await readStudentMockData(tx, partial.sapId)).toMatchObject({ feeDues: { outstandingAmount: 2500 } });
      expect((await readStudentMockData(tx, allHolds.sapId))?.feeDues.outstandingAmount).toBeGreaterThan(0);
    });
  });

  it("uses transactional challenge, rate-limit, and account persistence", async () => {
    await withRollback(async (tx) => {
      await seedPrivateStudentRoster(tx, parseRosterCsv(csv, policy), policy);
      const store = createPostgresStudentSignupStore(tx);
      const challenge = {
        id: randomUUID(), email, sapId, otpDigest: "a".repeat(64),
        otpExpiresAt: 1000, failedAttempts: 0, sendsInWindow: 1, sendWindowStartedAt: 5,
        lastSentAt: 5, proofDigest: null, proofExpiresAt: null, verifiedAt: null, consumedAt: null,
      };
      const digest = "b".repeat(64);
      const key = "c".repeat(64);
      await store.transaction(async (signup) => {
        await signup.lockEmail(email);
        expect(await signup.rosterByEmail(email)).toMatchObject({ sapId, ready: true, registrationNumber: "REG-1" });
        expect(await signup.accountExists(email, sapId)).toBe(false);
        await signup.saveChallenge(challenge);
        expect(await signup.challengeByEmail(email)).toMatchObject({ id: challenge.id, failedAttempts: 0 });
        await signup.saveChallenge({ ...challenge, failedAttempts: 1, proofDigest: digest, verifiedAt: 50, proofExpiresAt: 500 });
        expect(await signup.challengeByProofDigest(digest)).toMatchObject({ id: challenge.id, failedAttempts: 1 });
        expect(await signup.takeRateLimit(key, 10, 20, 2)).toBe(true);
        expect(await signup.takeRateLimit(key, 11, 20, 2)).toBe(true);
        expect(await signup.takeRateLimit(key, 29, 20, 2)).toBe(false);
        expect(await signup.takeRateLimit(key, 30, 20, 2)).toBe(true);
      });
      const account = {
        email, sapId, fullName: "Fictional Test Student", program: "Fictional CS", registrationNumber: "REG-1",
        fatherName: "Fictional Parent", semester: "8", passwordHash: "fixture-unusable-hash",
      };
      await expect(store.transaction(async (signup) => {
        await signup.createStudent(account);
        throw rollback;
      })).rejects.toBe(rollback);
      await store.transaction(async (signup) => {
        expect(await signup.accountExists(email, sapId)).toBe(false);
        await signup.createStudent(account);
        await signup.saveChallenge({ ...challenge, verifiedAt: 50, consumedAt: 51 });
        expect(await signup.challengeByProofDigest(digest)).toBeNull();
        expect(await signup.accountExists(email, sapId)).toBe(true);
      });
    });
  });
});
