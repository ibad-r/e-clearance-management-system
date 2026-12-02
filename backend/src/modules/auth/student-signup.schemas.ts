import { z } from "zod";

export const STUDENT_EMAIL_DOMAIN = "students.riphah.edu.pk";
export const signupEmailSchema = z.string().trim().toLowerCase().max(254)
  .pipe(z.email())
  .refine(email => email.slice(email.lastIndexOf("@") + 1) === STUDENT_EMAIL_DOMAIN,
    "Use an official Student email address");
export const signupOtpSchema = z.string().regex(/^[0-9]{6}$/);
export const signupProofSchema = z.string().regex(/^[a-f0-9]{64}$/);
const password = z.string().min(12).max(128);
// User-entered profile values are opaque text, not inferred academic identifiers.
const profileField = z.string().trim().min(1).max(200)
  .refine(value => [...value].every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127));

export const signupStartSchema = z.strictObject({ email: signupEmailSchema });
export const signupVerifySchema = z.strictObject({ email: signupEmailSchema, otp: signupOtpSchema });
export const signupCompleteSchema = z.strictObject({
  signupProof: signupProofSchema,
  password,
  confirmPassword: password,
  registrationNumber: profileField,
  fatherName: profileField,
  semester: profileField,
}).refine(input => input.password === input.confirmPassword, {
  path: ["confirmPassword"], message: "Passwords must match",
});

export type SignupStartInput = z.infer<typeof signupStartSchema>;
export type SignupVerifyInput = z.infer<typeof signupVerifySchema>;
export type SignupCompleteInput = z.infer<typeof signupCompleteSchema>;
