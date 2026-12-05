import { createHash } from "node:crypto";
import type { mockPrograms } from "../schema";
import { mockDepartmentCodes, type MockDepartment } from "../student-mock";

type Program = typeof mockPrograms.$inferInsert;

export const fixturePrograms: Program[] = [
  { code: "DEMO39-LAB", name: "Fictional Lab Program", requiresLab: true, requiredDocuments: ["EXIT_FORM", "ID_RETURN_FORM"] },
  { code: "DEMO39-EXEMPT", name: "Fictional Lab Exempt Program", requiresLab: false, requiredDocuments: ["EXIT_FORM", "ID_RETURN_FORM"] },
];

const fixtureCases: readonly { scenario: string; holds: readonly MockDepartment[]; variant?: "fine" | "partial" | "exempt" }[] = [
  { scenario: "all-clear", holds: [] },
  { scenario: "library-hold", holds: ["LIBRARY"] },
  { scenario: "fee-hold", holds: ["FEE_DUES"] },
  { scenario: "student-service-hold", holds: ["STUDENT_SERVICE"] },
  { scenario: "lab-hold", holds: ["LABORATORY"] },
  { scenario: "coordination-hold", holds: ["COORDINATION_OFFICE"] },
  { scenario: "library-and-lab", holds: ["LIBRARY", "LABORATORY"] },
  { scenario: "all-holds", holds: mockDepartmentCodes },
  { scenario: "lab-exempt", holds: [], variant: "exempt" },
  { scenario: "unpaid-library-fine", holds: ["LIBRARY"], variant: "fine" },
  { scenario: "partial-fee", holds: ["FEE_DUES"], variant: "partial" },
];

export const studentFixtures = fixtureCases.map((fixture, i) => {
  const sapId = String(99039001 + i);
  const program = fixturePrograms[fixture.variant === "exempt" ? 1 : 0]!;
  return {
    ...fixture, program, sapId, email: `${sapId}@student-demo.invalid`,
    fullName: `Fictional Student ${i + 1}`, registrationNumber: `DEMO39-${i + 1}`,
    fatherName: "Fictional Test Parent", semester: "8",
  };
});

function score(sapId: string, salt: string): number {
  return createHash("sha256").update(`student-demo-v1:${salt}:${sapId}`).digest().readUInt32BE();
}

export function chooseMockHolds(sapId: string, program: Program, weights: readonly number[]): MockDepartment[] {
  const applicable = mockDepartmentCodes.filter((code) =>
    (code !== "LABORATORY" || program.requiresLab)
    && (code !== "COORDINATION_OFFICE" || program.requiredDocuments.length > 0));
  let draw = score(sapId, "hold-count") % 100;
  let count = 0;
  for (const weight of weights) {
    if (draw < weight) break;
    draw -= weight;
    count++;
  }
  if (count === 3) count += score(sapId, "hold-count-extra") % (applicable.length - 2);
  return applicable.sort((a, b) => score(sapId, a) - score(sapId, b)).slice(0, count);
}

export function makeMockEvidence(
  sapId: string, program: Program, holds: readonly MockDepartment[], variant?: "fine" | "partial" | "exempt",
) {
  const dueDate = "2025-11-15";
  const cleared = new Date("2025-11-14T07:00:00Z");
  const libraryHold = holds.includes("LIBRARY");
  const fineOnly = variant === "fine";
  const coordinationHold = holds.includes("COORDINATION_OFFICE");
  // Fixed scenarios use known amounts; synthetic roster cases vary by SAP ID.
  const outstanding = variant === "partial" ? 2500 : 1000 + score(sapId, "balance") % 24001;
  return {
    loans: [{
      sapId, reference: "BOOK-01", bookTitle: "Fictional Library Book", dueDate,
      returnedAt: libraryHold && !fineOnly ? null : cleared,
      finePkr: fineOnly ? 400 : 0,
    }],
    challans: [{
      sapId, reference: "FEE-01", amountPkr: 45_000, dueDate,
      paidPkr: holds.includes("FEE_DUES") ? 45_000 - outstanding : 45_000,
    }],
    holds: [{
      sapId, reference: "SERVICE-01", reason: "Fictional service requirement",
      resolvedAt: holds.includes("STUDENT_SERVICE") ? null : cleared,
    }],
    labItems: program.requiresLab ? [{
      sapId, reference: "LAB-01", itemName: "Fictional lab kit",
      returnedAt: holds.includes("LABORATORY") ? null : cleared,
    }] : [],
    documents: program.requiredDocuments.map((documentType, i) => ({
      sapId, documentType, submittedAt: coordinationHold && i === 0 ? null : cleared,
    })),
  };
}
