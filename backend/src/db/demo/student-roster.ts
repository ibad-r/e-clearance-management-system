import { z } from "zod";
import { SafeDiagnosticError } from "../../utils/safe-error";

const label = z.string().trim().min(1).max(180);
const programCode = z.string().regex(/^[A-Z0-9_-]{1,40}$/);
const weight = z.number().int().min(0).max(100);
const seedPolicySchema = z.strictObject({
  programs: z.array(z.strictObject({
    code: programCode, name: label, requiresLab: z.boolean(),
    requiredDocuments: z.array(programCode).min(1).max(20),
  })).min(1),
  weights: z.tuple([weight, weight, weight, weight]).default([30, 40, 20, 10]),
});

export type SeedPolicy = z.infer<typeof seedPolicySchema>;
export interface RosterStudent {
  sapId: string;
  fullName: string;
  email: string;
  programCode: string | null;
  registrationNumber: string | null;
  fatherName: string | null;
  semester: string | null;
}

export function parseSeedPolicy(input: string): SeedPolicy {
  let value: unknown;
  try { value = JSON.parse(input); }
  catch { throw new SafeDiagnosticError("Student seed policy must be valid JSON"); }
  const result = seedPolicySchema.safeParse(value);
  if (!result.success) throw new SafeDiagnosticError("Student seed policy has invalid fields");
  const policy = result.data;
  if (policy.weights.reduce((sum, n) => sum + n, 0) !== 100
    || new Set(policy.programs.map((p) => p.code)).size !== policy.programs.length
    || new Set(policy.programs.map((p) => p.name.toLowerCase())).size !== policy.programs.length
    || policy.programs.some((p) => new Set(p.requiredDocuments).size !== p.requiredDocuments.length)) {
    throw new SafeDiagnosticError("Student seed policy requires unique programs and documents and weights totaling 100");
  }
  return policy;
}

// Accept escaped quotes, commas in quoted cells, CRLF and UTF-8 BOM. Roster
// fields are single-line so a broken quoted record can be identified by line.
function readCsvLine(line: string, lineNumber: number): string[] {
  const cells: string[] = [];
  let rest = line;
  for (;;) {
    const match = /^(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/.exec(rest);
    if (!match) throw new SafeDiagnosticError(`Invalid roster CSV at line ${lineNumber}`);
    cells.push((match[1]?.replaceAll('""', '"') ?? match[2]!).trim());
    if (match[3] !== ",") return cells;
    rest = rest.slice(match[0].length);
  }
}

export function parseRosterCsv(input: string, policy: SeedPolicy): RosterStudent[] {
  const lines = input.replace(/^\uFEFF/, "").split(/\r?\n/);
  const header = readCsvLine(lines[0]!, 1);
  const required = ["name", "sap_id", "program"];
  const allowed = [...required, "email", "registration_number", "father_name", "semester"];
  if (new Set(header).size !== header.length || !required.every((name) => header.includes(name))
    || header.some((name) => !allowed.includes(name))) {
    throw new SafeDiagnosticError("Roster requires name, sap_id and program headers; optional fields include email and Student profile details");
  }
  const programs = new Map(policy.programs.map((p) => [p.name.toLowerCase(), p.code]));
  const used = new Set<string>();
  const students = lines.slice(1).flatMap((line, index) => {
    if (!line.trim()) return [];
    const lineNumber = index + 2;
    const cells = readCsvLine(line, lineNumber);
    const value = (name: string) => cells[header.indexOf(name)] || null;
    const sapId = value("sap_id");
    const fullName = value("name");
    if (cells.length !== header.length || !sapId || !/^\d{1,32}$/.test(sapId)
      || !fullName || cells.some((cell) => cell.length > 180 || /\p{Cc}/u.test(cell))) {
      throw new SafeDiagnosticError(`Invalid roster fields at line ${lineNumber}`);
    }
    const program = value("program")?.toLowerCase();
    const code = program ? programs.get(program) : undefined;
    if (!code && program && program !== "not specified") {
      throw new SafeDiagnosticError(`Program is missing from the seed policy at roster line ${lineNumber}`);
    }
    if (used.has(sapId)) throw new SafeDiagnosticError(`Duplicate SAP ID at roster line ${lineNumber}`);
    used.add(sapId);
    const email = `${sapId}@students.riphah.edu.pk`;
    const suppliedEmail = value("email");
    if (suppliedEmail && suppliedEmail.toLowerCase() !== email) {
      throw new SafeDiagnosticError(`Roster email does not match the SAP ID at line ${lineNumber}`);
    }
    return [{
      sapId, fullName, email, programCode: code ?? null,
      registrationNumber: value("registration_number"), fatherName: value("father_name"), semester: value("semester"),
    }];
  });
  if (!students.length) throw new SafeDiagnosticError("Roster CSV contains no Students");
  return students;
}
