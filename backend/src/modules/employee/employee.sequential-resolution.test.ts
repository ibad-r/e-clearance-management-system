import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sequentialConfigSchema } from "./employee.sequential-config";
import { resolutionSubmissionSchema } from "./employee.schemas";
import { decideResolutionEvidence } from "./employee.sequential-resolution";

const employeeId = randomUUID();
const departmentId = randomUUID();
const ref = "fictional-proof-01";
const rule = { metricKey: "verified", operator: "EQ", expectedValue: true };
const configuration = (verified: boolean) => sequentialConfigSchema.parse({
  catalogVersion: "test-v1", datasetVersion: "test-v1", catalogByCategory: {}, completeDemoEmployeeIds: [employeeId],
  resolutionEvidence: [{ employeeId, departmentId, reference: ref, datasetVersion: "fictional-proof-v1", rule, metrics: { verified } }],
});
const input = { submissionId: randomUUID(), explanation: "Fictional proof", evidenceReference: ref };

describe("Issue 37 evidence rules", () => {
  it("accepts only configured passing evidence", () => {
    expect(decideResolutionEvidence(configuration(true), employeeId, departmentId, ref)).toMatchObject({ accepted: true, reason: "EVIDENCE_RULE_PASSED" });
  });
  it("rejects configured failing evidence", () => {
    expect(decideResolutionEvidence(configuration(false), employeeId, departmentId, ref).accepted).toBe(false);
  });
  it("rejects unknown references, missing config and other employee or department records", () => {
    expect(decideResolutionEvidence(undefined, employeeId, departmentId, ref).accepted).toBe(false);
    expect(decideResolutionEvidence(configuration(true), employeeId, departmentId, "wrong-reference").accepted).toBe(false);
    expect(decideResolutionEvidence(configuration(true), randomUUID(), departmentId, ref).accepted).toBe(false);
    expect(decideResolutionEvidence(configuration(true), employeeId, randomUUID(), ref).accepted).toBe(false);
  });
  it("rejects client-controlled acceptance, status and metrics", () => {
    expect(resolutionSubmissionSchema.parse(input)).toEqual(input);
    for (const extra of [{ accepted: true }, { status: "CLEARED" }, { metrics: { verified: true } }]) {
      expect(resolutionSubmissionSchema.safeParse({ ...input, ...extra }).success).toBe(false);
    }
  });
  it("rejects arbitrary URLs and empty explanations", () => {
    expect(resolutionSubmissionSchema.safeParse({ ...input, evidenceReference: "https://example.invalid/proof" }).success).toBe(false);
    expect(resolutionSubmissionSchema.safeParse({ ...input, explanation: " " }).success).toBe(false);
  });
});
