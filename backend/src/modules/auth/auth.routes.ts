
import { Router, type Response } from "express";

import { requireAuth } from "../../middleware/requireAuth";
import { validateBody } from "../../middleware/validateBody";

import { loginSchema, type LoginInput } from "./auth.schemas";
import { authenticateUser } from "./auth.service";
import { signAccessToken } from "./auth.tokens";

import { createStudentSignupRouter } from "./student-signup.routes";

export const authRouter = Router();

// Issue #40: enable real signup only after approved Issue #39 adapters are wired.
// Never attach the fictional in-memory test fixture to the running application.
authRouter.use("/student/signup", createStudentSignupRouter());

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

      const user = await authenticateUser(input);

      if (!user) {
        sendUnauthorized(res, "Invalid credentials");
        return;
      }

      const accessToken = signAccessToken(
       user.id,
       user.role
);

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
