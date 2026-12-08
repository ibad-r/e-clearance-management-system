import express from "express";
import request from "supertest";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { employeeDemoEnabled } from "../../db/demo/employee-demo-mode";
import { createEmployeeDemoMailer, employeeSignupSchemas } from "./employee-signup";
import { createSignupRouter } from "./student-signup.routes";
import { employeeDemo } from "../../db/demo/employee-demo-data";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Employee demo signup boundary", () => {
  it("rejects production mode and requires a verified demo startup in development", () => {
    vi.stubEnv("EMPLOYEE_DEMO_ENABLED", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect(employeeDemoEnabled).toThrow("development");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEMO_DATABASE_CONFIRMATION", "e_clearance_demo");
    vi.stubEnv("DEMO_DATABASE_URL", "postgres://e_clearance_demo:fictional@127.0.0.1:55477/e_clearance_demo");
    expect(employeeDemoEnabled).toThrow("verified demo:start");
  });

  it("rejects unlisted recipient addresses before any transport or signup operation", async () => {
    const transport = vi.spyOn(nodemailer, "createTransport");
    await expect(createEmployeeDemoMailer().sendOtp("employee16@riphah.edu.pk", "123456")).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();

    const app = express().use(express.json()).use(createSignupRouter(employeeSignupSchemas, "Employee"));
    await request(app).post("/start").send({ email: "employee01@example.invalid" }).expect(400);
    await request(app).post("/verify").send({ email: "employee16@riphah.edu.pk", otp: "123456" }).expect(400);
    for (const { email } of employeeDemo.roster) {
      expect(employeeSignupSchemas.start.safeParse({ email }).success).toBe(true);
    }
  });

  it("pins SMTP to loopback Mailpit and makes one delivery attempt on failure", async () => {
    vi.stubEnv("SMTP_HOST", "example.invalid");
    const sendMail = vi.fn().mockRejectedValue(new Error("local listener is offline"));
    const close = vi.fn();
    const transport = vi.spyOn(nodemailer, "createTransport").mockReturnValue(
      { sendMail, close } as unknown as ReturnType<typeof nodemailer.createTransport>,
    );
    await expect(createEmployeeDemoMailer().sendOtp(employeeDemo.roster[0]!.email, "123456")).rejects.toThrow();
    expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true,
    }));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
