import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Express } from "express";
import argon2 from "argon2";
import request from "supertest";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../db/schema";
import { connectTestDatabase, type TestDatabaseConnection } from "../../db/test-database";



describe("Configured mounted HTTP workflows with real shared authentication", { concurrent: false }, () => {
  const password = randomBytes(24).toString("base64url");
  const categoryId = randomUUID(), templateId = randomUUID();
  const departmentIds = Array.from({ length: 14 }, () => randomUUID());
  const ruleIds = Array.from({ length: 14 }, () => randomUUID());
  const roles = ["STUDENT", "STUDENT", "EMPLOYEE", "EMPLOYEE", "EMPLOYEE", "EMPLOYEE", "HR_OFFICER", "HR_OFFICER", "APPROVER", "SYSTEM_ADMIN"] as const;
  const accounts = roles.map((role) => ({ id: randomUUID(), email: randomUUID() + "@example.invalid", role }));
  const profileIds = [randomUUID(), randomUUID()];
  const employeeIds = Array.from({ length: 4 }, () => randomUUID());
  const sapIds = ["FICTIONAL-" + randomUUID(), "FICTIONAL-" + randomUUID()];
  const studentInput = { registrationNumber: "FICTIONAL-001", fatherName: "Fictional Parent", program: "Fictional Program", semester: "8", reason: "degree completed" };
  const employeeInput = { lastWorkingDate: "2026-12-31", reasonForLeaving: "Fictional resignation" };
  const original = { database: process.env.DATABASE_URL, config: process.env.CLEARANCE_CONFIG_PATH, secret: process.env.JWT_SECRET, sequential: process.env.EMPLOYEE_SEQUENTIAL_CONFIG_PATH,
    studentMock: process.env.STUDENT_MOCK_CLEARANCE_ENABLED };
  let directory: string;
  let connection: TestDatabaseConnection;
  let database: NodePgDatabase<typeof s>;
  let app: Express;
  let appPool: { end(): Promise<void> } | undefined;
  let tokens: string[];

  beforeAll(async () => {
    connection = await connectTestDatabase();
    database = drizzle({ client: connection.client, schema: s });
    const hash = await argon2.hash(password);
    await database.insert(s.users).values(accounts.map((account) => ({ ...account, passwordHash: hash, fullName: "Fictional HTTP User" })));
    await database.insert(s.employeeCategories).values({ id: categoryId, code: "FICTIONAL-" + randomUUID(), name: "Fictional HTTP Category" });
    await database.insert(s.studentProfiles).values(profileIds.map((id, index) => ({ id, userId: accounts[index]!.id, sapId: sapIds[index]!,
      registrationNumber: studentInput.registrationNumber, fatherName: studentInput.fatherName, program: studentInput.program, semester: studentInput.semester })));
    await database.insert(s.employees).values(employeeIds.map((id, index) => ({ id, userId: accounts[index + 2]!.id, categoryId,
      employeeNumber: "FICTIONAL-" + randomUUID(), fullName: "Fictional HTTP Employee", designation: "Fictional Teacher", facultyCode: "FC", departmentName: "Fictional Department" })));
    await database.insert(s.clearanceDepartments).values(departmentIds.map((id, index) => ({ id, code: "FICTIONAL-" + randomUUID(), name: `Fictional Area ${index + 1}` })));
    await database.insert(s.clearanceRules).values(ruleIds.map((id) => ({ id, code: "FICTIONAL-" + randomUUID(), metricKey: "fictional_ready", operator: "EQ" as const, expectedValue: true, failMessage: "PRIVATE SOURCE RULE MESSAGE" })));
    await database.insert(s.workflowTemplates).values({ id: templateId, categoryId, name: "Fictional HTTP Workflow", version: 1, isActive: true });
    await database.insert(s.workflowStageTemplates).values(departmentIds.map((departmentId, index) => ({ templateId, departmentId, ruleId: ruleIds[index]!, stepOrder: index + 1, isRequired: true })));
    for (const employeeId of employeeIds) {
      await database.insert(s.departmentDemoRecords).values([
        { employeeId, departmentId: departmentIds[0]!, values: { fictional_ready: true } },
        { employeeId, departmentId: departmentIds[1]!, values: { fictional_ready: false } },
      ]);
    }
    directory = await mkdtemp(join(tmpdir(), "issue26-http-"));
    const configPath = join(directory, "fictional-clearance.json");
    await writeFile(configPath, JSON.stringify({ questionnaireVersion: "v1", catalogVersion: "fictional-http-v1",
      allowIndependentVerification: true, studentCompletionPolicy: "DEPARTMENTS_ONLY", employeeFinalPolicy: "DEPARTMENTS_ONLY",
      hrScopes: { [accounts[6]!.id]: [categoryId] }, departmentCatalog: { [categoryId]: departmentIds },
      studentApplicability: [{ sapId: sapIds[0], determinations: s.studentDepartmentCodeEnum.enumValues.map((departmentCode) => ({ departmentCode,
        applicability: departmentCode === "LABORATORY" ? "NOT_REQUIRED" : "REQUIRED", source: "fictional-http-applicability-v1" })) }],
      studentVisibleReasons: { "fictional-http-rule-v1": { failed: "Fictional approved Student obligation.", incomplete: "Fictional Student evidence is incomplete." } },
      employeeVisibleReasons: { [ruleIds[1]!]: { failed: "Fictional approved Employee obligation." }, [ruleIds[2]!]: { incomplete: "Fictional Employee evidence is incomplete." } },
      studentFixtures: profileIds.flatMap((profileId, index) => s.studentDepartmentCodeEnum.enumValues.filter((code) => code !== "LABORATORY").map((departmentCode) => ({ profileId, departmentCode,
        evidence: { rule: { metricKey: "fictional_ready", operator: "EQ", expectedValue: true }, metrics: { fictional_ready: index === 0 || departmentCode !== "FEE_DUES" },
          ruleVersion: "fictional-http-rule-v1", datasetVersion: "fictional-http-data-v1", datasetUpdatedAt: "2026-11-25T00:00:00Z" } }))),
    }));
    const sequentialPath = join(directory, "fictional-sequential.json");
    await writeFile(sequentialPath, JSON.stringify({
      catalogVersion: "fictional-http-catalog-v1", datasetVersion: "fictional-http-data-v1",
      catalogByCategory: { [categoryId]: departmentIds }, completeDemoEmployeeIds: employeeIds,
      visibleReasons: { [ruleIds[1]!]: { failed: "Fictional Employee obligation." } },
      resolutionEvidence: employeeIds.flatMap(employeeId => [true, false].map(ready => ({
        employeeId, departmentId: departmentIds[1]!, reference: ready ? "fictional_accept" : "fictional_reject",
        datasetVersion: "fictional-http-evidence-v1", rule: { metricKey: "ready", operator: "EQ", expectedValue: true }, metrics: { ready },
      }))),
    }));
    process.env.EMPLOYEE_SEQUENTIAL_CONFIG_PATH = sequentialPath;
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.CLEARANCE_CONFIG_PATH = configPath;
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    process.env.STUDENT_MOCK_CLEARANCE_ENABLED = "false";
    vi.resetModules();
    app = (await import("../../app.js")).app;
    appPool = (await import("../../db/index.js")).pool;
    tokens = [];
    for (const account of accounts) {
      const response = await request(app).post("/api/v1/auth/login").send({ email: account.email, password });
      expect(response.status).toBe(200); expect(response.body.user.role).toBe(account.role);
      tokens.push(response.body.accessToken);
    }
  }, 30000);

  afterAll(async () => {
    try {
      if (database) {
        await database.transaction(async (tx) => {
          const studentRequests = await tx.select({ id: s.studentRequests.id }).from(s.studentRequests).where(inArray(s.studentRequests.studentProfileId, profileIds));
          const studentIds = studentRequests.map((item) => item.id);
          if (studentIds.length) {
            const departments = await tx.select({ id: s.studentRequestDepartments.id }).from(s.studentRequestDepartments).where(inArray(s.studentRequestDepartments.requestId, studentIds));
            await tx.delete(s.auditLogs).where(inArray(s.auditLogs.entityId, [...studentIds, ...departments.map((item) => item.id)]));
            await tx.delete(s.studentRequestDepartments).where(inArray(s.studentRequestDepartments.requestId, studentIds));
            await tx.delete(s.studentRequests).where(inArray(s.studentRequests.id, studentIds));
          }
          const cases = await tx.select({ id: s.clearanceRequests.id }).from(s.clearanceRequests).where(inArray(s.clearanceRequests.employeeId, employeeIds));
          const caseIds = cases.map((item) => item.id);
          if (caseIds.length) {
            await tx.delete(s.auditLogs).where(inArray(s.auditLogs.requestId, caseIds));
            const stages = await tx.select({ id: s.requestStages.id }).from(s.requestStages).where(inArray(s.requestStages.requestId, caseIds));
            const stageIds = stages.map(item => item.id);
            if (stageIds.length) {
              const issues = await tx.select({ id: s.clearanceIssues.id }).from(s.clearanceIssues).where(inArray(s.clearanceIssues.requestStageId, stageIds));
              const issueIds = issues.map(item => item.id);
              if (issueIds.length) {
                await tx.delete(s.issueResolutions).where(inArray(s.issueResolutions.issueId, issueIds));
                await tx.delete(s.clearanceIssues).where(inArray(s.clearanceIssues.id, issueIds));
              }
            }
            await tx.delete(s.requestStages).where(inArray(s.requestStages.requestId, caseIds));
            await tx.delete(s.clearanceRequests).where(inArray(s.clearanceRequests.id, caseIds));
          }
          await tx.delete(s.departmentDemoRecords).where(inArray(s.departmentDemoRecords.employeeId, employeeIds));
          await tx.delete(s.workflowStageTemplates).where(eq(s.workflowStageTemplates.templateId, templateId));
          await tx.delete(s.workflowTemplates).where(eq(s.workflowTemplates.id, templateId));
          await tx.delete(s.clearanceRules).where(inArray(s.clearanceRules.id, ruleIds));
          await tx.delete(s.clearanceDepartments).where(inArray(s.clearanceDepartments.id, departmentIds));
          await tx.delete(s.studentProfiles).where(inArray(s.studentProfiles.id, profileIds));
          await tx.delete(s.employees).where(inArray(s.employees.id, employeeIds));
          await tx.delete(s.employeeCategories).where(eq(s.employeeCategories.id, categoryId));
          await tx.delete(s.users).where(inArray(s.users.id, accounts.map((item) => item.id)));
        });
      }
    } finally {
      await appPool?.end(); await connection?.close();
      for (const [name, value] of Object.entries({ DATABASE_URL: original.database, CLEARANCE_CONFIG_PATH: original.config,
        JWT_SECRET: original.secret, EMPLOYEE_SEQUENTIAL_CONFIG_PATH: original.sequential, STUDENT_MOCK_CLEARANCE_ENABLED: original.studentMock })) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      if (directory) {
        if (resolve(directory).startsWith(resolve(tmpdir(), "issue26-http-"))) await rm(directory, { recursive: true, force: true });
      }
    }
  });
  const auth = (index: number) => "Bearer " + tokens[index];
  const submit = async (index: number) => {
    const response = await request(app).post("/api/v1/employee/cases").set("Authorization", auth(index)).send(employeeInput);
    expect(response.status).toBe(201); return response.body.data;
  };
  it("returns saved Student completion, history and identical safe hold reasons through extended HTTP reads", async () => {
    const complete = await request(app).post("/api/v1/student/requests").set("Authorization", auth(0)).send(studentInput);
    expect(complete.status).toBe(201); expect(complete.body.data.status).toBe("COMPLETED");
    expect(complete.body.data.departments).toHaveLength(5);
    const closedDashboard = await request(app).get("/api/v1/student/dashboard").set("Authorization", auth(0));
    expect(closedDashboard.body.data.activeRequest).toBeNull();
    expect(closedDashboard.body.data.history.latestClosedRequest.id).toBe(complete.body.data.id);
    expect((await request(app).get(`/api/v1/student/requests/${complete.body.data.id}`).set("Authorization", auth(0))).body.data).toEqual(complete.body.data);
    const hold = await request(app).post("/api/v1/student/requests").set("Authorization", auth(1)).send(studentInput);
    expect(hold.status).toBe(201); expect(hold.body.data.status).toBe("IN_PROGRESS");
    expect(hold.body.data.departments[1]).toMatchObject({ status: "ACTION_REQUIRED", remarks: "Fictional approved Student obligation." });
    expect(hold.body.data.departments[3]).toMatchObject({ applicability: "UNDETERMINED", status: "PENDING", remarks: null });
    await database.update(s.studentRequestDepartments).set({ remarks: "PRIVATE HISTORICAL STUDENT NOTE" }).where(eq(s.studentRequestDepartments.requestId, hold.body.data.id));
    const dashboard = await request(app).get("/api/v1/student/dashboard").set("Authorization", auth(1));
    const detail = await request(app).get(`/api/v1/student/requests/${hold.body.data.id}`).set("Authorization", auth(1));
    expect(dashboard.body.data.departments).toEqual(detail.body.data.departments);
    expect(dashboard.body.data.progress).toEqual({ requiredCount: 4, clearedRequiredCount: 3, actionRequiredCount: 1, notRequiredCount: 0, undeterminedCount: 1 });
    expect(JSON.stringify(detail.body)).not.toMatch(/PRIVATE|verificationSnapshot|studentVisibleRemarks/);
    expect((await request(app).patch(`/api/v1/student/requests/${hold.body.data.id}/departments/LIBRARY`).set("Authorization", auth(1)).send({ status: "CLEARED" })).status).toBe(404);
  });
  const evidence = (reference: string, submissionId = randomUUID()) => ({ submissionId, evidenceReference: reference, explanation: "Fictional resolution explanation" });
  const resolveIssue = (issueId: string, index: number, body: ReturnType<typeof evidence>) => request(app)
    .post(`/api/v1/employee/issues/${issueId}/resolutions`).set("Authorization", auth(index)).send(body);

  it("persists ordered stages, rejects evidence, then resumes and enables certificate eligibility", async () => {
    const item = await submit(2);
    expect(item).toMatchObject({ status: "ACTION_REQUIRED", workflow: "EMPLOYEE_SEQUENTIAL_V1", certificateEligible: false, questionnaireAnswers: null, hrSelection: null });
    expect(item.stages.map((stage: { status: string }) => stage.status)).toEqual(["CLEARED", "ACTION_REQUIRED", ...Array(12).fill("LOCKED")]);
    expect(item.issues).toHaveLength(1);
    const issueId = item.issues[0].id;
    const saved = await database.select().from(s.requestStages).where(eq(s.requestStages.requestId, item.id));
    expect(saved.filter(stage => stage.stepOrder > 2).every(stage => stage.verificationSnapshot === null && stage.lastCheckedAt === null)).toBe(true);
    const rejectedBody = evidence("fictional_reject");
    const rejected = await resolveIssue(issueId, 2, rejectedBody);
    expect(rejected.status).toBe(201);
    expect(rejected.body.data).toMatchObject({ decision: "REJECTED", case: { status: "ACTION_REQUIRED", certificateEligible: false } });
    expect((await resolveIssue(issueId, 2, rejectedBody)).status).toBe(409);
    expect((await resolveIssue(issueId, 3, evidence("fictional_accept"))).status).toBe(404);
    const accepted = await resolveIssue(issueId, 2, evidence("fictional_accept"));
    expect(accepted.status).toBe(201);
    expect(accepted.body.data).toMatchObject({ decision: "ACCEPTED", case: { status: "COMPLETED", certificateEligible: true } });
    expect(accepted.body.data.case.stages.map((stage: { status: string }) => stage.status)).toEqual(["CLEARED", "CLEARED", ...Array(12).fill("NOT_APPLICABLE")]);
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(2));
    expect(detail.body.data).toEqual(accepted.body.data.case);
    expect(JSON.stringify(detail.body)).not.toMatch(/PRIVATE|hrVerifiedById|verificationSnapshot|ruleSnapshot|checkedValue/);
    const list = await request(app).get("/api/v1/employee/cases?status=COMPLETED").set("Authorization", auth(2));
    expect(list.body.data).toEqual([detail.body.data]);
    const before = await database.select().from(s.auditLogs).where(eq(s.auditLogs.requestId, item.id));
    expect(before.filter(audit => audit.action === "EMPLOYEE_SEQUENTIAL_DEPARTMENT_EVALUATED")).toHaveLength(14);
    await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(2));
    expect(await database.select().from(s.auditLogs).where(eq(s.auditLogs.requestId, item.id))).toEqual(before);
  });

  it("serializes concurrent evidence acceptance without duplicate effects", async () => {
    const item = await submit(3);
    const issueId = item.issues[0].id;
    const body = evidence("fictional_accept");
    const results = await Promise.all([resolveIssue(issueId, 3, body), resolveIssue(issueId, 3, body)]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(await database.select().from(s.issueResolutions).where(eq(s.issueResolutions.issueId, issueId))).toHaveLength(1);
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(3));
    expect(detail.body.data).toMatchObject({ status: "COMPLETED", certificateEligible: true });
  });

  it("enforces role, ownership, strict evidence input and retirement of HR routes", async () => {
    const item = await submit(4);
    const issueId = item.issues[0].id;
    expect((await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(5))).status).toBe(404);
    expect((await resolveIssue(issueId, 5, evidence("fictional_accept"))).status).toBe(404);
    for (const index of [0, 6, 8, 9]) expect((await resolveIssue(issueId, index, evidence("fictional_accept"))).status).toBe(403);
    expect((await request(app).post(`/api/v1/employee/issues/${issueId}/resolutions`).send(evidence("fictional_accept"))).status).toBe(401);
    expect((await resolveIssue(issueId, 4, { ...evidence("fictional_accept"), accepted: true } as ReturnType<typeof evidence>)).status).toBe(422);
    expect((await request(app).post("/api/v1/employee/cases").set("Authorization", auth(4)).send(employeeInput)).status).toBe(409);
    for (const index of [0, 2, 6, 7, 8, 9]) {
      expect((await request(app).get("/api/v1/hr/cases").set("Authorization", auth(index))).status).toBe(404);
      expect((await request(app).get(`/api/v1/hr/cases/${item.id}`).set("Authorization", auth(index))).status).toBe(404);
      expect((await request(app).post(`/api/v1/hr/cases/${item.id}/confirm-departments`).set("Authorization", auth(index)).send({ departmentIds: [departmentIds[0]], expectedSelectionRevision: 0 })).status).toBe(404);
    }
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(4));
    expect(detail.body.data).toMatchObject({ status: "ACTION_REQUIRED", certificateEligible: false });
  });
});
