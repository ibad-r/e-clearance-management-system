import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import { signupStartSchema, signupVerifySchema, signupCompleteSchema } from "./student-signup.schemas";
import { createSignupDigests, generateSignupOtp, generateSignupProof, matchesSignupDigest } from "./student-signup.crypto";
import { signupPolicy, type SignupStore, type SignupMailer, type SignupRosterRow } from "./student-signup.contracts";

export const signupStartResponse = {
  message: "If the address is eligible for signup, a verification code will be sent.",
} as const;

export interface SignupServiceOptions {
  store: SignupStore;
  mailer: SignupMailer;
  digestKey: Buffer;
  now?: () => number;
}

function ready(row: SignupRosterRow | null, email: string): row is SignupRosterRow & {
  registrationNumber: string; fatherName: string; semester: string;
} {
  return !!row && row.email === email && row.eligible && row.ready
    && [row.sapId, row.fullName, row.programCode, row.programName,
      row.registrationNumber, row.fatherName, row.semester].every(
      value => typeof value === "string" && value.trim().length > 0);
}

export function createStudentSignupService(options: SignupServiceOptions) {
  const { store, mailer } = options;
  const now = options.now ?? Date.now;
  const digests = createSignupDigests(options.digestKey);
  // Keyed identifiers keep raw emails and proofs out of rate-limit keys.
  const rateKey = (operation: string, value: string) => digests.proof(`rate:${operation}:${value}`);

  return {
    async start(raw: unknown) {
      const { email } = signupStartSchema.parse(raw);
      const delivery = await store.transaction(async tx => {
        if (!await tx.takeRateLimit(rateKey("global-start", "all"), now(), 60_000, 300)) return null;
        await tx.lockEmail(email);
        const time = now();
        if (!await tx.takeRateLimit(rateKey("start", email), time, signupPolicy.sendWindowMs, 10)) return null;
        const row = await tx.rosterByEmail(email);
        if (!ready(row, email) || await tx.accountExists(email, row.sapId)) return null;
        const previous = await tx.challengeByEmail(email);
        if (previous && previous.consumedAt === null && previous.verifiedAt !== null
          && previous.proofExpiresAt !== null && previous.proofExpiresAt > time) return null;
        if (previous && time - previous.lastSentAt < signupPolicy.resendCooldownMs) return null;
        const sameWindow = !!previous && time - previous.sendWindowStartedAt < signupPolicy.sendWindowMs;
        const sends = sameWindow && previous ? previous.sendsInWindow : 0;
        const failed = sameWindow && previous ? previous.failedAttempts : 0;
        if (sends >= signupPolicy.maxSendsPerWindow || failed >= signupPolicy.maxOtpAttempts) return null;
        const otp = generateSignupOtp();
        const binding = { id: randomUUID(), email, sapId: row.sapId };
        await tx.saveChallenge({ ...binding,
          otpDigest: digests.otp({ challengeId: binding.id, email, sapId: row.sapId }, otp),
          otpExpiresAt: time + signupPolicy.otpTtlMs,
          failedAttempts: failed, sendsInWindow: sends + 1,
          sendWindowStartedAt: sameWindow && previous ? previous.sendWindowStartedAt : time,
          lastSentAt: time, proofDigest: null, proofExpiresAt: null, verifiedAt: null, consumedAt: null,
        });
        return { email, otp };
      });
      // Send only after the challenge commits. Do not leak mail failures or
      // roster membership via the response. A failed delivery can be retried
      // subject to the same cooldown; never log the transport exception.
      if (delivery) {
        try { await mailer.sendOtp(delivery.email, delivery.otp); }
        catch { /* Generic start response; operational metrics must be sanitized. */ }
      }
      return signupStartResponse;
    },

    async verify(raw: unknown) {
      const { email, otp } = signupVerifySchema.parse(raw);
      return store.transaction(async tx => {
        if (!await tx.takeRateLimit(rateKey("global-verify", "all"), now(), 60_000, 600)) return null;
        await tx.lockEmail(email);
        const time = now();
        if (!await tx.takeRateLimit(rateKey("verify", email), time, signupPolicy.sendWindowMs, 15)) return null;
        const challenge = await tx.challengeByEmail(email);
        if (!challenge || challenge.consumedAt !== null || challenge.verifiedAt !== null
          || challenge.otpExpiresAt <= time || challenge.failedAttempts >= signupPolicy.maxOtpAttempts) return null;
        const row = await tx.rosterByEmail(email);
        if (!ready(row, email) || row.sapId !== challenge.sapId || await tx.accountExists(email, row.sapId)) return null;
        const actual = digests.otp({ challengeId: challenge.id, email, sapId: challenge.sapId }, otp);
        if (!matchesSignupDigest(challenge.otpDigest, actual)) {
          await tx.saveChallenge({ ...challenge, failedAttempts: challenge.failedAttempts + 1 });
          return null;
        }
        const signupProof = generateSignupProof();
        await tx.saveChallenge({ ...challenge, verifiedAt: time,
          proofDigest: digests.proof(signupProof), proofExpiresAt: time + signupPolicy.proofTtlMs });
        return { signupProof, expiresIn: signupPolicy.proofTtlMs / 1000 };
      });
    },

    async complete(raw: unknown) {
      const { signupProof, password } = signupCompleteSchema.parse(raw);
      const digest = digests.proof(signupProof);
      return store.transaction(async tx => {
        if (!await tx.takeRateLimit(rateKey("global-complete", "all"), now(), 60_000, 60)) return null;
        // Initial proof lookup must not take a conflicting row lock. All
        // writers acquire the email lock first, then re-read the challenge.
        const found = await tx.challengeByProofDigest(digest);
        if (!found) return null;
        await tx.lockEmail(found.email);
        const time = now();
        const challenge = await tx.challengeByEmail(found.email);
        if (!challenge || challenge.id !== found.id || challenge.consumedAt !== null
          || challenge.verifiedAt === null || challenge.proofExpiresAt === null
          || challenge.proofExpiresAt <= time || !challenge.proofDigest
          || !matchesSignupDigest(challenge.proofDigest, digest)) return null;
        if (!await tx.takeRateLimit(rateKey("complete", found.email), time, signupPolicy.sendWindowMs, 5)) return null;
        const row = await tx.rosterByEmail(challenge.email);
        if (!ready(row, challenge.email) || row.sapId !== challenge.sapId
          || await tx.accountExists(row.email, row.sapId)) return null;
        const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
        // Recheck time after hashing. Adapter must serialize roster changes and
        // enforce users.email/student_profiles.sap_id uniqueness in the DB.
        const consumedAt = now();
        if (challenge.proofExpiresAt <= consumedAt) return null;
        await tx.createStudent({ email: row.email, sapId: row.sapId, fullName: row.fullName,
          program: row.programName, registrationNumber: row.registrationNumber,
          fatherName: row.fatherName, semester: row.semester, passwordHash });
        await tx.saveChallenge({ ...challenge, consumedAt, proofDigest: null, proofExpiresAt: null });
        return { message: "Student signup completed. Sign in with your account." };
      });
    },
  };
}
