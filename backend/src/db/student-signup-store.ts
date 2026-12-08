import { eq, exists, sql } from "drizzle-orm";
import { studentProfiles, studentSignupChallenges, studentSignupRateLimits, users } from "./schema";
import { readMockRoster, type StudentMockDatabase, type StudentMockTransaction } from "./student-mock";

type SignupChallenge = typeof studentSignupChallenges.$inferSelect;

export interface StudentAccountInsert {
  email: string;
  sapId: string;
  fullName: string;
  program: string;
  registrationNumber: string;
  fatherName: string;
  semester: string;
  passwordHash: string;
}

export async function insertStudentAccount(tx: StudentMockTransaction, account: StudentAccountInsert) {
  const [user] = await tx.insert(users).values({
    email: account.email, fullName: account.fullName, passwordHash: account.passwordHash, role: "STUDENT",
  }).returning({ id: users.id });
  const [profile] = await tx.insert(studentProfiles).values({
    userId: user!.id, sapId: account.sapId, registrationNumber: account.registrationNumber,
    fatherName: account.fatherName, program: account.program, semester: account.semester,
  }).returning({ id: studentProfiles.id });
  return profile!.id;
}

function signupTransaction(tx: StudentMockTransaction) {
  const challenges = studentSignupChallenges;
  return {
    async lockEmail(email: string): Promise<void> {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"student-signup:" + email}, 0))`);
    },
    async rosterByEmail(email: string) {
      const row = await readMockRoster(tx, { email });
      if (!row || row.programCode === null || row.programName === null) return null;
      const { sapId, fullName, programCode, programName, eligible, ready, registrationNumber, fatherName, semester } = row;
      return { email: row.email, sapId, fullName, programCode, programName, eligible, ready, registrationNumber, fatherName, semester };
    },
    async accountExists(email: string, sapId: string): Promise<boolean> {
      const emailFound = exists(tx.select({ id: users.id }).from(users).where(eq(users.email, email)));
      const sapFound = exists(tx.select({ id: studentProfiles.id }).from(studentProfiles).where(eq(studentProfiles.sapId, sapId)));
      const result = await tx.execute<{ found: boolean }>(sql`select (${emailFound} or ${sapFound}) as found`);
      return result.rows[0]!.found;
    },
    async challengeByEmail(email: string) {
      const [row] = await tx.select().from(challenges).where(eq(challenges.email, email));
      return row ?? null;
    },
    async challengeByProofDigest(digest: string) {
      const [row] = await tx.select().from(challenges).where(eq(challenges.proofDigest, digest));
      return row ?? null;
    },
    async saveChallenge(challenge: SignupChallenge): Promise<void> {
      await tx.insert(challenges).values(challenge).onConflictDoUpdate({ target: challenges.email, set: challenge });
    },
    takeRateLimit: (key: string, now: number, windowMs: number, maximum: number) => takeSignupRateLimit(tx, key, now, windowMs, maximum),
    async createStudent(account: StudentAccountInsert): Promise<void> {
      await insertStudentAccount(tx, account);
    },
  };
}

// Structurally implements PR #43's SignupStore while that branch is in review.
export function createPostgresStudentSignupStore(database: StudentMockDatabase) {
  return {
    transaction<T>(work: (tx: ReturnType<typeof signupTransaction>) => Promise<T>): Promise<T> {
      return database.transaction((tx) => work(signupTransaction(tx)));
    },
  };
}

export async function takeSignupRateLimit(tx: StudentMockTransaction, key: string, now: number, windowMs: number, maximum: number): Promise<boolean> {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(windowMs) || windowMs < 1
    || !Number.isSafeInteger(now + windowMs) || !Number.isSafeInteger(maximum) || maximum < 1) {
    throw new Error("Invalid signup rate limit policy");
  }
  const rate = studentSignupRateLimits;
  const expiresAt = now + windowMs;
  const expired = sql`${rate.expiresAt} <= ${now}`;
  const rows = await tx.insert(rate).values({ key, expiresAt, attempts: 1 }).onConflictDoUpdate({
    target: rate.key,
    set: {
      expiresAt: sql`case when ${expired} then ${expiresAt} else ${rate.expiresAt} end`,
      attempts: sql`case when ${expired} then 1 else ${rate.attempts} + 1 end`,
    },
    setWhere: sql`${expired} or ${rate.attempts} < ${maximum}`,
  }).returning({ key: rate.key });
  return rows.length === 1;
}
