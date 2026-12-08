# Student Flutter handoff - Issue #45

Current contract: [canonical OpenAPI](../references/openapi_employee_v1.yaml), version 1.6.0. Supersedes independent-clearance and questionnaire-era handoff examples. This describes the wired code, not a claim that private roster import or approved SMTP delivery has passed.

Use `/api/v1` exactly once with a reachable backend host. A phone's localhost is the phone itself. HTTPS for deployed use; secure JWT storage. Never log credentials, OTPs, signup proof, private roster details or raw department evidence.

## Signup (public, JSON, no bearer token)

| Endpoint | Request | Success |
|---|---|---|
| POST `/auth/student/signup/start` | `{email}` | 202 `{message}` (generic) |
| POST `/auth/student/signup/verify` | `{email,otp}` | 200 `{signupProof,expiresIn}` |
| POST `/auth/student/signup/complete` | `{signupProof,password,confirmPassword,registrationNumber,fatherName,semester}` | 201 `{message}` |

Start example: `{"email":"99045040@students.riphah.edu.pk"}` (fictional, local Mailpit only). Trim/lowercase email; exact domain only. The 202 message is `If the address is eligible for signup, a verification code will be sent.` It does not confirm account existence or mail delivery. OTP is a six-digit string, including leading zeros. Verify example: `{"email":"99045040@students.riphah.edu.pk","otp":"001234"}` (illustrative code, never a real OTP). Verify returns a 64-character lowercase hex proof and `expiresIn:600`. Keep proof in memory only. OTP expires after five minutes; resend cooldown 60 seconds; maximum five failed attempts and three sends per 15 minutes, plus server-side rate ceilings.

Complete using the returned proof, not this placeholder:

```json
{"signupProof":"<actual proof>","password":"Fictional-password-123!","confirmPassword":"Fictional-password-123!","registrationNumber":"000045","fatherName":"Fictional Parent","semester":"08"}
```

Password length 12-128, matching confirmation, no trim. Three profile inputs are required nonblank strings, trimmed, maximum 200 characters and no control characters. Preserve SAP and semester/registration leading zeros. Do not send official email, name, SAP ID, program or role in completion; those identity fields come from the roster. Blank profile fields in an otherwise ready roster do not prevent OTP. Completion returns `{"message":"Student signup completed. Sign in with your account."}`; no token. User/profile and proof consumption are atomic. All signup-router responses are no-store. Errors: 400 VALIDATION_ERROR, INVALID_SIGNUP_CODE, INVALID_SIGNUP_PROOF; 503 SIGNUP_UNAVAILABLE (disabled config or unexpected persistence failure). Do not assume 409/429 for signup. Unknown/held/registered email gets generic start response; offer login after uncertain completion.

## Login and clearance

Existing `POST /auth/login` takes exactly one of `email`, `sapId`, `identifier` plus `password`. Result `{accessToken,tokenType:"Bearer",expiresIn,user:{id,email,fullName,role}}`; `GET /auth/me` returns `{user}`. No new login endpoint or token on signup. Existing fictional direct logins remain supported. All Student clearance endpoints require STUDENT bearer authentication, and reject query keys.

`GET /student/profile` returns `{data:{sapId,studentName,registrationNumber,fatherName,program,semester}}`. Use the actual saved values in `POST /student/requests`:

```json
{"registrationNumber":"000045","fatherName":"Fictional Parent","program":"Fictional Program","semester":"08","reason":"degree completed"}
```

Reason enum: `degree completed`, `discontinuing studies`. The four academic fields must exactly match the stored profile. Never send owner, role or decision fields. Submit returns 201 `{data:StudentRequest}`. `GET /student/requests` returns `{data:StudentRequestSummary[]}`, newest first. `GET /student/requests/{requestId}` returns `{data:StudentRequest}`; use UUID rather than reference. Example detail/submit response (fictional):

```json
{
  "data": {
    "id":"11111111-1111-4111-8111-111111111111",
    "requestReference":"SC-11111111111141118111111111111111",
    "reason":"degree completed","status":"IN_PROGRESS","isActive":true,
    "submittedAt":"2026-12-02T08:00:00Z","closedAt":null,
    "sapId":"99039011","studentName":"Fictional Student","registrationNumber":"DEMO39-11",
    "fatherName":"Fictional Test Parent","program":"Fictional Lab Program","semester":"8",
    "departments":[
      {"departmentCode":"LIBRARY","displayName":"Library","applicability":"REQUIRED","status":"CLEARED","remarks":null,"updatedAt":"2026-12-02T08:00:00Z"},
      {"departmentCode":"FEE_DUES","displayName":"Fee & Dues","applicability":"REQUIRED","status":"ACTION_REQUIRED","remarks":"Rs. 2,500 pending.","updatedAt":"2026-12-02T08:00:00Z"},
      {"departmentCode":"STUDENT_SERVICE","displayName":"Student Service","applicability":"REQUIRED","status":"WAITING","remarks":null,"updatedAt":"2026-12-02T08:00:00Z"},
      {"departmentCode":"LABORATORY","displayName":"Laboratory","applicability":"REQUIRED","status":"WAITING","remarks":null,"updatedAt":"2026-12-02T08:00:00Z"},
      {"departmentCode":"COORDINATION_OFFICE","displayName":"Coordination Office","applicability":"REQUIRED","status":"WAITING","remarks":null,"updatedAt":"2026-12-02T08:00:00Z"}
    ]
  }
}
```

Render department labels as supplied by the API. Keep all five rows. Status values: PENDING, IN_REVIEW, CLEARED, ACTION_REQUIRED, WAITING, NOT_REQUIRED. Applicability: REQUIRED, NOT_REQUIRED, UNDETERMINED. WAITING means queued, not a cleared department. Parent states: IN_PROGRESS, COMPLETED, CANCELLED. A fee hold does not close a request. The sequential engine reads ready PostgreSQL evidence and stops at the first hold; known zero activity can pass. Exempt Lab stays NOT_REQUIRED; legacy rows retain their saved status. No Student-facing department update or simulated payment API.

`GET /student/dashboard` returns `{data:{profile,activeRequest,departments,progress,history}}`. Profile is the six-field object above; activeRequest is the summary (`id,requestReference,reason,status,isActive,submittedAt,closedAt`) or null. Departments use the same array as detail. Progress is `{requiredCount,clearedRequiredCount,actionRequiredCount,notRequiredCount,undeterminedCount}` or null. History is `{closedRequestCount,latestClosedRequest}`. When no active request, departments is empty and progress null; keep closed history visible.

`POST /student/requests/{requestId}/recheck` has no body. Owner-only; checks fresh evidence including earlier departments that may have developed a hold. Returns 200 `{data:StudentRequest}`; repeated closed recheck returns saved result when enabled. On completion, status COMPLETED, isActive false, closedAt set, and all required rows CLEARED (exempt rows NOT_REQUIRED). Refresh dashboard/detail after success. GET does not perform rechecks. After uncertain submission, load list/dashboard before retrying. Use returned request UUID even if immediately completed and absent from activeRequest.

Errors use `{error:{code,message}}`. 401 login again; 403 wrong role; 404 missing/foreign request or profile; 409 ACTIVE_REQUEST_EXISTS or RECHECK_NOT_SUPPORTED; 422 VALIDATION_ERROR or PROFILE_MISMATCH; 503 STUDENT_DATA_UNAVAILABLE (coverage missing), STUDENT_CONFIGURATION_INVALID (provider not enabled/invalid), REQUEST_REFERENCE_UNAVAILABLE, REQUEST_CREATION_UNAVAILABLE or RECHECK_UNAVAILABLE; 500 generic unexpected error. Example: `{"error":{"code":"STUDENT_DATA_UNAVAILABLE","message":"Clearance data is not ready. Please try again later"}}`. Preserve existing data and offer retry. Do not claim a clearance certificate has been issued from a completed response alone.

## Activation and acceptance

Server-only `STUDENT_MOCK_CLEARANCE_ENABLED=true` activates sequential reads in development/test. Disabled mode retains legacy behavior. If a fallback request was saved with all checks pending and no rules available, recheck can evaluate that same request after the provider is enabled and the roster has full coverage. Previous attempts stay in the audit history. Signup requires explicitly configured mail mode and HMAC key. See the [signup environment handoff](issue-40-student-signup-handoff.md).

For the approved roster, Coordination Office is the last required step. It stays `WAITING` while an earlier required department has a hold and clears automatically when all earlier required departments clear. There is no document submission step for these programs. The FYP book handover is an administrative note. The same Student API statuses apply.

For shared certificate, notification, and password APIs, see [Shared account and post-clearance APIs](shared-account-clearance.md).
