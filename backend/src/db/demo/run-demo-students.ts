import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { formatSafeError, SafeDiagnosticError } from "../../utils/safe-error";
import * as schema from "../schema";
import { connectDemoDatabase } from "./demo-database";
import { assertDemoMigrations } from "./demo-migrations";
import { seedFixedStudents, seedPrivateStudentRoster } from "./seed-students";
import { isStudentDemoOperation, resetFixedStudent, resolveStudentMockIssue } from "./student-demo-ops";
import { parseRosterCsv, parseSeedPolicy } from "./student-roster";

async function run([command, ...args]: string[]) {
  const connection = await connectDemoDatabase();
  try {
    await assertDemoMigrations(connection.client);
    const database = drizzle({ client: connection.client, schema });
    if (command === "fixtures" && args.length === 0) {
      return await seedFixedStudents(database, process.env.STUDENT_DEMO_PASSWORD ?? "");
    }
    if (command === "import" && args.length === 2) {
      const [csv, config] = await Promise.all(args.map((path) => readFile(path, "utf8")));
      const policy = parseSeedPolicy(config!);
      return await seedPrivateStudentRoster(database, parseRosterCsv(csv!, policy), policy);
    }
    if (command === "resolve" && args.length === 3) {
      const [sapId, operation, reference] = args;
      if (/^\d{1,32}$/.test(sapId!) && isStudentDemoOperation(operation!) && reference!.trim()) {
        return await resolveStudentMockIssue(database, sapId!, operation, reference!);
      }
    }
    if (command === "reset-fixture" && args.length === 2 && args[1] === "--confirm-fixture-reset") {
      return await resetFixedStudent(database, args[0]!);
    }
    throw new SafeDiagnosticError("Use fixtures, import <roster.csv> <policy.json>, resolve <sap-id> <operation> <reference>, or reset-fixture <sap-id> --confirm-fixture-reset");
  } finally {
    await connection.close();
  }
}

void run(process.argv.slice(2))
  .then((summary) => console.log(JSON.stringify(summary, null, 2)))
  .catch((error: unknown) => {
    console.error(`Student demo command failed: ${formatSafeError(error)}`);
    process.exitCode = 1;
  });
