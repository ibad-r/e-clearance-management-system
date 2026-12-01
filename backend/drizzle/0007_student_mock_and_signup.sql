CREATE SCHEMA "uni_mock";
--> statement-breakpoint
CREATE TABLE "uni_mock"."coordination_docs" (
	"sap_id" text NOT NULL,
	"document_type" text NOT NULL,
	"submitted_at" timestamp with time zone,
	CONSTRAINT "coordination_docs_sap_id_document_type_pk" PRIMARY KEY("sap_id","document_type"),
	CONSTRAINT "mock_coordination_docs_type_check" CHECK (length(btrim("uni_mock"."coordination_docs"."document_type")) > 0)
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."department_records" (
	"sap_id" text NOT NULL,
	"department_code" "student_department_code" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "department_records_sap_id_department_code_pk" PRIMARY KEY("sap_id","department_code"),
	CONSTRAINT "mock_department_records_version_check" CHECK ("uni_mock"."department_records"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."fee_challans" (
	"sap_id" text NOT NULL,
	"reference" text NOT NULL,
	"amount_pkr" integer NOT NULL,
	"paid_pkr" integer DEFAULT 0 NOT NULL,
	"due_date" date NOT NULL,
	CONSTRAINT "fee_challans_sap_id_reference_pk" PRIMARY KEY("sap_id","reference"),
	CONSTRAINT "mock_fee_challans_amount_check" CHECK (length(btrim("uni_mock"."fee_challans"."reference")) > 0 and "uni_mock"."fee_challans"."amount_pkr" > 0
    and "uni_mock"."fee_challans"."paid_pkr" between 0 and "uni_mock"."fee_challans"."amount_pkr")
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."lab_issues" (
	"sap_id" text NOT NULL,
	"reference" text NOT NULL,
	"item_name" text NOT NULL,
	"returned_at" timestamp with time zone,
	CONSTRAINT "lab_issues_sap_id_reference_pk" PRIMARY KEY("sap_id","reference"),
	CONSTRAINT "mock_lab_issues_fields_check" CHECK (length(btrim("uni_mock"."lab_issues"."reference")) > 0 and length(btrim("uni_mock"."lab_issues"."item_name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."library_loans" (
	"sap_id" text NOT NULL,
	"reference" text NOT NULL,
	"book_title" text NOT NULL,
	"due_date" date NOT NULL,
	"returned_at" timestamp with time zone,
	"fine_pkr" integer DEFAULT 0 NOT NULL,
	"fine_paid_at" timestamp with time zone,
	CONSTRAINT "library_loans_sap_id_reference_pk" PRIMARY KEY("sap_id","reference"),
	CONSTRAINT "mock_library_loans_fields_check" CHECK (length(btrim("uni_mock"."library_loans"."reference")) > 0 and length(btrim("uni_mock"."library_loans"."book_title")) > 0
    and "uni_mock"."library_loans"."fine_pkr" >= 0 and ("uni_mock"."library_loans"."fine_paid_at" is null or "uni_mock"."library_loans"."fine_pkr" > 0))
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."programs" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"requires_lab" boolean NOT NULL,
	"required_documents" text[] NOT NULL,
	CONSTRAINT "programs_name_unique" UNIQUE("name"),
	CONSTRAINT "mock_programs_fields_check" CHECK ("uni_mock"."programs"."code" ~ '^[A-Z0-9_-]+$' and length(btrim("uni_mock"."programs"."name")) > 0
    and cardinality("uni_mock"."programs"."required_documents") > 0 and array_position("uni_mock"."programs"."required_documents", null) is null)
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."service_holds" (
	"sap_id" text NOT NULL,
	"reference" text NOT NULL,
	"reason" text NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "service_holds_sap_id_reference_pk" PRIMARY KEY("sap_id","reference"),
	CONSTRAINT "mock_service_holds_fields_check" CHECK (length(btrim("uni_mock"."service_holds"."reference")) > 0 and length(btrim("uni_mock"."service_holds"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "uni_mock"."students" (
	"sap_id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"program_code" text,
	"eligible" boolean DEFAULT false NOT NULL,
	"registration_number" text,
	"father_name" text,
	"semester" text,
	"fixture_scenario" text,
	CONSTRAINT "students_email_unique" UNIQUE("email"),
	CONSTRAINT "mock_students_sap_email_unique" UNIQUE("sap_id","email"),
	CONSTRAINT "mock_students_identity_check" CHECK ("uni_mock"."students"."sap_id" ~ '^[0-9]+$' and length(btrim("uni_mock"."students"."full_name")) > 0
    and (("uni_mock"."students"."fixture_scenario" is null and "uni_mock"."students"."email" = "uni_mock"."students"."sap_id" || '@students.riphah.edu.pk')
      or ("uni_mock"."students"."fixture_scenario" is not null and "uni_mock"."students"."email" = "uni_mock"."students"."sap_id" || '@student-demo.invalid'))
    and (not "uni_mock"."students"."eligible" or "uni_mock"."students"."program_code" is not null)),
	CONSTRAINT "mock_students_profile_fields_check" CHECK (("uni_mock"."students"."registration_number" is null or length(btrim("uni_mock"."students"."registration_number")) > 0)
    and ("uni_mock"."students"."father_name" is null or length(btrim("uni_mock"."students"."father_name")) > 0)
    and ("uni_mock"."students"."semester" is null or length(btrim("uni_mock"."students"."semester")) > 0))
);
--> statement-breakpoint
CREATE TABLE "student_signup_challenges" (
	"email" text PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"sap_id" text NOT NULL,
	"otp_digest" text NOT NULL,
	"otp_expires_at" bigint NOT NULL,
	"failed_attempts" integer NOT NULL,
	"sends_in_window" integer NOT NULL,
	"send_window_started_at" bigint NOT NULL,
	"last_sent_at" bigint NOT NULL,
	"proof_digest" text,
	"proof_expires_at" bigint,
	"verified_at" bigint,
	"consumed_at" bigint,
	CONSTRAINT "student_signup_challenges_id_unique" UNIQUE("id"),
	CONSTRAINT "student_signup_challenges_proof_digest_unique" UNIQUE("proof_digest"),
	CONSTRAINT "student_signup_challenges_otp_check" CHECK ("student_signup_challenges"."otp_digest" ~ '^[a-f0-9]{64}$'
    and "student_signup_challenges"."failed_attempts" >= 0 and "student_signup_challenges"."sends_in_window" > 0
    and "student_signup_challenges"."send_window_started_at" >= 0 and "student_signup_challenges"."last_sent_at" >= "student_signup_challenges"."send_window_started_at"
    and "student_signup_challenges"."otp_expires_at" > "student_signup_challenges"."last_sent_at"),
	CONSTRAINT "student_signup_challenges_proof_check" CHECK ((
    ("student_signup_challenges"."verified_at" is null and "student_signup_challenges"."consumed_at" is null and "student_signup_challenges"."proof_digest" is null and "student_signup_challenges"."proof_expires_at" is null)
    or ("student_signup_challenges"."verified_at" >= "student_signup_challenges"."last_sent_at" and "student_signup_challenges"."verified_at" < "student_signup_challenges"."otp_expires_at" and (
      ("student_signup_challenges"."consumed_at" is null and "student_signup_challenges"."proof_digest" ~ '^[a-f0-9]{64}$' and "student_signup_challenges"."proof_expires_at" > "student_signup_challenges"."verified_at")
      or ("student_signup_challenges"."consumed_at" >= "student_signup_challenges"."verified_at" and "student_signup_challenges"."proof_digest" is null and "student_signup_challenges"."proof_expires_at" is null)
    ))) is true)
);
--> statement-breakpoint
CREATE TABLE "student_signup_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"expires_at" bigint NOT NULL,
	"attempts" integer NOT NULL,
	CONSTRAINT "student_signup_rate_limits_fields_check" CHECK ("student_signup_rate_limits"."key" ~ '^[a-f0-9]{64}$'
    and "student_signup_rate_limits"."expires_at" > 0 and "student_signup_rate_limits"."attempts" > 0)
);
--> statement-breakpoint
ALTER TABLE "uni_mock"."coordination_docs" ADD CONSTRAINT "coordination_docs_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."department_records" ADD CONSTRAINT "department_records_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."fee_challans" ADD CONSTRAINT "fee_challans_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."lab_issues" ADD CONSTRAINT "lab_issues_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."library_loans" ADD CONSTRAINT "library_loans_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."service_holds" ADD CONSTRAINT "service_holds_sap_id_students_sap_id_fk" FOREIGN KEY ("sap_id") REFERENCES "uni_mock"."students"("sap_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uni_mock"."students" ADD CONSTRAINT "students_program_code_programs_code_fk" FOREIGN KEY ("program_code") REFERENCES "uni_mock"."programs"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_signup_challenges" ADD CONSTRAINT "student_signup_challenges_roster_fk" FOREIGN KEY ("sap_id","email") REFERENCES "uni_mock"."students"("sap_id","email") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_signup_challenges_sap_idx" ON "student_signup_challenges" USING btree ("sap_id");--> statement-breakpoint
CREATE INDEX "student_signup_rate_limits_expiry_idx" ON "student_signup_rate_limits" USING btree ("expires_at");