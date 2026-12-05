import argon2 from "argon2";
import { eq, or } from "drizzle-orm";
import { SafeDiagnosticError } from "../../utils/safe-error";
import * as s from "../schema";
import { lockMockStudent, mockDepartmentCodes, type StudentMockDatabase, type StudentMockTransaction } from "../student-mock";
import { insertStudentAccount } from "../student-signup-store";
import { chooseMockHolds, fixturePrograms, makeMockEvidence, studentFixtures } from "./student-fixtures";
import type { RosterStudent, SeedPolicy } from "./student-roster";

type Program = typeof s.mockPrograms.$inferInsert;
type RosterInsert = typeof s.mockStudents.$inferInsert;
type MockEvidence = ReturnType<typeof makeMockEvidence>;

async function seedPrograms(database: StudentMockDatabase, programs: readonly Program[]) {
  await database.transaction(async (tx) => {
    for (const program of programs) {
      await tx.insert(s.mockPrograms).values(program).onConflictDoNothing();
      const [saved] = await tx.select().from(s.mockPrograms).where(eq(s.mockPrograms.code, program.code));
      if (!saved || saved.name !== program.name || saved.requiresLab !== program.requiresLab
        || JSON.stringify(saved.requiredDocuments) !== JSON.stringify(program.requiredDocuments)) {
        throw new SafeDiagnosticError("A Student program policy conflicts with an existing program");
      }
    }
  });
}

export async function writeMockEvidence(tx: StudentMockTransaction, sapId: string, evidence: MockEvidence) {
  await tx.insert(s.mockDepartmentRecords).values(mockDepartmentCodes.map((departmentCode) => ({
    sapId, departmentCode,
  })));
  await tx.insert(s.mockLibraryLoans).values(evidence.loans);
  await tx.insert(s.mockFeeChallans).values(evidence.challans);
  await tx.insert(s.mockServiceHolds).values(evidence.holds);
  if (evidence.labItems.length) await tx.insert(s.mockLabIssues).values(evidence.labItems);
  if (evidence.documents.length) await tx.insert(s.mockCoordinationDocs).values(evidence.documents);
}

async function seedStudent(tx: StudentMockTransaction, record: RosterInsert, evidence?: MockEvidence) {
  await lockMockStudent(tx, record.sapId);
  const [existing] = await tx.select().from(s.mockStudents).where(eq(s.mockStudents.sapId, record.sapId)).for("update");
  if (!existing) {
    await tx.insert(s.mockStudents).values(record);
    if (evidence) await writeMockEvidence(tx, record.sapId, evidence);
    return "inserted" as const;
  }
  if (existing.email !== record.email || existing.fullName !== record.fullName
    || existing.fixtureScenario !== (record.fixtureScenario ?? null)
    || (existing.programCode !== null && record.programCode && existing.programCode !== record.programCode)) {
    throw new SafeDiagnosticError("A Student roster entry conflicts with a saved roster record");
  }
  const fields = ["registrationNumber", "fatherName", "semester"] as const;
  for (const field of fields) {
    if (existing[field] !== null && record[field] && existing[field] !== record[field]) {
      throw new SafeDiagnosticError("A Student profile field conflicts with a saved roster record");
    }
  }
  const resolvesUnknownProgram = existing.programCode === null && !!record.programCode && !!evidence;
  const supplement = {
    registrationNumber: existing.registrationNumber ?? record.registrationNumber ?? null,
    fatherName: existing.fatherName ?? record.fatherName ?? null,
    semester: existing.semester ?? record.semester ?? null,
  };
  if (resolvesUnknownProgram || fields.some((field) => existing[field] !== supplement[field])) {
    await tx.update(s.mockStudents).set({
      ...supplement,
      ...(resolvesUnknownProgram ? { programCode: record.programCode, eligible: true } : {}),
    }).where(eq(s.mockStudents.sapId, record.sapId));
  }
  if (resolvesUnknownProgram) await writeMockEvidence(tx, record.sapId, evidence);
  return resolvesUnknownProgram ? "initialized" as const : "existing" as const;
}

export async function seedPrivateStudentRoster(database: StudentMockDatabase, rows: RosterStudent[], policy: SeedPolicy) {
  await seedPrograms(database, policy.programs);
  const programs = new Map(policy.programs.map((program) => [program.code, program]));
  const summary = { inserted: 0, initialized: 0, existing: 0, programReview: 0, profileReview: 0 };
  for (const [index, record] of rows.entries()) {
    const program = record.programCode === null ? undefined : programs.get(record.programCode);
    if (!program) summary.programReview++;
    if (!record.registrationNumber || !record.fatherName || !record.semester) summary.profileReview++;
    try {
      const evidence = program ? makeMockEvidence(record.sapId, program, chooseMockHolds(record.sapId, program, policy.weights)) : undefined;
      const result = await database.transaction((tx) => seedStudent(tx, { ...record, eligible: !!program }, evidence));
      summary[result]++;
    } catch (cause) {
      throw new SafeDiagnosticError(`Student roster import stopped at data row ${index + 1}; completed rows are safe to rerun`, { cause });
    }
  }
  return summary;
}

export async function seedFixedStudents(database: StudentMockDatabase, password: string) {
  if (password.length < 12 || password.length > 128) {
    throw new SafeDiagnosticError("Use a demo-only STUDENT_DEMO_PASSWORD with 12 to 128 characters");
  }
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  await seedPrograms(database, fixturePrograms);
  for (const fixture of studentFixtures) {
    await database.transaction(async (tx) => {
      const { sapId, fullName, email, program, registrationNumber, fatherName, semester, scenario, holds, variant } = fixture;
      await seedStudent(tx, {
        sapId, fullName, email, programCode: program.code, registrationNumber, fatherName,
        semester, eligible: true, fixtureScenario: scenario,
      }, makeMockEvidence(sapId, program, holds, variant));
      const [account] = await tx.select({
        email: s.users.email, role: s.users.role, sapId: s.studentProfiles.sapId, active: s.users.isActive,
      }).from(s.users).leftJoin(s.studentProfiles, eq(s.users.id, s.studentProfiles.userId))
        .where(or(eq(s.users.email, email), eq(s.studentProfiles.sapId, sapId))).limit(1);
      if (!account) {
        await insertStudentAccount(tx, {
          sapId, email, fullName, registrationNumber, fatherName, semester, program: program.name, passwordHash,
        });
      } else if (account.email !== email || account.sapId !== sapId || account.role !== "STUDENT" || !account.active) {
        throw new SafeDiagnosticError("A fictional fixture conflicts with an existing application account");
      }
    });
  }
  return studentFixtures.map(({ scenario, sapId, email }) => ({ scenario, sapId, email }));
}
