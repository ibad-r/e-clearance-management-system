# Student signup environment - Issue #45 (supersedes Issue #40 draft)

The canonical contract and all request/response examples are in [Student Flutter handoff](student-flutter-handoff.md). Signup uses `createPostgresStudentSignupStore(db)` with the merged migration 0007. Existing signup proof, OTP digest, rate-limit, shared STUDENT account and linked profile storage are reused. Registration number, father's name and semester are entered after OTP, not prerequisites for a ready roster row. Official email, SAP ID, name and program come from the roster. No schema or migration changes for this handoff.

Server-only configuration: `STUDENT_SIGNUP_MAIL_MODE=disabled` (default), `mailpit` or `smtp-test` (development/test only). `STUDENT_SIGNUP_HMAC_KEY` must be 64 hexadecimal characters generated from 32 random bytes. Never print, commit or share the secret. Rotation invalidates existing codes/proofs. Mailpit SMTP is 127.0.0.1:1025, web UI 127.0.0.1:8025, allowlisted fictional numeric SAP recipient `99045040@students.riphah.edu.pk`; no relay. `ISSUE45_RUN_MAILPIT=1` opts into the mounted local integration test. Existing `ISSUE40_RUN_MAILPIT=1` opts into the fixture mail test. Never send mail to real Students from fixtures.

Approved inbox testing uses `STUDENT_SIGNUP_SMTP_HOST`, `STUDENT_SIGNUP_SMTP_PORT` (465 or 587), `STUDENT_SIGNUP_SMTP_USER`, `STUDENT_SIGNUP_SMTP_PASSWORD`, `STUDENT_SIGNUP_SMTP_FROM`, `STUDENT_SIGNUP_SMTP_TEST_INBOX` (exact approved recipient). TLS verification stays enabled. Coordinate credentials and inbox privately with Ibad; do not include them in shell transcripts, reports or source control. Signup endpoints intentionally return safe 503 when valid input arrives while disabled. Generic 202 start does not prove successful delivery. A persistence uniqueness conflict may return sanitized 503; no separate 409 is promised.

Verify mounted PostgreSQL signup, Mailpit delivery, proof replay/expiry, concurrent completion, rollback, login by both identifiers and profile fields. Report actual outcomes and approved-inbox result separately; this document does not assert those tests passed. Private roster stays outside Git.

## Run the mounted Mailpit check

Start Mailpit with SMTP and HTTP bound to loopback. With the Mailpit executable on `PATH`, run `mailpit --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025` in a separate terminal. Use a dedicated local Mailpit instance for this check.

From `backend`, set `TEST_DATABASE_URL` to the disposable PostgreSQL 18 `e_clearance_test` database and run these commands in PowerShell:

```powershell
npm run db:migrate:test
$env:ISSUE45_RUN_MAILPIT = '1'
npx --no-install vitest run src/modules/student/student.mounted.integration.test.ts
Remove-Item Env:ISSUE45_RUN_MAILPIT
```

The mounted test reads the new OTP from Mailpit, verifies it through the API, checks that concurrent completion creates one account, signs in with both the email and SAP ID, and reads the saved Student profile. It also covers the fee hold, payment and recheck flow with fictional data. The test creates its own fixtures, so the approved roster CSV is unnecessary for this run.

## Run the approved-inbox check

Follow [the private roster import procedure](student-mock-database.md) against the local demo database with a confirmed Coordination Office policy. Use an eligible roster inbox with no existing account and the inbox owner's agreement. Set `STUDENT_SIGNUP_MAIL_MODE=smtp-test`, a generated `STUDENT_SIGNUP_HMAC_KEY`, and the `STUDENT_SIGNUP_SMTP_*` variables from `backend/.env.example` in your local environment. Start the API with `npm run demo:start` after setting the guarded demo connection.

Use the mounted signup endpoints in the [Flutter handoff](student-flutter-handoff.md) to request the OTP, verify the code received in the university inbox and complete signup. Sign in by email and SAP ID and check that the protected profile shows the expected roster fields and the details entered during signup. Record the result without student details, credentials or OTPs.
