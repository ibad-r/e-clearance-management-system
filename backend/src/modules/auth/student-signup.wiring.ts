import type { SignupStore } from "./student-signup.contracts";
import { readSignupDigestKey } from "./student-signup.crypto";
import { createSignupMailer, readSignupMailConfig } from "./student-signup.mailer";
import { createStudentSignupService } from "./student-signup.service";

// Integration seam for Issue #39. Never import the fictional store here.
// Return undefined until both an approved persistent adapter and mail configuration exist.
export function configureStudentSignup(store: SignupStore | undefined, env = process.env) {
  if (!store) return undefined;
  const config = readSignupMailConfig(env);
  if (!config) return undefined;
  return createStudentSignupService({ store, mailer: createSignupMailer(config),
    digestKey: readSignupDigestKey(env.STUDENT_SIGNUP_HMAC_KEY ?? "") });
}
