import { readFileSync } from "node:fs";
import { z } from "zod";
import { pinnedRuleSchema, visibleReasonsSchema } from "../verification/verification.policy";

const uuid = z.uuid().refine(value => value === value.toLowerCase());
const version = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);
export const sequentialConfigSchema = z.strictObject({
  catalogVersion: version,
  datasetVersion: version,
  catalogByCategory: z.record(uuid, z.array(uuid).length(14)
    .refine(ids => new Set(ids).size === 14)),
  // Only explicitly verified fictional employees whose complete 14-area dataset is loaded.
  completeDemoEmployeeIds: z.array(uuid).refine(ids => new Set(ids).size === ids.length),
  noRecordDepartmentsByEmployee: z.record(uuid, z.array(uuid)).optional(),
  // Server-owned fictional proof records. Never accept client-provided metrics.
  resolutionEvidence: z.array(z.strictObject({
    employeeId: uuid,
    departmentId: uuid,
    reference: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
    datasetVersion: version,
    rule: pinnedRuleSchema,
    metrics: z.record(z.string(), z.union([z.number(), z.string().min(1), z.boolean()])),
  })).refine(rows => new Set(rows.map(row =>
    `${row.employeeId}:${row.departmentId}:${row.reference}`)).size === rows.length).optional(),
  visibleReasons: visibleReasonsSchema.default({}),
});
export type SequentialConfig = z.infer<typeof sequentialConfigSchema>;

export function loadSequentialConfig(path = process.env.EMPLOYEE_SEQUENTIAL_CONFIG_PATH) {
  if (!path) return undefined;
  try {
    return sequentialConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch {
    throw new Error("Invalid Employee sequential clearance configuration");
  }
}
