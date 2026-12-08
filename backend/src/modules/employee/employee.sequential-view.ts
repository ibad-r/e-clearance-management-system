import { sequentialPosition } from "./employee.sequential-policy";
import { SEQUENTIAL_WORKFLOW, sequentialStatus } from "./employee.sequential-workflow";
import type { EmployeeStage } from "./employee.types";

type Stage = {
  departmentId: string;
  stepOrder: number;
  status: string;
  ruleSnapshot: Record<string, unknown>;
  verificationSnapshot: Record<string, unknown> | null;
  lastCheckedAt: Date | null;
};
type Request = {
  employeeId: string;
  status: string;
  submittedAt: Date | null;
  completedAt: Date | null;
};

export function publicStageStatus(status: EmployeeStage["status"], sequential: boolean): EmployeeStage["status"] {
  if (!sequential) return status;
  if (status === "OUTSTANDING") return "ACTION_REQUIRED";
  if (status === "SKIPPED") return "NOT_APPLICABLE";
  if (status === "LOCKED") return "WAITING";
  return status;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validResolvedDecision(stage: Stage): boolean {
  const snapshot = stage.verificationSnapshot;
  if (!stage.lastCheckedAt || !snapshot || snapshot.source !== "EMPLOYEE_SEQUENTIAL_VERIFICATION"
    || typeof snapshot.ruleVersion !== "string" || !snapshot.ruleVersion
    || typeof snapshot.datasetVersion !== "string" || !snapshot.datasetVersion) return false;
  if (stage.status === "SKIPPED") {
    return snapshot.outcome === "NOT_APPLICABLE" && snapshot.reason === "NO_RELEVANT_RECORD";
  }
  if (stage.status !== "CLEARED") return false;
  if (snapshot.outcome === "CLEARED") return true;
  const resolution = snapshot.latestResolution;
  return snapshot.outcome === "ACTION_REQUIRED" && isObject(resolution)
    && resolution.source === "EMPLOYEE_SEQUENTIAL_EVIDENCE" && resolution.outcome === "ACCEPTED"
    && typeof resolution.ruleVersion === "string" && !!resolution.ruleVersion
    && typeof resolution.datasetVersion === "string" && !!resolution.datasetVersion;
}

// Read-only projection; never evaluates a rule or issues a certificate.
// Historical cases retain their old stage enum meanings and do not gain new eligibility.
export function sequentialCaseFields(request: Request, stages: readonly Stage[], hasOpenIssue: boolean, hasApproval: boolean) {
  if (!stages.some(stage => stage.ruleSnapshot.workflow === SEQUENTIAL_WORKFLOW)) return undefined;
  const rosterValid = stages.every(stage => stage.ruleSnapshot.workflow === SEQUENTIAL_WORKFLOW
    && stage.ruleSnapshot.completeDemoEmployeeId === request.employeeId);
  const position = rosterValid ? sequentialPosition(stages.map(stage => ({
    ...stage, status: sequentialStatus(stage.status),
  }))) : { kind: "INVALID" as const };
  const certificateEligible = request.status === "COMPLETED" && request.submittedAt !== null
    && request.completedAt !== null && request.completedAt >= request.submittedAt
    && position.kind === "COMPLETED" && !hasOpenIssue && !hasApproval
    && stages.every(validResolvedDecision);
  return {
    workflow: SEQUENTIAL_WORKFLOW,
    currentDepartmentId: position.kind === "NEXT" || position.kind === "PAUSED" ? position.stage.departmentId : null,
    certificateEligible,
  } as const;
}
