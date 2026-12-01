// Provisional auth-side ports for Issue #39 adapters. No table or migration is
// owned by this module. All persistence operations below share one transaction.
export interface SignupRosterRow {
  email: string;
  sapId: string;
  fullName: string;
  programCode: string;
  programName: string;
  eligible: boolean;
  ready: boolean;
  // Null until an authoritative source is approved. Do not invent real values.
  registrationNumber: string | null;
  fatherName: string | null;
  semester: string | null;
}

export interface SignupChallenge {
  id: string;
  email: string;
  sapId: string;
  otpDigest: string;
  otpExpiresAt: number;
  failedAttempts: number;
  sendsInWindow: number;
  sendWindowStartedAt: number;
  lastSentAt: number;
  proofDigest: string | null;
  proofExpiresAt: number | null;
  verifiedAt: number | null;
  consumedAt: number | null;
}

export interface SignupStudentAccount {
  email: string;
  sapId: string;
  fullName: string;
  program: string;
  registrationNumber: string;
  fatherName: string;
  semester: string;
  passwordHash: string;
}

export interface SignupMailer {
  // Implementations must not log email, OTP or credentials. Local testing uses
  // fake delivery or Mailpit, never actual institutional recipients by default.
  sendOtp(email: string, otp: string): Promise<void>;
}

export interface SignupTransaction {
  // Implement using a transaction-scoped lock or equivalent serialization for
  // each canonical email, including absent challenge rows.
  lockEmail(email: string): Promise<void>;
  rosterByEmail(email: string): Promise<SignupRosterRow | null>;
  accountExists(email: string, sapId: string): Promise<boolean>;
  challengeByEmail(email: string): Promise<SignupChallenge | null>;
  challengeByProofDigest(digest: string): Promise<SignupChallenge | null>;
  saveChallenge(challenge: SignupChallenge): Promise<void>;
  // Atomic counter with expiry; must apply to eligible AND unknown addresses.
  takeRateLimit(key: string, now: number, windowMs: number, maximum: number): Promise<boolean>;
  // Implement with the existing users/student_profiles unique constraints and
  // shared STUDENT role. Both inserts and challenge consumption commit together.
  createStudent(account: SignupStudentAccount): Promise<void>;
}

export interface SignupStore {
  transaction<T>(work: (tx: SignupTransaction) => Promise<T>): Promise<T>;
}

// Proposed local defaults; durations are milliseconds. Subject to lead review.
export const signupPolicy = {
  otpTtlMs: 5 * 60_000,
  proofTtlMs: 10 * 60_000,
  maxOtpAttempts: 5,
  resendCooldownMs: 60_000,
  sendWindowMs: 15 * 60_000,
  maxSendsPerWindow: 3,
} as const;
