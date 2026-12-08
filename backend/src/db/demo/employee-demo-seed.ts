import { isDeepStrictEqual } from "node:util";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as s from "../schema";
import type { StudentMockTransaction } from "../student-mock";
import { assertDemoDatabase } from "./demo-database";
import { assertDemoMigrations } from "./demo-migrations";
import { employeeDemo as data } from "./employee-demo-data";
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
  checkRows(await tx.select().from(s.clearanceRules).where(inArray(s.clearanceRules.id, data.rules.map(row => row.id))), data.rules);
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
  checkRows(saved, records);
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
