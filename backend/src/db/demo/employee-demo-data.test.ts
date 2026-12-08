import { expect, it } from "vitest";
import { decideSequentialDepartment } from "../../modules/employee/employee.sequential-policy";
import { sequentialConfigSchema } from "../../modules/employee/employee.sequential-config";
import { employeeDemo as data, employeeDemoSequentialConfig as config } from "./employee-demo-data";

it("covers all 210 pairs, the fourteen first holds, and the completed no-record scenario", () => {
  expect(sequentialConfigSchema.parse(config)).toBeDefined();
  expect(data.pairs).toHaveLength(210);
  expect(new Set(data.pairs.map(pair => `${pair.employeeId}:${pair.departmentId}`)).size).toBe(210);
  expect(new Set(data.roster.map(entry => entry.profile.employeeNumber)).size).toBe(15);
  for (const [index, { profile }] of data.roster.entries()) {
    const outcomes = data.pairs.filter(pair => pair.employeeId === profile.id).map((pair, area) =>
      decideSequentialDepartment(data.rules[area], pair.record
        ? { kind: "PRESENT", metrics: pair.record.values }
        : { kind: "ABSENT", datasetVersion: config.datasetVersion }).status);
    if (index === 14) {
      expect(outcomes).toEqual([...Array<string>(13).fill("CLEARED"), "NOT_APPLICABLE"]);
      continue;
    }
    expect(outcomes).toHaveLength(14);
    expect(outcomes.indexOf("ACTION_REQUIRED")).toBe(index);
    expect(outcomes.lastIndexOf("ACTION_REQUIRED")).toBe(index === 0 ? 1 : index);
  }
});
