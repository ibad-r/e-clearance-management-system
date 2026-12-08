import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as s from "../schema";
import type { StudentMockTransaction } from "../student-mock";
import { assertDemoDatabase } from "./demo-database";
import { assertDemoMigrations } from "./demo-migrations";
import { employeeDemo as data, employeeDemoMetricKey } from "./employee-demo-data";
import { SafeDiagnosticError } from "../../utils/safe-error";

const profiles = data.roster.map(entry => entry.profile);
const records = data.pairs.flatMap(pair => pair.record ? [pair.record] : []);

function checkRows<T extends { id: string }>(actual: readonly T[], expected: readonly Partial<T>[]) {
  const byId = new Map(actual.map(row => [row.id, row]));
  if (actual.length !== expected.length || expected.some(row => {
    const found = row.id && byId.get(row.id);
    return !found || Object.entries(row).some(([key, value]) =>
      !isDeepStrictEqual(found[key as keyof T], value));
  })) throw new SafeDiagnosticError("Employee demo dataset differs from the reviewed fixtures");
}

async function verifyEmployeeRows(tx: StudentMockTransaction) {
  checkRows(await tx.select().from(s.employeeCategories).where(eq(s.employeeCategories.id, data.category.id)), [data.category]);
  checkRows(await tx.select().from(s.workflowTemplates).where(eq(s.workflowTemplates.categoryId, data.category.id)), [data.template]);
  checkRows(await tx.select().from(s.clearanceDepartments).where(inArray(s.clearanceDepartments.id, data.departments.map(row => row.id))), data.departments);
  const rules = await tx.select().from(s.clearanceRules).where(inArray(s.clearanceRules.id, data.rules.map(row => row.id)));
  checkRows(rules.map(rule => ({
    ...rule,
    failMessage: rule.failMessage === "Fictional outstanding items require evidence."
      ? "Fictional outstanding department items." : rule.failMessage,
  })), data.rules);
  const mappings = await tx.select().from(s.workflowStageTemplates)
    .where(eq(s.workflowStageTemplates.templateId, data.template.id)).orderBy(asc(s.workflowStageTemplates.stepOrder));
  checkRows(mappings, data.mappings);
  const roster = await tx.select({ profile: s.employees, email: s.users.email, role: s.users.role })
    .from(s.employees).leftJoin(s.users, eq(s.employees.userId, s.users.id))
    .where(eq(s.employees.categoryId, data.category.id));
  checkRows(roster.map(row => row.profile), profiles);
  const aliases = new Map(data.roster.map(entry => [entry.profile.id, entry.email]));
  if (roster.some(row => row.profile.userId && (row.role !== "EMPLOYEE" || row.email !== aliases.get(row.profile.id)))) {
    throw new SafeDiagnosticError("Employee demo profile has an unexpected account link");
  }
  const saved = await tx.select().from(s.departmentDemoRecords)
    .where(inArray(s.departmentDemoRecords.employeeId, profiles.map(profile => profile.id)));
  checkRows(saved, records.map(({ id, employeeId, departmentId }) => ({ id, employeeId, departmentId })));
  if (saved.some(({ values }) => Object.keys(values).length !== 1
    || !validOutstandingCount(values[employeeDemoMetricKey]))) {
    throw new SafeDiagnosticError("Employee demo records contain invalid metrics");
  }
  return {
    profiles: roster.length, clearanceAreas: mappings.length, coveredPairs: data.pairs.length,
    departmentRecords: saved.length, explicitNoRecordPairs: data.pairs.length - saved.length,
  };
}

export async function runEmployeeDemoData(client: PoolClient, seed: boolean) {
  await assertDemoDatabase(client);
  await assertDemoMigrations(client);
  return drizzle({ client, schema: s }).transaction(async tx => {
    if (seed) {
      await tx.execute(sql`select pg_advisory_xact_lock(47, 20261208)`);
      await tx.select({ id: s.workflowTemplates.id }).from(s.workflowTemplates)
        .where(eq(s.workflowTemplates.id, data.template.id)).for("update");
      const [used] = await tx.select({ id: s.clearanceRequests.id }).from(s.clearanceRequests)
        .where(eq(s.clearanceRequests.templateId, data.template.id)).limit(1);
      if (!used) {
        await tx.insert(s.employeeCategories).values(data.category).onConflictDoNothing();
        await tx.insert(s.clearanceDepartments).values(data.departments).onConflictDoNothing();
        await tx.insert(s.clearanceRules).values(data.rules).onConflictDoNothing();
        await tx.insert(s.workflowTemplates).values(data.template).onConflictDoNothing();
        await tx.insert(s.workflowStageTemplates).values(data.mappings).onConflictDoNothing();
        await tx.insert(s.employees).values(profiles).onConflictDoNothing();
        await tx.insert(s.departmentDemoRecords).values(records).onConflictDoNothing();
      }
    }
    return verifyEmployeeRows(tx);
  }, { isolationLevel: seed ? "read committed" : "repeatable read", accessMode: seed ? "read write" : "read only" });
}

function validOutstandingCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 99;
}

export async function updateEmployeeDemoRecord(client: PoolClient, caseId: string, step: number, count: number) {
  await assertDemoDatabase(client);
  await assertDemoMigrations(client);
  const department = data.departments[step - 1];
  if (!department || !Number.isInteger(step) || !validOutstandingCount(count)) {
    throw new SafeDiagnosticError("Provide a demo case UUID, a department step from 1 to 14, and an outstanding count from 0 to 99");
  }
  return drizzle({ client, schema: s }).transaction(async tx => {
    const [request] = await tx.select().from(s.clearanceRequests).where(and(
      eq(s.clearanceRequests.id, caseId), eq(s.clearanceRequests.templateId, data.template.id),
    )).for("update");
    const fixture = request && records.find(row => row.employeeId === request.employeeId && row.departmentId === department.id);
    if (!fixture) throw new SafeDiagnosticError("Case and department must match an existing fictional demo record");
    const [stage] = await tx.select().from(s.requestStages).where(and(
      eq(s.requestStages.requestId, caseId), eq(s.requestStages.departmentId, department.id),
    )).for("update");
    const [record] = await tx.select().from(s.departmentDemoRecords).where(and(
      eq(s.departmentDemoRecords.id, fixture.id), eq(s.departmentDemoRecords.employeeId, fixture.employeeId),
      eq(s.departmentDemoRecords.departmentId, fixture.departmentId),
    )).for("update");
    if (!stage || !record || stage.stepOrder !== step) throw new SafeDiagnosticError("Demo record or case stage is missing");
    const values = { [employeeDemoMetricKey]: count };
    const changed = !isDeepStrictEqual(record.values, values);
    if (changed) {
      if (request.status !== "ACTION_REQUIRED" || stage.status !== "OUTSTANDING") {
        throw new SafeDiagnosticError("Only the current outstanding department can be updated");
      }
      await tx.update(s.departmentDemoRecords).set({ values })
        .where(eq(s.departmentDemoRecords.id, record.id));
    }
    return { caseId, step, outstandingCount: count, changed };
  });
}
