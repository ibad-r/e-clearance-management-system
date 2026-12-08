import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { createSignupDigests, generateSignupOtp, generateSignupProof, matchesSignupDigest } from "./student-signup.crypto";
import { signupPolicy, type SignupChallenge, type SignupMailer } from "./student-signup.contracts";

export const signupStartResponse = {
  message: "If the address is eligible for signup, a verification code will be sent.",
} as const;

type Identity = { email: string; id: string };
type Challenge = Omit<SignupChallenge, "sapId"> & { identityId: string };
type CompleteInput = { signupProof: string; password: string };

interface Transaction<Roster extends Identity, Input extends CompleteInput> {
  lockEmail(email: string): Promise<void>;
  rosterByEmail(email: string): Promise<Roster | null>;
  accountExists(email: string, identityId: string): Promise<boolean>;
  challengeByEmail(email: string): Promise<Challenge | null>;
  challengeByProofDigest(digest: string): Promise<Challenge | null>;
  saveChallenge(challenge: Challenge): Promise<void>;
  takeRateLimit(key: string, now: number, windowMs: number, maximum: number): Promise<boolean>;
  createAccount(roster: Roster, input: Input, passwordHash: string): Promise<void>;
}

interface FlowOptions<Roster extends Identity, Input extends CompleteInput> {
  store: { transaction<T>(work: (tx: Transaction<Roster, Input>) => Promise<T>): Promise<T> };
  mailer: SignupMailer;
  digestKey: Buffer;
  now?: () => number;
  namespace: "student" | "employee";
  startSchema: ZodType<{ email: string }>;
  verifySchema: ZodType<{ email: string; otp: string }>;
  completeSchema: ZodType<Input>;
  completedMessage: string;
}

export function createSignupFlow<Roster extends Identity, Input extends CompleteInput>(
  options: FlowOptions<Roster, Input>,
) {
  const { store, mailer } = options;
  const now = options.now ?? Date.now;
  const digests = createSignupDigests(options.digestKey, options.namespace);
  // Keyed identifiers keep raw emails and proofs out of rate-limit keys.
  const rateKey = (operation: string, value: string) => digests.proof(`rate:${operation}:${value}`);

  return {
    async start(raw: unknown) {
      const { email } = options.startSchema.parse(raw);
      const delivery = await store.transaction(async tx => {
        if (!await tx.takeRateLimit(rateKey("global-start", "all"), now(), 60_000, 300)) return null;
        await tx.lockEmail(email);
        const time = now();
        if (!await tx.takeRateLimit(rateKey("start", email), time, signupPolicy.sendWindowMs, 10)) return null;
        const row = await tx.rosterByEmail(email);
        if (!row || await tx.accountExists(email, row.id)) return null;
        const previous = await tx.challengeByEmail(email);
        if (previous && previous.consumedAt === null && previous.verifiedAt !== null
          && previous.proofExpiresAt !== null && previous.proofExpiresAt > time) return null;
        if (previous && time - previous.lastSentAt < signupPolicy.resendCooldownMs) return null;
        const sameWindow = !!previous && time - previous.sendWindowStartedAt < signupPolicy.sendWindowMs;
        const sends = sameWindow && previous ? previous.sendsInWindow : 0;
        const failed = sameWindow && previous ? previous.failedAttempts : 0;
        if (sends >= signupPolicy.maxSendsPerWindow || failed >= signupPolicy.maxOtpAttempts) return null;
        const otp = generateSignupOtp();
        const binding = { id: randomUUID(), email, identityId: row.id };
        const challenge = { ...binding,
          otpDigest: digests.otp({ challengeId: binding.id, email, sapId: row.id }, otp),
          otpExpiresAt: time + signupPolicy.otpTtlMs,
          failedAttempts: failed, sendsInWindow: sends + 1,
          sendWindowStartedAt: sameWindow && previous ? previous.sendWindowStartedAt : time,
          lastSentAt: time, proofDigest: null, proofExpiresAt: null, verifiedAt: null, consumedAt: null,
        };
        if (options.namespace === "employee") {
          try {
            await mailer.sendOtp(email, otp);
          } catch {
            // Keep the resend/rate counters, but never enable an undelivered challenge.
            await tx.saveChallenge({ ...challenge, otpDigest: digests.proof(generateSignupProof()), otpExpiresAt: time + 1 });
            return { failed: true } as const;
          }
          await tx.saveChallenge(challenge);
          return null;
        }
        await tx.saveChallenge(challenge);
        return { email, otp, failed: false } as const;
      });
      if (delivery?.failed) throw new Error("Employee demo mail delivery failed");
      // Student delivery runs after commit and preserves the generic response
      // even on transport failure. Employee delivery was handled in the transaction.
      if (delivery) {
        try { await mailer.sendOtp(delivery.email, delivery.otp); }
        catch { /* Preserve Student signup's roster-neutral response. */ }
      }
      return signupStartResponse;
    },

    async verify(raw: unknown) {
      const { email, otp } = options.verifySchema.parse(raw);
      return store.transaction(async tx => {
        if (!await tx.takeRateLimit(rateKey("global-verify", "all"), now(), 60_000, 600)) return null;
        await tx.lockEmail(email);
        const time = now();
        if (!await tx.takeRateLimit(rateKey("verify", email), time, signupPolicy.sendWindowMs, 15)) return null;
        const challenge = await tx.challengeByEmail(email);
        if (!challenge || challenge.consumedAt !== null || challenge.verifiedAt !== null
          || challenge.otpExpiresAt <= time || challenge.failedAttempts >= signupPolicy.maxOtpAttempts) return null;
        const row = await tx.rosterByEmail(email);
        if (!row || row.id !== challenge.identityId || await tx.accountExists(email, row.id)) return null;
        const actual = digests.otp({ challengeId: challenge.id, email, sapId: challenge.identityId }, otp);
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
      const input = options.completeSchema.parse(raw);
      const { signupProof, password } = input;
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
        if (!row || row.id !== challenge.identityId
          || await tx.accountExists(row.email, row.id)) return null;
        const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
        // Password hashing can outlast the proof.
        const consumedAt = now();
        if (challenge.proofExpiresAt <= consumedAt) return null;
        await tx.createAccount(row, input, passwordHash);
        await tx.saveChallenge({ ...challenge, consumedAt, proofDigest: null, proofExpiresAt: null });
        return { message: options.completedMessage };
      });
    },
  };
}
