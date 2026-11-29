import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { connectTestDatabase, type TestDatabaseConnection } from "../../db/test-database";
import { createEmployeeCaseService } from "./employee.service";
import { sequentialConfigSchema } from "./employee.sequential-config";
import { questionnaireKeys } from "./employee.questionnaire";
import type { VerifiedEmployeeIdentity } from "./employee.types";

type Database = NodePgDatabase<typeof s>;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
const submission = { lastWorkingDate: "2026-12-31", reasonForLeaving: "Fictional Issue 37 integration test" };
const acceptedReference = "fictional_accepted";
const rejectedReference = "fictional_rejected";
const rule = { metricKey: "fictional_ready", operator: "EQ" as const, expectedValue: true };

async function fixture(tx: Tx, holds: number[] = [2, 5]) {
  const identity: VerifiedEmployeeIdentity = { userId: randomUUID(), role: "EMPLOYEE" };
  const other: VerifiedEmployeeIdentity = { userId: randomUUID(), role: "EMPLOYEE" };
  const employeeId = randomUUID(), otherId = randomUUID(), categoryId = randomUUID(), templateId = randomUUID();
  const departments = Array.from({ length: 14 }, () => randomUUID());
  const rules = Array.from({ length: 14 }, () => randomUUID());
  await tx.insert(s.users).values([identity, other].map(person => ({ id: person.userId, role: person.role,
    email: `${randomUUID()}@example.invalid`, fullName: "Fictional Issue 37 Employee", passwordHash: "fictional-unusable-test-hash" })));
  await tx.insert(s.employeeCategories).values({ id: categoryId, code: `FICTIONAL-${randomUUID()}`, name: "Fictional Issue 37 Category" });
  await tx.insert(s.employees).values([{ id: employeeId, userId: identity.userId }, { id: otherId, userId: other.userId }].map(person => ({
    ...person, categoryId, employeeNumber: `FICTIONAL-${randomUUID()}`, fullName: "Fictional Employee",
    designation: "Fictional Teacher", facultyCode: "FC", departmentName: "Fictional Department" })));
  await tx.insert(s.clearanceDepartments).values(departments.map((id, i) => ({ id, code: `FICTIONAL-${randomUUID()}`, name: `Fictional Area ${i + 1}` })));
  await tx.insert(s.clearanceRules).values(rules.map(id => ({ id, code: `FICTIONAL-${randomUUID()}`, ...rule, failMessage: "PRIVATE SOURCE MESSAGE" })));
  await tx.insert(s.workflowTemplates).values({ id: templateId, categoryId, name: "Fictional Sequential Workflow", version: 1, isActive: true });
  await tx.insert(s.workflowStageTemplates).values(departments.map((departmentId, i) => ({ templateId, departmentId,
    ruleId: rules[i]!, stepOrder: i + 1, isRequired: true })));
  await tx.insert(s.departmentDemoRecords).values(departments.filter((_id, i) => i === 0 || holds.includes(i + 1))
    .map(departmentId => ({ employeeId, departmentId, values: { fictional_ready: !holds.includes(departments.indexOf(departmentId) + 1) } })));
  const config = sequentialConfigSchema.parse({ catalogVersion: "fictional-issue37-catalog-v1", datasetVersion: "fictional-issue37-data-v1",
    catalogByCategory: { [categoryId]: departments }, completeDemoEmployeeIds: [employeeId],
    resolutionEvidence: holds.flatMap(step => [true, false].map(ready => ({ employeeId, departmentId: departments[step - 1]!,
      reference: ready ? acceptedReference : rejectedReference, datasetVersion: "fictional-issue37-resolution-v1", rule,
      metrics: { fictional_ready: ready } }))),
    visibleReasons: Object.fromEntries(rules.map(id => [id, { failed: "Fictional obligation requires evidence." }])) });
  return { identity, other, employeeId, otherId, categoryId, templateId, departments, config,
    service: createEmployeeCaseService(tx, { sequentialConfig: config }) };
}

function evidence(reference: string, submissionId = randomUUID()) {
  return { submissionId, explanation: "Fictional resolution explanation", evidenceReference: reference };
}

describe("Issue 37 real PostgreSQL sequential workflow", { concurrent: false }, () => {
  let connection: TestDatabaseConnection;
  let db: Database;
  beforeAll(async () => {
    connection = await connectTestDatabase();
    db = drizzle({ client: connection.client, schema: s });
  });
  afterAll(async () => { await connection?.close(); });

  async function isolated(run: (tx: Tx) => Promise<void>) {
    const rollback = new Error("Roll back Issue 37 fictional fixture");
    try {
      await db.transaction(async tx => { await run(tx); throw rollback; });
    } catch (error) { if (error !== rollback) throw error; }
  }

  it("pauses, rejects evidence, resumes across two holds and completes with certificate eligibility", async () => {
    await isolated(async tx => {
      const f = await fixture(tx);
      const initial = await f.service.createCase(f.identity, submission);
      expect(initial).toMatchObject({ status: "ACTION_REQUIRED", workflow: "EMPLOYEE_SEQUENTIAL_V1",
        certificateEligible: false, currentDepartmentId: f.departments[1], questionnaireAnswers: null, hrSelection: null });
      expect(initial.stages.map(row => row.status)).toEqual(["CLEARED", "ACTION_REQUIRED", ...Array(12).fill("LOCKED")]);
      expect(initial.approvals).toEqual([]);
      expect(initial.issues).toHaveLength(1);
      const firstIssue = initial.issues[0]!;
      expect(firstIssue.reason).toBe("Fictional obligation requires evidence.");
      const raw = await tx.select().from(s.clearanceRequests).where(eq(s.clearanceRequests.id, initial.id));
      expect(raw[0]).toMatchObject({ templateId: f.templateId, questionnaireSnapshot: null, departmentRecommendationSnapshot: null,
        hrVerifiedAt: null, hrVerifiedById: null, selectionRevision: 0 });
      const saved = await tx.select().from(s.requestStages).where(eq(s.requestStages.requestId, initial.id)).orderBy(asc(s.requestStages.stepOrder));
      expect(saved).toHaveLength(14);
      expect(saved.slice(2).every(stage => stage.lastCheckedAt === null && stage.verificationSnapshot === null)).toBe(true);
      expect(saved[1]?.verificationSnapshot).toMatchObject({ outcome: "ACTION_REQUIRED", datasetVersion: "fictional-issue37-data-v1" });
      await expect(f.service.createCase(f.identity, submission)).rejects.toMatchObject({ status: 409, code: "ACTIVE_CASE_EXISTS" });
      await expect(f.service.getCase(f.other, initial.id)).rejects.toMatchObject({ status: 404 });
      await expect(f.service.submitResolution(f.other, firstIssue.id, evidence(acceptedReference))).rejects.toMatchObject({ status: 404 });
      const bad = evidence(rejectedReference);
      const rejected = await f.service.submitResolution(f.identity, firstIssue.id, bad);
      expect(rejected.decision).toBe("REJECTED");
      expect(rejected.case.status).toBe("ACTION_REQUIRED");
      expect(rejected.case.stages.map(row => row.status)).toEqual(initial.stages.map(row => row.status));
      expect(rejected.case.issues[0]?.reason).toContain("Evidence");
      await expect(f.service.submitResolution(f.identity, firstIssue.id, bad)).rejects.toMatchObject({ status: 409 });
      const accepted = await f.service.submitResolution(f.identity, firstIssue.id, evidence(acceptedReference));
      expect(accepted.decision).toBe("ACCEPTED");
      expect(accepted.case.status).toBe("ACTION_REQUIRED");
      expect(accepted.case.stages.map(row => row.status)).toEqual(["CLEARED", "CLEARED", "NOT_APPLICABLE", "NOT_APPLICABLE", "ACTION_REQUIRED", ...Array(9).fill("LOCKED")]);
      expect(accepted.case.currentDepartmentId).toBe(f.departments[4]);
      expect(accepted.case.certificateEligible).toBe(false);
      const secondIssue = accepted.case.issues.find(issue => issue.status === "OPEN");
      expect(secondIssue).toBeDefined();
      const complete = await f.service.submitResolution(f.identity, secondIssue!.id, evidence(acceptedReference));
      expect(complete.case).toMatchObject({ status: "COMPLETED", certificateEligible: true, currentDepartmentId: null, certificateId: null });
      expect(complete.case.completedAt).not.toBeNull();
      expect(complete.case.stages).toHaveLength(14);
      expect(complete.case.stages.every(stage => ["CLEARED", "NOT_APPLICABLE"].includes(stage.status))).toBe(true);
      expect(complete.case.issues.every(issue => issue.status === "RESOLVED")).toBe(true);
      expect(await f.service.getCase(f.identity, initial.id)).toEqual(complete.case);
      expect(await f.service.listCases(f.identity)).toEqual([complete.case]);
      const audits = await tx.select().from(s.auditLogs).where(eq(s.auditLogs.requestId, initial.id));
      expect(audits.filter(row => row.action === "EMPLOYEE_SEQUENTIAL_DEPARTMENT_EVALUATED")).toHaveLength(14);
      expect(audits.filter(row => row.action === "EMPLOYEE_SEQUENTIAL_EVIDENCE_EVALUATED")).toHaveLength(3);
      expect(audits.filter(row => row.action === "EMPLOYEE_EVIDENCE_SUBMITTED").every(row => row.actorUserId === f.identity.userId)).toBe(true);
      expect(JSON.stringify(complete.case)).not.toContain("PRIVATE SOURCE MESSAGE");
    });
  });

  it("completes automatically when the configured full dataset has no outstanding issue", async () => {
    await isolated(async tx => {
      const f = await fixture(tx, []);
      const item = await f.service.createCase(f.identity, submission);
      expect(item.status).toBe("COMPLETED");
      expect(item.certificateEligible).toBe(true);
      expect(item.stages.map(stage => stage.status)).toEqual(["CLEARED", ...Array(13).fill("NOT_APPLICABLE")]);
    });
  });

  it("fails closed for missing configuration and an unverified employee dataset", async () => {
    await isolated(async tx => {
      const f = await fixture(tx);
      await expect(createEmployeeCaseService(tx).createCase(f.identity, submission)).rejects.toMatchObject({ status: 503 });
      await expect(f.service.createCase(f.other, submission)).rejects.toMatchObject({ status: 503 });
      expect(await tx.select().from(s.clearanceRequests).where(eq(s.clearanceRequests.employeeId, f.employeeId))).toEqual([]);
    });
  });

  it("does not skip incomplete metrics or touch later departments", async () => {
    await isolated(async tx => {
      const f = await fixture(tx);
      await tx.update(s.departmentDemoRecords).set({ values: {} }).where(and(eq(s.departmentDemoRecords.employeeId, f.employeeId), eq(s.departmentDemoRecords.departmentId, f.departments[0]!)));
      const item = await f.service.createCase(f.identity, submission);
      expect(item).toMatchObject({ status: "IN_PROGRESS", certificateEligible: false, currentDepartmentId: f.departments[0] });
      expect(item.stages.map(stage => stage.status)).toEqual(["CHECKING", ...Array(13).fill("LOCKED")]);
      expect(item.issues).toEqual([]);
    });
  });

  it("retains historical pending-HR records without treating them as sequential or completed", async () => {
    await isolated(async tx => {
      const f = await fixture(tx);
      const [historical] = await tx.insert(s.clearanceRequests).values({ employeeId: f.employeeId, initiatedById: f.identity.userId,
        requestCode: `FICTIONAL-LEGACY-${randomUUID()}`, status: "PENDING_HR_VERIFICATION", submittedAt: new Date(),
        ...submission, questionnaireSnapshot: { version: "v1", answers: Object.fromEntries(questionnaireKeys.map(key => [key, "NOT_SURE"])) },
        departmentRecommendationSnapshot: { status: "UNAVAILABLE", ruleVersion: null, departments: [] } }).returning();
      expect(historical).toBeDefined();
      const view = await f.service.getCase(f.identity, historical!.id);
      expect(view.status).toBe("PENDING_HR_VERIFICATION");
      expect(view.workflow).toBeUndefined();
      expect(view.certificateEligible).not.toBe(true);
      expect(view.stages).toEqual([]);
      await expect(f.service.createCase(f.identity, submission)).rejects.toMatchObject({ status: 409 });
    });
  });
});
