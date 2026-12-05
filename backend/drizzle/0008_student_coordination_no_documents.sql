ALTER TABLE "uni_mock"."programs" DROP CONSTRAINT "mock_programs_fields_check";--> statement-breakpoint
ALTER TABLE "uni_mock"."programs" ADD CONSTRAINT "mock_programs_fields_check" CHECK ("uni_mock"."programs"."code" ~ '^[A-Z0-9_-]+$' and length(btrim("uni_mock"."programs"."name")) > 0
    and array_position("uni_mock"."programs"."required_documents", null) is null);