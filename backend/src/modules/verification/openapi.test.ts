import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { signupCompleteSchema } from "../auth/student-signup.schemas";
import { clearanceRequestStatusEnum } from "../../db/schema";
import { createCaseSchema, recheckClearanceSchema } from "../employee/employee.schemas";

const path = resolve(__dirname, "../../../../docs/references/openapi_employee_v1.yaml");
const contract = parse(readFileSync(path, "utf8"));
const retired = ["GET /hr/cases", "GET /hr/cases/{caseId}", "POST /hr/cases/{caseId}/confirm-departments"];
describe("Canonical OpenAPI delivered clearance contract", () => {
  it("validates as OpenAPI with all local references resolved", async () => {
    await expect(SwaggerParser.validate(path, { resolve: { external: false } })).resolves.toHaveProperty("openapi", "3.0.3");
  });
  it("marks the mounted Auth, Student and Employee operations implemented", () => {
    const live = Object.entries(contract.paths).flatMap(([route, item]) => Object.entries(item as Record<string, { [key: string]: unknown }>).filter(([, operation]) => operation["x-implementation-status"] === "implemented").map(([method]) => method.toUpperCase() + " " + route));
    expect(live.sort()).toEqual([
      "POST /auth/login", "GET /auth/me",
      "POST /auth/student/signup/start", "POST /auth/student/signup/verify", "POST /auth/student/signup/complete",
      "GET /student/profile", "GET /student/dashboard", "POST /student/requests", "GET /student/requests",
      "GET /student/requests/{requestId}", "POST /student/requests/{requestId}/recheck",
      "POST /auth/employee/signup/start", "POST /auth/employee/signup/verify", "POST /auth/employee/signup/complete",
      "GET /employee/profile", "POST /employee/cases", "GET /employee/cases", "GET /employee/cases/{caseId}",
      "POST /employee/cases/{caseId}/recheck",
      "GET /notifications",
      "POST /notifications/read-all",
      "POST /notifications/{notificationId}/read",
      "POST /auth/change-password",
      "POST /auth/forgot-password/start",
      "POST /auth/forgot-password/verify",
      "POST /auth/forgot-password/reset",
      "GET /certificates/{clearanceId}/pdf",
      "GET /certificates/verify/{token}",
    ].sort());
    for (const operation of retired) {
      const [method, route] = operation.split(" ");
      expect(contract.paths[route!][method!.toLowerCase()]).toMatchObject({ deprecated: true, "x-production-mounted": false, "x-implementation-status": "retired" });
    }
    for (const [route, item] of Object.entries(contract.paths)) if (route.startsWith("/student/")) expect(item).not.toHaveProperty("patch");
  });
  it("matches the Issue 45 signup payload and public route restrictions", () => {
    const signup = contract.paths["/auth/student/signup/complete"].post;
    const body = signup.requestBody.content["application/json"];
    expect(body.schema.required.sort()).toEqual(["signupProof", "password", "confirmPassword", "registrationNumber", "fatherName", "semester"].sort());
    expect(Object.keys(body.schema.properties).sort()).toEqual(body.schema.required.sort());
    expect(signupCompleteSchema.safeParse(body.example).success).toBe(true);
    expect(signupCompleteSchema.safeParse({ ...body.example, semester: undefined }).success).toBe(false);
    for (const action of ["start", "verify", "complete"]) {
      const operation = contract.paths["/auth/student/signup/" + action].post;
      expect(operation.security).toEqual([]);
      expect(operation.responses["503"]).toBeDefined();
    }
  });
  it("matches the runtime form and recheck payload and preserves historical states", () => {
    const schemas = contract.components.schemas;
    expect(Object.keys(schemas.CreateEmployeeCaseRequest.properties).sort()).toEqual(Object.keys(createCaseSchema.shape).sort());
    expect(schemas.CreateEmployeeCaseRequest.required.sort()).toEqual(["lastWorkingDate", "reasonForLeaving"].sort());
    expect(schemas.EmployeeRequestStatus.enum).toEqual(clearanceRequestStatusEnum.enumValues);
    expect(Object.keys(schemas.EmployeeRecheckRequest.properties).sort()).toEqual(Object.keys(recheckClearanceSchema.shape).sort());
    expect(contract.paths["/employee/cases/{caseId}/recheck"].post.responses["200"]).toBeDefined();
    expect(contract.paths["/employee/issues/{issueId}/resolutions"]).toBeUndefined();
    expect(schemas.Stage.properties.status.enum).toEqual(expect.arrayContaining(["ACTION_REQUIRED", "NOT_APPLICABLE", "CLEARED", "WAITING", "LOCKED", "CHECKING"]));
    for (const name of ["questionnaireVersion", "questionnaireAnswers", "departmentRecommendation", "hrSelection", "confirmedDepartmentIds"]) {
      expect(schemas.CaseDetail.properties[name].deprecated).toBe(true);
    }
    expect(schemas.CaseDetail.properties.hrSelection.properties).not.toHaveProperty("hrVerifiedById");
    expect(schemas.CaseDetail.properties.workflow.enum).toEqual(["EMPLOYEE_SEQUENTIAL_V1"]);
    expect(schemas.CaseDetail.properties.certificateEligible.type).toBe("boolean");
  });
});
