import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { studentRequests } from "./student";
import { clearanceRequests } from "./requests";

export const certificates = pgTable(
  "certificates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .unique("certificates_request_id_unique")
      .references(() => clearanceRequests.id, {
        onDelete: "restrict",
        onUpdate: "no action",
      }),
    studentRequestId: uuid("student_request_id").unique().references(() => studentRequests.id, { onDelete: "restrict" }),
    snapshot: jsonb("snapshot").$type<CertificateSnapshot>(),
    certificateNumber: text("certificate_number")
      .notNull()
      .unique("certificates_certificate_number_unique"),
    // The issuing service must generate an unguessable token; length alone is not entropy.
    verificationToken: text("verification_token")
      .notNull()
      .unique("certificates_verification_token_unique"),
    pdfStorageKey: text("pdf_storage_key"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check("certificates_one_source", sql`num_nonnulls(${table.requestId}, ${table.studentRequestId}) = 1`),
    check(
      "certificates_number_nonempty",
      sql`length(btrim(${table.certificateNumber})) > 0`,
    ),
    check(
      "certificates_verification_token_length",
      sql`length(${table.verificationToken}) >= 24`,
    ),
    check(
      "certificates_revocation_time_valid",
      sql`${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.issuedAt}`,
    ),
  ],
);


export interface CertificateSnapshot {
  role: "STUDENT" | "EMPLOYEE";
  holder: string;
  reference: string;
  completedAt: string;
  identity: { label: string; value: string }[];
  areas: { name: string; status: string }[];
  verificationOrigin: string;
}
