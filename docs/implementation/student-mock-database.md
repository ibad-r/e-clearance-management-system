# Student mock database

Issue [#39](https://github.com/ibad-r/e-clearance-management-system/issues/39) adds the
`uni_mock` schema inside the existing PostgreSQL 18 database. It contains the roster,
program policy, five typed department evidence tables, and per-Student department coverage.
OTP challenges and rate-limit counters live in `public` with application data.
Migration `0007_student_mock_and_signup` creates the mock schema. Migration
`0008_student_coordination_no_documents` lets a program declare zero required
Coordination Office documents.

## Prepare the demo

Use the existing [isolated local PostgreSQL setup](local-demo-postgresql.md). From
`backend`, set the normal demo connection variables in your shell, then inspect and
apply the reviewed migration before seeding.

```powershell
npm run demo:inspect
npm run demo:migrate -- --confirm-reviewed
npm run demo:student -- fixtures
```

Set `STUDENT_DEMO_PASSWORD` in the same shell before running `fixtures`.
Use a fictional password of 12 to 128 characters. The command prints the
scenario, SAP ID and fictional email for each of the 11 direct logins. It stores
Argon2id hashes and preserves an existing fixture's password and corrections on rerun.
`99039011` is the partial-fee fixture, with Rs. 2,500 outstanding.

## Import an approved roster

Prepare a private UTF-8 CSV with `name,sap_id,program` headers and exact program names.
`email` is optional and must match `<sap_id>@students.riphah.edu.pk` when supplied.
Optional profile columns are `registration_number,father_name,semester`. Supply them
from the agreed source. Real signup requires all three through the auth flow.

Use the following local seed policy JSON for the approved roster. Coordination
stays a required last step and clears after the earlier required departments pass.
The FYP book handover is an administrative note for this policy.

```json
{
  "programs": [
    { "code": "SE", "name": "Software Engineering", "requiresLab": true, "requiredDocuments": [] },
    { "code": "CS", "name": "Computer Science", "requiresLab": true, "requiredDocuments": [] },
    { "code": "DS", "name": "Data Science", "requiresLab": true, "requiredDocuments": [] }
  ],
  "weights": [30, 40, 20, 10]
}
```

```powershell
npm run demo:student -- import "<private-roster.csv>" "<private-policy.json>"
```

Import retains leading zeroes in SAP IDs. Blank or `Not specified` programs lack
coverage until an approved program is supplied. A later import can fill missing
profile fields or initialize a previously unspecified program. Conflicting
existing fields require review. The script commits each eligible Student's
roster and five coverage records together and returns counts. It preserves
saved evidence on rerun. Keep private source files outside the repository.

## Correct or reset a demo case

```powershell
npm run demo:student -- resolve 99039011 pay-fee FEE-01
npm run demo:student -- reset-fixture 99039011 --confirm-fixture-reset
```

Other corrections use `return-book BOOK-01`, `pay-fine BOOK-01`,
`resolve-hold SERVICE-01`, `return-lab-item LAB-01` or
`submit-document <document-type>`. Each correction targets a single SAP ID and
reference. The command returns `changed: false` when its predicate finds no
unresolved row. A change increments that department's evidence version.
Reset accepts only the known fictional accounts. It restores synthetic evidence
and removes the selected fixture's requests and signup challenge while preserving
the direct login and audit history.

## Backend integration

- [Signup PR #43](https://github.com/ibad-r/e-clearance-management-system/pull/43)
  can pass `createPostgresStudentSignupStore(database)` into its signup wiring.
  The adapter uses one PostgreSQL transaction for the roster read, challenge,
  rate-limit update and account creation.
- [Student clearance PR #42](https://github.com/ibad-r/e-clearance-management-system/pull/42)
  can use `readStudentMockData(tx, sapId)` in its submit and recheck paths.
  Await it with the same Drizzle transaction as the request writes. It returns
  the five aggregates expected by that PR plus coverage version/timestamp, and
  returns `undefined` for ineligible or incomplete evidence. Fee due dates
  use the Asia/Karachi calendar date.
- The existing request and step tables support PR #42's persisted workflow marker
  and API projection of `WAITING` using the existing verification snapshot.
