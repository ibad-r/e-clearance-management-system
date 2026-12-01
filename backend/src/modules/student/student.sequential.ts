import { StudentApiError } from "./student.errors";
import type { DepartmentCode } from "./student.types";

export const SEQUENTIAL_WORKFLOW = "SEQUENTIAL_MOCK_V1";

export const SEQUENTIAL_ORDER: readonly DepartmentCode[] = [
  "LIBRARY", "FEE_DUES", "STUDENT_SERVICE", "LABORATORY", "COORDINATION_OFFICE",
];

export type CheckOutcome = "PASS" | "FAIL" | "INCOMPLETE";
export type SequentialStatus = "CLEARED" | "ACTION_REQUIRED" | "WAITING" | "NOT_REQUIRED";

export interface SequentialInput {
  departmentCode: DepartmentCode;
  required: boolean;        // false = not required (e.g. Lab exempt)
  outcome?: CheckOutcome;   // result of checking this department's data
}

export interface SequentialResult {
  statuses: Record<DepartmentCode, SequentialStatus>;
  blockingDepartment: DepartmentCode | null;
  complete: boolean;
}

export function evaluateSequential(inputs: readonly SequentialInput[]): SequentialResult {
  const statuses = {} as Record<DepartmentCode, SequentialStatus>;
  let blocking: DepartmentCode | null = null;

  for (const code of SEQUENTIAL_ORDER) {
    const item = inputs.find((i) => i.departmentCode === code);
    if (!item) {
      throw new StudentApiError(503, "STUDENT_CONFIGURATION_INVALID", "Student clearance configuration needs administrator attention");
    }
    if (!item.required) { statuses[code] = "NOT_REQUIRED"; continue; }
    if (blocking) { statuses[code] = "WAITING"; continue; }
    if (item.outcome === undefined || item.outcome === "INCOMPLETE") {
      throw new StudentApiError(503, "STUDENT_DATA_UNAVAILABLE", "Clearance data is not ready. Please try again later");
    }
    if (item.outcome === "FAIL") { statuses[code] = "ACTION_REQUIRED"; blocking = code; }
    else statuses[code] = "CLEARED";
  }
  return { statuses, blockingDepartment: blocking, complete: blocking === null };
}