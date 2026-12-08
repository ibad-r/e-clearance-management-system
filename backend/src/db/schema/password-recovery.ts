import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./identity";

export const passwordRecovery = pgTable("password_recovery", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  tokenVersion: integer("token_version").notNull(),
  otpDigest: text("otp_digest").notNull(),
  attempts: integer("attempts").notNull().default(0),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  proofDigest: text("proof_digest").unique(),
  proofExpiresAt: timestamp("proof_expires_at", { withTimezone: true }),
});
