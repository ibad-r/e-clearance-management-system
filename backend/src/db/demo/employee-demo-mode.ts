import { validateDemoDatabaseUrl } from "./demo-database";

let verifiedTarget: string | undefined;

export function markVerifiedEmployeeDemo(target: string | undefined) {
  verifiedTarget = validateDemoDatabaseUrl(target);
}

export function employeeDemoEnabled() {
  const mode = process.env.EMPLOYEE_DEMO_ENABLED;
  if (!mode || mode === "false") return false;
  if (mode !== "true" || process.env.NODE_ENV !== "development") {
    throw new Error("Employee demo mode requires explicit development configuration");
  }
  const target = validateDemoDatabaseUrl(process.env.DEMO_DATABASE_URL);
  if (target !== verifiedTarget || process.env.DATABASE_URL !== target) {
    throw new Error("Employee demo mode requires the verified demo:start database");
  }
  return true;
}
