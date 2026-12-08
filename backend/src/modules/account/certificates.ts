import { createHash, createHmac, randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { Router } from "express";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "../../db";
import * as s from "../../db/schema";
import type { StudentMockTransaction as Tx } from "../../db/student-mock";
import { takeSignupRateLimit } from "../../db/student-signup-store";
import { requireAuth, type AuthContext } from "../../middleware/requireAuth";
import { caseViews } from "../employee/employee.service";
import { studentCanComplete } from "../verification/verification.policy";
import { notify } from "./notification-events";

class CertificateError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const missing = () => new CertificateError(404, "NOT_FOUND", "Clearance record not found");
const ineligible = () => new CertificateError(409, "CERTIFICATE_INELIGIBLE", "Clearance is not eligible for a certificate");
const unavailable = () => new CertificateError(503, "CERTIFICATE_UNAVAILABLE", "Certificate service is unavailable");
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const tokenFor = (key: string, id: string) => createHmac("sha256", Buffer.from(key, "hex"))
  .update(`certificate-verify-v1:${id}`).digest("hex");

function configuration() {
  const key = process.env.CERTIFICATE_VERIFICATION_HMAC_KEY;
  const raw = process.env.CERTIFICATE_PUBLIC_ORIGIN;
  if (!key || !/^[a-f0-9]{64}$/i.test(key) || !raw) throw unavailable();
  let origin: URL;
  try { origin = new URL(raw); } catch { throw unavailable(); }
  const local = ["127.0.0.1", "localhost"].includes(origin.hostname) && process.env.NODE_ENV !== "production";
  if ((origin.protocol !== "https:" && !(local && origin.protocol === "http:"))
    || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw unavailable();
  return { key, origin: origin.origin };
}

async function source(tx: Tx, auth: AuthContext, id: string, verificationOrigin: string): Promise<s.CertificateSnapshot> {
  if (auth.role === "STUDENT") {
    const [row] = await tx.select({ request: s.studentRequests }).from(s.studentRequests)
      .innerJoin(s.studentProfiles, eq(s.studentProfiles.id, s.studentRequests.studentProfileId))
      .where(and(eq(s.studentRequests.id, id), eq(s.studentProfiles.userId, auth.userId))).for("update");
    if (!row) throw missing();
    const request = row.request;
    if (request.status !== "COMPLETED" || !request.closedAt) throw ineligible();
    const departments = await tx.select().from(s.studentRequestDepartments)
      .where(eq(s.studentRequestDepartments.requestId, id)).orderBy(asc(s.studentRequestDepartments.departmentCode));
    if (!studentCanComplete(departments)) throw ineligible();
    return { role: "STUDENT", holder: request.studentName, reference: request.requestReference,
      completedAt: request.closedAt.toISOString(), verificationOrigin,
      identity: [{ label: "SAP ID", value: request.sapId }, { label: "Registration", value: request.registrationNumber },
        { label: "Program", value: request.program }],
      areas: departments.map(dep => ({ name: dep.departmentCode, status: dep.status })) };
  }

  if (auth.role !== "EMPLOYEE") throw new CertificateError(403, "FORBIDDEN", "Student or Employee account required");
  const [row] = await tx.select({ request: s.clearanceRequests, employee: s.employees }).from(s.clearanceRequests)
    .innerJoin(s.employees, eq(s.employees.id, s.clearanceRequests.employeeId))
    .where(and(eq(s.clearanceRequests.id, id), eq(s.employees.userId, auth.userId))).for("update");
  if (!row) throw missing();
  const [view] = await caseViews(tx, [row.request]);
  if (view?.status !== "COMPLETED" || view.certificateEligible !== true || !row.request.completedAt) throw ineligible();
  return { role: "EMPLOYEE", holder: row.employee.fullName, reference: row.request.requestCode,
    completedAt: row.request.completedAt.toISOString(), verificationOrigin,
    identity: [{ label: "Employee number", value: row.employee.employeeNumber },
      { label: "Department", value: row.employee.departmentName }],
    areas: view.stages.map(stage => ({ name: stage.departmentName, status: stage.status })) };
}

export async function renderCertificate(snapshot: s.CertificateSnapshot, reference: string, issuedAt: Date, url: string) {
  const qr = await QRCode.toBuffer(url, { errorCorrectionLevel: "M", width: 300 });
  const document = new PDFDocument({ size: "A4", margin: 50 });
  const result = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.once("end", () => resolve(Buffer.concat(chunks)));
    document.once("error", reject);
  });
  document.fontSize(23).text("Clearance certificate");
  document.moveDown().fontSize(11).text(`Reference: ${reference}`)
    .text(`Issued: ${issuedAt.toISOString()}`).text(`Type: ${snapshot.role}`)
    .text(`Holder: ${snapshot.holder}`).text(`Clearance: ${snapshot.reference}`)
    .text(`Outcome: COMPLETED on ${snapshot.completedAt}`);
  for (const item of snapshot.identity) document.text(`${item.label}: ${item.value}`);
  document.moveDown().fontSize(13).text("Clearance areas").fontSize(10);
  for (const area of snapshot.areas) document.text(`${area.name}: ${area.status}`);
  document.addPage().fontSize(14).text("Verify this certificate").moveDown();
  document.image(qr, { width: 120 });
  document.moveDown().fontSize(8).text(url, { link: url });
  document.moveDown().fontSize(10).text("This system-generated record has no institutional signature or e-stamp.");
  document.end();
  return result;
}

export const certificatesRouter = Router();
certificatesRouter.get("/verify/:token", async (req, res) => {
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
  const token = z.string().regex(/^[0-9a-f]{64}$/).safeParse(req.params.token);
  const [allowed, certificate] = await db.transaction(async tx => {
    const now = Date.now();
    if (!await takeSignupRateLimit(tx, digest(`cert-verify-ip:${req.ip}`), now, 60_000, 30)
      || !await takeSignupRateLimit(tx, digest("cert-verify-global"), now, 60_000, 600)) return [false, undefined] as const;
    if (!token.success) return [true, undefined] as const;
    const [row] = await tx.select({ snapshot: s.certificates.snapshot, issuedAt: s.certificates.issuedAt,
      reference: s.certificates.certificateNumber }).from(s.certificates)
      .where(and(eq(s.certificates.verificationToken, digest(token.data)),
        isNull(s.certificates.revokedAt), isNotNull(s.certificates.snapshot)));
    return [true, row] as const;
  });
  if (!allowed) { res.set("Retry-After", "60").status(429).json({ error: { code: "RATE_LIMITED", message: "Try again later" } }); return; }
  if (!certificate?.snapshot) { res.status(404).json({ data: { valid: false } }); return; }
  res.json({ data: { valid: true, reference: certificate.reference, type: certificate.snapshot.role, issuedAt: certificate.issuedAt } });
});
certificatesRouter.get("/:clearanceId/pdf", requireAuth, async (req, res) => {
  const id = z.uuid().safeParse(req.params.clearanceId);
  if (!id.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid clearance ID" } }); return; }
  try {
    const settings = configuration();
    const principal = req.auth!;
    const { pdf, reference } = await db.transaction(async tx => {
      const snapshot = await source(tx, principal, id.data, settings.origin);
      const [existing] = await tx.select().from(s.certificates).where(snapshot.role === "STUDENT"
        ? eq(s.certificates.studentRequestId, id.data) : eq(s.certificates.requestId, id.data));
      if (existing && (existing.revokedAt || !existing.snapshot)) throw unavailable();
      const certificateId = existing?.id ?? randomUUID();
      const token = tokenFor(settings.key, certificateId);
      const savedSnapshot = existing?.snapshot ?? snapshot;
      if (existing && existing.verificationToken !== digest(token)) throw unavailable();
      const issuedAt = existing?.issuedAt ?? new Date();
      const reference = existing?.certificateNumber ?? `CC-${certificateId}`;
      const url = `${savedSnapshot.verificationOrigin}/api/v1/certificates/verify/${token}`;
      const pdf = await renderCertificate(savedSnapshot, reference, issuedAt, url);
      if (!existing) {
        await tx.insert(s.certificates).values({
          id: certificateId, requestId: snapshot.role === "EMPLOYEE" ? id.data : null,
          studentRequestId: snapshot.role === "STUDENT" ? id.data : null,
          certificateNumber: reference, snapshot, issuedAt, verificationToken: digest(token),
        });
        await notify(tx, principal.userId, snapshot.role, "CERTIFICATE_ISSUED", certificateId);
      }
      return { pdf, reference };
    });
    res.set("Cache-Control", "no-store").attachment(`${reference.replace(/[^a-z0-9-]/gi, "-")}.pdf`)
      .type("application/pdf").send(pdf);
  } catch (error) {
    if (!(error instanceof CertificateError)) throw error;
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
});
