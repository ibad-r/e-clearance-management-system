const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const api = "http://127.0.0.1:4000/api/v1";
const mailpit = "http://127.0.0.1:8025";
const email = "employee01@riphah.edu.pk";

async function post(path, data, status, token) {
  const response = await fetch(api + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${result.error?.code ?? "unexpected status"}`);
  return result;
}

async function inbox() {
  const response = await fetch(mailpit + "/api/v1/messages", { signal: AbortSignal.timeout(5000) });
  assert.ok(response.ok, "Local Mailpit inbox unavailable");
  return (await response.json()).messages;
}

function update(caseId, step, count) {
  const output = execFileSync(process.execPath, [
    "--import", "tsx", "src/db/demo/run-demo.ts", "employee-update", caseId, String(step), String(count),
  ], { encoding: "utf8", timeout: 15000 });
  return JSON.parse(output);
}

async function main() {
  const password = randomBytes(24).toString("hex");
  const previous = new Set((await inbox()).map(message => message.ID));
  await post("/auth/employee/signup/start", { email }, 202);
  const message = (await inbox()).find(item => !previous.has(item.ID) && item.To.some(to => to.Address === email));
  assert.ok(message, "Expected fresh alias 01 and an OTP from local Mailpit");
  const response = await fetch(mailpit + "/api/v1/message/" + encodeURIComponent(message.ID), { signal: AbortSignal.timeout(5000) });
  const otp = (await response.json()).Text.match(/\b[0-9]{6}\b/)?.[0];
  assert.ok(otp, "Local Mailpit message did not contain an OTP");
  const { signupProof } = await post("/auth/employee/signup/verify", { email, otp }, 200);
  await post("/auth/employee/signup/complete", { signupProof, password, confirmPassword: password }, 201);
  const { accessToken } = await post("/auth/login", { email, password }, 200);
  const { data: initial } = await post("/employee/cases", {
    lastWorkingDate: "2027-01-31", reasonForLeaving: "Fictional recheck smoke test",
  }, 201, accessToken);

  const recheck = async (departmentId, status = 200) =>
    (await post(`/employee/cases/${initial.id}/recheck`, { departmentId }, status, accessToken)).data;
  assert.equal(initial.stages[0].status, "ACTION_REQUIRED");
  assert.ok(initial.stages.slice(1).every(stage => stage.status === "WAITING"));
  assert.equal(update(initial.id, 1, 2).changed, true);
  const stillPaused = await recheck(initial.currentDepartmentId);
  assert.equal(stillPaused.status, "ACTION_REQUIRED");
  assert.match(stillPaused.stages[0].outstandingNote, /Outstanding demo items: 2/);
  assert.equal(stillPaused.issues.length, 1);
  assert.equal(stillPaused.currentDepartmentId, initial.currentDepartmentId);
  assert.equal(stillPaused.stages[0].status, "ACTION_REQUIRED");
  assert.ok(stillPaused.stages.slice(1).every(stage => stage.status === "WAITING"));
  assert.equal(update(initial.id, 1, 0).changed, true);
  assert.equal(update(initial.id, 1, 0).changed, false);

  const refreshed = await fetch(api + `/employee/cases/${initial.id}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(refreshed.status, 200);
  const { data: beforeRecheck } = await refreshed.json();
  assert.equal(beforeRecheck.currentDepartmentId, initial.currentDepartmentId);
  assert.equal(beforeRecheck.stages[0].status, "ACTION_REQUIRED");
  assert.ok(beforeRecheck.stages.slice(1).every(stage => stage.status === "WAITING"));

  const resumed = await recheck(initial.currentDepartmentId);
  assert.equal(resumed.id, initial.id);
  assert.equal(resumed.stages[0].status, "CLEARED");
  assert.equal(resumed.stages[1].status, "ACTION_REQUIRED");
  assert.equal(resumed.currentDepartmentId, resumed.stages[1].departmentId);
  assert.ok(resumed.stages.slice(2).every(stage => stage.status === "WAITING"));
  await recheck(initial.currentDepartmentId, 409);

  assert.equal(update(initial.id, 2, 0).changed, true);
  const complete = await recheck(resumed.currentDepartmentId);
  assert.equal(complete.status, "COMPLETED");
  assert.equal(complete.certificateEligible, true);
  assert.ok(complete.issues.every(issue => issue.status === "RESOLVED"));
  console.log("Employee recheck smoke passed: HDS hold → guarded update → HDS cleared → Finance active → completed.");
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
