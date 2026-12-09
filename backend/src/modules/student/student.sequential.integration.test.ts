import { randomUUID } from "node:crypto";
import { count, eq, inArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { connectTestDatabase, type TestDatabaseConnection } from "../../db/test-database";
import { createStudentService, type StudentDatabase } from "./student.service";
import type { MockStudentData } from "./student.sequential.data";
import { readStudentMockData } from "../../db/student-mock";
import { seedFixedStudents } from "../../db/demo/seed-students";
import { resolveStudentMockIssue } from "../../db/demo/student-demo-ops";

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const submission = { registrationNumber: "0001-FICTIONAL", fatherName: "Fictional Parent", program: "Fictional Program", semester: "08", reason: "degree completed" as const };
const clear: MockStudentData = {
  library: { pendingReturn: false, unpaidFineAmount: 0 },
  feeDues: { outstandingAmount: 0 },
  studentService: { openHold: false },
  laboratory: { required: true, pendingItemReturn: false },
  coordination: { requiredDocumentMissing: false },
};

async function fixture(tx: StudentDatabase) {
  const identities = [0, 1].map(() => ({ userId: randomUUID(), role: "STUDENT" }));
  const profileIds = [randomUUID(), randomUUID()];
  await tx.insert(schema.users).values(identities.map((identity, index) => ({
    id: identity.userId, email: randomUUID() + "@example.invalid", passwordHash: "fictional-unusable-hash",
    fullName: "Fictional Student " + index, role: "STUDENT" as const,
  })));
  await tx.insert(schema.studentProfiles).values(profileIds.map((id, index) => ({
    id, userId: identities[index]!.userId, sapId: "00-" + randomUUID(), registrationNumber: submission.registrationNumber,
    fatherName: submission.fatherName, program: submission.program, semester: submission.semester,
  })));
  return { identities, profileIds };
}

const byCode = (departments: { departmentCode: string; status: string }[]) =>
  Object.fromEntries(departments.map((d) => [d.departmentCode, d.status]));

describe("Sequential Student clearance with PostgreSQL", { concurrent: false }, () => {
  let connection: TestDatabaseConnection | undefined;
  let database: Database;
  beforeAll(async () => {
    connection = await connectTestDatabase();
    database = drizzle({ client: connection.client, schema });
  });
  afterAll(async () => { await connection?.close(); });

  async function withFixture(run: (tx: Transaction, f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
    const rollback = new Error("rollback fictional sequential fixtures");
    try {
      await database.transaction(async (tx) => {
        const f = await fixture(tx);
        await run(tx, f);
        throw rollback;
      });
    } catch (error) { if (error !== rollback) throw error; }
  }
  async function requestCount(tx: StudentDatabase, profileId: string) {
    return (await tx.select({ total: count() }).from(schema.studentRequests)
      .where(eq(schema.studentRequests.studentProfileId, profileId)))[0]!.total;
  }
  async function auditCount(tx: StudentDatabase, requestId: string) {
    const deps = await tx.select({ id: schema.studentRequestDepartments.id }).from(schema.studentRequestDepartments)
      .where(eq(schema.studentRequestDepartments.requestId, requestId));
    const rows = await tx.select({ total: count() }).from(schema.auditLogs)
      .where(inArray(schema.auditLogs.entityId, deps.map((d) => d.id)));
    return rows[0]!.total;
  }

  it("demo: Rs. 2,500 due, then mock payment, then recheck completes", async () => {
    await withFixture(async (tx, f) => {
      let data: MockStudentData = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      const created = await service.createRequest(f.identities[0]!, submission);
      expect(created.status).toBe("IN_PROGRESS");
      expect(byCode(created.departments)).toEqual({
        LIBRARY: "CLEARED", FEE_DUES: "ACTION_REQUIRED", STUDENT_SERVICE: "WAITING",
        LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING",
      });
      expect(created.departments.find((d) => d.departmentCode === "FEE_DUES")!.remarks).toBe("Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office.");

      data = { ...clear }; // mock payment
      const rechecked = await service.recheckRequest(f.identities[0]!, created.id);
      expect(rechecked.status).toBe("COMPLETED");
      expect(rechecked.closedAt).not.toBeNull();
      expect(rechecked.departments.every((d) => d.status === "CLEARED")).toBe(true);

      // Already completed: safe, nothing changes.
      expect((await service.recheckRequest(f.identities[0]!, created.id)).status).toBe("COMPLETED");
      expect((await service.getDashboard(f.identities[0]!)).activeRequest).toBeNull();
    });
  });

  it("reads real PostgreSQL evidence, records provenance and resumes after payment", async () => {
    await withFixture(async (tx) => {
      await seedFixedStudents(tx, "fictional-test-password");
      const sapId = "99039011";
      const [profile] = await tx.select().from(schema.studentProfiles).where(eq(schema.studentProfiles.sapId, sapId));
      if (!profile) throw new Error("Missing fictional profile");
      const identity = { userId: profile.userId, role: "STUDENT" };
      const service = createStudentService(tx, { sequentialDataProvider: (sap, activeTx) => readStudentMockData(activeTx, sap) });
      const created = await service.createRequest(identity, { registrationNumber: profile.registrationNumber,
        fatherName: profile.fatherName, program: profile.program, semester: profile.semester, reason: "degree completed" });
      expect(byCode(created.departments)).toEqual({ LIBRARY: "CLEARED", FEE_DUES: "ACTION_REQUIRED",
        STUDENT_SERVICE: "WAITING", LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING" });
      const before = await tx.select().from(schema.studentRequestDepartments).where(eq(schema.studentRequestDepartments.requestId, created.id));
      expect(before.find(row => row.departmentCode === "FEE_DUES")?.verificationSnapshot).toMatchObject({ evidenceVersion: 1 });
      await expect(resolveStudentMockIssue(tx, sapId, "pay-fee", "FEE-01")).resolves.toMatchObject({ changed: true });
      const result = await service.recheckRequest(identity, created.id);
      expect(result.status).toBe("COMPLETED");
      expect(result.departments.every(row => row.status === "CLEARED")).toBe(true);
      const after = await tx.select().from(schema.studentRequestDepartments).where(eq(schema.studentRequestDepartments.requestId, created.id));
      expect(after.find(row => row.departmentCode === "FEE_DUES")?.verificationSnapshot).toMatchObject({ evidenceVersion: 2 });
    });
  });

  it("all clear completes on submit", async () => {
    await withFixture(async (tx, f) => {
      const service = createStudentService(tx, { sequentialDataProvider: () => clear });
      const created = await service.createRequest(f.identities[0]!, submission);
      expect(created.status).toBe("COMPLETED");
      expect(created.departments.every((d) => d.status === "CLEARED")).toBe(true);
    });
  });

  it.each([
    ["LIBRARY", { library: { pendingReturn: true, unpaidFineAmount: 0 } }],
    ["LIBRARY", { library: { pendingReturn: false, unpaidFineAmount: 300 } }],
    ["FEE_DUES", { feeDues: { outstandingAmount: 2500 } }],
    ["STUDENT_SERVICE", { studentService: { openHold: true } }],
    ["LABORATORY", { laboratory: { required: true, pendingItemReturn: true } }],
    ["COORDINATION_OFFICE", { coordination: { requiredDocumentMissing: true } }],
  ] as const)("a single hold at %s blocks there", async (blocking, change) => {
    await withFixture(async (tx, f) => {
      const service = createStudentService(tx, { sequentialDataProvider: () => ({ ...clear, ...change }) });
      const created = await service.createRequest(f.identities[0]!, submission);
      const statuses = byCode(created.departments);
      expect(created.status).toBe("IN_PROGRESS");
      expect(statuses[blocking]).toBe("ACTION_REQUIRED");
      expect(Object.values(statuses).filter((s) => s === "ACTION_REQUIRED")).toHaveLength(1);
    });
  });

  it("Library + Lab holds: Library blocks and Lab waits", async () => {
    await withFixture(async (tx, f) => {
      const data = { ...clear, library: { pendingReturn: true, unpaidFineAmount: 0 }, laboratory: { required: true, pendingItemReturn: true } };
      const created = await createStudentService(tx, { sequentialDataProvider: () => data }).createRequest(f.identities[0]!, submission);
      const statuses = byCode(created.departments);
      expect(statuses.LIBRARY).toBe("ACTION_REQUIRED");
      expect(statuses.LABORATORY).toBe("WAITING");
    });
  });

  it("all holds: only Library is ACTION_REQUIRED", async () => {
    await withFixture(async (tx, f) => {
      const data: MockStudentData = {
        library: { pendingReturn: true, unpaidFineAmount: 100 }, feeDues: { outstandingAmount: 2500 },
        studentService: { openHold: true }, laboratory: { required: true, pendingItemReturn: true },
        coordination: { requiredDocumentMissing: true },
      };
      const created = await createStudentService(tx, { sequentialDataProvider: () => data }).createRequest(f.identities[0]!, submission);
      expect(byCode(created.departments)).toEqual({
        LIBRARY: "ACTION_REQUIRED", FEE_DUES: "WAITING", STUDENT_SERVICE: "WAITING",
        LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING",
      });
    });
  });

  it("Lab exempt gives NOT_REQUIRED and completes", async () => {
    await withFixture(async (tx, f) => {
      const data = { ...clear, laboratory: { required: false, pendingItemReturn: true } };
      const created = await createStudentService(tx, { sequentialDataProvider: () => data }).createRequest(f.identities[0]!, submission);
      expect(byCode(created.departments).LABORATORY).toBe("NOT_REQUIRED");
      expect(created.status).toBe("COMPLETED");
    });
  });

  it("partial payment keeps the hold with the remaining amount", async () => {
    await withFixture(async (tx, f) => {
      let data: MockStudentData = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      const created = await service.createRequest(f.identities[0]!, submission);
      data = { ...clear, feeDues: { outstandingAmount: 1000 } };
      const rechecked = await service.recheckRequest(f.identities[0]!, created.id);
      expect(rechecked.status).toBe("IN_PROGRESS");
      expect(rechecked.departments.find((d) => d.departmentCode === "FEE_DUES")!.remarks).toBe("Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office.");
    });
  });

  it("missing or unreadable data creates no request", async () => {
    await withFixture(async (tx, f) => {
      for (const data of [undefined, { ...clear, feeDues: null }] as (MockStudentData | undefined)[]) {
        await expect(createStudentService(tx, { sequentialDataProvider: () => data }).createRequest(f.identities[0]!, submission))
          .rejects.toMatchObject({ status: 503, code: "STUDENT_DATA_UNAVAILABLE" });
      }
      expect(await requestCount(tx, f.profileIds[0]!)).toBe(0);
    });
  });

  it("recheck with an unchanged hold changes nothing and adds no audit rows", async () => {
    await withFixture(async (tx, f) => {
      const data = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      const created = await service.createRequest(f.identities[0]!, submission);
      const before = await auditCount(tx, created.id);
      const first = await service.recheckRequest(f.identities[0]!, created.id);
      const second = await service.recheckRequest(f.identities[0]!, created.id);
      expect(byCode(first.departments)).toEqual(byCode(created.departments));
      expect(second.status).toBe("IN_PROGRESS");
      expect(await auditCount(tx, created.id)).toBe(before);
    });
  });

  it("final recheck catches a new issue in an earlier department", async () => {
    await withFixture(async (tx, f) => {
      let data: MockStudentData = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      const created = await service.createRequest(f.identities[0]!, submission);
      data = { ...clear, library: { pendingReturn: true, unpaidFineAmount: 0 } }; // fee paid, new Library issue
      const rechecked = await service.recheckRequest(f.identities[0]!, created.id);
      expect(rechecked.status).toBe("IN_PROGRESS");
      expect(byCode(rechecked.departments)).toEqual({
        LIBRARY: "ACTION_REQUIRED", FEE_DUES: "WAITING", STUDENT_SERVICE: "WAITING",
        LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING",
      });
      expect(rechecked.departments.find((d) => d.departmentCode === "LIBRARY")!.remarks).toBe("Pending Library clearance: return issued library books/items.");
    });
  });

  it("a Student cannot recheck someone else's request", async () => {
    await withFixture(async (tx, f) => {
      const data = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      const created = await service.createRequest(f.identities[0]!, submission);
      await expect(service.recheckRequest(f.identities[1]!, created.id)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
      await expect(service.recheckRequest(f.identities[1]!, randomUUID())).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    });
  });

  it("keeps the single-active-request rule", async () => {
    await withFixture(async (tx, f) => {
      const data = { ...clear, feeDues: { outstandingAmount: 2500 } };
      const service = createStudentService(tx, { sequentialDataProvider: () => data });
      await service.createRequest(f.identities[0]!, submission);
      await expect(service.createRequest(f.identities[0]!, submission)).rejects.toMatchObject({ status: 409, code: "ACTIVE_REQUEST_EXISTS" });
    });
  });

  it("recovers an unchecked fallback request in place from ready PostgreSQL evidence", async () => {
    await withFixture(async (tx) => {
      await seedFixedStudents(tx, "fictional-test-password");
      const [profile] = await tx.select().from(schema.studentProfiles).where(eq(schema.studentProfiles.sapId, "99039011"));
      if (!profile) throw new Error("Missing fictional profile");
      const identity = { userId: profile.userId, role: "STUDENT" };
      const legacy = await createStudentService(tx).createRequest(identity, { registrationNumber: profile.registrationNumber,
        fatherName: profile.fatherName, program: profile.program, semester: profile.semester, reason: "degree completed" });
      expect(legacy.departments.find((item) => item.departmentCode === "LABORATORY")?.applicability).toBe("UNDETERMINED");
      const sequential = createStudentService(tx, { sequentialDataProvider: (sapId, activeTx) => readStudentMockData(activeTx, sapId) });
      const fixed = await sequential.recheckRequest(identity, legacy.id);
      expect(fixed.requestReference).toBe(legacy.requestReference);
      expect(fixed.departments.find((item) => item.departmentCode === "LABORATORY")?.applicability).toBe("REQUIRED");
      expect(byCode(fixed.departments)).toEqual({ LIBRARY: "CLEARED", FEE_DUES: "ACTION_REQUIRED", STUDENT_SERVICE: "WAITING",
        LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING" });
      const rows = await tx.select().from(schema.studentRequestDepartments).where(eq(schema.studentRequestDepartments.requestId, legacy.id));
      expect(rows.find((row) => row.departmentCode === "FEE_DUES")?.verificationSnapshot?.attempts).toMatchObject([
        { reason: "RULE_UNAVAILABLE" }, { sequentialStatus: "ACTION_REQUIRED" },
      ]);
      await resolveStudentMockIssue(tx, profile.sapId, "pay-fee", "FEE-01");
      expect((await sequential.recheckRequest(identity, legacy.id)).status).toBe("COMPLETED");
    });
  });

  it("does not adopt an older request without persisted department coverage", async () => {
    await withFixture(async (tx, f) => {
      const legacy = await createStudentService(tx).createRequest(f.identities[0]!, submission);
      const sequential = createStudentService(tx, { sequentialDataProvider: () => clear });
      await expect(sequential.recheckRequest(f.identities[0]!, legacy.id)).rejects.toMatchObject({ status: 409, code: "RECHECK_NOT_SUPPORTED" });
    });
  });
});
