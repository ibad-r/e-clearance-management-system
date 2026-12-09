import { describe, expect, it } from "vitest";
import { evaluateSequential } from "./student.sequential";
import { buildSequentialInputs, studentSafeReason, type MockStudentData } from "./student.sequential.data";

const clear: MockStudentData = {
  library: { pendingReturn: false, unpaidFineAmount: 0 },
  feeDues: { outstandingAmount: 0 },
  studentService: { openHold: false },
  laboratory: { required: true, pendingItemReturn: false },
  coordination: { requiredDocumentMissing: false },
};
const run = (data: MockStudentData) => evaluateSequential(buildSequentialInputs(data));

describe("buildSequentialInputs", () => {
  it("all clear completes", () => {
    expect(run(clear).complete).toBe(true);
  });

  it("each single hold blocks at its own department", () => {
    expect(run({ ...clear, library: { pendingReturn: true, unpaidFineAmount: 0 } }).blockingDepartment).toBe("LIBRARY");
    expect(run({ ...clear, library: { pendingReturn: false, unpaidFineAmount: 300 } }).blockingDepartment).toBe("LIBRARY");
    expect(run({ ...clear, feeDues: { outstandingAmount: 2500 } }).blockingDepartment).toBe("FEE_DUES");
    expect(run({ ...clear, studentService: { openHold: true } }).blockingDepartment).toBe("STUDENT_SERVICE");
    expect(run({ ...clear, laboratory: { required: true, pendingItemReturn: true } }).blockingDepartment).toBe("LABORATORY");
    expect(run({ ...clear, coordination: { requiredDocumentMissing: true } }).blockingDepartment).toBe("COORDINATION_OFFICE");
  });

  it("all holds: only Library is ACTION_REQUIRED", () => {
    const r = run({
      library: { pendingReturn: true, unpaidFineAmount: 100 },
      feeDues: { outstandingAmount: 2500 },
      studentService: { openHold: true },
      laboratory: { required: true, pendingItemReturn: true },
      coordination: { requiredDocumentMissing: true },
    });
    expect(r.statuses.LIBRARY).toBe("ACTION_REQUIRED");
    expect(r.statuses.FEE_DUES).toBe("WAITING");
    expect(r.statuses.COORDINATION_OFFICE).toBe("WAITING");
  });

  it("Lab exempt gives NOT_REQUIRED even with a lab item flagged", () => {
    const r = run({ ...clear, laboratory: { required: false, pendingItemReturn: true } });
    expect(r.statuses.LABORATORY).toBe("NOT_REQUIRED");
    expect(r.complete).toBe(true);
  });

  it("partial payment still blocks with the remaining amount", () => {
    const data = { ...clear, feeDues: { outstandingAmount: 1000 } };
    expect(run(data).blockingDepartment).toBe("FEE_DUES");
    expect(studentSafeReason("FEE_DUES", data)).toBe("Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office.");
  });

  it("demo: Rs. 2,500 due then paid then complete", () => {
    const due = { ...clear, feeDues: { outstandingAmount: 2500 } };
    expect(run(due).blockingDepartment).toBe("FEE_DUES");
    expect(studentSafeReason("FEE_DUES", due)).toBe("Pending Fee & Dues clearance: settle outstanding university fees or dues at the Fee & Dues office.");
    expect(run({ ...due, feeDues: { outstandingAmount: 0 } }).complete).toBe(true);
  });

  it("missing dataset or missing department data is rejected", () => {
    expect(() => buildSequentialInputs(undefined)).toThrow();
    expect(() => buildSequentialInputs({ ...clear, feeDues: null })).toThrow();
  });
});