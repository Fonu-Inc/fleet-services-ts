import type { NestExpressApplication } from "@nestjs/platform-express";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { AppConfigService } from "@shared/config";
import { createCorsOptions, outlastProxyKeepAlive } from "@shared/http";
import { JsonLogger } from "@shared/logger";
import { initializeSentry, registerSentryProcessHandlers } from "@shared/observability";
import { setupSwagger, StandardApiResponse, TransformResponseInterceptor } from "@shared/openapi";
import { getAuthOrm } from "./contexts/auth/session/infrastructure/persistence/auth-orm";
import {
  AuthResponse,
  DispatcherPreferencesDataSchema,
  DispatcherPreferencesResponse,
  DispatcherPreferencesSchema,
  HealthResponse,
  InviteActionDataSchema,
  InviteActionResponse,
  MeResponse,
  NotificationPreferencesDataSchema,
  NotificationPreferencesResponse,
  NotificationPreferencesSchema,
  OrganizationBrandingSchema,
  OrganizationUserDataSchema,
  OrganizationUserResponse,
  OrganizationUserSchema,
  OrganizationDefaultsSchema,
  OrganizationSettingsResponse,
  OrganizationSettingsSchema,
  OrganizationUsersDataSchema,
  OrganizationUsersResponse,
  ProfileDataSchema,
  ProfileResponse,
  RemoveOrganizationUserDataSchema,
  RemoveOrganizationUserResponse,
  SessionSchema,
  UploadedMediaResponse,
  UploadedMediaSchema,
  UserProfileSchema,
  PaymentIntentDataSchema,
  PaymentIntentResponse,
  EnterpriseEnquiryDataSchema,
  EnterpriseEnquiryResponse,
  SubscriptionCapsDataSchema,
  SubscriptionCapsResponse,
  RequestIdDataSchema,
  RequestIdResponse,
  IdDataSchema,
  IdResponse,
  RegisterSimsResultDataSchema,
  RegisterSimsResultResponse,
  FeatureTogglesSchema,
  FeatureTogglesDataSchema,
  FeatureTogglesResponse,
  CompleteOnboardingDataSchema,
  CompleteOnboardingResponse,
  WalletTopUpDataSchema,
  WalletTopUpResponse,
  EnabledDataSchema,
  EnabledResponse,
  AllocateBundleFailureSchema,
  AllocateBundleDataSchema,
  AllocateBundleResponse,
  PaystackWebhookAckSchema,
} from "./dto/auth.schema";
import { PaystackWebhookDto } from "./dto/paystack-webhook.dto";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new JsonLogger("auth-service"),
    // Webhook signatures are over the bytes as sent.
    rawBody: true,
  });
  // Liveness webhooks can carry registry records with photos; Express refuses JSON over 100 KB by default.
  app.useBodyParser("json", { limit: "2mb" });
  // Express 5 parses only flat query strings; keep nested ?a[b]= parsing as before.
  app.set("query parser", "extended");
  app.enableShutdownHooks();

  const cfg = app.get(AppConfigService);
  new JsonLogger("auth-service").log("jwt_key_id", { keyId: cfg.auth.jwtKeyId });
  const sentryEnabled = initializeSentry(cfg);

  // Login failures and IP blocks key on req.ip. Without this it is the
  // gateway pod, so three typos from anyone blocked every user. Express then
  // takes the right-most forwarded address that is not one of these hops.
  if (cfg.audit.trustedProxies.length) {
    app.getHttpAdapter().getInstance().set("trust proxy", cfg.audit.trustedProxies);
  } else if (cfg.app.env === "production") {
    new JsonLogger("auth-service").warn("trust_proxy_unset", {
      effect: "req.ip is the gateway, so every client shares one rate-limit and IP-block bucket",
      set: "AUDIT_TRUSTED_PROXIES",
    });
  }

  // This service owns the /auth namespace at the gateway. Keeping the
  // prefix on the URL is what stops two services claiming the same path: both
  // apps have a data-bundles controller, and only the prefix tells them apart.
  // Controllers name their own domain and never repeat the service name.
  app.setGlobalPrefix("auth");

  // Kong owns CORS in every deployed environment. Set SERVICE_CORS_ENABLED=true
  // to handle it here instead, which is what a local run without Kong needs.
  if (cfg.server.corsEnabled) {
    app.enableCors(createCorsOptions(cfg.server.corsAllowedOrigins));
  }

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  app.useGlobalInterceptors(new TransformResponseInterceptor());

  if (sentryEnabled) registerSentryProcessHandlers();

  setupSwagger(app, "Auth Service", "auth", [
    StandardApiResponse,
    SessionSchema,
    AuthResponse,
    MeResponse,
    UploadedMediaSchema,
    UploadedMediaResponse,
    InviteActionDataSchema,
    InviteActionResponse,
    UserProfileSchema,
    ProfileDataSchema,
    ProfileResponse,
    OrganizationUserSchema,
    OrganizationUsersDataSchema,
    OrganizationUsersResponse,
    OrganizationUserDataSchema,
    OrganizationUserResponse,
    RemoveOrganizationUserDataSchema,
    RemoveOrganizationUserResponse,
    NotificationPreferencesSchema,
    NotificationPreferencesDataSchema,
    NotificationPreferencesResponse,
    DispatcherPreferencesSchema,
    DispatcherPreferencesDataSchema,
    DispatcherPreferencesResponse,
    OrganizationBrandingSchema,
    OrganizationDefaultsSchema,
    OrganizationSettingsSchema,
    OrganizationSettingsResponse,
    HealthResponse,
    PaymentIntentDataSchema,
    PaymentIntentResponse,
    EnterpriseEnquiryDataSchema,
    EnterpriseEnquiryResponse,
    SubscriptionCapsDataSchema,
    SubscriptionCapsResponse,
    RequestIdDataSchema,
    RequestIdResponse,
    IdDataSchema,
    IdResponse,
    RegisterSimsResultDataSchema,
    RegisterSimsResultResponse,
    FeatureTogglesSchema,
    FeatureTogglesDataSchema,
    FeatureTogglesResponse,
    CompleteOnboardingDataSchema,
    CompleteOnboardingResponse,
    WalletTopUpDataSchema,
    WalletTopUpResponse,
    EnabledDataSchema,
    EnabledResponse,
    AllocateBundleFailureSchema,
    AllocateBundleDataSchema,
    AllocateBundleResponse,
    PaystackWebhookAckSchema,
    PaystackWebhookDto,
  ]);

  if (cfg.persistence.backend === "mikro-orm") {
    await getAuthOrm(cfg.db);
  }

  await app.listen(cfg.server.authPort);
  outlastProxyKeepAlive(app.getHttpServer());
}

// A failed startup must exit so Kubernetes restarts it, instead of hanging without listening.
bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
