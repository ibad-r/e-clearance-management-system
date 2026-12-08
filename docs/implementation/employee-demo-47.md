# Employee demo roster, signup, and clearance

Issue #47 provides 15 fictional Faculty of Computing profiles in the guarded
PostgreSQL 18 demo database. Seeding inserts profiles with no linked user
accounts. All aliases, clearance records, and metrics are synthetic.

## Run the local demo

1. Set up the PostgreSQL 18 demo role and database described in
   [Local Demo PostgreSQL](local-demo-postgresql.md). Export
   `NODE_ENV=development`, `DEMO_DATABASE_CONFIRMATION=e_clearance_demo`,
   and `DEMO_DATABASE_URL` with the dedicated database and role at
   `127.0.0.1:55477`. The demo commands read the process environment.
2. Start Mailpit with SMTP at `127.0.0.1:1025` and web UI at
   `127.0.0.1:8025`. Leave SMTP forwarding, relay, and release disabled.
   Example with a local Mailpit binary:
   `mailpit --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025`.
3. From `backend`, install dependencies with `npm ci`, inspect the target, and
   review the SQL before explicitly confirming migration.

   ```bash
   npm run demo:inspect
   npm run demo:migrate -- --confirm-reviewed
   npm run demo:employee:seed
   npm run demo:employee:verify
   ```

   Seed and verify report 15 profiles, 14 areas, 210 covered pairs,
   209 department records and one explicit no-record pair. Rerun seed safely
   after signup or clearance. It preserves existing accounts and request data
   and reports fixture conflicts.
4. Export `EMPLOYEE_DEMO_ENABLED=true`, `EMPLOYEE_DEMO_SIGNUP_HMAC_KEY`
   (a dedicated server-only 64-character random hex key), and a strong
   `JWT_SECRET`. Then run `npm run demo:start`. Startup checks the demo database
   identity, migration ledger, and seeded Employee fixtures before enabling
   Employee signup. The dev API listens on loopback in Employee demo mode.
   Generated keys and passwords belong outside version control.

## Flutter handoff

Use the configured backend URL. The Android emulator can reach the host API
through `http://10.0.2.2:4000` with the default API port. Keep the fixture aliases out of Flutter source and let the demonstrator enter
them at runtime.

| Request | JSON fields | Success |
| --- | --- | --- |
| `POST /api/v1/auth/employee/signup/start` | `email` | `202` |
| `POST /api/v1/auth/employee/signup/verify` | `email`, `otp` (six-digit string) | `200` with `signupProof` and `expiresIn` |
| `POST /api/v1/auth/employee/signup/complete` | `signupProof`, `password`, `confirmPassword` | `201` |
| `POST /api/v1/auth/login` | `email`, `password` | `200` with the existing access token and Employee user |
| `GET /api/v1/employee/profile` | Bearer token | `200` with the linked profile |

Use `employee01@riphah.edu.pk` through `employee15@riphah.edu.pk` and read the
code in local Mailpit. An OTP expires in five minutes and a signup proof expires
in ten. Passwords must match and contain 12–128 characters. The resend cooldown
is 60 seconds and the flow applies attempt and resend limits. An unavailable
Mailpit returns `503 SIGNUP_UNAVAILABLE`. Unlisted addresses and invalid or
expired OTPs/proofs return `400`. Keep OTPs, proofs, and passwords out of logs.

Employee login and case API contracts remain the same. Follow the
[sequential clearance handoff](employee-issue-37-flutter-handoff.md) for the
case and Recheck Clearance screens.

## Clearance scenarios

| Employee suffix | Expected initial result |
| --- | --- |
| 01–14 | First hold at the area whose step number matches the suffix. Later stages stay WAITING. Alias 01 also has a second hold at Finance. |
| 15 | All 14 areas settle, with steps 1–13 `CLEARED` and step 14 `NOT_APPLICABLE`. The case completes and becomes certificate-eligible. |

1. Submit the Employee case with `POST /api/v1/employee/cases`. Send
   `lastWorkingDate` (`YYYY-MM-DD`) and `reasonForLeaving`. Record the case ID
   and `currentDepartmentId` from the returned case.
2. Alias 01 pauses at HDS. Finance and later areas show `WAITING`.
   The operator can change HDS's fictional count to 2 to demonstrate an updated
   reason, or to 0 to clear the underlying obligation:

   ```bash
   npm run demo:employee:update -- <case-uuid> 1 0
   ```

   The command accepts a case UUID, area step (1–14), and outstanding count
   (0–99). It requires the guarded local demo database and a versioned fictional
   record. It updates only the current outstanding area. Repeating the same
   value is a no-op. The command leaves the case and account intact.
3. Tap **Recheck Clearance**. Send `POST /api/v1/employee/cases/{caseId}/recheck`
   with the Employee bearer token and JSON `{"departmentId":"<currentDepartmentId>"}`.
   Replace the displayed case with the HTTP 200 response's `data` object.
   At count 2, HDS stays `ACTION_REQUIRED` with the updated count in its reason.
   At count 0, HDS becomes `CLEARED` and Finance becomes `ACTION_REQUIRED`
   on a freshly seeded alias 01. Later areas stay `WAITING`.
4. Set Finance's count to 0 using step 2 and recheck with Finance's current
   department ID to demonstrate completion and certificate eligibility.
   On 409 `CLEARANCE_STAGE_CHANGED`, refresh the case before another recheck.

Run the automated API and CLI smoke test from `backend` against a freshly seeded demo
with an unregistered alias 01, the API on port 4000, and local Mailpit running:
`node scripts/employee-recheck-smoke.cjs`.

The backend owns the ordered catalog, metrics, and clearance rules. A missing
record outside the explicitly absent fixture is treated as incomplete.
