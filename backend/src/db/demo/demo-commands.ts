import { connectDemoDatabase, DEMO_DATABASE_NAME, DEMO_DATABASE_PORT, DEMO_DATABASE_ROLE } from "./demo-database";
import { inspectDemoMigrations, migrateDemoDatabase } from "./demo-migrations";
import { seedDemoDatabase } from "./seed-demo";
import { verifyDemoDatabase } from "./verify-demo";
import { runEmployeeDemoData, updateEmployeeDemoRecord } from "./employee-demo-seed";
import { SafeDiagnosticError } from "../../utils/safe-error";

import { z } from "zod";

export async function runDemoCommand(command: string | undefined, flags: string[] = []): Promise<unknown> {
  if (command === "employee-update") {
    const [caseId, step, count] = flags;
    if (flags.length !== 3 || !z.uuid().safeParse(caseId).success
      || !/^(?:[1-9]|1[0-4])$/.test(step ?? "") || !/^(?:0|[1-9][0-9]?)$/.test(count ?? "")) {
      throw new SafeDiagnosticError("Use demo:employee:update -- <case UUID> <step 1–14> <outstanding count 0–99>");
    }
    const connection = await connectDemoDatabase();
    try {
      return await updateEmployeeDemoRecord(connection.client, caseId!, Number(step), Number(count));
    } finally {
      await connection.close();
    }
  }
  if (!["inspect", "migrate", "seed", "verify", "employee-seed", "employee-verify"].includes(command ?? "")
    || flags.some((flag) => flag !== "--confirm-reviewed")
    || (command !== "migrate" && flags.length > 0)) {
    throw new SafeDiagnosticError("Use demo:inspect, demo:migrate -- --confirm-reviewed, demo:seed, demo:verify, demo:employee:seed or demo:employee:verify");
  }
  if (command === "migrate" && !flags.includes("--confirm-reviewed")) {
    throw new SafeDiagnosticError("Migration requires prior target inspection, SQL review and explicit --confirm-reviewed");
  }
  const connection = await connectDemoDatabase();
  try {
    if (command === "inspect") return {
      target: { host: "127.0.0.1", port: Number(DEMO_DATABASE_PORT), database: DEMO_DATABASE_NAME,
        role: DEMO_DATABASE_ROLE, postgresMajor: 18 },
      ...await inspectDemoMigrations(connection.client),
    };
    if (command === "migrate") return await migrateDemoDatabase(connection.client, true);
    if (command === "seed") return await seedDemoDatabase(connection.client);
    if (command === "employee-seed" || command === "employee-verify") {
      return await runEmployeeDemoData(connection.client, command === "employee-seed");
    }
    return await verifyDemoDatabase(connection.client);
  } finally {
    await connection.close();
  }
}
