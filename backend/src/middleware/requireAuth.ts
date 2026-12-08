
import type { RequestHandler, Response } from "express";

import {
  findActiveUserById,
  type PublicUser,
} from "../modules/auth/auth.service";

import {
  verifyAccessToken,
} from "../modules/auth/auth.tokens";

export interface AuthContext {
  userId: string;
  tokenVersion: number;
  role: PublicUser["role"];
  user: PublicUser;
}

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthContext;
  }
}

function unauthorized(res: Response): void {
  res.status(401).json({
    error: {
      code: "UNAUTHORIZED",
      message: "Invalid or expired token",
    },
  });
}

export const requireAuth: RequestHandler = async (
  req,
  res,
  next
) => {
  const authorization = req.get("authorization");

  const token = authorization?.match(
    /^Bearer ([^\s]+)$/i
  )?.[1];

  if (!token) {
    unauthorized(res);
    return;
  }

  let claims: ReturnType<typeof verifyAccessToken>;

  try {
    claims = verifyAccessToken(token);
  } catch {
    unauthorized(res);
    return;
  }

  try {
    const account = await findActiveUserById(
      claims.userId
    );

    if (!account || account.role !== claims.role || account.tokenVersion !== claims.tokenVersion) {
      unauthorized(res);
      return;
    }

    const { tokenVersion, ...user } = account;
    req.auth = {
      tokenVersion,
      userId: user.id,
      role: user.role,
      user,
    };

    next();
  } catch (error) {
    next(error);
  }
};
