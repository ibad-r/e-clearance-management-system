import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as s from "../../db/schema";
import { EmployeeApiError } from "./employee.errors";
import type { SequentialConfig } from "./employee.sequential-config";
import { decideSequentialDepartment, sequentialPosition, validateSequentialMappings } from "./employee.sequential-policy";
import { evidenceFingerprint, visibleText } from "../verification/verification.policy";

type Executor = Pick<NodePgDatabase<typeof s>, "select" | "insert" | "update">;
export const SEQUENTIAL_WORKFLOW = "EMPLOYEE_SEQUENTIAL_V1";
function invalidConfig() {
  return new EmployeeApiError(503, "WORKFLOW_CONFIGURATION_INVALID", "Sequential clearance configuration is unavailable");
}

export async function loadSequentialTemplate(tx: Executor, categoryId: string, employeeId: string, config: SequentialConfig | undefined) {
  const ids = config?.catalogByCategory[categoryId];
  if (!config || !ids || !config.completeDemoEmployeeIds.includes(employeeId)) throw invalidConfig();
  const templates = await tx.select().from(s.workflowTemplates)
    .where(and(eq(s.workflowTemplates.categoryId, categoryId), eq(s.workflowTemplates.isActive, true)))
    .limit(2).for("share");
  const template = templates[0];
  if (!template || templates.length !== 1) throw invalidConfig();
  const rows = await tx.select({
    departmentId: s.workflowStageTemplates.departmentId,
    stepOrder: s.workflowStageTemplates.stepOrder,
    isRequired: s.workflowStageTemplates.isRequired,
    departmentActive: s.clearanceDepartments.isActive,
    ruleActive: s.clearanceRules.isActive,
    ruleId: s.clearanceRules.id,
    code: s.clearanceRules.code,
    metricKey: s.clearanceRules.metricKey,
    operator: s.clearanceRules.operator,
    expectedValue: s.clearanceRules.expectedValue,
  }).from(s.workflowStageTemplates)
    .innerJoin(s.clearanceDepartments, eq(s.clearanceDepartments.id, s.workflowStageTemplates.departmentId))
    .innerJoin(s.clearanceRules, eq(s.clearanceRules.id, s.workflowStageTemplates.ruleId))
    .where(eq(s.workflowStageTemplates.templateId, template.id))
    .orderBy(asc(s.workflowStageTemplates.stepOrder)).for("share");
  const mappings = validateSequentialMappings(rows.map(row => ({
    ...row,
    rule: { id: row.ruleId, code: row.code, metricKey: row.metricKey, operator: row.operator, expectedValue: row.expectedValue },
  })), ids);
  const noRecordDepartments = config.noRecordDepartmentsByEmployee?.[employeeId];
  return {
    templateId: template.id,
    stages: mappings.map(mapping => ({
      departmentId: mapping.departmentId,
      stepOrder: mapping.stepOrder,
      isRequired: mapping.isRequired,
      status: "LOCKED" as const,
      ruleSnapshot: {
        ...mapping.rule,
        workflow: SEQUENTIAL_WORKFLOW,
        catalogVersion: config.catalogVersion,
        datasetVersion: config.datasetVersion,
        completeDemoEmployeeId: employeeId,
        ...(noRecordDepartments
          ? { demoRecordExpected: !noRecordDepartments.includes(mapping.departmentId) }
          : {}),
        templateVersion: template.version,
        failedReason: visibleText(config.visibleReasons[mapping.ruleId]?.failed),
        incompleteReason: visibleText(config.visibleReasons[mapping.ruleId]?.incomplete),
      },
    })),
  };
}

// Legacy storage enum is retained. These aliases apply only to new sequential cases.
export function sequentialStatus(status: string) {
  return status === "OUTSTANDING" ? "ACTION_REQUIRED" : status === "SKIPPED" ? "NOT_APPLICABLE" : status;
}

// Caller supplies a transaction. Parent lock serializes every evaluation/resume.
export async function runSequentialVerification(tx: Executor, caseId: string) {
  const [request] = await tx.select().from(s.clearanceRequests).where(eq(s.clearanceRequests.id, caseId)).for("update");
  if (!request) throw new EmployeeApiError(404, "NOT_FOUND", "Clearance case not found");
  if (!request.templateId || request.hrVerifiedAt || request.questionnaireSnapshot || !["IN_PROGRESS", "ACTION_REQUIRED"].includes(request.status)) throw invalidConfig();
  const stages = await tx.select().from(s.requestStages).where(eq(s.requestStages.requestId, caseId))
    .orderBy(asc(s.requestStages.stepOrder)).for("update");
  if (stages.some(stage => stage.ruleSnapshot.workflow !== SEQUENTIAL_WORKFLOW
    || stage.ruleSnapshot.completeDemoEmployeeId !== request.employeeId
    || typeof stage.ruleSnapshot.datasetVersion !== "string"
    || !stage.ruleSnapshot.datasetVersion.trim())) throw invalidConfig();
  let position = sequentialPosition(stages.map(stage => ({ ...stage, status: sequentialStatus(stage.status) })));
  while (position.kind === "NEXT") {
    const stepOrder = position.stage.stepOrder;
    const stage = stages.find(item => item.stepOrder === stepOrder);
    if (!stage) throw invalidConfig();
    // An incomplete attempt cannot be silently retried by a normal read or resume.
    if (stage.status !== "LOCKED") break;
    const [record] = await tx.select().from(s.departmentDemoRecords).where(and(
      eq(s.departmentDemoRecords.employeeId, request.employeeId),
      eq(s.departmentDemoRecords.departmentId, stage.departmentId),
    )).for("share");
    const datasetVersion = stage.ruleSnapshot.datasetVersion;
    if (typeof datasetVersion !== "string") throw invalidConfig();
    const expected = stage.ruleSnapshot.demoRecordExpected;
    const result = decideSequentialDepartment(stage.ruleSnapshot, typeof expected === "boolean" && expected !== !!record
      ? { kind: "UNAVAILABLE" }
      : record
        ? { kind: "PRESENT", metrics: record.values }
        : { kind: "ABSENT", datasetVersion });
    const status = result.status === "ACTION_REQUIRED" ? "OUTSTANDING"
      : result.status === "NOT_APPLICABLE" ? "SKIPPED"
      : result.status === "INCOMPLETE" ? "CHECKING" : "CLEARED";
    const now = new Date();
    const note = status === "OUTSTANDING"
      ? visibleText(stage.ruleSnapshot.failedReason) ?? "Resolve the outstanding department issue and submit evidence."
      : status === "CHECKING"
        ? visibleText(stage.ruleSnapshot.incompleteReason) ?? "Verification is incomplete. Contact clearance support."
        : null;
    const provenance = {
      source: "EMPLOYEE_SEQUENTIAL_VERIFICATION",
      checkedAt: now.toISOString(), outcome: result.status, reason: result.reason,
      ruleVersion: evidenceFingerprint(stage.ruleSnapshot), datasetVersion,
      datasetRecordId: record?.id ?? null,
      datasetUpdatedAt: record?.updatedAt.toISOString() ?? null,
      datasetFingerprint: evidenceFingerprint(record?.values ?? null),
      catalogVersion: stage.ruleSnapshot.catalogVersion,
    };
    const [saved] = await tx.update(s.requestStages).set({
      status, outstandingNote: note, startedAt: now, lastCheckedAt: now,
      clearedAt: status === "CLEARED" ? now : null,
      checkedValue: "checkedValue" in result ? result.checkedValue : null,
      verificationSnapshot: { ...provenance, attempts: [provenance] },
    }).where(eq(s.requestStages.id, stage.id)).returning();
    if (!saved) throw invalidConfig();
    if (status === "OUTSTANDING") {
      await tx.insert(s.clearanceIssues).values({ requestStageId: stage.id,
        status: "OPEN", reason: note ?? "Department action required", openedAt: now });
    }
    await tx.insert(s.auditLogs).values({ actorUserId: null, requestId: caseId,
      action: "EMPLOYEE_SEQUENTIAL_DEPARTMENT_EVALUATED", entityType: "request_stage", entityId: stage.id,
      createdAt: now, details: { ...provenance, departmentId: stage.departmentId,
        stepOrder: stage.stepOrder, previousStatus: sequentialStatus(stage.status), newStatus: sequentialStatus(status) } });
    const index = stages.findIndex(item => item.id === stage.id);
    if (index < 0) throw invalidConfig();
    stages[index] = saved;
    position = sequentialPosition(stages.map(item => ({ ...item, status: sequentialStatus(item.status) })));
  }
  if (position.kind === "INVALID") throw invalidConfig();
  if (position.kind === "COMPLETED") {
    const [openIssue] = await tx.select({ id: s.clearanceIssues.id }).from(s.clearanceIssues)
      .innerJoin(s.requestStages, eq(s.requestStages.id, s.clearanceIssues.requestStageId))
      .where(and(eq(s.requestStages.requestId, caseId), eq(s.clearanceIssues.status, "OPEN"))).limit(1);
    if (openIssue) throw invalidConfig();
  }
  const status = position.kind === "COMPLETED" ? "COMPLETED" : position.kind === "PAUSED" ? "ACTION_REQUIRED" : "IN_PROGRESS";
  if (request.status === status) return request;
  const now = new Date();
  const [saved] = await tx.update(s.clearanceRequests).set({ status, updatedAt: now,
    completedAt: status === "COMPLETED" ? now : null }).where(eq(s.clearanceRequests.id, caseId)).returning();
  if (!saved) throw invalidConfig();
  await tx.insert(s.auditLogs).values({ actorUserId: null, requestId: caseId,
    action: "EMPLOYEE_SEQUENTIAL_REQUEST_STATUS_CHANGED", entityType: "clearance_request", entityId: caseId,
    createdAt: now, details: { previousStatus: request.status, newStatus: status, source: SEQUENTIAL_WORKFLOW } });
  return saved;
}
