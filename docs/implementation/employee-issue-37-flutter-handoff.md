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

New stage states: `LOCKED` (not checked), `CHECKING` (incomplete; contact support), `CLEARED`, `NOT_APPLICABLE` (verified absence), `ACTION_REQUIRED` (paused, evidence needed). Old `OUTSTANDING`/`SKIPPED` remain historical storage/API values. For new cases render `outstandingNote` as plain text; never show private evidence or rules. `currentDepartmentId` is not a stage UUID; find the current stage by departmentId and its open issue by requestStageId. Do not mark later locked stages resolved. Progress uses existing `totalStages`, `clearedStages`, `outstandingStages`, `skippedStages` fields; skipped means NOT_APPLICABLE for new cases. Example partial case projection (not a full response):

```json
{"status":"ACTION_REQUIRED","workflow":"EMPLOYEE_SEQUENTIAL_V1","currentDepartmentId":"22222222-2222-4222-8222-222222222222","certificateEligible":false,"certificateId":null,"progress":{"totalStages":14,"clearedStages":1,"outstandingStages":1,"skippedStages":0}}
```

## Evidence and resume

POST `/employee/issues/{issueId}/resolutions` for the currently paused open issue only. Generate a UUID for each intentional evidence attempt. Evidence reference is an opaque configured demo reference, not a URL or file upload. Submit:

```json
{"submissionId":"11111111-1111-4111-8111-111111111111","explanation":"Fictional proof of resolution","evidenceReference":"demo-proof-01"}
```

Explanation 3-1000 trimmed characters; reference 8-128 ASCII letters, digits, underscore or hyphen. No client verdict or metrics. 201 envelope `data` has `resolutionId`, `decision` (`ACCEPTED` or `REJECTED`) and `case` (full refreshed CaseDetail). Example envelope excerpt:

```json
{"data":{"resolutionId":"11111111-1111-4111-8111-111111111111","decision":"REJECTED","case":{"status":"ACTION_REQUIRED","certificateEligible":false}}}
```

The example omits remaining CaseDetail fields for readability. Both decisions are successful recorded submissions. Rejection keeps the current issue open and gives an actionable reason; acceptance resolves it and resumes evaluation at the next step, possibly pausing again. A repeated submission UUID or stale issue returns 409; refresh the case before deciding whether a new evidence attempt is needed. Do not auto-retry using a different UUID on timeout. Refresh list/detail after submission, on foreground, and via pull-to-refresh. GET never evaluates rules.

## Completion and errors

`COMPLETED` plus `certificateEligible: true` means the server verified the full fourteen-area roster with no outstanding issues. All departments must be CLEARED or legitimately NOT_APPLICABLE. `certificateId` may still be null: eligibility is not PDF issuance. Existing historical certificate behavior is distinct. No new certificate download or PDF creation endpoint is delivered in this slice.

401 invalid authentication; 403 wrong role/FC context; 404 missing or foreign case/issue or retired HR route; 409 active case, stale evidence or duplicate submission; 422 invalid strict body, UUID or query; 503 missing workflow configuration; 500 sanitized unexpected failure. Read server `error.code` and `error.message`.

## Demo and review limits

`EMPLOYEE_SEQUENTIAL_CONFIG_PATH` supplies server-only JSON: catalogVersion, datasetVersion, catalogByCategory (exactly fourteen ordered distinct department UUIDs per configured category), completeDemoEmployeeIds (verified complete fictional dataset), optional resolutionEvidence entries scoped by employeeId, departmentId and reference with rule, metrics, datasetVersion; visibleReasons. An active matching category template and valid rules must exist in the DB. Missing data is NOT_APPLICABLE only within a configured complete demo dataset; missing or malformed configuration does not clear. Never publish credentials or real evidence. Existing Student configuration remains separate. Historical pending HR disposition requires supervisor approval. The Issue #26 OpenAPI generator is historical; do not rerun it to regenerate this new contract. Full regression results and deployment/mobile integration remain to be verified.

For the 15-profile Employee signup and clearance demo, see [Issue #47](employee-demo-47.md).
