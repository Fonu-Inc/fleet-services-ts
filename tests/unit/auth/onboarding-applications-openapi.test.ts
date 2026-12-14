import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { DECORATORS } from "@nestjs/swagger";
import { OnboardingApplicationsController } from "../../../apps/auth/src/onboarding-applications.controller";
import { OnboardingApplicationVerificationController } from "../../../apps/auth/src/onboarding-application-verification.controller";
import {
  CreatedOnboardingApplicationResponse,
  M2mPlansResponse,
  OnboardingApplicationResponse,
  OnboardingApplicationStatusResponse,
  OnboardingApplicationStatusSchema,
  OnboardingApplicationViewSchema,
  SubmittedOnboardingApplicationResponse,
  SubmittedOnboardingApplicationSchema,
  VerificationCodeSentResponse,
  VerificationResendTooSoonSchema,
} from "../../../apps/auth/src/dto/onboarding-application-response.dto";

type Handler = keyof OnboardingApplicationsController | keyof OnboardingApplicationVerificationController;

function handler(name: Handler) {
  const owner = [OnboardingApplicationsController, OnboardingApplicationVerificationController].find(
    (controller) => name in controller.prototype,
  )?.prototype as object;
  return (owner as Record<string, object>)[name];
}

function responses(name: Handler): Record<string, { type?: unknown }> {
  return Reflect.getMetadata(DECORATORS.API_RESPONSE, handler(name)) ?? {};
}

function property(schema: object, name: string): { required?: boolean } | undefined {
  const prototype = (schema as { prototype: object }).prototype;
  return Reflect.getMetadata(DECORATORS.API_MODEL_PROPERTIES, prototype, name);
}

function headers(name: Handler): Array<{ name: string; in: string; required?: boolean }> {
  const parameters = Reflect.getMetadata(DECORATORS.API_PARAMETERS, handler(name)) ?? [];
  return parameters.filter((parameter: { in: string }) => parameter.in === "header");
}

describe("Onboarding applications OpenAPI contract", () => {
  it.each<[Handler, string, unknown]>([
    ["create", "201", CreatedOnboardingApplicationResponse],
    ["listM2mPlans", "200", M2mPlansResponse],
    ["get", "200", OnboardingApplicationResponse],
    ["update", "200", OnboardingApplicationResponse],
    ["verifyEmail", "201", OnboardingApplicationResponse],
    ["sendEmailCode", "201", VerificationCodeSentResponse],
    ["submit", "201", SubmittedOnboardingApplicationResponse],
    ["status", "200", OnboardingApplicationStatusResponse],
  ])("%s documents a %s response body", (name, status, type) => {
    expect(responses(name)[status]?.type).toBe(type);
  });

  it("documents the resend cooldown body", () => {
    expect(responses("sendEmailCode")["429"]?.type).toBeDefined();
  });

  it("marks retryAfterSeconds optional, since the hourly cap omits it", () => {
    expect(property(VerificationResendTooSoonSchema, "retryAfterSeconds")?.required).toBe(false);
    expect(property(VerificationResendTooSoonSchema, "message")).toBeDefined();
  });

  it.each<[string, object]>([
    ["application view", OnboardingApplicationViewSchema],
    ["status", OnboardingApplicationStatusSchema],
  ])("%s schema documents the stage", (_, schema) => {
    expect(property(schema, "stage")).toBeDefined();
  });

  it("declares the application token header on token routes only", () => {
    expect(headers("get")).toContainEqual(
      expect.objectContaining({ name: "x-application-token", required: true }),
    );
    expect(headers("create")).toEqual([]);
  });

  it("documents the submit decision as still being decided", () => {
    const decision = property(SubmittedOnboardingApplicationSchema, "automatedDecision") as
      | { enum?: string[] }
      | undefined;

    expect(decision?.enum).toContain("in_progress");
  });

  it("describes the real submit gate", () => {
    const operation = Reflect.getMetadata(
      DECORATORS.API_OPERATION,
      handler("submit"),
    ) as { description: string };

    expect(operation.description).not.toMatch(/all ten documents/);
    expect(operation.description).toMatch(/indemnity/);
    expect(operation.description).toMatch(/automatedDecision/);
  });
});
