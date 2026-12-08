CREATE TABLE "password_recovery" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"token_version" integer NOT NULL,
	"otp_digest" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"proof_digest" text,
	"proof_expires_at" timestamp with time zone,
	CONSTRAINT "password_recovery_proof_digest_unique" UNIQUE("proof_digest")
);
--> statement-breakpoint
ALTER TABLE "certificates" ALTER COLUMN "request_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "student_request_id" uuid;--> statement-breakpoint
ALTER TABLE "certificates" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "recipient_role" "user_role";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "event_key" text;--> statement-breakpoint
ALTER TABLE "password_recovery" ADD CONSTRAINT "password_recovery_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_student_request_id_student_requests_id_fk" FOREIGN KEY ("student_request_id") REFERENCES "public"."student_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_event_unique" ON "notifications" USING btree ("user_id","recipient_role","event_key");--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_student_request_id_unique" UNIQUE("student_request_id");--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_one_source" CHECK (num_nonnulls("certificates"."request_id", "certificates"."student_request_id") = 1);