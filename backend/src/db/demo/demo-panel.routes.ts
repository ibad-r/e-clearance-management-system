import { existsSync } from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import express, { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import * as s from "../schema";
import { lockMockStudent, readStudentMockData, type MockDepartment } from "../student-mock";
import { employeeDemo, employeeDemoMetricKey } from "./employee-demo-data";
import { resolveStudentMockIssue } from "./student-demo-ops";
import { sequentialStatus } from "../../modules/employee/employee.sequential-workflow";
import { SEQUENTIAL_ORDER } from "../../modules/student/student.sequential";
import type { DepartmentCode } from "../../modules/student/student.types";

const STUDENT_DEPARTMENT_NAMES: Record<DepartmentCode, string> = {
  LIBRARY: "Library",
  FEE_DUES: "Fee & Dues Department",
  STUDENT_SERVICE: "Student Service Department",
  LABORATORY: "Laboratory (If required)",
  COORDINATION_OFFICE: "Coordination Office",
};

const employeeUpdateBodySchema = z.object({
  count: z.number().int().min(0).max(99),
});

const studentActionBodySchema = z.object({
  operation: z.enum([
    "return-book",
    "pay-fine",
    "pay-fee",
    "resolve-hold",
    "return-lab-item",
    "submit-document",
    "flag-book",
    "flag-fee",
    "flag-hold",
    "flag-lab",
    "flag-document",
  ]),
});

export function createDemoPanelRouter(db: NodePgDatabase<typeof s>) {
  const router = Router();

  router.get("/employee/cases", async (_req, res, next) => {
    try {
      const requests = await db.select({
        caseId: s.clearanceRequests.id,
        status: s.clearanceRequests.status,
        createdAt: s.clearanceRequests.updatedAt,
        completedAt: s.clearanceRequests.completedAt,
        employeeId: s.clearanceRequests.employeeId,
        employeeName: s.employees.fullName,
        employeeNumber: s.employees.employeeNumber,
        employeeEmail: s.users.email,
      })
        .from(s.clearanceRequests)
        .innerJoin(s.employees, eq(s.employees.id, s.clearanceRequests.employeeId))
        .leftJoin(s.users, eq(s.users.id, s.employees.userId))
        .where(eq(s.clearanceRequests.templateId, employeeDemo.template.id))
        .orderBy(desc(s.clearanceRequests.updatedAt))
        .limit(50);

      if (requests.length === 0) {
        res.json({ data: [] });
        return;
      }

      const requestIds = requests.map((r) => r.caseId);
      const employeeIds = [...new Set(requests.map((r) => r.employeeId))];

      const [stages, demoRecords] = await Promise.all([
        db.select({
          requestId: s.requestStages.requestId,
          stepOrder: s.requestStages.stepOrder,
          departmentId: s.requestStages.departmentId,
          departmentName: s.clearanceDepartments.name,
          status: s.requestStages.status,
          note: s.requestStages.outstandingNote,
        })
          .from(s.requestStages)
          .innerJoin(s.clearanceDepartments, eq(s.clearanceDepartments.id, s.requestStages.departmentId))
          .where(inArray(s.requestStages.requestId, requestIds))
          .orderBy(asc(s.requestStages.stepOrder)),
        db.select({
          employeeId: s.departmentDemoRecords.employeeId,
          departmentId: s.departmentDemoRecords.departmentId,
          values: s.departmentDemoRecords.values,
        })
          .from(s.departmentDemoRecords)
          .where(inArray(s.departmentDemoRecords.employeeId, employeeIds)),
      ]);

      const recordMap = new Map<string, number>();
      for (const rec of demoRecords) {
        const val = rec.values[employeeDemoMetricKey];
        if (typeof val === "number") {
          recordMap.set(`${rec.employeeId}:${rec.departmentId}`, val);
        }
      }

      const rosterEmailById = new Map(employeeDemo.roster.map((r) => [r.profile.id, r.email]));

      const data = requests.map((reqRow) => {
        const caseStages = stages
          .filter((st) => st.requestId === reqRow.caseId)
          .map((st) => ({
            stepOrder: st.stepOrder,
            departmentId: st.departmentId,
            departmentName: st.departmentName,
            status: sequentialStatus(st.status),
            note: st.note,
            dbOutstandingCount: recordMap.get(`${reqRow.employeeId}:${st.departmentId}`) ?? null,
          }));
        const clearedCount = caseStages.filter((st) => st.status === "CLEARED" || st.status === "NOT_APPLICABLE").length;
        const blockingStage = caseStages.find((st) => st.status === "ACTION_REQUIRED") ?? null;
        return {
          caseId: reqRow.caseId,
          status: reqRow.status,
          createdAt: reqRow.createdAt.toISOString(),
          completedAt: reqRow.completedAt ? reqRow.completedAt.toISOString() : null,
          employeeName: reqRow.employeeName,
          employeeNumber: reqRow.employeeNumber,
          employeeEmail: reqRow.employeeEmail ?? rosterEmailById.get(reqRow.employeeId) ?? "",
          clearedCount,
          totalStages: caseStages.length,
          blockingStage,
          stages: caseStages,
        };
      });

      res.json({ data });
    } catch (error) {
      next(error);
    }
  });

  router.post("/employee/cases/:caseId/departments/:step", async (req, res, next) => {
    try {
      const caseId = z.uuid().safeParse(req.params.caseId);
      const step = Number(req.params.step);
      const body = employeeUpdateBodySchema.safeParse(req.body);
      const department = Number.isInteger(step) ? employeeDemo.departments[step - 1] : undefined;
      if (!caseId.success || !department || !body.success) {
        res.status(400).json({ error: { code: "INVALID_INPUT", message: "Provide a valid case UUID, step (1-14), and count (0-99)." } });
        return;
      }

      const result = await db.transaction(async (tx) => {
        const [request] = await tx.select().from(s.clearanceRequests).where(and(
          eq(s.clearanceRequests.id, caseId.data),
          eq(s.clearanceRequests.templateId, employeeDemo.template.id),
        )).for("update");
        if (!request) return { error: "Employee clearance case not found." as const, status: 404 as const };

        const [stage] = await tx.select().from(s.requestStages).where(and(
          eq(s.requestStages.requestId, caseId.data),
          eq(s.requestStages.departmentId, department.id),
        )).for("update");
        if (!stage) return { error: "Department stage not found." as const, status: 404 as const };

        const [record] = await tx.select().from(s.departmentDemoRecords).where(and(
          eq(s.departmentDemoRecords.employeeId, request.employeeId),
          eq(s.departmentDemoRecords.departmentId, department.id),
        )).for("update");
        if (!record) return { error: "No fictional department record exists for this employee and area." as const, status: 404 as const };

        await tx.update(s.departmentDemoRecords)
          .set({ values: { [employeeDemoMetricKey]: body.data.count }, updatedAt: new Date() })
          .where(eq(s.departmentDemoRecords.id, record.id));

        return {
          status: 200 as const,
          data: {
            caseId: caseId.data,
            step,
            departmentName: department.name,
            outstandingCount: body.data.count,
          },
        };
      });

      if ("error" in result) {
        res.status(result.status).json({ error: { code: "DEMO_UPDATE_FAILED", message: result.error } });
        return;
      }
      res.json({ data: result.data });
    } catch (error) {
      next(error);
    }
  });

  router.get("/student/requests", async (_req, res, next) => {
    try {
      const requests = await db.select({
        requestId: s.studentRequests.id,
        referenceNumber: s.studentRequests.requestReference,
        sapId: s.studentRequests.sapId,
        studentName: s.studentRequests.studentName,
        program: s.studentRequests.program,
        semester: s.studentRequests.semester,
        reason: s.studentRequests.reason,
        status: s.studentRequests.status,
        submittedAt: s.studentRequests.submittedAt,
        closedAt: s.studentRequests.closedAt,
      })
        .from(s.studentRequests)
        .orderBy(desc(s.studentRequests.submittedAt))
        .limit(50);

      if (requests.length === 0) {
        res.json({ data: [] });
        return;
      }

      const requestIds = requests.map((r) => r.requestId);
      const deptRows = await db.select({
        requestId: s.studentRequestDepartments.requestId,
        departmentCode: s.studentRequestDepartments.departmentCode,
        applicability: s.studentRequestDepartments.applicability,
        status: s.studentRequestDepartments.status,
        remarks: s.studentRequestDepartments.studentVisibleRemarks,
      })
        .from(s.studentRequestDepartments)
        .where(inArray(s.studentRequestDepartments.requestId, requestIds));

      const data = await db.transaction(async (tx) => {
        const items = [];
        for (const reqRow of requests) {
          const mock = await readStudentMockData(tx, reqRow.sapId);
          const reqDepts = SEQUENTIAL_ORDER.map((code, idx) => {
            const row = deptRows.find((d) => d.requestId === reqRow.requestId && d.departmentCode === code);
            const dbPending = code === "LIBRARY"
              ? Boolean(mock?.library?.pendingReturn || (mock?.library?.unpaidFineAmount ?? 0) > 0)
              : code === "FEE_DUES"
                ? (mock?.feeDues?.outstandingAmount ?? 0) > 0
                : code === "STUDENT_SERVICE"
                  ? Boolean(mock?.studentService?.openHold)
                  : code === "LABORATORY"
                    ? Boolean(mock?.laboratory?.required && mock.laboratory.pendingItemReturn)
                    : Boolean(mock?.coordination?.requiredDocumentMissing);
            return {
              stepOrder: idx + 1,
              departmentCode: code,
              departmentName: STUDENT_DEPARTMENT_NAMES[code],
              applicability: row?.applicability ?? "REQUIRED",
              status: row?.status ?? "PENDING",
              remarks: row?.remarks ?? null,
              dbPending,
              dbDetails: code === "LIBRARY" ? mock?.library ?? null
                : code === "FEE_DUES" ? mock?.feeDues ?? null
                  : code === "STUDENT_SERVICE" ? mock?.studentService ?? null
                    : code === "LABORATORY" ? mock?.laboratory ?? null
                      : mock?.coordination ?? null,
            };
          });
          const blockingDepartment = reqDepts.find((d) => d.status === "ACTION_REQUIRED") ?? null;
          const clearedCount = reqDepts.filter((d) => d.status === "CLEARED" || d.status === "NOT_REQUIRED").length;
          items.push({
            requestId: reqRow.requestId,
            referenceNumber: reqRow.referenceNumber,
            sapId: reqRow.sapId,
            studentName: reqRow.studentName,
            program: reqRow.program,
            semester: reqRow.semester,
            reason: reqRow.reason,
            status: reqRow.status,
            submittedAt: reqRow.submittedAt.toISOString(),
            closedAt: reqRow.closedAt ? reqRow.closedAt.toISOString() : null,
            clearedCount,
            totalDepartments: reqDepts.length,
            blockingDepartment,
            departments: reqDepts,
          });
        }
        return items;
      });

      res.json({ data });
    } catch (error) {
      next(error);
    }
  });

  router.post("/student/requests/:sapId/action", async (req, res, next) => {
    try {
      const sapId = z.string().trim().min(1).max(32).safeParse(req.params.sapId);
      const body = studentActionBodySchema.safeParse(req.body);
      if (!sapId.success || !body.success) {
        res.status(400).json({ error: { code: "INVALID_INPUT", message: "Provide a valid SAP ID and demo operation." } });
        return;
      }

      const op = body.data.operation;
      const now = new Date();

      if (op === "return-book" || op === "pay-fine" || op === "pay-fee" || op === "resolve-hold" || op === "return-lab-item" || op === "submit-document") {
        let reference: string | undefined;
        if (op === "return-book" || op === "pay-fine") {
          const [loan] = await db.select({ reference: s.mockLibraryLoans.reference })
            .from(s.mockLibraryLoans).where(eq(s.mockLibraryLoans.sapId, sapId.data)).limit(1);
          reference = loan?.reference;
        } else if (op === "pay-fee") {
          const [fee] = await db.select({ reference: s.mockFeeChallans.reference })
            .from(s.mockFeeChallans).where(eq(s.mockFeeChallans.sapId, sapId.data)).limit(1);
          reference = fee?.reference;
        } else if (op === "resolve-hold") {
          const [hold] = await db.select({ reference: s.mockServiceHolds.reference })
            .from(s.mockServiceHolds).where(eq(s.mockServiceHolds.sapId, sapId.data)).limit(1);
          reference = hold?.reference;
        } else if (op === "return-lab-item") {
          const [lab] = await db.select({ reference: s.mockLabIssues.reference })
            .from(s.mockLabIssues).where(eq(s.mockLabIssues.sapId, sapId.data)).limit(1);
          reference = lab?.reference;
        } else {
          const [doc] = await db.select({ reference: s.mockCoordinationDocs.documentType })
            .from(s.mockCoordinationDocs).where(eq(s.mockCoordinationDocs.sapId, sapId.data)).limit(1);
          reference = doc?.reference;
        }

        if (!reference) {
          res.status(404).json({ error: { code: "NOT_FOUND", message: "No matching mock department record found for this student." } });
          return;
        }
        const resolved = await resolveStudentMockIssue(db, sapId.data, op, reference, now);
        res.json({ data: { sapId: sapId.data, operation: op, ...resolved } });
        return;
      }

      // Flagging operations (so presenters can demonstrate a pending hold or failed recheck)
      const deptByFlag: Record<string, MockDepartment> = {
        "flag-book": "LIBRARY",
        "flag-fee": "FEE_DUES",
        "flag-hold": "STUDENT_SERVICE",
        "flag-lab": "LABORATORY",
        "flag-document": "COORDINATION_OFFICE",
      };
      const department = deptByFlag[op]!;
      await db.transaction(async (tx) => {
        await lockMockStudent(tx, sapId.data);
        if (op === "flag-book") {
          await tx.update(s.mockLibraryLoans).set({ returnedAt: null }).where(eq(s.mockLibraryLoans.sapId, sapId.data));
        } else if (op === "flag-fee") {
          await tx.update(s.mockFeeChallans).set({ paidPkr: 0 }).where(eq(s.mockFeeChallans.sapId, sapId.data));
        } else if (op === "flag-hold") {
          await tx.update(s.mockServiceHolds).set({ resolvedAt: null }).where(eq(s.mockServiceHolds.sapId, sapId.data));
        } else if (op === "flag-lab") {
          await tx.update(s.mockLabIssues).set({ returnedAt: null }).where(eq(s.mockLabIssues.sapId, sapId.data));
        } else if (op === "flag-document") {
          await tx.update(s.mockCoordinationDocs).set({ submittedAt: null }).where(eq(s.mockCoordinationDocs.sapId, sapId.data));
        }
        await tx.update(s.mockDepartmentRecords)
          .set({ version: sql`${s.mockDepartmentRecords.version} + 1`, updatedAt: now })
          .where(and(eq(s.mockDepartmentRecords.sapId, sapId.data), eq(s.mockDepartmentRecords.departmentCode, department)));
      });

      res.json({ data: { sapId: sapId.data, operation: op, department, changed: true } });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createDemoPanelStaticRouter() {
  const router = Router();
  const distDir = path.resolve(process.cwd(), "demo-panel", "dist");
  if (existsSync(distDir)) {
    router.use(express.static(distDir));
    router.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    router.get(/.*/, (_req, res) => {
      res.status(503).send(
        "Department Records Portal UI is not built yet. Run: npm run demo:panel:build",
      );
    });
  }
  return router;
}
