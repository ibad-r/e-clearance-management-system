import { signupStartSchema, signupVerifySchema, signupCompleteSchema, type SignupCompleteInput } from "./student-signup.schemas";
import { type SignupChallenge, type SignupStore, type SignupMailer, type SignupRosterRow } from "./student-signup.contracts";
import { createSignupFlow } from "./signup-flow";

export { signupStartResponse } from "./signup-flow";

export interface SignupServiceOptions {
  store: SignupStore;
  mailer: SignupMailer;
  digestKey: Buffer;
  now?: () => number;
}

function ready(row: SignupRosterRow | null, email: string): row is SignupRosterRow {
  return !!row && row.email === email && row.eligible && row.ready
    && [row.sapId, row.fullName, row.programCode, row.programName].every(
      value => typeof value === "string" && value.trim().length > 0);
}

function mapChallenge(row: SignupChallenge | null) {
  if (!row) return null;
  const { sapId, ...challenge } = row;
  return { ...challenge, identityId: sapId };
}

export function createStudentSignupService(options: SignupServiceOptions) {
  return createSignupFlow<SignupRosterRow & { id: string }, SignupCompleteInput>({
    ...options,
    namespace: "student",
    startSchema: signupStartSchema,
    verifySchema: signupVerifySchema,
    completeSchema: signupCompleteSchema,
    completedMessage: "Student signup completed. Sign in with your account.",
    store: {
      transaction: work => options.store.transaction(tx => work({
        lockEmail: email => tx.lockEmail(email),
        async rosterByEmail(email) {
          const row = await tx.rosterByEmail(email);
          return ready(row, email) ? { ...row, id: row.sapId } : null;
        },
        accountExists: (email, id) => tx.accountExists(email, id),
        challengeByEmail: async email => mapChallenge(await tx.challengeByEmail(email)),
        challengeByProofDigest: async digest => mapChallenge(await tx.challengeByProofDigest(digest)),
        saveChallenge: ({ identityId, ...challenge }) => tx.saveChallenge({ ...challenge, sapId: identityId }),
        takeRateLimit: (...args) => tx.takeRateLimit(...args),
        createAccount: (row, input: SignupCompleteInput, passwordHash) => tx.createStudent({
          email: row.email, sapId: row.sapId, fullName: row.fullName, program: row.programName,
          registrationNumber: input.registrationNumber, fatherName: input.fatherName,
          semester: input.semester, passwordHash,
        }),
      })),
    },
  });
}
