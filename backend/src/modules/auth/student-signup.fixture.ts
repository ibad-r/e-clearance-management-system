// Test-only in-memory adapter. Never mount this in the running application.
import type { SignupChallenge, SignupRosterRow, SignupStore, SignupStudentAccount, SignupTransaction } from "./student-signup.contracts";

export function createSignupFixture(rows: SignupRosterRow[]) {
  let state = {
    roster: new Map(rows.map(row => [row.email, structuredClone(row)])),
    challenges: new Map<string, SignupChallenge>(),
    accounts: new Map<string, SignupStudentAccount>(),
    limits: new Map<string, { start: number; count: number }>(),
  };
  let tail: Promise<void> = Promise.resolve();
  let failConsumption = false;
  const sent: { email: string; otp: string }[] = [];
  const store: SignupStore = {
    async transaction<T>(work: (tx: SignupTransaction) => Promise<T>) {
      // Serialize fixture transactions and commit only on successful callback.
      // Real PostgreSQL concurrency must be tested separately.
      const previous = tail;
      let release: () => void = () => undefined;
      tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
        const draft = structuredClone(state);
        const tx: SignupTransaction = {
          async lockEmail() { /* The fixture serializes the whole transaction. */ },
          async rosterByEmail(email) { return draft.roster.get(email) ?? null; },
          async accountExists(email, sapId) {
            return draft.accounts.has(email) || [...draft.accounts.values()].some(account => account.sapId === sapId);
          },
          async challengeByEmail(email) { return draft.challenges.get(email) ?? null; },
          async challengeByProofDigest(digest) {
            return [...draft.challenges.values()].find(challenge => challenge.proofDigest === digest) ?? null;
          },
          async saveChallenge(challenge) {
            if (failConsumption && challenge.consumedAt !== null) throw new Error("Fictional persistence failure");
            draft.challenges.set(challenge.email, structuredClone(challenge));
          },
          async takeRateLimit(key, time, windowMs, maximum) {
            const old = draft.limits.get(key);
            const value = !old || time - old.start >= windowMs ? { start: time, count: 0 } : old;
            if (value.count >= maximum) return false;
            draft.limits.set(key, { ...value, count: value.count + 1 });
            return true;
          },
          async createStudent(account) {
            if (await tx.accountExists(account.email, account.sapId)) throw new Error("Fictional duplicate account");
            draft.accounts.set(account.email, structuredClone(account));
          },
        };
        const result = await work(tx);
        state = draft;
        return result;
      } finally { release(); }
    },
  };
  return {
    store,
    mailer: { async sendOtp(email: string, otp: string) { sent.push({ email, otp }); } },
    sent,
    snapshot: () => structuredClone(state),
    updateRoster(row: SignupRosterRow) { state.roster.set(row.email, structuredClone(row)); },
    failNextConsumption(value: boolean) { failConsumption = value; },
  };
}
