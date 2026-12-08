import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db } from "../../db";
import { notifications } from "../../db/schema";
import { requireAuth, type AuthContext } from "../../middleware/requireAuth";

export const accountRole = (auth: AuthContext) => auth.role === "STUDENT" || auth.role === "EMPLOYEE";
const scope = (auth: AuthContext) => and(eq(notifications.userId, auth.userId), eq(notifications.recipientRole, auth.role));
const feed = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0), unread: z.enum(["true", "false"]).optional() });
const validation = { error: { code: "VALIDATION_ERROR", message: "Invalid request data" } };
export const notificationsRouter = Router();
notificationsRouter.use(requireAuth, (req, res, next) => {
  if (!accountRole(req.auth!)) { res.status(403).json({ error: { code: "FORBIDDEN", message: "Student or Employee account required" } }); return; }
  res.set("Cache-Control", "no-store");
  next();
});
notificationsRouter.get("/", async (req, res) => {
  const query = feed.safeParse(req.query);
  if (!query.success) { res.status(400).json(validation); return; }
  const { limit, offset, unread } = query.data;
  const own = scope(req.auth!);
  const data = await db.transaction(async tx => {
    const items = await tx.select({ id: notifications.id, type: notifications.type, title: notifications.title,
      message: notifications.message, createdAt: notifications.createdAt, readAt: notifications.readAt })
      .from(notifications).where(and(own, unread === "true" ? isNull(notifications.readAt) : undefined))
      .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(limit + 1).offset(offset);
    const [count] = await tx.select({ total: sql<number>`count(*)::int` }).from(notifications)
      .where(and(own, isNull(notifications.readAt)));
    return { items: items.slice(0, limit), unreadCount: count!.total, nextOffset: items.length > limit ? offset + limit : null };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  res.json({ data });
});
notificationsRouter.post("/read-all", async (req, res) => {
  await db.update(notifications).set({ readAt: new Date() }).where(and(scope(req.auth!), isNull(notifications.readAt)));
  res.sendStatus(204);
});
notificationsRouter.post("/:notificationId/read", async (req, res) => {
  const id = z.uuid().safeParse(req.params.notificationId);
  if (!id.success) { res.status(400).json(validation); return; }
  const [row] = await db.update(notifications).set({ readAt: sql`coalesce(${notifications.readAt}, now())` })
    .where(and(scope(req.auth!), eq(notifications.id, id.data))).returning({ id: notifications.id });
  if (!row) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Notification not found" } }); return; }
  res.sendStatus(204);
});
