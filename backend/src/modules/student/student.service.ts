import { notify } from "../account/notification-events";
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, ne } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { StudentMockTransaction } from "../../db/student-mock";
import * as schema from "../../db/schema";
import { parseStudentIdentity } from "./student.auth";
import { StudentApiError } from "./student.errors";
import { departmentNames, initialApplicability, studentProgress, validateDeterminations } from "./student.policy";
import type { ApplicabilityResolver } from "./student.policy";
import { createStudentRequestSchema, studentRequestIdSchema } from "./student.schemas";
import type { StudentSubmission } from "./student.schemas";
import { profileView } from "./student.views";
import { verifyStudentRequest, unavailableStudentEvidence, type StudentEvidenceProvider } from "./student.verification";
import type { StudentDepartment, StudentIdentity, StudentProfile, StudentRequest, StudentRequestSummary, StudentService } from "./student.types";
import type { VisibleReasons } from "../verification/verification.policy";
import { visibleText } from "../verification/verification.policy";
import { evaluateSequential, SEQUENTIAL_WORKFLOW, type SequentialStatus } from "./student.sequential";
import { buildSequentialInputs, departmentEvidence, studentSafeReason, type MockDataProvider, type MockStudentData } from "./student.sequential.data";

export type StudentDatabase = Pick<NodePgDatabase<typeof schema>, "select" | "insert" | "update" | "transaction">;
type Executor = Pick<StudentDatabase, "select" | "insert">;
type Writer = StudentMockTransaction;
type RequestRow = typeof schema.studentRequests.$inferSelect;
const { users, studentProfiles, studentRequests, studentRequestDepartments, studentDepartmentCodeEnum } = schema;
const readOnly = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

async function loadProfile(database: Executor, identity: StudentIdentity, lock = false): Promise<StudentProfile & { profileId: string }> {
  const userQuery = database.select({ id: users.id, role: users.role, isActive: users.isActive, fullName: users.fullName })
    .from(users).where(eq(users.id, identity.userId)).limit(1);
  const [user] = lock ? await userQuery.for("share") : await userQuery;
  if (!user || !user.isActive) throw new StudentApiError(401, "UNAUTHORIZED", "Authentication required");
  if (user.role !== "STUDENT") throw new StudentApiError(403, "FORBIDDEN", "Student access required");
  const profileQuery = database.select().from(studentProfiles).where(eq(studentProfiles.userId, identity.userId)).limit(1);
  const [profile] = lock ? await profileQuery.for("update") : await profileQuery;
  if (!profile) throw new StudentApiError(404, "STUDENT_PROFILE_NOT_FOUND", "Student profile not found");
  return { profileId: profile.id, sapId: profile.sapId, studentName: user.fullName,
    registrationNumber: profile.registrationNumber, fatherName: profile.fatherName, program: profile.program, semester: profile.semester };
}

function requestSummary(row: RequestRow): StudentRequestSummary {
  return { id: row.id, requestReference: row.requestReference, reason: row.reason, status: row.status,
    isActive: row.status === "IN_PROGRESS", submittedAt: row.submittedAt.toISOString(), closedAt: row.closedAt?.toISOString() ?? null };
}

async function departmentsFor(database: Executor, requestId: string): Promise<StudentDepartment[]> {
  const rows = await database.select().from(studentRequestDepartments).where(eq(studentRequestDepartments.requestId, requestId));
  if (rows.length !== 5 || new Set(rows.map((row) => row.departmentCode)).size !== 5) {
    throw new StudentApiError(503, "STUDENT_CONFIGURATION_INVALID", "Student clearance configuration needs administrator attention");
  }
  return studentDepartmentCodeEnum.enumValues.map((code) => {
    const row = rows.find((item) => item.departmentCode === code)!;
    const snapshot = row.verificationSnapshot;
    // Sequential requests store WAITING as PENDING in the database.
    const waiting = row.status === "PENDING" && snapshot?.workflow === SEQUENTIAL_WORKFLOW && snapshot?.sequentialStatus === "WAITING";
    return { departmentCode: code, displayName: departmentNames[code], applicability: row.applicability,
      status: waiting ? ("WAITING" as const) : row.status, remarks: visibleText(row.studentVisibleRemarks),
      studentVisibleRemarks: visibleText(row.studentVisibleRemarks), updatedAt: row.updatedAt?.toISOString() ?? null };
  });
}

async function requestDetail(database: Executor, row: RequestRow): Promise<StudentRequest> {
  return { ...requestSummary(row), ...profileView(row), departments: await departmentsFor(database, row.id) };
}

function databaseFailure(error: unknown): { code?: unknown; constraint?: unknown } {
  let current = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current) return { code: current.code, constraint: "constraint" in current ? current.constraint : undefined };
    current = "cause" in current ? current.cause : undefined;
  }
  return {};
}

type SavedStatus = "PENDING" | "CLEARED" | "ACTION_REQUIRED" | "NOT_REQUIRED";
const savedStatus = (status: SequentialStatus): SavedStatus => (status === "WAITING" ? "PENDING" : status);

function sequentialSnapshot(status: SequentialStatus, now: Date, previous?: Record<string, unknown> | null, evidence: ReturnType<typeof departmentEvidence> = {}): Record<string, unknown> {
  const attempts = Array.isArray(previous?.attempts) ? (previous!.attempts as unknown[]) : [];
  const entry = { checkedAt: now.toISOString(), sequentialStatus: status, attempt: attempts.length + 1, ...evidence };
  return { workflow: SEQUENTIAL_WORKFLOW, ...entry, attempts: [...attempts, entry] };
}

async function readSequentialData(provider: MockDataProvider, sapId: string, tx: Writer) {
  const data = await provider(sapId, tx);
  const inputs = buildSequentialInputs(data); // throws a safe 503 if anything is missing
  return { data: data as MockStudentData, inputs };
}

function canRecoverUncheckedDepartment(row: typeof studentRequestDepartments.$inferSelect): boolean {
  const snapshot = row.verificationSnapshot;
  if (row.status !== "PENDING" || row.studentVisibleRemarks !== null || snapshot?.workflow !== undefined) return false;
  if (!snapshot) return row.applicability === "UNDETERMINED";
  return row.applicability === "REQUIRED" && snapshot.reason === "RULE_UNAVAILABLE"
    && snapshot.outcome === "INCOMPLETE" && snapshot.rule === null && snapshot.attempt === 1;
}

async function auditDepartment(tx: Writer, requestId: string, dep: { id: string; departmentCode: string },
  previousStatus: string | null, newStatus: SequentialStatus, attempt: number, now: Date, evidence: ReturnType<typeof departmentEvidence>) {
  await tx.insert(schema.auditLogs).values({ actorUserId: null, requestId: null, action: "STUDENT_DEPARTMENT_VERIFIED",
    entityType: "STUDENT_REQUEST_DEPARTMENT", entityId: dep.id, createdAt: now,
    details: { studentRequestId: requestId, departmentCode: dep.departmentCode, source: SEQUENTIAL_WORKFLOW, previousStatus, newStatus, attempt, ...evidence } });
}

async function auditCompleted(tx: Writer, requestId: string, now: Date) {
  await tx.insert(schema.auditLogs).values({ actorUserId: null, requestId: null, action: "STUDENT_REQUEST_STATUS_CHANGED",
    entityType: "STUDENT_REQUEST", entityId: requestId, createdAt: now,
    details: { studentRequestId: requestId, source: SEQUENTIAL_WORKFLOW, previousStatus: "IN_PROGRESS", newStatus: "COMPLETED" } });
}

export interface StudentServiceOptions {
  generateReference?: () => string;
  resolveApplicability?: ApplicabilityResolver;
  evidenceProvider?: StudentEvidenceProvider;
  allowAutomaticCompletion?: boolean;
  visibleReasons?: VisibleReasons;
  // When set, submit and recheck use the sequential SEQUENTIAL_MOCK_V1 workflow.
  sequentialDataProvider?: MockDataProvider;
}
export function createStudentService(database: StudentDatabase, options: StudentServiceOptions = {}): StudentService {
  const generateReference = options.generateReference ?? (() => `SC-${randomUUID().replaceAll("-", "").toUpperCase()}`);
  const resolveApplicability = options.resolveApplicability ?? initialApplicability;

  async function createSequential(tx: Writer, profile: StudentProfile & { profileId: string },
    input: StudentSubmission, provider: MockDataProvider, userId: string): Promise<StudentRequest> {
    // Read and validate everything BEFORE writing, so bad data creates nothing.
    const { data, inputs } = await readSequentialData(provider, profile.sapId, tx);
    const result = evaluateSequential(inputs);
    const reference = generateReference();
    if (typeof reference !== "string" || reference.trim().length === 0) throw new Error("Reference generator failed");
    const now = new Date();
    const [created] = await tx.insert(studentRequests).values({ ...profileView(profile),
      studentProfileId: profile.profileId, requestReference: reference, reason: input.reason,
      status: result.complete ? "COMPLETED" : "IN_PROGRESS", submittedAt: now, createdAt: now, updatedAt: now,
      closedAt: result.complete ? now : null }).returning();
    if (!created) throw new Error("Student request insert returned no row");
    const saved = await tx.insert(studentRequestDepartments).values(inputs.map((item) => {
      const status = result.statuses[item.departmentCode];
      return { requestId: created.id, departmentCode: item.departmentCode,
        applicability: item.required ? ("REQUIRED" as const) : ("NOT_REQUIRED" as const),
        applicabilitySource: SEQUENTIAL_WORKFLOW, status: savedStatus(status),
        studentVisibleRemarks: status === "ACTION_REQUIRED" ? studentSafeReason(item.departmentCode, data) : null,
        verificationSnapshot: sequentialSnapshot(status, now, null, departmentEvidence(data, item.departmentCode)), createdAt: now, updatedAt: now };
    })).returning();
    await notify(tx, userId, "STUDENT", "SUBMITTED", created.id);
    for (const dep of saved) {
      if (dep.status === "ACTION_REQUIRED" || dep.status === "CLEARED") await notify(tx, userId, "STUDENT", dep.status, dep.id);
    }
    if (result.complete) await notify(tx, userId, "STUDENT", "COMPLETED", created.id);
    for (const dep of saved) await auditDepartment(tx, created.id, dep, null, result.statuses[dep.departmentCode], 1, now, departmentEvidence(data, dep.departmentCode));
    if (result.complete) await auditCompleted(tx, created.id, now);
    return requestDetail(tx, created);
  }

  return {
    async getProfile(identity) {
      const principal = parseStudentIdentity(identity);
      return database.transaction(async (tx) => profileView(await loadProfile(tx, principal)), readOnly);
    },
    async createRequest(identity, submission) {
      const principal = parseStudentIdentity(identity);
      const input = createStudentRequestSchema.parse(submission);
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await database.transaction(async (tx) => {
            const profile = await loadProfile(tx, principal, true);
            const [existing] = await tx.select({ id: studentRequests.id }).from(studentRequests)
              .where(and(eq(studentRequests.studentProfileId, profile.profileId), eq(studentRequests.status, "IN_PROGRESS"))).limit(1);
            if (existing) throw new StudentApiError(409, "ACTIVE_REQUEST_EXISTS", "An active clearance request already exists");
            if (input.registrationNumber !== profile.registrationNumber || input.fatherName !== profile.fatherName
              || input.program !== profile.program || input.semester !== profile.semester) {
              throw new StudentApiError(422, "PROFILE_MISMATCH", "Submitted details must match the Student profile");
            }
            if (options.sequentialDataProvider) return createSequential(tx, profile, input, options.sequentialDataProvider, principal.userId);
            const determinations = validateDeterminations(await resolveApplicability(Object.freeze(profileView(profile))));
            const reference = generateReference();
            if (typeof reference !== "string" || reference.trim().length === 0) throw new Error("Reference generator failed");
            const now = new Date();
            const [created] = await tx.insert(studentRequests).values({ ...profileView(profile),
              studentProfileId: profile.profileId, requestReference: reference, reason: input.reason, status: "IN_PROGRESS",
              submittedAt: now, createdAt: now, updatedAt: now }).returning();
            if (!created) throw new Error("Student request insert returned no row");
            await tx.insert(studentRequestDepartments).values(determinations.map((item) => ({
              requestId: created.id, departmentCode: item.departmentCode, applicability: item.applicability,
              applicabilitySource: item.source, status: item.applicability === "NOT_REQUIRED" ? "NOT_REQUIRED" as const : "PENDING" as const,
              createdAt: now,
            })));
            const evaluated = await verifyStudentRequest(tx, created, options.evidenceProvider ?? unavailableStudentEvidence, options);
            const detail = await requestDetail(tx, evaluated);
            await notify(tx, principal.userId, "STUDENT", "SUBMITTED", created.id);
            const departments = await tx.select().from(studentRequestDepartments).where(eq(studentRequestDepartments.requestId, created.id));
            for (const dep of departments) {
              if (dep.status === "ACTION_REQUIRED" || dep.status === "CLEARED") await notify(tx, principal.userId, "STUDENT", dep.status, dep.id);
            }
            if (evaluated.status === "COMPLETED") await notify(tx, principal.userId, "STUDENT", "COMPLETED", created.id);
            return detail;
          });
        } catch (error) {
          const failure = databaseFailure(error);
          if (failure.code === "23505" && failure.constraint === "student_requests_one_active_profile_idx") {
            throw new StudentApiError(409, "ACTIVE_REQUEST_EXISTS", "An active clearance request already exists");
          }
          if (failure.code === "23505" && failure.constraint === "student_requests_reference_unique") {
            if (attempt < 2) continue;
            throw new StudentApiError(503, "REQUEST_REFERENCE_UNAVAILABLE", "Could not allocate a request reference; retry later");
          }
          if (failure.code === "40001" || failure.code === "40P01") {
            if (attempt < 2) continue;
            throw new StudentApiError(503, "REQUEST_CREATION_UNAVAILABLE", "Could not create the request; retry later");
          }
          throw error;
        }
      }
      throw new Error("Student request retries exhausted");
    },
    async recheckRequest(identity, requestId) {
      const principal = parseStudentIdentity(identity);
      const id = studentRequestIdSchema.parse(requestId);
      const provider = options.sequentialDataProvider;
      if (!provider) throw new StudentApiError(503, "STUDENT_CONFIGURATION_INVALID", "Student clearance configuration needs administrator attention");
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await database.transaction(async (tx) => {
            // Locking the profile makes two quick clicks run one after the other.
            const profile = await loadProfile(tx, principal, true);
            const [row] = await tx.select().from(studentRequests)
              .where(and(eq(studentRequests.id, id), eq(studentRequests.studentProfileId, profile.profileId))).limit(1).for("update");
            if (!row) throw new StudentApiError(404, "NOT_FOUND", "Student request not found");
            if (row.status !== "IN_PROGRESS") return requestDetail(tx, row); // already closed: nothing to do
            const rows = await tx.select().from(studentRequestDepartments).where(eq(studentRequestDepartments.requestId, row.id));
            if (rows.length !== 5 || new Set(rows.map((dep) => dep.departmentCode)).size !== 5) {
              throw new StudentApiError(503, "STUDENT_CONFIGURATION_INVALID", "Student clearance configuration needs administrator attention");
            }
            const recovering = rows.some((dep) => dep.verificationSnapshot?.workflow !== SEQUENTIAL_WORKFLOW);
            if (recovering && !rows.every(canRecoverUncheckedDepartment)) {
              throw new StudentApiError(409, "RECHECK_NOT_SUPPORTED", "This request does not support recheck");
            }
            const fresh = await readSequentialData(provider, profile.sapId, tx);
            if (recovering && !rows.every((row) => fresh.data.coverage?.some((item) => item.departmentCode === row.departmentCode))) {
              throw new StudentApiError(409, "RECHECK_NOT_SUPPORTED", "This request does not support recheck");
            }
            // An unchecked fallback request gets its first authoritative applicability from the roster.
            const inputs = recovering ? fresh.inputs : fresh.inputs.map((item) => ({ ...item,
              required: rows.find((dep) => dep.departmentCode === item.departmentCode)?.applicability === "REQUIRED" }));
            const result = evaluateSequential(inputs);
            const now = new Date(Math.max(Date.now(), row.submittedAt.getTime()));
            for (const dep of rows) {
              const status = result.statuses[dep.departmentCode];
              const remarks = status === "ACTION_REQUIRED" ? studentSafeReason(dep.departmentCode, fresh.data) : null;
              const current = dep.verificationSnapshot?.sequentialStatus as SequentialStatus | undefined;
              const evidence = departmentEvidence(fresh.data, dep.departmentCode);
              if (current === status && (dep.studentVisibleRemarks ?? null) === remarks
                && dep.verificationSnapshot?.evidenceVersion === evidence.evidenceVersion
                && dep.verificationSnapshot?.evidenceUpdatedAt === evidence.evidenceUpdatedAt) continue;
              const applicability = inputs.find((item) => item.departmentCode === dep.departmentCode)!.required
                ? "REQUIRED" : "NOT_REQUIRED";
              await tx.update(studentRequestDepartments).set({ status: savedStatus(status), studentVisibleRemarks: remarks, updatedAt: now,
                ...(recovering ? { applicability, applicabilitySource: SEQUENTIAL_WORKFLOW } : {}),
                verificationSnapshot: sequentialSnapshot(status, now, dep.verificationSnapshot, evidence) })
                .where(eq(studentRequestDepartments.id, dep.id));
              const attemptNumber = Number(dep.verificationSnapshot?.attempt ?? 0) + 1;
              if (dep.status !== savedStatus(status) && (status === "ACTION_REQUIRED" || status === "CLEARED")) {
                await notify(tx, principal.userId, "STUDENT", status, dep.id, String(attemptNumber));
              }
              await auditDepartment(tx, row.id, dep, current ?? dep.status, status, attemptNumber, now, evidence);
            }
            const [saved] = await tx.update(studentRequests)
              .set({ updatedAt: now, status: result.complete ? "COMPLETED" : "IN_PROGRESS", closedAt: result.complete ? now : null })
              .where(eq(studentRequests.id, row.id)).returning();
            if (!saved) throw new Error("Student request update failed");
            if (result.complete) {
              await auditCompleted(tx, row.id, now);
              await notify(tx, principal.userId, "STUDENT", "COMPLETED", row.id);
            }
            return requestDetail(tx, saved);
          });
        } catch (error) {
          const failure = databaseFailure(error);
          if (failure.code === "40001" || failure.code === "40P01") {
            if (attempt < 2) continue;
            throw new StudentApiError(503, "RECHECK_UNAVAILABLE", "Could not recheck the request; retry later");
          }
          throw error;
        }
      }
      throw new Error("Student recheck retries exhausted");
    },
    async listRequests(identity) {
      const principal = parseStudentIdentity(identity);
      return database.transaction(async (tx) => {
        const profile = await loadProfile(tx, principal);
        const rows = await tx.select().from(studentRequests).where(eq(studentRequests.studentProfileId, profile.profileId))
          .orderBy(desc(studentRequests.submittedAt), desc(studentRequests.id));
        return rows.map(requestSummary);
      }, readOnly);
    },
    async getRequest(identity, requestId) {
      const principal = parseStudentIdentity(identity);
      const id = studentRequestIdSchema.parse(requestId);
      return database.transaction(async (tx) => {
        const profile = await loadProfile(tx, principal);
        const [row] = await tx.select().from(studentRequests)
          .where(and(eq(studentRequests.id, id), eq(studentRequests.studentProfileId, profile.profileId))).limit(1);
        if (!row) throw new StudentApiError(404, "NOT_FOUND", "Student request not found");
        return requestDetail(tx, row);
      }, readOnly);
    },
    async getDashboard(identity) {
      const principal = parseStudentIdentity(identity);
      return database.transaction(async (tx) => {
        const profile = await loadProfile(tx, principal);
        const owned = eq(studentRequests.studentProfileId, profile.profileId);
        const [active] = await tx.select().from(studentRequests)
          .where(and(owned, eq(studentRequests.status, "IN_PROGRESS"))).limit(1);
        const [latest] = await tx.select().from(studentRequests)
          .where(and(owned, ne(studentRequests.status, "IN_PROGRESS")))
          .orderBy(desc(studentRequests.closedAt), desc(studentRequests.submittedAt), desc(studentRequests.id)).limit(1);
        const [history] = await tx.select({ total: count() }).from(studentRequests)
          .where(and(owned, ne(studentRequests.status, "IN_PROGRESS")));
        const departments = active ? await departmentsFor(tx, active.id) : [];
        return { profile: profileView(profile), activeRequest: active ? requestSummary(active) : null, departments,
          progress: active ? studentProgress(departments) : null,
          history: { closedRequestCount: history?.total ?? 0, latestClosedRequest: latest ? requestSummary(latest) : null } };
      }, readOnly);
    },
  };
}
