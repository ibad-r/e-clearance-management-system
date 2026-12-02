import argon2 from "argon2";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { connectTestDatabase, type TestDatabaseConnection } from "../../db/test-database";
import { createPostgresStudentSignupStore } from "../../db/student-signup-store";
import { seedPrivateStudentRoster } from "../../db/demo/seed-students";
import { parseRosterCsv, parseSeedPolicy } from "../../db/demo/student-roster";
import { createStudentSignupService } from "./student-signup.service";

const sapId = "99045040";
const email = `${sapId}@students.riphah.edu.pk`;
const password = "Fictional-issue45-password!";
const fields = { registrationNumber: "000045", fatherName: "Fictional Parent", semester: "08" };
const rollback = new Error("Rollback fictional signup data");
const policy = parseSeedPolicy(JSON.stringify({ programs: [{ code: "TEST45-SIGNUP", name: "Fictional Signup Program", requiresLab: true, requiredDocuments: ["EXIT_FORM"] }], weights: [100, 0, 0, 0] }));

describe("Issue 45 PostgreSQL signup", () => {
  let connection: TestDatabaseConnection;
  beforeAll(async () => { connection = await connectTestDatabase(); });
  afterAll(async () => { await connection?.close(); });

  it("creates account and profile from ready roster with blank fields and consumes proof", async () => {
    const database = drizzle({ client: connection.client, schema });
    await database.transaction(async tx => {
      await seedPrivateStudentRoster(tx, parseRosterCsv(`name,sap_id,program\nFictional Signup Student,${sapId},Fictional Signup Program`, policy), policy);
      const store = createPostgresStudentSignupStore(tx);
      let delivered: string | undefined;
      const service = createStudentSignupService({ store, digestKey: Buffer.alloc(32, 45),
        mailer: { async sendOtp(target, otp) { if (target !== email) throw new Error("Unexpected fixture recipient"); delivered = otp; } } });
      await service.start({ email });
      if (!delivered) throw new Error("No fictional OTP delivered");
      const verified = await service.verify({ email, otp: delivered });
      if (!verified) throw new Error("Fictional verification failed");
      const payload = { signupProof: verified.signupProof, password, confirmPassword: password, ...fields };
      await expect(service.complete(payload)).resolves.not.toBeNull();
      await expect(service.complete(payload)).resolves.toBeNull();
      const [user] = await tx.select().from(schema.users).where(eq(schema.users.email, email));
      if (!user) throw new Error("Missing signup account");
      expect(user.role).toBe("STUDENT");
      expect(await argon2.verify(user.passwordHash, password)).toBe(true);
      const [profile] = await tx.select().from(schema.studentProfiles).where(eq(schema.studentProfiles.userId, user.id));
      expect(profile).toMatchObject({ sapId, program: "Fictional Signup Program", ...fields });
      const [challenge] = await tx.select().from(schema.studentSignupChallenges).where(eq(schema.studentSignupChallenges.email, email));
      expect(challenge?.consumedAt).not.toBeNull();
      expect(challenge?.proofDigest).toBeNull();
      throw rollback;
    }).catch((error: unknown) => { if (error !== rollback) throw error; });
  });
});
