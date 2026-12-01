import { describe, expect, it } from "vitest";
import {
  decideSequentialDepartment,
  sequentialPosition,
  validateSequentialMappings,
} from "./employee.sequential-policy";

const rule = {
  metricKey: "outstanding",
  operator: "EQ",
  expectedValue: 0,
};

const ids = Array.from(
  { length: 14 },
  (_, i) => `fictional-department-${i + 1}`,
);

const mappings = ids.map((departmentId, i) => ({
  departmentId,
  stepOrder: i + 1,
  departmentActive: true,
  ruleActive: true,
  rule,
}));

const stages = () => ids.map((departmentId, i) => ({
  departmentId,
  stepOrder: i + 1,
  status: "LOCKED",
}));

function setStatus(
  rows: ReturnType<typeof stages>,
  index: number,
  status: string,
) {
  const row = rows[index];

  if (!row) {
    throw new Error("Test stage not found");
  }

  row.status = status;
}

describe("Issue 37 sequential clearance", () => {
  it("validates fourteen ordered departments", () => {
    expect(validateSequentialMappings(mappings, ids)).toHaveLength(14);
  });

  it("rejects incomplete catalogs", () => {
    expect(() =>
      validateSequentialMappings(mappings.slice(0, 13), ids)
    ).toThrow();
  });

  it("rejects incorrect canonical order", () => {
    expect(() =>
      validateSequentialMappings(mappings, [...ids].reverse())
    ).toThrow();
  });

  it("rejects inactive departments", () => {
    const invalid = mappings.map((m, i) => ({
      ...m, departmentActive: i !== 0,
    }));

    expect(() =>
      validateSequentialMappings(invalid, ids)
    ).toThrow();
  });

  it("rejects inactive rules", () => {
    const invalid = mappings.map((m, i) => ({
      ...m, ruleActive: i !== 0,
    }));

    expect(() =>
      validateSequentialMappings(invalid, ids)
    ).toThrow();
  });

  it("clears a department when the rule passes", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "PRESENT",
      metrics: { outstanding: 0 },
    }).status).toBe("CLEARED");
  });

  it("requires action when the rule fails", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "PRESENT",
      metrics: { outstanding: 2 },
    }).status).toBe("ACTION_REQUIRED");
  });

  it("recognizes confirmed absence", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "ABSENT",
      datasetVersion: "fictional-v1",
    }).status).toBe("NOT_APPLICABLE");
  });

  it("does not clear unavailable data", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "UNAVAILABLE",
    }).status).toBe("INCOMPLETE");
  });

  it("rejects malformed records", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "PRESENT",
      metrics: { outstanding: "invalid" },
    }).status).toBe("INCOMPLETE");
  });

  it("rejects missing metrics", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "PRESENT",
      metrics: {},
    }).status).toBe("INCOMPLETE");
  });

  it("does not skip a department with an invalid rule", () => {
    expect(decideSequentialDepartment({}, {
      kind: "ABSENT",
      datasetVersion: "fictional-v1",
    }).status).toBe("INCOMPLETE");
  });

  it("requires a dataset version for absence", () => {
    expect(decideSequentialDepartment(rule, {
      kind: "ABSENT",
      datasetVersion: "",
    }).status).toBe("INCOMPLETE");
  });

  it("starts with the first department", () => {
    expect(sequentialPosition(stages())).toMatchObject({
      kind: "NEXT",
      stage: { stepOrder: 1 },
    });
  });

  it("pauses on the current department", () => {
    const rows = stages();
    setStatus(rows, 0, "CLEARED");
    setStatus(rows, 1, "ACTION_REQUIRED");

    expect(sequentialPosition(rows)).toMatchObject({
      kind: "PAUSED",
      stage: { stepOrder: 2 },
    });
  });

  it("resumes at the next unresolved department", () => {
    const rows = stages();
    setStatus(rows, 0, "CLEARED");
    setStatus(rows, 1, "NOT_APPLICABLE");

    expect(sequentialPosition(rows)).toMatchObject({
      kind: "NEXT",
      stage: { stepOrder: 3 },
    });
  });

  it("rejects out-of-order evaluations", () => {
    const rows = stages();
    setStatus(rows, 2, "CLEARED");

    expect(sequentialPosition(rows).kind).toBe("INVALID");
  });

  it("rejects incomplete department rosters", () => {
    expect(sequentialPosition(stages().slice(0, 13)).kind)
      .toBe("INVALID");
  });

  it("completes only when every department is resolved", () => {
    const rows = stages().map((row, i) => ({
      ...row,
      status: i % 2 === 0 ? "CLEARED" : "NOT_APPLICABLE",
    }));

    expect(sequentialPosition(rows).kind).toBe("COMPLETED");
  });
});
