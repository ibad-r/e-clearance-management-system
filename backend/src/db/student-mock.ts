import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

export type StudentMockDatabase = Pick<NodePgDatabase<typeof schema>, "transaction">;
export type StudentMockTransaction = Parameters<Parameters<StudentMockDatabase["transaction"]>[0]>[0];
export type MockDepartment = typeof schema.studentDepartmentCodeEnum.enumValues[number];
export const mockDepartmentCodes = schema.studentDepartmentCodeEnum.enumValues;

const pkDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" });

export async function lockMockStudent(tx: StudentMockTransaction, sapId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"uni_mock:" + sapId}, 0))`);
}

export async function readMockRoster(
  tx: StudentMockTransaction, key: { email: string } | { sapId: string },
) {
  const s = schema.mockStudents;
  const p = schema.mockPrograms;
  const [row] = await tx.select().from(s)
    .where("email" in key ? eq(s.email, key.email) : eq(s.sapId, key.sapId))
    .for("share");
  if (!row) return undefined;

  const program = row.programCode === null ? [] : await tx.select().from(p).where(eq(p.code, row.programCode)).for("share");
  const coverage = await tx.select({
    departmentCode: schema.mockDepartmentRecords.departmentCode,
    version: schema.mockDepartmentRecords.version,
    updatedAt: schema.mockDepartmentRecords.updatedAt,
  }).from(schema.mockDepartmentRecords).where(eq(schema.mockDepartmentRecords.sapId, row.sapId));
  const ready = program.length === 1 && coverage.length === mockDepartmentCodes.length;
  return { ...row, coverage, ready, programName: program[0]?.name ?? null,
    requiresLab: program[0]?.requiresLab ?? null, requiredDocuments: program[0]?.requiredDocuments ?? null };
}

// Matches PR #42's five aggregates. Coverage distinguishes zero activity from a
// missing dataset. The caller supplies the same transaction as the workflow.
export async function readStudentMockData(tx: StudentMockTransaction, sapId: string, at = new Date()) {
  const row = await readMockRoster(tx, { sapId });
  if (!row?.eligible || !row.ready || row.requiresLab === null || !row.requiredDocuments) return undefined;

  const library = await tx.select().from(schema.mockLibraryLoans).where(eq(schema.mockLibraryLoans.sapId, sapId));
  const fees = await tx.select().from(schema.mockFeeChallans).where(eq(schema.mockFeeChallans.sapId, sapId));
  const service = await tx.select().from(schema.mockServiceHolds).where(eq(schema.mockServiceHolds.sapId, sapId));
  const lab = await tx.select().from(schema.mockLabIssues).where(eq(schema.mockLabIssues.sapId, sapId));
  const docs = row.requiredDocuments.length > 0
    ? await tx.select().from(schema.mockCoordinationDocs).where(eq(schema.mockCoordinationDocs.sapId, sapId))
    : [];
  const submitted = new Set(docs.filter(({ submittedAt }) => submittedAt !== null).map(({ documentType }) => documentType));
  const today = pkDate.format(at);

  return {
    library: {
      pendingReturn: library.some(({ returnedAt }) => returnedAt === null),
      unpaidFineAmount: library.reduce((total, loan) => total + (loan.finePaidAt === null ? loan.finePkr : 0), 0),
    },
    feeDues: {
      outstandingAmount: fees.reduce((total, fee) => total + (fee.dueDate <= today ? fee.amountPkr - fee.paidPkr : 0), 0),
    },
    studentService: { openHold: service.some(({ resolvedAt }) => resolvedAt === null) },
    laboratory: { required: row.requiresLab, pendingItemReturn: lab.some(({ returnedAt }) => returnedAt === null) },
    coordination: { requiredDocumentMissing: row.requiredDocuments.some((type) => !submitted.has(type)) },
    coverage: row.coverage,
  };
}
