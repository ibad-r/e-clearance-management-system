import { describe, expect, it } from "vitest";
import { evaluateSequential, SEQUENTIAL_ORDER, type CheckOutcome, type SequentialInput } from "./student.sequential";

function build(outcomes: Partial<Record<string, CheckOutcome>>, labRequired = true): SequentialInput[] {
  return SEQUENTIAL_ORDER.map((code) => ({
    departmentCode: code,
    required: code === "LABORATORY" ? labRequired : true,
    outcome: outcomes[code] ?? "PASS",
  }));
}

describe("evaluateSequential", () => {
  it("all clear completes", () => {
    const r = evaluateSequential(build({}));
    expect(r.complete).toBe(true);
    expect(Object.values(r.statuses).every((s) => s === "CLEARED")).toBe(true);
  });

  it("fee due blocks and later steps wait", () => {
    const r = evaluateSequential(build({ FEE_DUES: "FAIL" }));
    expect(r.blockingDepartment).toBe("FEE_DUES");
    expect(r.statuses).toEqual({
      LIBRARY: "CLEARED", FEE_DUES: "ACTION_REQUIRED", STUDENT_SERVICE: "WAITING",
      LABORATORY: "WAITING", COORDINATION_OFFICE: "WAITING",
    });
  });

  it("Library + Lab holds: only Library is ACTION_REQUIRED", () => {
    const r = evaluateSequential(build({ LIBRARY: "FAIL", LABORATORY: "FAIL" }));
    expect(r.statuses.LIBRARY).toBe("ACTION_REQUIRED");
    expect(r.statuses.LABORATORY).toBe("WAITING");
  });

  it("Lab exempt is NOT_REQUIRED", () => {
    const r = evaluateSequential(build({}, false));
    expect(r.statuses.LABORATORY).toBe("NOT_REQUIRED");
    expect(r.complete).toBe(true);
  });

  it("incomplete data is rejected", () => {
    expect(() => evaluateSequential(build({ STUDENT_SERVICE: "INCOMPLETE" }))).toThrow();
  });
});