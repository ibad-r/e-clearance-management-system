import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { SafeDiagnosticError } from "../../utils/safe-error";
import * as s from "../schema";
import { lockMockStudent, type MockDepartment, type StudentMockDatabase } from "../student-mock";
import { makeMockEvidence, studentFixtures } from "./student-fixtures";
import { writeMockEvidence } from "./seed-students";

const operations = {
  "return-book": "LIBRARY",
  "pay-fine": "LIBRARY",
  "pay-fee": "FEE_DUES",
  "resolve-hold": "STUDENT_SERVICE",
  "return-lab-item": "LABORATORY",
  "submit-document": "COORDINATION_OFFICE",
} satisfies Record<string, MockDepartment>;
type Operation = keyof typeof operations;

export function isStudentDemoOperation(value: string): value is Operation {
  return Object.hasOwn(operations, value);
}

export async function resolveStudentMockIssue(
  database: StudentMockDatabase, sapId: string, operation: Operation, reference: string, at = new Date(),
) {
  return database.transaction(async (tx) => {
    await lockMockStudent(tx, sapId);
    const [student] = await tx.select({ eligible: s.mockStudents.eligible }).from(s.mockStudents)
      .where(eq(s.mockStudents.sapId, sapId)).for("update");
    const department = operations[operation];
    const coverage = and(eq(s.mockDepartmentRecords.sapId, sapId), eq(s.mockDepartmentRecords.departmentCode, department));
    const [record] = await tx.select({ sapId: s.mockDepartmentRecords.sapId }).from(s.mockDepartmentRecords).where(coverage);
    if (!student?.eligible || !record) throw new SafeDiagnosticError("Student department coverage is unavailable");

    const library = and(eq(s.mockLibraryLoans.sapId, sapId), eq(s.mockLibraryLoans.reference, reference));
    const fee = and(eq(s.mockFeeChallans.sapId, sapId), eq(s.mockFeeChallans.reference, reference));
    const service = and(eq(s.mockServiceHolds.sapId, sapId), eq(s.mockServiceHolds.reference, reference));
    const lab = and(eq(s.mockLabIssues.sapId, sapId), eq(s.mockLabIssues.reference, reference));
    const doc = and(eq(s.mockCoordinationDocs.sapId, sapId), eq(s.mockCoordinationDocs.documentType, reference));
    // Each predicate makes a repeat of the same operation a no-op.
    const updates = {
      "return-book": () => tx.update(s.mockLibraryLoans).set({ returnedAt: at })
        .where(and(library, isNull(s.mockLibraryLoans.returnedAt))),
      "pay-fine": () => tx.update(s.mockLibraryLoans).set({ finePaidAt: at })
        .where(and(library, isNull(s.mockLibraryLoans.finePaidAt), gt(s.mockLibraryLoans.finePkr, 0))),
      "pay-fee": () => tx.update(s.mockFeeChallans).set({ paidPkr: sql`${s.mockFeeChallans.amountPkr}` })
        .where(and(fee, lt(s.mockFeeChallans.paidPkr, s.mockFeeChallans.amountPkr))),
      "resolve-hold": () => tx.update(s.mockServiceHolds).set({ resolvedAt: at })
        .where(and(service, isNull(s.mockServiceHolds.resolvedAt))),
      "return-lab-item": () => tx.update(s.mockLabIssues).set({ returnedAt: at })
        .where(and(lab, isNull(s.mockLabIssues.returnedAt))),
      "submit-document": () => tx.update(s.mockCoordinationDocs).set({ submittedAt: at })
        .where(and(doc, isNull(s.mockCoordinationDocs.submittedAt))),
    };
    const result = await updates[operation]();
    const changed = result.rowCount === 1;
    if (changed) {
      await tx.update(s.mockDepartmentRecords).set({
        version: sql`${s.mockDepartmentRecords.version} + 1`, updatedAt: at,
      }).where(coverage);
    }
    return { department, changed };
  });
}

export async function resetFixedStudent(database: StudentMockDatabase, sapId: string) {
  const fixture = studentFixtures.find((row) => row.sapId === sapId);
  if (!fixture) throw new SafeDiagnosticError("Reset requires a known fictional Student scenario");
  return database.transaction(async (tx) => {
    await lockMockStudent(tx, sapId);
    const [account] = await tx.select({ profileId: s.studentProfiles.id, email: s.users.email, role: s.users.role })
      .from(s.studentProfiles).innerJoin(s.users, eq(s.studentProfiles.userId, s.users.id))
      .where(eq(s.studentProfiles.sapId, sapId)).for("update", { of: s.studentProfiles });
    const [roster] = await tx.select().from(s.mockStudents).where(eq(s.mockStudents.sapId, sapId)).for("update");
    if (roster?.fixtureScenario !== fixture.scenario || roster.email !== fixture.email
      || !account || account.email !== fixture.email || account.role !== "STUDENT") {
      throw new SafeDiagnosticError("Fictional Student roster and login are required for reset");
    }
    const requests = tx.select({ id: s.studentRequests.id }).from(s.studentRequests)
      .where(eq(s.studentRequests.studentProfileId, account.profileId));
    await tx.delete(s.studentRequestDepartments).where(inArray(s.studentRequestDepartments.requestId, requests));
    await tx.delete(s.studentRequests).where(eq(s.studentRequests.studentProfileId, account.profileId));
    await tx.delete(s.studentSignupChallenges).where(eq(s.studentSignupChallenges.sapId, sapId));
    await tx.delete(s.mockLibraryLoans).where(eq(s.mockLibraryLoans.sapId, sapId));
    await tx.delete(s.mockFeeChallans).where(eq(s.mockFeeChallans.sapId, sapId));
    await tx.delete(s.mockServiceHolds).where(eq(s.mockServiceHolds.sapId, sapId));
    await tx.delete(s.mockLabIssues).where(eq(s.mockLabIssues.sapId, sapId));
    await tx.delete(s.mockCoordinationDocs).where(eq(s.mockCoordinationDocs.sapId, sapId));
    await tx.delete(s.mockDepartmentRecords).where(eq(s.mockDepartmentRecords.sapId, sapId));
    await writeMockEvidence(tx, sapId, makeMockEvidence(sapId, fixture.program, fixture.holds, fixture.variant));
    return { scenario: fixture.scenario, reset: true };
  });
}
