import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { mockStudents } from "./student-mock";

const millis = (name: string) => bigint(name, { mode: "number" });

export const studentSignupChallenges = pgTable("student_signup_challenges", {
  email: text("email").primaryKey(),
  id: uuid("id").notNull().unique(),
  sapId: text("sap_id").notNull(),
  otpDigest: text("otp_digest").notNull(),
  otpExpiresAt: millis("otp_expires_at").notNull(),
  failedAttempts: integer("failed_attempts").notNull(),
  sendsInWindow: integer("sends_in_window").notNull(),
  sendWindowStartedAt: millis("send_window_started_at").notNull(),
  lastSentAt: millis("last_sent_at").notNull(),
  proofDigest: text("proof_digest").unique(),
  proofExpiresAt: millis("proof_expires_at"),
  verifiedAt: millis("verified_at"),
  consumedAt: millis("consumed_at"),
}, (t) => [
  foreignKey({
    name: "student_signup_challenges_roster_fk",
    columns: [t.sapId, t.email],
    foreignColumns: [mockStudents.sapId, mockStudents.email],
  }),
  index("student_signup_challenges_sap_idx").on(t.sapId),
  check("student_signup_challenges_otp_check", sql`${t.otpDigest} ~ '^[a-f0-9]{64}$'
    and ${t.failedAttempts} >= 0 and ${t.sendsInWindow} > 0
    and ${t.sendWindowStartedAt} >= 0 and ${t.lastSentAt} >= ${t.sendWindowStartedAt}
    and ${t.otpExpiresAt} > ${t.lastSentAt}`),
  check("student_signup_challenges_proof_check", sql`(
    (${t.verifiedAt} is null and ${t.consumedAt} is null and ${t.proofDigest} is null and ${t.proofExpiresAt} is null)
    or (${t.verifiedAt} >= ${t.lastSentAt} and ${t.verifiedAt} < ${t.otpExpiresAt} and (
      (${t.consumedAt} is null and ${t.proofDigest} ~ '^[a-f0-9]{64}$' and ${t.proofExpiresAt} > ${t.verifiedAt})
      or (${t.consumedAt} >= ${t.verifiedAt} and ${t.proofDigest} is null and ${t.proofExpiresAt} is null)
    ))) is true`),
]);

export const studentSignupRateLimits = pgTable("student_signup_rate_limits", {
  key: text("key").primaryKey(),
  expiresAt: millis("expires_at").notNull(),
  attempts: integer("attempts").notNull(),
}, (t) => [
  index("student_signup_rate_limits_expiry_idx").on(t.expiresAt),
  check("student_signup_rate_limits_fields_check", sql`${t.key} ~ '^[a-f0-9]{64}$'
    and ${t.expiresAt} > 0 and ${t.attempts} > 0`),
]);
