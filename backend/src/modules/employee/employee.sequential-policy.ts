import { evaluateRule } from "../verification/rule-evaluator";
import { pinnedRuleSchema } from "../verification/verification.policy";
import { EmployeeApiError } from "./employee.errors";

export const EMPLOYEE_DEPARTMENT_COUNT = 14;

export interface SequentialMapping {
  departmentId: string;
  stepOrder: number;
  departmentActive: boolean;
  ruleActive: boolean;
  rule: unknown;
}

export type SequentialEvidence =
  | { kind: "PRESENT"; metrics: unknown }
  | { kind: "ABSENT"; datasetVersion: string }
  | { kind: "UNAVAILABLE" };

export function validSequentialRule(rule: unknown): boolean {
  const parsed = pinnedRuleSchema.safeParse(rule);

  if (!parsed.success) return false;

  const result = evaluateRule(rule, {
    [parsed.data.metricKey]: parsed.data.expectedValue,
  });

  return result.outcome !== "INCOMPLETE";
}

export function validateSequentialMappings<T extends SequentialMapping>(
  mappings: readonly T[],
  canonicalIds: readonly string[],
): T[] {
  const ordered = [...mappings].sort(
    (a, b) => a.stepOrder - b.stepOrder,
  );

  if (
    ordered.length !== EMPLOYEE_DEPARTMENT_COUNT ||
    canonicalIds.length !== EMPLOYEE_DEPARTMENT_COUNT ||
    new Set(canonicalIds).size !== EMPLOYEE_DEPARTMENT_COUNT ||
    ordered.some((item, index) =>
      item.stepOrder !== index + 1 ||
      item.departmentId !== canonicalIds[index] ||
      !item.departmentActive ||
      !item.ruleActive ||
      !validSequentialRule(item.rule)
    )
  ) {
    throw new EmployeeApiError(
      503,
      "WORKFLOW_CONFIGURATION_INVALID",
      "Sequential clearance configuration is unavailable",
    );
  }

  return ordered;
}

export function decideSequentialDepartment(
  rule: unknown,
  evidence: SequentialEvidence,
) {
  if (!validSequentialRule(rule)) {
    return {
      status: "INCOMPLETE",
      reason: "RULE_INVALID",
    } as const;
  }

  if (evidence.kind === "UNAVAILABLE") {
    return {
      status: "INCOMPLETE",
      reason: "DATASET_UNAVAILABLE",
    } as const;
  }

  if (evidence.kind === "ABSENT") {
    if (!evidence.datasetVersion.trim()) {
      return {
        status: "INCOMPLETE",
        reason: "DATASET_UNAVAILABLE",
      } as const;
    }

    return {
      status: "NOT_APPLICABLE",
      reason: "NO_RELEVANT_RECORD",
    } as const;
  }

  const result = evaluateRule(rule, evidence.metrics);

  if (result.outcome === "INCOMPLETE") {
    return {
      status: "INCOMPLETE",
      reason: result.reason,
    } as const;
  }

  return {
    status: result.outcome === "PASS"
      ? "CLEARED" as const
      : "ACTION_REQUIRED" as const,
    reason: result.outcome === "PASS"
      ? "RULE_PASSED" as const
      : "RULE_FAILED" as const,
    checkedValue: result.checkedValue,
  };
}

export interface SequentialStage {
  departmentId: string;
  stepOrder: number;
  status: string;
}

export function sequentialPosition(
  stages: readonly SequentialStage[],
) {
  const ordered = [...stages].sort(
    (a, b) => a.stepOrder - b.stepOrder,
  );

  if (
    ordered.length !== EMPLOYEE_DEPARTMENT_COUNT ||
    new Set(ordered.map(s => s.departmentId)).size !==
      EMPLOYEE_DEPARTMENT_COUNT ||
    ordered.some((s, i) => s.stepOrder !== i + 1)
  ) {
    return { kind: "INVALID" } as const;
  }

  const first = ordered.findIndex(
    s => !["CLEARED", "NOT_APPLICABLE"].includes(s.status),
  );

  if (first === -1) {
    return { kind: "COMPLETED" } as const;
  }

  if (ordered.slice(first + 1).some(s => s.status !== "LOCKED")) {
    return { kind: "INVALID" } as const;
  }

  const stage = ordered[first];

  if (!stage) {
    return { kind: "INVALID" } as const;
  }

  if (stage.status === "ACTION_REQUIRED") {
    return { kind: "PAUSED", stage } as const;
  }

  if (["LOCKED", "CHECKING", "RECHECKING"].includes(stage.status)) {
    return { kind: "NEXT", stage } as const;
  }

  return { kind: "INVALID" } as const;
}
