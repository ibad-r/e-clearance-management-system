import { describe, expect, it } from "vitest";
import { publicStageStatus, sequentialCaseFields } from "./employee.sequential-view";

const time = new Date("2026-11-29T00:00:00Z");
const completed = { employeeId: "fictional-employee", status: "COMPLETED", submittedAt: time, completedAt: time };
const roster = () => Array.from({ length: 14 }, (_, i) => ({
  departmentId: `fictional-${i + 1}`, stepOrder: i + 1,
  status: "CLEARED", lastCheckedAt: time,
  ruleSnapshot: { workflow: "EMPLOYEE_SEQUENTIAL_V1", completeDemoEmployeeId: completed.employeeId },
  verificationSnapshot: { source: "EMPLOYEE_SEQUENTIAL_VERIFICATION", ruleVersion: "rule-v1", datasetVersion: "data-v1",
    outcome: "CLEARED", reason: "RULE_PASSED" } as Record<string, unknown> | null,
}));

describe("Issue 37 sequential response and certificate gate", () => {
  it("maps legacy storage outcomes only for sequential cases", () => {
    expect(publicStageStatus("OUTSTANDING", true)).toBe("ACTION_REQUIRED");
    expect(publicStageStatus("SKIPPED", true)).toBe("NOT_APPLICABLE");
    expect(publicStageStatus("SKIPPED", false)).toBe("SKIPPED");
    expect(publicStageStatus("OUTSTANDING", false)).toBe("OUTSTANDING");
  });
  it("enables eligibility after fourteen verified decisions", () => {
    expect(sequentialCaseFields(completed, roster(), false, false)).toEqual({
      workflow: "EMPLOYEE_SEQUENTIAL_V1", currentDepartmentId: null, certificateEligible: true,
    });
  });
  it("permits a genuinely absent record with persisted provenance", () => {
    const rows = roster().map((row, i) => i === 0 ? { ...row, status: "SKIPPED",
      verificationSnapshot: { ...row.verificationSnapshot, outcome: "NOT_APPLICABLE", reason: "NO_RELEVANT_RECORD" } } : row);
    expect(sequentialCaseFields(completed, rows, false, false)?.certificateEligible).toBe(true);
  });
  it("permits a formerly outstanding department only after accepted evidence", () => {
    const rows = roster().map((row, i) => i === 0 ? { ...row, verificationSnapshot: {
      ...row.verificationSnapshot, outcome: "ACTION_REQUIRED", latestResolution: {
        source: "EMPLOYEE_SEQUENTIAL_EVIDENCE", outcome: "ACCEPTED", ruleVersion: "rule-v2", datasetVersion: "proof-v1",
      },
    } } : row);
    expect(sequentialCaseFields(completed, rows, false, false)?.certificateEligible).toBe(true);
  });
  it("returns the paused department and prevents early eligibility", () => {
    const rows = roster().map((row, i) => ({ ...row, status: i === 1 ? "OUTSTANDING" : i > 1 ? "LOCKED" : "CLEARED" }));
    expect(sequentialCaseFields({ ...completed, status: "ACTION_REQUIRED", completedAt: null }, rows, true, false))
      .toMatchObject({ currentDepartmentId: "fictional-2", certificateEligible: false });
  });
  it("rejects incomplete, mixed or out-of-order rosters", () => {
    const cases = [roster().slice(0, 13), roster().map((row, i) => i === 0 ? { ...row, status: "LOCKED" } : row),
      roster().map((row, i) => i === 0 ? { ...row, ruleSnapshot: { ...row.ruleSnapshot, workflow: "LEGACY" } } : row)];
    for (const rows of cases) expect(sequentialCaseFields(completed, rows, false, false)?.certificateEligible).toBe(false);
  });
  it("rejects status-only completion with missing provenance or unresolved issues", () => {
    expect(sequentialCaseFields(completed, roster().map(row => ({ ...row, verificationSnapshot: null })), false, false)?.certificateEligible).toBe(false);
    expect(sequentialCaseFields(completed, roster(), true, false)?.certificateEligible).toBe(false);
    expect(sequentialCaseFields(completed, roster(), false, true)?.certificateEligible).toBe(false);
    expect(sequentialCaseFields({ ...completed, completedAt: null }, roster(), false, false)?.certificateEligible).toBe(false);
    expect(sequentialCaseFields({ ...completed, status: "IN_PROGRESS" }, roster(), false, false)?.certificateEligible).toBe(false);
  });
  it("does not reinterpret a historical workflow as sequential", () => {
    expect(sequentialCaseFields(completed, roster().map(row => ({ ...row, ruleSnapshot: {} })), false, false)).toBeUndefined();
  });
});
