# Shared account and post-clearance APIs

The Student and Employee apps use the same account endpoints and existing bearer
JWT. The [OpenAPI contract](../references/openapi_employee_v1.yaml) defines the
request and response schemas. This backend change requires migration
`0010_shared_account_clearance` after the Employee demo migration from PR #48.

## Flutter handoff

| Action | Request | Success |
| --- | --- | --- |
| Download certificate | `GET /api/v1/certificates/{clearanceId}/pdf` | `200 application/pdf` and an attachment filename |
| Verify QR | `GET /api/v1/certificates/verify/{token}` | `200 {data: {valid, reference, type, issuedAt}}` |
| List notifications | `GET /api/v1/notifications?limit=20&offset=0&unread=true` | `200 {data: {items, unreadCount, nextOffset}}` |
| Mark one read | `POST /api/v1/notifications/{notificationId}/read` | `204` |
| Mark all read | `POST /api/v1/notifications/read-all` | `204` |
| Change password | `POST /api/v1/auth/change-password` with `currentPassword`, `newPassword`, `confirmPassword` | `204`, return to sign-in |
| Start recovery | `POST /api/v1/auth/forgot-password/start` with `email` | `202 {message}` |
| Verify recovery code | `POST /api/v1/auth/forgot-password/verify` with `email`, `otp` | `200 {data: {resetProof, expiresIn}}` |
| Reset password | `POST /api/v1/auth/forgot-password/reset` with `resetProof`, `newPassword`, `confirmPassword` | `204`, return to sign-in |

Send a bearer token for downloads, notifications, and change password. QR
verification and all three recovery calls are public. The PDF path uses the
Student request UUID or Employee case UUID. Successful responses with status
`204` have an empty body. Notification items contain `id`, `type`, `title`,
`message`, `createdAt`, and nullable `readAt`. Omit the unread filter to show all
items. A null `nextOffset` marks the last page. After a read action refresh the
feed and badge. Feed items come from persisted server events.

- Certificate download returns `404 NOT_FOUND` for a missing or foreign record,
  `409 CERTIFICATE_INELIGIBLE` for an incomplete or ineligible clearance, and
  `503 CERTIFICATE_UNAVAILABLE` when issuing is disabled or the existing
  certificate cannot be safely downloaded. QR verification returns
  `404 {data: {valid: false}}` for invalid, unknown, or revoked tokens and
  `429 RATE_LIMITED` when throttled. The public payload omits holder information.
- A recovery code is a six-digit string and lasts five minutes. The reset proof
  lasts five minutes and is single-use. Start gives the same `202` message for
  eligible, unknown, throttled, or delivery-disabled addresses.
- Change and reset accept a new password of 12–128 characters and a matching
  confirmation. A current-password reuse is rejected. Invalid payloads return
  `400 VALIDATION_ERROR`. Failed change returns
  `400 PASSWORD_CHANGE_REJECTED`; failed verification or reset returns
  `400 INVALID_RECOVERY`. After a successful password write, all earlier JWTs
  fail authentication because the server checks the account token version.
- An expired or invalid JWT returns `401`. A protected operation restricted to
  Student and Employee returns `403` for another role. Unknown and foreign
  notification IDs give the same `404` result.

## Server configuration

- Set `CERTIFICATE_PUBLIC_ORIGIN` to the public API origin without a path or
  query. Use HTTPS in production. HTTP is available for localhost development.
  Use an origin reachable from the QR scanner. Set a persistent
  `CERTIFICATE_VERIFICATION_HMAC_KEY` containing 32 random bytes as 64 hex
  characters. Existing downloads use this key to regenerate the same token
  from the random certificate UUID. The database holds only the token digest.
  Preserve the key and verification origin for existing certificates. A
  reissue/key rotation flow is outside this change.
- The PDF is generated from a saved issuance snapshot containing holder identity,
  clearance outcome, area statuses, and issuance metadata. It carries an
  explicit unsigned label. Use the `revoked_at` field under normal privileged
  database change control for revocation. Legacy certificate rows without a
  snapshot require a separate migration or reissue decision.
- Set `PASSWORD_RECOVERY_HMAC_KEY` to a separate 32-byte random hex secret.
  For local development, set `NODE_ENV=development` and
  `PASSWORD_RECOVERY_MAIL_MODE=mailpit`. Recovery SMTP is pinned to
  `127.0.0.1:1025`. Employee synthetic aliases require the verified Employee
  demo runtime as well. Keep Mailpit forwarding, relay and release disabled.
- For production, set `NODE_ENV=production`, `PASSWORD_RECOVERY_MAIL_MODE=smtp`,
  `PASSWORD_RECOVERY_SMTP_HOST`, `PASSWORD_RECOVERY_SMTP_USER`,
  `PASSWORD_RECOVERY_SMTP_PASSWORD`, and `PASSWORD_RECOVERY_SMTP_FROM`.
  SMTP uses implicit TLS on port 465 with certificate verification. Recovery
  requires a registered active Student account at `students.riphah.edu.pk` or a
  registered active Employee account at `riphah.edu.pk`. Synthetic Employee demo
  aliases are blocked from production transport. The code becomes usable only
  after SMTP accepts it. Recovery has no external fallback in development.
- Recovery uses capped attempts, resend cooldowns, per-address and global
  windows. Public certificate verification is capped at 30 attempts per remote
  IP and 600 globally per minute. A deployment behind a proxy should expose
  these endpoints through its existing trusted ingress rate limiting. Keep
  sensitive request bodies and certificate verification paths out of access logs.

## Verify locally

Run typecheck, lint, build, unit, integration, and demo tests from `backend`.
The mounted workflow suite exercises both roles using a fresh PostgreSQL
database. With local Mailpit running, set `ISSUE45_RUN_MAILPIT=1` for the
Student signup and shared recovery integration tests. Run the Employee recheck
smoke script against a freshly seeded demo by following the
[Employee demo handoff](employee-demo-47.md).
