import { notifications } from "../../db/schema";
import type { StudentMockTransaction } from "../../db/student-mock";

const messages = {
  SUBMITTED: ["Clearance submitted", "Your clearance request has been submitted."],
  ACTION_REQUIRED: ["Action required", "A clearance area needs your attention. Open your clearance request for details."],
  CLEARED: ["Clearance area cleared", "A clearance area has been cleared."],
  COMPLETED: ["Clearance completed", "Your clearance request is complete."],
  CERTIFICATE_ISSUED: ["Certificate issued", "Your clearance certificate is available to download."],
} as const;
type Kind = keyof typeof messages;

export async function notify(tx: Pick<StudentMockTransaction, "insert">, userId: string,
  role: "STUDENT" | "EMPLOYEE", kind: Kind, entityId: string, eventVersion = "") {
  const [title, message] = messages[kind];
  await tx.insert(notifications).values({
    userId, recipientRole: role, type: kind, title, message, eventKey: `${kind}:${entityId}:${eventVersion}`,
  }).onConflictDoNothing({ target: [notifications.userId, notifications.recipientRole, notifications.eventKey] });
}
