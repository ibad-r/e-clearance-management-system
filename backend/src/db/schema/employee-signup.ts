import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { employees } from "./identity";

const millis = (name: string) => bigint(name, { mode: "number" });

export const employeeSignupChallenges = pgTable("employee_signup_challenges", {
  email: text("email").primaryKey(),
  id: uuid("id").notNull().unique(),
  identityId: uuid("employee_id").notNull(),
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
    name: "employee_signup_challenges_employee_fk",
    columns: [t.identityId],
    foreignColumns: [employees.id],
  }),
  index("employee_signup_challenges_employee_idx").on(t.identityId),
  check("employee_signup_challenges_otp_check", sql`${t.otpDigest} ~ '^[a-f0-9]{64}$'
    and ${t.failedAttempts} >= 0 and ${t.sendsInWindow} > 0
    and ${t.sendWindowStartedAt} >= 0 and ${t.lastSentAt} >= ${t.sendWindowStartedAt}
    and ${t.otpExpiresAt} > ${t.lastSentAt}`),
  check("employee_signup_challenges_proof_check", sql`(
    (${t.verifiedAt} is null and ${t.consumedAt} is null and ${t.proofDigest} is null and ${t.proofExpiresAt} is null)
    or (${t.verifiedAt} >= ${t.lastSentAt} and ${t.verifiedAt} < ${t.otpExpiresAt} and (
      (${t.consumedAt} is null and ${t.proofDigest} ~ '^[a-f0-9]{64}$' and ${t.proofExpiresAt} > ${t.verifiedAt})
      or (${t.consumedAt} >= ${t.verifiedAt} and ${t.proofDigest} is null and ${t.proofExpiresAt} is null)
    ))) is true`),
]);
