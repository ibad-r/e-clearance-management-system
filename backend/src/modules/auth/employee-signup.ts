import { and, eq, isNull, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { z } from "zod";
import { employeeDemoRosterEntry } from "../../db/demo/employee-demo-data";
import { employeeSignupChallenges, employees, users } from "../../db/schema";
import type { StudentMockDatabase } from "../../db/student-mock";
import { takeSignupRateLimit } from "../../db/student-signup-store";
import { createSignupFlow } from "./signup-flow";
import { readSignupDigestKey } from "./student-signup.crypto";
import { signupOtpSchema, signupProofSchema } from "./student-signup.schemas";

const emailSchema = z.string().trim().toLowerCase().max(254)
  .refine(email => employeeDemoRosterEntry(email) !== undefined);
const startSchema = z.strictObject({ email: emailSchema });
const verifySchema = z.strictObject({ email: emailSchema, otp: signupOtpSchema });
const passwordSchema = z.string().min(12).max(128);
const completeSchema = z.strictObject({
  signupProof: signupProofSchema, password: passwordSchema, confirmPassword: passwordSchema,
}).refine(input => input.password === input.confirmPassword);

export function createEmployeeDemoMailer() {
  return {
    async sendOtp(email: string, otp: string) {
      if (!employeeDemoRosterEntry(email) || !signupOtpSchema.safeParse(otp).success) {
        throw new Error("Employee demo delivery is restricted to approved fictional aliases");
      }
      const transport = nodemailer.createTransport({
        host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true,
        logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
      });
      try {
        const result = await transport.sendMail({
          from: "signup@example.invalid", to: email, subject: "E-Clearance Employee demo verification",
          text: `Your Employee demo verification code is ${otp}. It expires in 5 minutes. Do not share this code.`,
        });
        if (result.accepted.length !== 1 || result.rejected.length !== 0) throw new Error("Mail not accepted");
      } finally {
        transport.close();
      }
    },
  };
}

export function createEmployeeSignup(database: StudentMockDatabase) {
  const challenges = employeeSignupChallenges;
  return createSignupFlow<{ email: string; id: string; fullName: string }, z.infer<typeof completeSchema>>({
    namespace: "employee",
    mailer: createEmployeeDemoMailer(),
    digestKey: readSignupDigestKey(process.env.EMPLOYEE_DEMO_SIGNUP_HMAC_KEY ?? "", "EMPLOYEE_DEMO_SIGNUP_HMAC_KEY"),
    startSchema,
    verifySchema,
    completeSchema,
    completedMessage: "Employee signup completed. Sign in with your account.",
    store: {
      transaction: work => database.transaction(tx => work({
        async lockEmail(email) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"employee-signup:" + email}, 0))`);
        },
        async rosterByEmail(email) {
          const entry = employeeDemoRosterEntry(email);
          if (!entry) return null;
          const [profile] = await tx.select().from(employees).where(and(
            eq(employees.id, entry.profile.id),
            eq(employees.categoryId, entry.profile.categoryId),
            eq(employees.employeeNumber, entry.profile.employeeNumber),
            isNull(employees.userId),
          )).for("update");
          return profile ? { email, id: profile.id, fullName: profile.fullName } : null;
        },
        async accountExists(email) {
          const [found] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
          return !!found;
        },
        async challengeByEmail(email) {
          const [row] = await tx.select().from(challenges).where(eq(challenges.email, email));
          return row ?? null;
        },
        async challengeByProofDigest(digest) {
          const [row] = await tx.select().from(challenges).where(eq(challenges.proofDigest, digest));
          return row ?? null;
        },
        async saveChallenge(challenge) {
          await tx.insert(challenges).values(challenge)
            .onConflictDoUpdate({ target: challenges.email, set: challenge });
        },
        takeRateLimit: (...args) => takeSignupRateLimit(tx, ...args),
        async createAccount(roster, _input, passwordHash) {
          const [user] = await tx.insert(users).values({
            email: roster.email, fullName: roster.fullName, passwordHash, role: "EMPLOYEE",
          }).returning({ id: users.id });
          const [linked] = await tx.update(employees).set({ userId: user!.id })
            .where(and(eq(employees.id, roster.id), isNull(employees.userId))).returning({ id: employees.id });
          if (!linked) throw new Error("Employee demo account link failed");
        },
      })),
    },
  });
}

export const employeeSignupSchemas = { start: startSchema, verify: verifySchema, complete: completeSchema };
