import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Express } from "express";
import argon2 from "argon2";
import request from "supertest";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { and, eq, inArray } from "drizzle-orm";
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
            await tx.delete(s.certificates).where(inArray(s.certificates.studentRequestId, studentIds));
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
            await tx.delete(s.certificates).where(inArray(s.certificates.requestId, caseIds));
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
          await tx.delete(s.notifications).where(inArray(s.notifications.userId, accounts.map(item => item.id)));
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
  const recheck = (caseId: string, index: number, body: object = { departmentId: departmentIds[1] }) => request(app)
    .post(`/api/v1/employee/cases/${caseId}/recheck`).set("Authorization", auth(index)).send(body);
  const clear = (index: number) => database.update(s.departmentDemoRecords).set({ values: { fictional_ready: true } })
    .where(and(eq(s.departmentDemoRecords.employeeId, employeeIds[index - 2]!), eq(s.departmentDemoRecords.departmentId, departmentIds[1]!)));

  it("keeps an unresolved hold, then resumes and enables certificate eligibility", async () => {
    const item = await submit(2);
    expect(item.stages.map((stage: { status: string }) => stage.status)).toEqual(["CLEARED", "ACTION_REQUIRED", ...Array(12).fill("WAITING")]);
    const paused = await recheck(item.id, 2);
    expect(paused.status).toBe(200);
    expect(paused.body.data).toMatchObject({ status: "ACTION_REQUIRED", certificateEligible: false });
    expect(paused.body.data.issues).toHaveLength(1);
    expect((await recheck(item.id, 3)).status).toBe(404);
    await clear(2);
    const accepted = await recheck(item.id, 2);
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({ status: "COMPLETED", certificateEligible: true });
    expect(accepted.body.data.stages.map((stage: { status: string }) => stage.status)).toEqual(["CLEARED", "CLEARED", ...Array(12).fill("NOT_APPLICABLE")]);
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(2));
    expect(detail.body.data).toEqual(accepted.body.data);
    expect(JSON.stringify(detail.body)).not.toMatch(/PRIVATE|hrVerifiedById|verificationSnapshot|ruleSnapshot|checkedValue/);
    const list = await request(app).get("/api/v1/employee/cases?status=COMPLETED").set("Authorization", auth(2));
    expect(list.body.data).toEqual([detail.body.data]);
    const before = await database.select().from(s.auditLogs).where(eq(s.auditLogs.requestId, item.id));
    expect(before.filter(audit => audit.action === "EMPLOYEE_SEQUENTIAL_DEPARTMENT_EVALUATED")).toHaveLength(14);
    await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(2));
    expect(await database.select().from(s.auditLogs).where(eq(s.auditLogs.requestId, item.id))).toEqual(before);
  });

  it("serializes concurrent clearance rechecks without duplicate effects", async () => {
    const item = await submit(3);
    await clear(3);
    const results = await Promise.all([recheck(item.id, 3), recheck(item.id, 3)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(3));
    expect(detail.body.data).toMatchObject({ status: "COMPLETED", certificateEligible: true });
  });

  it("enforces role, ownership, strict recheck input and retirement of HR routes", async () => {
    const item = await submit(4);
    expect((await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(5))).status).toBe(404);
    expect((await recheck(item.id, 5)).status).toBe(404);
    for (const index of [0, 6, 8, 9]) expect((await recheck(item.id, index)).status).toBe(403);
    expect((await request(app).post(`/api/v1/employee/cases/${item.id}/recheck`).send({ departmentId: departmentIds[1] })).status).toBe(401);
    expect((await recheck(item.id, 4, { departmentId: departmentIds[1], accepted: true })).status).toBe(422);
    expect((await request(app).post("/api/v1/employee/cases").set("Authorization", auth(4)).send(employeeInput)).status).toBe(409);
    for (const index of [0, 2, 6, 7, 8, 9]) {
      expect((await request(app).get("/api/v1/hr/cases").set("Authorization", auth(index))).status).toBe(404);
      expect((await request(app).get(`/api/v1/hr/cases/${item.id}`).set("Authorization", auth(index))).status).toBe(404);
      expect((await request(app).post(`/api/v1/hr/cases/${item.id}/confirm-departments`).set("Authorization", auth(index)).send({ departmentIds: [departmentIds[0]], expectedSelectionRevision: 0 })).status).toBe(404);
    }
    const detail = await request(app).get(`/api/v1/employee/cases/${item.id}`).set("Authorization", auth(4));
    expect(detail.body.data).toMatchObject({ status: "ACTION_REQUIRED", certificateEligible: false });
  });

  it("issues PDFs for eligible owners only, verifies QR tokens and keeps snapshots immutable", async () => {
    const key = randomBytes(32).toString("hex");
    vi.stubEnv("CERTIFICATE_VERIFICATION_HMAC_KEY", key);
    vi.stubEnv("CERTIFICATE_PUBLIC_ORIGIN", "https://clearance.example.invalid");
    try {
      const [student] = await database.select().from(s.studentRequests).where(eq(s.studentRequests.studentProfileId, profileIds[0]!));
      const [studentHold] = await database.select().from(s.studentRequests).where(eq(s.studentRequests.studentProfileId, profileIds[1]!));
      const [employee] = await database.select().from(s.clearanceRequests).where(eq(s.clearanceRequests.employeeId, employeeIds[0]!));
      const [employeeHold] = await database.select().from(s.clearanceRequests).where(eq(s.clearanceRequests.employeeId, employeeIds[2]!));
      const download = (id: string, owner: number) => request(app).get(`/api/v1/certificates/${id}/pdf`).set("Authorization", auth(owner));
      expect((await download(studentHold!.id, 1)).status).toBe(409);
      expect((await download(employeeHold!.id, 4)).status).toBe(409);
      expect((await download(student!.id, 2)).status).toBe(404);
      expect((await download(student!.id, 1)).status).toBe(404);
      expect((await download(employee!.id, 0)).status).toBe(404);
      for (const [id, index, role] of [[student!.id, 0, "STUDENT"], [employee!.id, 2, "EMPLOYEE"]] as const) {
        const [issued, concurrent] = await Promise.all([download(id, index), download(id, index)]);
        expect(issued.status).toBe(200);
        expect(concurrent.status).toBe(200);
        expect(issued.headers["content-type"]).toBe("application/pdf");
        expect(issued.body.subarray(0, 5).toString()).toBe("%PDF-");
        const filter = eq(role === "STUDENT" ? s.certificates.studentRequestId : s.certificates.requestId, id);
        const [certificate] = await database.select().from(s.certificates).where(filter);
        expect(certificate!.snapshot?.areas.length).toBe(role === "STUDENT" ? 5 : 14);
        const token = createHmac("sha256", Buffer.from(key, "hex")).update(`certificate-verify-v1:${certificate!.id}`).digest("hex");
        expect(certificate!.verificationToken).not.toBe(token);
        expect(issued.body.includes(Buffer.from(`/api/v1/certificates/verify/${token}`))).toBe(true);
        const checked = await request(app).get(`/api/v1/certificates/verify/${token}`);
        expect(checked.body.data).toEqual({ valid: true, reference: certificate!.certificateNumber, type: role,
          issuedAt: certificate!.issuedAt.toISOString() });
        if (role === "STUDENT") {
          await database.update(s.studentRequests).set({ studentName: "Changed after issuance" }).where(eq(s.studentRequests.id, id));
        } else {
          await database.update(s.employees).set({ fullName: "Changed after issuance" }).where(eq(s.employees.id, employeeIds[0]!));
        }
        expect((await download(id, index)).status).toBe(200);
        expect(await database.select().from(s.certificates).where(filter)).toEqual([certificate]);
        await database.update(s.certificates).set({ revokedAt: new Date() }).where(filter);
        expect((await request(app).get(`/api/v1/certificates/verify/${token}`)).body).toEqual({ data: { valid: false } });
      }
      expect((await request(app).get("/api/v1/certificates/verify/" + "0".repeat(64))).status).toBe(404);
    } finally { vi.unstubAllEnvs(); }
  });

  it("delivers deduplicated notifications and isolates read operations for both roles", async () => {
    for (const [index, foreign] of [[0, 2], [2, 0]] as const) {
      const feed = () => request(app).get("/api/v1/notifications?unread=true&limit=2").set("Authorization", auth(index));
      const first = await feed();
      expect(first.status).toBe(200);
      expect(first.body.data.unreadCount).toBeGreaterThan(2);
      expect(first.body.data.nextOffset).toBe(2);
      const all = await request(app).get("/api/v1/notifications").set("Authorization", auth(index));
      for (const event of ["SUBMITTED", "CLEARED", "COMPLETED", "CERTIFICATE_ISSUED"]) {
        expect(all.body.data.items.filter((item: { type: string }) => item.type === event).length).toBe(event === "CLEARED" ? (index === 0 ? 4 : 2) : 1);
      }
      const id = first.body.data.items[0].id;
      const mark = (owner: number) => request(app).post(`/api/v1/notifications/${id}/read`).set("Authorization", auth(owner));
      expect((await mark(foreign)).status).toBe(404);
      expect((await mark(index)).status).toBe(204);
      expect((await feed()).body.data.unreadCount).toBe(first.body.data.unreadCount - 1);
      expect((await request(app).post("/api/v1/notifications/read-all").set("Authorization", auth(index))).status).toBe(204);
      expect((await feed()).body.data).toEqual({ items: [], unreadCount: 0, nextOffset: null });
    }
  });

  it("changes passwords and revokes old JWTs for Student and Employee", async () => {
    for (const index of [0, 2]) {
      const endpoint = () => request(app).post("/api/v1/auth/change-password").set("Authorization", auth(index));
      const updated = randomBytes(24).toString("hex");
      expect((await endpoint().send({ currentPassword: "invalid", newPassword: updated, confirmPassword: updated })).status).toBe(400);
      expect((await endpoint().send({ currentPassword: password, newPassword: password, confirmPassword: password })).status).toBe(400);
      expect((await endpoint().send({ currentPassword: password, newPassword: "weak", confirmPassword: "weak" })).status).toBe(400);
      expect((await endpoint().send({ currentPassword: password, newPassword: updated, confirmPassword: updated })).status).toBe(204);
      expect((await request(app).get("/api/v1/auth/me").set("Authorization", auth(index))).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/login").send({ email: accounts[index]!.email, password })).status).toBe(401);
      expect((await request(app).post("/api/v1/auth/login").send({ email: accounts[index]!.email, password: updated })).status).toBe(200);
    }
  });

  it.skipIf(process.env.ISSUE45_RUN_MAILPIT !== "1")("recovers existing accounts for both roles with single-use proof", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PASSWORD_RECOVERY_MAIL_MODE", "mailpit");
    vi.stubEnv("PASSWORD_RECOVERY_HMAC_KEY", randomBytes(32).toString("hex"));
    const base = "/api/v1/auth/forgot-password";
    try {
      const absent = await request(app).post(base + "/start").send({ email: "missing@example.invalid" });
      expect(absent.status).toBe(202);
      for (const index of [1, 3]) {
        const email = accounts[index]!.email;
        const start = await request(app).post(base + "/start").send({ email });
        expect(start.status).toBe(absent.status);
        expect(start.body).toEqual(absent.body);
        let otp = "";
        for (let attempt = 0; attempt < 30 && !otp; attempt++) {
          const result = await fetch("http://127.0.0.1:8025/api/v1/messages").then(response => response.json()) as {
            messages: { ID: string; To: { Address: string }[] }[];
          };
          const item = result.messages.find(message => message.To.some(recipient => recipient.Address === email));
          if (item) {
            const detail = await fetch(`http://127.0.0.1:8025/api/v1/message/${item.ID}`).then(response => response.json()) as { Text: string };
            otp = /code is (\d{6})/.exec(detail.Text)?.[1] ?? "";
          }
          await new Promise(resolve => setTimeout(resolve, 75));
        }
        expect(otp.length).toBe(6);
        const [challenge] = await database.select().from(s.passwordRecovery).where(eq(s.passwordRecovery.userId, accounts[index]!.id));
        expect(challenge!.otpDigest).toMatch(/^[a-f0-9]{64}$/);
        const row = eq(s.passwordRecovery.userId, accounts[index]!.id);
        if (index === 1) {
          await database.update(s.passwordRecovery).set({ sentAt: new Date(Date.now() - 310_000) }).where(row);
          expect((await request(app).post(base + "/verify").send({ email, otp })).status).toBe(400);
          await database.update(s.passwordRecovery).set({ sentAt: challenge!.sentAt }).where(row);
          const wrongOtp = otp === "000000" ? "000001" : "000000";
          for (let attempt = 0; attempt < 5; attempt++) {
            expect((await request(app).post(base + "/verify").send({ email, otp: wrongOtp })).status).toBe(400);
          }
          expect((await request(app).post(base + "/verify").send({ email, otp })).status).toBe(400);
          await database.update(s.passwordRecovery).set({ attempts: 0 }).where(row);
        }
        const verified = await request(app).post(base + "/verify").send({ email, otp });
        expect(verified.status).toBe(200);
        expect((await request(app).post(base + "/verify").send({ email, otp })).status).toBe(400);
        const newPassword = randomBytes(32).toString("hex");
        const reset = { resetProof: verified.body.data.resetProof, newPassword, confirmPassword: newPassword };
        if (index === 1) {
          const [proof] = await database.select().from(s.passwordRecovery).where(row);
          await database.update(s.passwordRecovery).set({ proofExpiresAt: new Date(Date.now() - 1000) }).where(row);
          expect((await request(app).post(base + "/reset").send(reset)).status).toBe(400);
          await database.update(s.passwordRecovery).set({ proofExpiresAt: proof!.proofExpiresAt }).where(row);
        }
        expect((await request(app).post(base + "/reset").send(reset)).status).toBe(204);
        expect((await request(app).post(base + "/reset").send(reset)).status).toBe(400);
        expect((await request(app).get("/api/v1/auth/me").set("Authorization", auth(index))).status).toBe(401);
        expect((await request(app).post("/api/v1/auth/login").send({ email, password: newPassword })).status).toBe(200);
      }
    } finally { vi.unstubAllEnvs(); }
  }, 15000);

});
