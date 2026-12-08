CREATE TABLE "employee_signup_challenges" (
	"email" text PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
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
	CONSTRAINT "employee_signup_challenges_id_unique" UNIQUE("id"),
	CONSTRAINT "employee_signup_challenges_proof_digest_unique" UNIQUE("proof_digest"),
	CONSTRAINT "employee_signup_challenges_otp_check" CHECK ("employee_signup_challenges"."otp_digest" ~ '^[a-f0-9]{64}$'
    and "employee_signup_challenges"."failed_attempts" >= 0 and "employee_signup_challenges"."sends_in_window" > 0
    and "employee_signup_challenges"."send_window_started_at" >= 0 and "employee_signup_challenges"."last_sent_at" >= "employee_signup_challenges"."send_window_started_at"
    and "employee_signup_challenges"."otp_expires_at" > "employee_signup_challenges"."last_sent_at"),
	CONSTRAINT "employee_signup_challenges_proof_check" CHECK ((
    ("employee_signup_challenges"."verified_at" is null and "employee_signup_challenges"."consumed_at" is null and "employee_signup_challenges"."proof_digest" is null and "employee_signup_challenges"."proof_expires_at" is null)
    or ("employee_signup_challenges"."verified_at" >= "employee_signup_challenges"."last_sent_at" and "employee_signup_challenges"."verified_at" < "employee_signup_challenges"."otp_expires_at" and (
      ("employee_signup_challenges"."consumed_at" is null and "employee_signup_challenges"."proof_digest" ~ '^[a-f0-9]{64}$' and "employee_signup_challenges"."proof_expires_at" > "employee_signup_challenges"."verified_at")
      or ("employee_signup_challenges"."consumed_at" >= "employee_signup_challenges"."verified_at" and "employee_signup_challenges"."proof_digest" is null and "employee_signup_challenges"."proof_expires_at" is null)
    ))) is true)
);
--> statement-breakpoint
ALTER TABLE "employee_signup_challenges" ADD CONSTRAINT "employee_signup_challenges_employee_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employee_signup_challenges_employee_idx" ON "employee_signup_challenges" USING btree ("employee_id");