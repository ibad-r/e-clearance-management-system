# Issue #37 Employee mobile handoff - sequential clearance

Review draft based on the local Issue #37 implementation. Do not treat this as deployed API acceptance. The Student contract is unchanged. Supersedes the questionnaire/HR section of the Issue #26 handoff for new Employee cases.

## Operations

Base `/api/v1`, authenticated `EMPLOYEE` bearer token. Reuse `GET /employee/profile`, `POST /employee/cases`, `GET /employee/cases`, `GET /employee/cases/{caseId}`. New `POST /employee/issues/{issueId}/resolutions`. HR list/detail/confirm endpoints are retired (404). No duplicate read endpoint.

Submit JSON (201, `{ "data": CaseDetail }`):

```json
{"lastWorkingDate":"2026-12-31","reasonForLeaving":"Fictional resignation","employeeRemarks":null}
```

Date-only; reason 3-500 trimmed characters; remarks optional nullable max 1000. No questionnaire, identity, role, status, template or selection in the body. The server owns identity and fourteen-department order. One active case per Employee. New requests never enter `PENDING_HR_VERIFICATION`.

## Reading results

Keep existing CaseDetail fields and ordered `stages`, `issues`, `approvals`, `progress`. Sequential cases add `workflow: "EMPLOYEE_SEQUENTIAL_V1"`, `currentDepartmentId` (department UUID or null), `certificateEligible` (boolean). Historical cases may omit these. The old questionnaireVersion/questionnaireAnswers/departmentRecommendation/hrSelection/confirmedDepartmentIds are deprecated compatibility fields; null or empty on new cases. Historical statuses are still readable; do not resume a legacy HR case using the new endpoint.

New stage states: `WAITING` (not checked), `CHECKING` (incomplete; contact support), `CLEARED`, `NOT_APPLICABLE` (verified absence), `ACTION_REQUIRED` (paused, department action needed). Old `OUTSTANDING`/`SKIPPED` remain historical storage/API values. For new cases render `outstandingNote` as plain text; never show private metrics or rules. `currentDepartmentId` is not a stage UUID; find the current stage by departmentId and its open issue by requestStageId. Do not mark later waiting stages resolved. Progress uses existing `totalStages`, `clearedStages`, `outstandingStages`, `skippedStages` fields; skipped means NOT_APPLICABLE for new cases. Example partial case projection (not a full response):

```json
{"status":"ACTION_REQUIRED","workflow":"EMPLOYEE_SEQUENTIAL_V1","currentDepartmentId":"22222222-2222-4222-8222-222222222222","certificateEligible":false,"certificateId":null,"progress":{"totalStages":14,"clearedStages":1,"outstandingStages":1,"skippedStages":0}}
```

## Recheck Clearance

Show **Recheck Clearance** for an `ACTION_REQUIRED` case. Send
`POST /employee/cases/{caseId}/recheck` with the bearer token and JSON
`{"departmentId":"<currentDepartmentId>"}`. HTTP 200 returns `{ "data": CaseDetail }`.
Render the returned reason and stages. The current area stays `ACTION_REQUIRED`
until the backend record clears. On clearance the server evaluates the next
area. Later areas show `WAITING` until reached. On
`409 CLEARANCE_STAGE_CHANGED`, reload the case before rechecking again.
The Employee issue screen displays the server-returned status and reason and
exposes **Recheck Clearance** as its only resolution action. Remove any legacy
file picker, camera or gallery, attachment, evidence note or reference field,
and evidence accepted or rejected submission controls from this screen.
A regular GET refresh displays the persisted case. Only the recheck POST
evaluates the latest department record.
Follow the [Issue #47 demo guide](employee-demo-47.md) for the guarded data update.

## Completion and errors

`COMPLETED` plus `certificateEligible: true` means the server verified the full fourteen-area roster with no outstanding issues. All departments must be CLEARED or legitimately NOT_APPLICABLE. `certificateId` may still be null: eligibility is not PDF issuance. Existing historical certificate behavior is distinct. No new certificate download or PDF creation endpoint is delivered in this slice.

401 invalid authentication; 403 wrong role/FC context; 404 missing or foreign case/issue or retired HR route; 409 active case, stale clearance stage; 422 invalid strict body, UUID or query; 503 missing workflow configuration; 500 sanitized unexpected failure. Read server `error.code` and `error.message`.

## Demo and review limits

`EMPLOYEE_SEQUENTIAL_CONFIG_PATH` supplies server-only JSON: catalogVersion, datasetVersion, catalogByCategory (exactly fourteen ordered distinct department UUIDs per configured category), completeDemoEmployeeIds (verified complete fictional dataset), visibleReasons. An active matching category template and valid rules must exist in the DB. Missing data is NOT_APPLICABLE only within a configured complete demo dataset; missing or malformed configuration does not clear. Keep credentials and real data private. Existing Student configuration remains separate. Historical pending HR disposition requires supervisor approval. The Issue #26 OpenAPI generator is historical; do not rerun it to regenerate this new contract. Full regression results and deployment/mobile integration remain to be verified.

For the 15-profile Employee signup and clearance demo, see [Issue #47](employee-demo-47.md).

For shared certificate, notification, and password APIs, see [Shared account and post-clearance APIs](shared-account-clearance.md).
