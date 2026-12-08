import { createHash, createHmac } from "node:crypto";
import argon2 from "argon2";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db } from "../../db";
import { passwordRecovery, users } from "../../db/schema";
import { takeSignupRateLimit } from "../../db/student-signup-store";
import type { StudentMockTransaction as Tx } from "../../db/student-mock";
import { requireAuth } from "../../middleware/requireAuth";
import { generateSignupOtp, generateSignupProof, matchesSignupDigest, readSignupDigestKey } from "./student-signup.crypto";
import { signupOtpSchema, signupProofSchema } from "./student-signup.schemas";
import { recoverySender } from "./password-recovery-mail";

const roles = ["STUDENT", "EMPLOYEE"] as const;
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z.string().min(12).max(128);
const replacement = { newPassword: password, confirmPassword: password };
const matched = (x: z.infer<z.ZodObject<typeof replacement>>) => x.newPassword === x.confirmPassword;
const change = z.strictObject({ ...replacement, currentPassword: z.string().min(1).max(128) }).refine(matched);
const complete = z.strictObject({ ...replacement, resetProof: signupProofSchema }).refine(matched);
const start = z.strictObject({ email });
const verify = z.strictObject({ email, otp: signupOtpSchema });
const generic = { message: "If recovery is available for this account, a code will be sent." };
const failure = { error: { code: "INVALID_RECOVERY", message: "Unable to verify or complete password recovery" } };
const invalid = { error: { code: "VALIDATION_ERROR", message: "Invalid password or request data" } };
const otpLifetime = 300_000;
const proofLifetime = 300_000;

function digests() {
  const key = process.env.PASSWORD_RECOVERY_HMAC_KEY;
  if (!key) return undefined;
  const secret = readSignupDigestKey(key, "PASSWORD_RECOVERY_HMAC_KEY");
  return (...parts: (string | number)[]) => createHmac("sha256", secret)
    .update(JSON.stringify(["password-recovery-v1", ...parts])).digest("hex");
}

async function findAccount(tx: Tx, field: "email" | "id", value: string) {
  const [account] = await tx.select().from(users)
    .where(and(eq(users[field], value), eq(users.isActive, true), inArray(users.role, roles))).for("update");
  return account;
}

function recoveryAllowed(account: typeof users.$inferSelect) {
  if (process.env.NODE_ENV !== "production") return true;
  const domain = account.role === "STUDENT" ? "students.riphah.edu.pk" : "riphah.edu.pk";
  return account.email.slice(account.email.lastIndexOf("@") + 1) === domain;
}

async function replacePassword(tx: Tx, userId: string, value: string) {
  await tx.update(users).set({ passwordHash: await argon2.hash(value, { type: argon2.argon2id }),
    tokenVersion: sql`${users.tokenVersion} + 1` }).where(eq(users.id, userId));
  await tx.delete(passwordRecovery).where(eq(passwordRecovery.userId, userId));
}

export const passwordRouter = Router();
passwordRouter.post("/change-password", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const input = change.safeParse(req.body);
  if (!input.success) { res.status(400).json(invalid); return; }
  const auth = req.auth!;
  if (auth.role !== "STUDENT" && auth.role !== "EMPLOYEE") { res.status(403).json(failure); return; }
  const changed = await db.transaction(async tx => {
    const limitKey = createHash("sha256").update(`change-password-v1:${auth.userId}`).digest("hex");
    if (!await takeSignupRateLimit(tx, limitKey, Date.now(), 900_000, 10)) return false;
    const account = await findAccount(tx, "id", auth.userId);
    if (!account || account.tokenVersion !== auth.tokenVersion
      || !await argon2.verify(account.passwordHash, input.data.currentPassword)
      || input.data.currentPassword === input.data.newPassword) return false;
    await replacePassword(tx, account.id, input.data.newPassword);
    return true;
  });
  if (!changed) { res.status(400).json({ error: { code: "PASSWORD_CHANGE_REJECTED", message: "Unable to change password" } }); return; }
  res.sendStatus(204);
});

passwordRouter.post("/forgot-password/start", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const input = start.safeParse(req.body);
  if (!input.success) { res.status(400).json(invalid); return; }
  const digest = digests();
  const address = input.data.email;
  const send = recoverySender(address);
  if (!digest || !send) { res.status(202).json(generic); return; }
  const delivery = await db.transaction(async tx => {
    const now = Date.now();
    if (!await takeSignupRateLimit(tx, digest("start-global"), now, 60_000, 30)
      || !await takeSignupRateLimit(tx, digest("start", address), now, 900_000, 3)) return;
    const account = await findAccount(tx, "email", address);
    if (!account || !recoveryAllowed(account)) return;
    const [previous] = await tx.select().from(passwordRecovery).where(eq(passwordRecovery.userId, account.id));
    if (previous && (now - previous.sentAt.getTime() < 60_000
      || (previous.proofExpiresAt && previous.proofExpiresAt.getTime() > now))) return;
    const code = generateSignupOtp();
    const otpDigest = digest("otp", account.id, now, code);
    const pendingDigest = digest("undelivered", generateSignupProof());
    const row = { userId: account.id, tokenVersion: account.tokenVersion, otpDigest: pendingDigest, sentAt: new Date(now),
      attempts: 0, proofDigest: null, proofExpiresAt: null };
    await tx.insert(passwordRecovery).values(row).onConflictDoUpdate({ target: passwordRecovery.userId, set: row });
    return { code, otpDigest, pendingDigest };
  });
  if (delivery) {
    // Delivery runs off the response path so SMTP latency does not disclose accounts.
    void Promise.resolve().then(() => send(delivery.code)).then(async () => {
      await db.update(passwordRecovery).set({ otpDigest: delivery.otpDigest })
        .where(eq(passwordRecovery.otpDigest, delivery.pendingDigest));
    }).catch(() => undefined);
  }
  res.status(202).json(generic);
});

passwordRouter.post("/forgot-password/verify", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const input = verify.safeParse(req.body);
  if (!input.success) { res.status(400).json(invalid); return; }
  const digest = digests();
  const { email: address, otp } = input.data;
  const proof = digest && recoverySender(address) && await db.transaction(async tx => {
    const now = Date.now();
    if (!await takeSignupRateLimit(tx, digest("verify-global"), now, 60_000, 120)
      || !await takeSignupRateLimit(tx, digest("verify", address), now, 900_000, 10)) return;
    const account = await findAccount(tx, "email", address);
    if (!account || !recoveryAllowed(account)) return;
    const filter = eq(passwordRecovery.userId, account.id);
    const [row] = await tx.select().from(passwordRecovery).where(filter);
    if (!row || row.tokenVersion !== account.tokenVersion || row.proofDigest
      || row.attempts >= 5 || now - row.sentAt.getTime() >= otpLifetime) return;
    if (!matchesSignupDigest(row.otpDigest, digest("otp", account.id, row.sentAt.getTime(), otp))) {
      await tx.update(passwordRecovery).set({ attempts: row.attempts + 1 }).where(filter);
      return;
    }
    const resetProof = generateSignupProof();
    await tx.update(passwordRecovery).set({ proofDigest: digest("proof", resetProof),
      proofExpiresAt: new Date(now + proofLifetime) }).where(filter);
    return resetProof;
  });
  if (!proof) { res.status(400).json(failure); return; }
  res.json({ data: { resetProof: proof, expiresIn: proofLifetime / 1000 } });
});

passwordRouter.post("/forgot-password/reset", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const input = complete.safeParse(req.body);
  if (!input.success) { res.status(400).json(invalid); return; }
  const digest = digests();
  const changed = digest && await db.transaction(async tx => {
    const now = Date.now();
    if (!await takeSignupRateLimit(tx, digest("reset-global"), now, 60_000, 60)) return false;
    const filter = eq(passwordRecovery.proofDigest, digest("proof", input.data.resetProof));
    const [candidate] = await tx.select({ userId: passwordRecovery.userId }).from(passwordRecovery).where(filter);
    if (!candidate) return false;
    const account = await findAccount(tx, "id", candidate.userId);
    const [row] = await tx.select().from(passwordRecovery).where(filter);
    if (!account || !recoveryAllowed(account) || !recoverySender(account.email) || !row?.proofExpiresAt || row.tokenVersion !== account.tokenVersion
      || row.proofExpiresAt.getTime() <= Date.now()
      || await argon2.verify(account.passwordHash, input.data.newPassword)) return false;
    await replacePassword(tx, account.id, input.data.newPassword);
    return true;
  });
  if (!changed) { res.status(400).json(failure); return; }
  res.sendStatus(204);
});
