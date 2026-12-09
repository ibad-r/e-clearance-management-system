import { certificatesRouter } from "./modules/account/certificates";
import { notificationsRouter } from "./modules/account/notifications";
import { employeeDemoEnabled } from "./db/demo/employee-demo-mode";
import { employeeDemoSequentialConfig } from "./db/demo/employee-demo-data";
import { createDemoPanelRouter, createDemoPanelStaticRouter } from "./db/demo/demo-panel.routes";
import { createEmployeeSignup, employeeSignupSchemas } from "./modules/auth/employee-signup";
import { createSignupRouter } from "./modules/auth/student-signup.routes";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import { db } from "./db";
import { readStudentMockData, type StudentMockTransaction } from "./db/student-mock";
import { errorHandler } from "./middleware/errorHandler";
import { requireAuth } from "./middleware/requireAuth";
import { requireRole } from "./middleware/requireRole";
import { authRouter } from "./modules/auth/auth.routes";
import { createEmployeeCaseService } from "./modules/employee/employee.service";
import { createEmployeeRouter } from "./modules/employee/employee.routes";
import { loadSequentialConfig } from "./modules/employee/employee.sequential-config";
import { createStudentRouter } from "./modules/student/student.routes";
import { createStudentService } from "./modules/student/student.service";


import { loadClearanceOptions } from "./modules/verification/clearance.config";

const clearanceOptions = loadClearanceOptions();
const mockClearanceEnabled = process.env.STUDENT_MOCK_CLEARANCE_ENABLED === "true";
if (mockClearanceEnabled && !["development", "test"].includes(process.env.NODE_ENV ?? "")) {
  throw new Error("Student mock clearance requires a development or test environment");
}

export const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "e-clearance-backend",
  });
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/certificates", certificatesRouter);
app.use("/api/v1/notifications", notificationsRouter);

const demo = employeeDemoEnabled();
if (demo) app.use("/api/v1/auth/employee/signup", createSignupRouter(employeeSignupSchemas, "Employee", createEmployeeSignup(db)));
if ((demo || mockClearanceEnabled) && process.env.NODE_ENV === "development") {
  app.use("/api/v1/demo-panel", createDemoPanelRouter(db));
  app.use("/demo-panel", createDemoPanelStaticRouter());
}
const sequentialConfig = demo ? employeeDemoSequentialConfig : loadSequentialConfig();
const employeeService = createEmployeeCaseService(db, {
  ...clearanceOptions.employee,
  ...(sequentialConfig ? { sequentialConfig } : {}),
});

app.use(
  "/api/v1/employee",
  requireAuth,
  requireRole("EMPLOYEE"),
  createEmployeeRouter(employeeService, (req) => {
    if (!req.auth) return undefined;

    return {
      userId: req.auth.userId,
      role: req.auth.role,
    };
  }),
);

app.use(
  "/api/v1/student",
  requireAuth,
  requireRole("STUDENT"),
  createStudentRouter(createStudentService(db, {
    ...clearanceOptions.student,
    ...(mockClearanceEnabled ? { sequentialDataProvider: (sapId: string, tx: StudentMockTransaction) => readStudentMockData(tx, sapId) } : {}),
  }), (req) => req.auth
    ? { userId: req.auth.userId, role: req.auth.role } : undefined),
);



app.use((_req, res) => {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: "Route not found",
    },
  });
});

app.use(errorHandler);
