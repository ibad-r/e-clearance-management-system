import { StudentApiError } from "./student.errors";
import type { DepartmentCode } from "./student.types";
import type { SequentialInput } from "./student.sequential";

import type { StudentMockTransaction } from "../../db/student-mock";

export interface MockStudentData {
  coverage?: { departmentCode: DepartmentCode; version: number; updatedAt: Date }[];
  library: { pendingReturn: boolean; unpaidFineAmount: number } | null;
  feeDues: { outstandingAmount: number } | null;
  studentService: { openHold: boolean } | null;
  laboratory: { required: boolean; pendingItemReturn: boolean } | null;
  coordination: { requiredDocumentMissing: boolean } | null;
}

// undefined = no dataset found for this SAP ID
export type MockDataProvider = (sapId: string, tx: StudentMockTransaction) =>
  MockStudentData | undefined | Promise<MockStudentData | undefined>;

export function departmentEvidence(data: MockStudentData, code: DepartmentCode) {
  const row = data.coverage?.find(item => item.departmentCode === code);
  return row ? { evidenceVersion: row.version, evidenceUpdatedAt: row.updatedAt.toISOString() } : {};
}

function unavailable(): StudentApiError {
  return new StudentApiError(503, "STUDENT_DATA_UNAVAILABLE", "Clearance data is not ready. Please try again later");
}

export function buildSequentialInputs(data: MockStudentData | undefined): SequentialInput[] {
  if (!data || !data.library || !data.feeDues || !data.studentService || !data.laboratory || !data.coordination) {
    throw unavailable();
  }
  const lab = data.laboratory;
  return [
    { departmentCode: "LIBRARY", required: true,
      outcome: data.library.pendingReturn || data.library.unpaidFineAmount > 0 ? "FAIL" : "PASS" },
    { departmentCode: "FEE_DUES", required: true,
      outcome: data.feeDues.outstandingAmount > 0 ? "FAIL" : "PASS" },
    { departmentCode: "STUDENT_SERVICE", required: true,
      outcome: data.studentService.openHold ? "FAIL" : "PASS" },
    { departmentCode: "LABORATORY", required: lab.required,
      outcome: lab.pendingItemReturn ? "FAIL" : "PASS" },
    { departmentCode: "COORDINATION_OFFICE", required: true,
      outcome: data.coordination.requiredDocumentMissing ? "FAIL" : "PASS" },
  ];
}

// Student-safe text aligned with the Riphah University Clearance Form (RIPHAH/SSD/OFD/Clearance form/2022).
export function studentSafeReason(code: DepartmentCode, data: MockStudentData): string | null {
  switch (code) {
    case "LIBRARY":
      if (data.library?.pendingReturn) return "Pending Library clearance: return issued library books/items.";
      if ((data.library?.unpaidFineAmount ?? 0) > 0) return "Pending Library clearance: settle unpaid library fine.";
      return null;
    case "FEE_DUES":
      return (data.feeDues?.outstandingAmount ?? 0) > 0
        ? "Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office." : null;
    case "STUDENT_SERVICE":
      return data.studentService?.openHold
        ? "Pending Student Service Department (SSD) clearance: resolve open student service hold or record requirement." : null;
    case "LABORATORY":
      return data.laboratory?.required && data.laboratory.pendingItemReturn
        ? "Pending Laboratory clearance: return assigned lab equipment or kit." : null;
    case "COORDINATION_OFFICE":
      return data.coordination?.requiredDocumentMissing
        ? "Pending Coordination Office clearance: submit required clearance documents at the Coordination Office." : null;
  }
}
