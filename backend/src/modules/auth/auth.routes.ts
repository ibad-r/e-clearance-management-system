
import { Router, type Response } from "express";

import { requireAuth } from "../../middleware/requireAuth";
import { validateBody } from "../../middleware/validateBody";

import { loginSchema, type LoginInput } from "./auth.schemas";
import { authenticateUser } from "./auth.service";
import { signAccessToken } from "./auth.tokens";
import { passwordRouter } from "./password.routes";

import { createStudentSignupRouter } from "./student-signup.routes";
import { configureStudentSignup } from "./student-signup.wiring";
import { createPostgresStudentSignupStore } from "../../db/student-signup-store";
import { db } from "../../db";

export const authRouter = Router();
authRouter.use(passwordRouter);

// Issue #45: use only the real store; signup remains disabled without explicit mail configuration.
const signupService = configureStudentSignup(createPostgresStudentSignupStore(db));
authRouter.use("/student/signup", createStudentSignupRouter(signupService));

function sendUnauthorized(
  res: Response,
  message: string
): void {
  res.status(401).json({
    error: {
      code: "UNAUTHORIZED",
      message,
    },
  });
}

// Shared login: legacy email or Student SAP, including one combined identifier.
authRouter.post(
  "/login",
  validateBody(loginSchema),
  async (req, res, next) => {
    try {
      const input = req.body as LoginInput;

      const account = await authenticateUser(input);

      if (!account) {
        sendUnauthorized(res, "Invalid credentials");
        return;
      }

      const { tokenVersion, ...user } = account;
      const accessToken = signAccessToken(user.id, user.role, tokenVersion);

      res.status(200).json({
        accessToken,
        tokenType: "Bearer",
        expiresIn: Number(
          process.env.JWT_ACCESS_TTL_SECONDS ?? "900"
        ),
        user,
      });
    } catch (error) {
      next(error);
    }
  }
);

// Protected authenticated user endpoint
authRouter.get("/me", requireAuth, (req, res) => {
  const user = req.auth?.user;

  if (!user) {
    sendUnauthorized(res, "Invalid or expired token");
    return;
  }

  res.status(200).json({ user });
});
