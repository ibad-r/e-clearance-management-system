import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as s from "../../db/schema";
import { evaluateRule } from "../verification/rule-evaluator";
import { evidenceFingerprint } from "../verification/verification.policy";
import { EmployeeApiError } from "./employee.errors";
import { resolutionSubmissionSchema, type ResolutionSubmission } from "./employee.schemas";
import type { SequentialConfig } from "./employee.sequential-config";
import { sequentialPosition } from "./employee.sequential-policy";
import { runSequentialVerification, sequentialStatus, SEQUENTIAL_WORKFLOW } from "./employee.sequential-workflow";

type Executor = Pick<NodePgDatabase<typeof s>, "select" | "insert" | "update">;
export function decideResolutionEvidence(config: SequentialConfig | undefined,
  employeeId: string, departmentId: string, reference: string) {
  const record = config?.resolutionEvidence?.find(row => row.employeeId === employeeId
    && row.departmentId === departmentId && row.reference === reference);
  if (!record) return { accepted: false, reason: "EVIDENCE_NOT_RECOGNIZED", ruleVersion: null,
    datasetVersion: null, datasetFingerprint: null } as const;
  const result = evaluateRule(record.rule, record.metrics);
  return { accepted: result.outcome === "PASS",
    reason: result.outcome === "PASS" ? "EVIDENCE_RULE_PASSED" : result.outcome === "FAIL"
      ? "EVIDENCE_RULE_FAILED" : "EVIDENCE_RULE_INCOMPLETE",
    ruleVersion: evidenceFingerprint(record.rule), datasetVersion: record.datasetVersion,
    datasetFingerprint: evidenceFingerprint(record.metrics) } as const;
}

function conflict() {
  return new EmployeeApiError(409, "RESOLUTION_STATE_CONFLICT", "This issue is not awaiting evidence or the submission was already recorded. Refresh the case.");
}

// Caller must supply a transaction. Parent lock prevents concurrent resume and duplicate decisions.
export async function submitSequentialResolution(tx: Executor, employeeId: string, actorId: string,
  issueId: string, rawInput: ResolutionSubmission, config: SequentialConfig | undefined) {
  const input = resolutionSubmissionSchema.parse(rawInput);
  const [target] = await tx.select({ caseId: s.requestStages.requestId }).from(s.clearanceIssues)
    .innerJoin(s.requestStages, eq(s.clearanceIssues.requestStageId, s.requestStages.id))
    .innerJoin(s.clearanceRequests, eq(s.requestStages.requestId, s.clearanceRequests.id))
    .where(and(eq(s.clearanceIssues.id, issueId), eq(s.clearanceRequests.employeeId, employeeId))).limit(1);
  if (!target) throw new EmployeeApiError(404, "NOT_FOUND", "Clearance issue not found");
  const [request] = await tx.select().from(s.clearanceRequests).where(and(
    eq(s.clearanceRequests.id, target.caseId), eq(s.clearanceRequests.employeeId, employeeId))).for("update");
  if (!request || request.status !== "ACTION_REQUIRED" || request.questionnaireSnapshot || request.hrVerifiedAt) throw conflict();
  const stages = await tx.select().from(s.requestStages).where(eq(s.requestStages.requestId, request.id))
    .orderBy(asc(s.requestStages.stepOrder)).for("update");
  if (stages.some(stage => stage.ruleSnapshot.workflow !== SEQUENTIAL_WORKFLOW
    || stage.ruleSnapshot.completeDemoEmployeeId !== employeeId)) throw conflict();
  const position = sequentialPosition(stages.map(stage => ({ ...stage, status: sequentialStatus(stage.status) })));
  if (position.kind !== "PAUSED") throw conflict();
  const stage = stages.find(row => row.stepOrder === position.stage.stepOrder);
  if (!stage) throw conflict();
  const issues = await tx.select().from(s.clearanceIssues).where(and(
    eq(s.clearanceIssues.requestStageId, stage.id), eq(s.clearanceIssues.status, "OPEN"))).for("update");
  const issue = issues[0];
  if (issues.length !== 1 || !issue || issue.id !== issueId) throw conflict();
  const now = new Date(Math.max(Date.now(), issue.openedAt.getTime()));
  const [resolution] = await tx.insert(s.issueResolutions).values({ id: input.submissionId,
    issueId, submittedById: actorId, explanation: input.explanation, submittedAt: now })
    .onConflictDoNothing().returning();
  if (!resolution) throw conflict();
  const result = decideResolutionEvidence(config, employeeId, stage.departmentId, input.evidenceReference);
  const provenance = { source: "EMPLOYEE_SEQUENTIAL_EVIDENCE", resolutionId: resolution.id,
    issueId, checkedAt: now.toISOString(), outcome: result.accepted ? "ACCEPTED" : "REJECTED",
    reason: result.reason, ruleVersion: result.ruleVersion, datasetVersion: result.datasetVersion,
    datasetFingerprint: result.datasetFingerprint, evidenceReferenceFingerprint: evidenceFingerprint(input.evidenceReference) };
  await tx.insert(s.auditLogs).values({ actorUserId: actorId, requestId: request.id,
    action: "EMPLOYEE_EVIDENCE_SUBMITTED", entityType: "issue_resolution", entityId: resolution.id,
    createdAt: now, details: { issueId, departmentId: stage.departmentId,
      evidenceReferenceFingerprint: provenance.evidenceReferenceFingerprint } });
  const note = result.accepted ? null : "Evidence could not be accepted. Submit a valid department evidence reference or contact clearance support.";
  await tx.update(s.requestStages).set({ status: result.accepted ? "CLEARED" : "OUTSTANDING",
    outstandingNote: note, lastCheckedAt: now, clearedAt: result.accepted ? now : null,
    verificationSnapshot: { ...stage.verificationSnapshot, latestResolution: provenance },
  }).where(eq(s.requestStages.id, stage.id));
  if (result.accepted) {
    await tx.update(s.clearanceIssues).set({ status: "RESOLVED", resolvedAt: now })
      .where(eq(s.clearanceIssues.id, issueId));
  } else {
    await tx.update(s.clearanceIssues).set({ reason: note ?? "Evidence rejected" }).where(eq(s.clearanceIssues.id, issueId));
  }
  await tx.insert(s.auditLogs).values({ actorUserId: null, requestId: request.id,
    action: "EMPLOYEE_SEQUENTIAL_EVIDENCE_EVALUATED", entityType: "request_stage", entityId: stage.id,
    createdAt: now, details: { ...provenance, departmentId: stage.departmentId, stepOrder: stage.stepOrder,
      previousStatus: "ACTION_REQUIRED", newStatus: result.accepted ? "CLEARED" : "ACTION_REQUIRED" } });
  const saved = result.accepted ? await runSequentialVerification(tx, request.id) : request;
  return { resolutionId: resolution.id, decision: result.accepted ? "ACCEPTED" as const : "REJECTED" as const, request: saved };
}
