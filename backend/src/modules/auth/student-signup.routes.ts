import { Router, type RequestHandler } from "express";
import type { ZodType } from "zod";
import { signupStartSchema, signupVerifySchema, signupCompleteSchema } from "./student-signup.schemas";
import type { createStudentSignupService } from "./student-signup.service";

export type StudentSignupService = ReturnType<typeof createStudentSignupService>;

// All responses are deliberately non-cacheable. Do not forward errors containing
// OTP, proof, roster or mail transport details to the application logger.
function endpoint(
  schema: ZodType,
  run: ((input: unknown) => Promise<unknown>) | undefined,
  status: number,
  rejectedCode: string,
  rejectedMessage: string,
  audience: string,
): RequestHandler {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const unavailable = () => {
      res.status(503).json({ error: { code: "SIGNUP_UNAVAILABLE", message: `${audience} signup is temporarily unavailable` } });
    };
    try {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid request data" } });
        return;
      }
      if (!run) { unavailable(); return; }
      const result = await run(parsed.data);
      if (result === null) {
        res.status(400).json({ error: { code: rejectedCode, message: rejectedMessage } });
        return;
      }
      res.status(status).json(result);
    } catch {
      unavailable();
    }
  };
}

// Dependency injection allows mounted HTTP tests with fictional stores. The
// application must supply the approved persistent adapter before signup is enabled.
export function createSignupRouter(
  schemas: { start: ZodType; verify: ZodType; complete: ZodType },
  audience: "Student" | "Employee",
  service?: StudentSignupService,
) {
  const router = Router();
  router.post("/start", endpoint(schemas.start, service?.start, 202,
    "SIGNUP_UNAVAILABLE", `${audience} signup is temporarily unavailable`, audience));
  router.post("/verify", endpoint(schemas.verify, service?.verify, 200,
    "INVALID_SIGNUP_CODE", "Invalid or expired verification code", audience));
  router.post("/complete", endpoint(schemas.complete, service?.complete, 201,
    "INVALID_SIGNUP_PROOF", "Invalid or expired signup proof", audience));
  return router;
}

export function createStudentSignupRouter(service?: StudentSignupService) {
  return createSignupRouter({ start: signupStartSchema, verify: signupVerifySchema, complete: signupCompleteSchema },
    "Student", service);
}
