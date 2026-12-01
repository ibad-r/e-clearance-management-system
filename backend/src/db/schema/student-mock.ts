import { sql, type SQLWrapper } from "drizzle-orm";
import { boolean, check, date, integer, pgSchema, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { studentDepartmentCodeEnum } from "./student";

export const uniMock = pgSchema("uni_mock");

const nonblank = (column: SQLWrapper) => sql`length(btrim(${column})) > 0`;
const sap = () => text("sap_id").notNull().references(() => mockStudents.sapId);
const time = (name: string) => timestamp(name, { withTimezone: true });

export const mockPrograms = uniMock.table("programs", {
  code: text("code").primaryKey(),
  name: text("name").notNull().unique(),
  requiresLab: boolean("requires_lab").notNull(),
  requiredDocuments: text("required_documents").array().notNull(),
}, (t) => [
  check("mock_programs_fields_check", sql`${t.code} ~ '^[A-Z0-9_-]+$' and ${nonblank(t.name)}
    and cardinality(${t.requiredDocuments}) > 0 and array_position(${t.requiredDocuments}, null) is null`),
]);

export const mockStudents = uniMock.table("students", {
  sapId: text("sap_id").primaryKey(),
  email: text("email").notNull().unique(),
  fullName: text("full_name").notNull(),
  programCode: text("program_code").references(() => mockPrograms.code),
  eligible: boolean("eligible").notNull().default(false),
  registrationNumber: text("registration_number"),
  fatherName: text("father_name"),
  semester: text("semester"),
  fixtureScenario: text("fixture_scenario"),
}, (t) => [
  unique("mock_students_sap_email_unique").on(t.sapId, t.email),
  check("mock_students_identity_check", sql`${t.sapId} ~ '^[0-9]+$' and ${nonblank(t.fullName)}
    and ((${t.fixtureScenario} is null and ${t.email} = ${t.sapId} || '@students.riphah.edu.pk')
      or (${t.fixtureScenario} is not null and ${t.email} = ${t.sapId} || '@student-demo.invalid'))
    and (not ${t.eligible} or ${t.programCode} is not null)`),
  check("mock_students_profile_fields_check", sql`(${t.registrationNumber} is null or ${nonblank(t.registrationNumber)})
    and (${t.fatherName} is null or ${nonblank(t.fatherName)})
    and (${t.semester} is null or ${nonblank(t.semester)})`),
]);

export const mockDepartmentRecords = uniMock.table("department_records", {
  sapId: sap(),
  departmentCode: studentDepartmentCodeEnum("department_code").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.departmentCode] }),
  check("mock_department_records_version_check", sql`${t.version} > 0`),
]);

export const mockLibraryLoans = uniMock.table("library_loans", {
  sapId: sap(),
  reference: text("reference").notNull(),
  bookTitle: text("book_title").notNull(),
  dueDate: date("due_date").notNull(),
  returnedAt: time("returned_at"),
  finePkr: integer("fine_pkr").notNull().default(0),
  finePaidAt: time("fine_paid_at"),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.reference] }),
  check("mock_library_loans_fields_check", sql`${nonblank(t.reference)} and ${nonblank(t.bookTitle)}
    and ${t.finePkr} >= 0 and (${t.finePaidAt} is null or ${t.finePkr} > 0)`),
]);

export const mockFeeChallans = uniMock.table("fee_challans", {
  sapId: sap(),
  reference: text("reference").notNull(),
  amountPkr: integer("amount_pkr").notNull(),
  paidPkr: integer("paid_pkr").notNull().default(0),
  dueDate: date("due_date").notNull(),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.reference] }),
  check("mock_fee_challans_amount_check", sql`${nonblank(t.reference)} and ${t.amountPkr} > 0
    and ${t.paidPkr} between 0 and ${t.amountPkr}`),
]);

export const mockServiceHolds = uniMock.table("service_holds", {
  sapId: sap(),
  reference: text("reference").notNull(),
  reason: text("reason").notNull(),
  resolvedAt: time("resolved_at"),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.reference] }),
  check("mock_service_holds_fields_check", sql`${nonblank(t.reference)} and ${nonblank(t.reason)}`),
]);

export const mockLabIssues = uniMock.table("lab_issues", {
  sapId: sap(),
  reference: text("reference").notNull(),
  itemName: text("item_name").notNull(),
  returnedAt: time("returned_at"),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.reference] }),
  check("mock_lab_issues_fields_check", sql`${nonblank(t.reference)} and ${nonblank(t.itemName)}`),
]);

export const mockCoordinationDocs = uniMock.table("coordination_docs", {
  sapId: sap(),
  documentType: text("document_type").notNull(),
  submittedAt: time("submitted_at"),
}, (t) => [
  primaryKey({ columns: [t.sapId, t.documentType] }),
  check("mock_coordination_docs_type_check", nonblank(t.documentType)),
]);
