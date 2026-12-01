# Issue #40 - Student signup API and mobile handoff (review draft)

Scope: Student-only signup, auth/mailer track. Existing shared login, SAP-ID login, JWT and `/auth/me` are unchanged. This document describes the implementation in Steps 5-8, not a claim of live database-backed signup or completed tests. See `../references/openapi_student_signup_issue40.json`. Issue #39 owns the real roster/challenge schema and migrations. Do not enable a fixture store in the application.

## HTTP contract

Base path `/api/v1/auth/student/signup`. JSON only. All three operations are unauthenticated; no client role, identity fields or clearance results accepted. Strict bodies reject unknown fields. Responses from the signup router carry `Cache-Control: no-store`. The shared JSON parser can reject malformed JSON before the signup router.

### Start - POST /start

Request: `{"email":"000123@students.riphah.edu.pk"}`. Normalize by trimming and lowercasing; validate email (maximum 254 characters after normalization) and exact domain. Compare the complete normalized address with the private roster. Never construct identity from a client-provided SAP ID. Only an eligible, ready, unregistered roster row with all required identity fields can receive an OTP.

202: `{"message":"If the address is eligible for signup, a verification code will be sent."}`. The same response covers unknown, ineligible, unready, already-registered, cooldown/limit and suppressed mail failures. It is not proof that mail was sent. Do not show account-existence hints in the UI.

### Verify - POST /verify

Request: `{"email":"000123@students.riphah.edu.pk","otp":"001234"}`. OTP is a string of six digits, not a number. Use the same email as start. Example code is illustrative only.

200: `{"signupProof":"<64 lowercase hexadecimal characters>","expiresIn":600}`. Use the actual returned proof; do not generate or guess it on mobile. OTP is invalidated for further verification after success. Keep the proof in memory only and do not include it in logs, crash analytics, URLs or persistent storage. The server stores a protected digest.

### Complete - POST /complete

Request example (placeholder proof): `{"signupProof":"<actual proof>","password":"Fictional-password-123!","confirmPassword":"Fictional-password-123!"}`. Both passwords must be 12-128 characters and exactly equal. Do not trim the password. No email, SAP ID, name, program, registration number, father name, semester or role in this body.

201: `{"message":"Student signup completed. Sign in with your account."}`. No token is issued by signup. Navigate to existing login: `POST /api/v1/auth/login` with `{email,password}`, `{sapId,password}` for a Student, or `{identifier,password}`. Keep SAP ID as text, including leading zeroes. Existing JWT/session response and `GET /api/v1/auth/me` remain unchanged. Fixture direct-login accounts do not need to sign up again.

## Errors and UI behavior

| HTTP | Code | Meaning |
|---|---|---|
| 400 | VALIDATION_ERROR | Invalid strict JSON body, format/domain or password confirmation |
| 400 | INVALID_SIGNUP_CODE | Invalid, expired, exhausted or already-used verification code; generic error |
| 400 | INVALID_SIGNUP_PROOF | Invalid, expired, consumed or rejected proof; generic error |
| 503 | SIGNUP_UNAVAILABLE | Real adapter unavailable or unexpected persistence failure; retry later |

Error shape: `{"error":{"code":"INVALID_SIGNUP_CODE","message":"Invalid or expired verification code"}}`. Proof error message is `Invalid or expired signup proof`; validation message is `Invalid request data`; 503 message is `Student signup is temporarily unavailable`. There is no distinct account-exists response. A database uniqueness race may return a sanitized 503 until the real adapter maps conflicts. The current draft does not promise a separate 409 or 429 response.

Start has a 60-second resend cooldown and generic response even when rate-limited. Proposed defaults: OTP 5 minutes, maximum 5 incorrect attempts and 3 sends per 15-minute window, proof 10 minutes. Additional protected counters limit start/verify/complete by operation and email, plus global ceilings. All counters and proof state must be persisted atomically by the real adapter; fixture tests do not establish multi-instance behavior. On verification failure show the generic message. On a lost successful completion response, return to login rather than repeatedly submitting a proof. Do not bypass server limits by changing UI identifiers.

## Server-only setup

- `STUDENT_SIGNUP_MAIL_MODE=disabled` (default), `mailpit`, or `smtp-test` (test/development only).
- `STUDENT_SIGNUP_HMAC_KEY`: exactly 64 hexadecimal characters representing 32 random bytes. Generate a fresh server secret with Node crypto; never commit or share the key. Rotating the key invalidates outstanding proofs and codes.
- Mailpit uses loopback SMTP `127.0.0.1:1025`, web UI `http://127.0.0.1:8025`; only the configured fictional `demo-issue40@students.riphah.edu.pk` recipient is allowed. No external relay.
- Approved test SMTP requires `STUDENT_SIGNUP_SMTP_HOST`, `STUDENT_SIGNUP_SMTP_PORT` (465 or 587), `STUDENT_SIGNUP_SMTP_USER`, `STUDENT_SIGNUP_SMTP_PASSWORD`, `STUDENT_SIGNUP_SMTP_FROM`, and `STUDENT_SIGNUP_SMTP_TEST_INBOX`. Only the exact approved Student-domain recipient can receive mail; TLS certificate verification remains on. Real sender and test inbox are pending approval.
- No OTP, proof, password, real roster or SMTP credentials in logs or Git. Store secrets outside tracked files. Do not seed or contact real Students for tests.

Local test: start Mailpit with loopback-bound ports as described in Step 8, set `ISSUE40_RUN_MAILPIT=1` in the test terminal and run `npx --no-install vitest run src/modules/auth/student-signup.mailer.test.ts`. Remove the flag afterward. Inspect the local inbox without sharing OTP screenshots publicly. This proves fixture-to-local SMTP delivery only, not real signup or an approved-inbox test.

## Required persistence integration (#39)

Use the `SignupStore.transaction` boundary in `student-signup.contracts.ts`. Provide roster lookup, email locking, duplicate email/SAP checks, challenge lookup/save, atomic rate-limit counters and `createStudent`. Preserve SAP strings; read full name/program from the authoritative row and recheck readiness at verification and completion. The transaction must serialize competing writers, coordinate roster changes, enforce existing `users.email` and `student_profiles.sap_id` constraints, create the STUDENT user and linked profile with Argon2id hash, and consume the proof atomically. No partial accounts on failures. Failed attempts must commit even when verification returns null. No real roster payloads in error output.

The three required profile fields registrationNumber, fatherName and semester remain subject to Ibad's source decision. The fixtures use explicitly fictional values. Missing authoritative data fails closed. Do not invent these fields for real records.

After #39 adapters land, wire `configureStudentSignup(realStore)` into the existing auth router. Until then the mounted routes intentionally return 503 on valid input. The separate OpenAPI draft does not alter the canonical live-operation count. Merge the reviewed signup contract into the canonical OpenAPI when the adapter is integrated, and update contract regression expectations then.

## Acceptance still to verify

Run all signup foundation/service/HTTP/mailer tests, opt-in Mailpit delivery, and full backend regression checks. Test actual PostgreSQL duplicate email/SAP races, concurrent completion, transaction rollback, proof replay, readiness changes, successful shared email/SAP login and JWT /me after signup. Verify one approved inbox with Ibad. Review throttling under concurrent requests, including response-time differences from SMTP and roster lookup, and shared persistence across processes. Record actual outcomes, not expected pass counts. No migrations in this auth-only issue.
