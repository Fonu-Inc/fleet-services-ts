import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NodeEnv } from "./node-env";

const PLACEHOLDER_SECRETS = new Set(["replace-me", "change-me", "truckmoov", "replace"]);

@Injectable()
export class AppConfigService {
  private readonly warnedSettings = new Set<string>();

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {
    this.validateSecrets();
  }

  // Production refuses to boot on a missing or placeholder secret; dev only warns.
  private validateSecrets(): void {
    const isProd = this.config.get<string>("NODE_ENV", NodeEnv.Development) === NodeEnv.Production;
    const required: Array<[string, string | undefined]> = [
      ["JWT_SECRET", this.config.get<string>("JWT_SECRET")],
      ["POSTGRES_PASSWORD", this.config.get<string>("POSTGRES_PASSWORD")],
    ];

    const invalid = required
      .filter(([, value]) => {
        const v = (value ?? "").trim().toLowerCase();
        return v === "" || PLACEHOLDER_SECRETS.has(v);
      })
      .map(([name]) => name);

    if (invalid.length === 0) return;

    const message = `Insecure or missing secrets: ${invalid.join(", ")}. Set strong values via environment variables.`;
    if (isProd) throw new Error(message);
    console.warn(`[AppConfigService] WARNING: ${message}`);
  }

  get db() {
    return {
      host: this.config.get("POSTGRES_HOST", "localhost"),
      port: this.config.get<number>("POSTGRES_PORT", 5432),
      user: this.config.get("POSTGRES_USER", "truckmoov"),
      password: this.config.get("POSTGRES_PASSWORD", "truckmoov"),
      dbName: this.config.get("POSTGRES_DB", "truckmoov"),
      ssl: this.config.get<string>("POSTGRES_SSLMODE", "disable") !== "disable",
      // Env values arrive as strings and tarn rejects a non-integer max.
      poolMin: Number(this.config.get("DB_POOL_MIN", 2)),
      poolMax: Number(this.config.get("DB_POOL_MAX", 10)),
      // Knex waits 60s by default, turning pool starvation into minute-long requests.
      poolAcquireTimeoutMs: Number(this.config.get("DB_POOL_ACQUIRE_TIMEOUT_MS", 8000)),
    };
  }

  get server() {
    return {
      authPort: this.config.get<number>("AUTH_PORT", 3001),
      fleetPort: this.config.get<number>("FLEET_PORT", 3002),
      corsAllowedOrigins: this.config.get<string | undefined>("CORS_ALLOWED_ORIGINS", undefined),
      // Kong answers CORS when deployed; a second Access-Control-Allow-Origin breaks browsers.
      corsEnabled: this.config.get<string>("SERVICE_CORS_ENABLED", "false") === "true",
    };
  }

  get fleet() {
    return {
      // Owned by platform operations so an installer cannot raise its own ceiling.
      installerMaxScheduledJobs: Math.max(1, this.config.get<number>("INSTALLER_MAX_SCHEDULED_JOBS", 5)),
      maintenanceReminderSweepHours: this.config.get<number>("MAINTENANCE_REMINDER_SWEEP_HOURS", 24),
      defaultTenant: this.config.get("DEFAULT_TENANT", "default"),
      alertEscalationMinutes: this.config.get<number>("ALERT_ESCALATION_MINUTES", 30),
      documentRetentionDays: this.config.get<number>("DOCUMENT_RETENTION_DAYS", 365),
      documentMaxBytes: this.config.get<number>("DOCUMENT_MAX_BYTES", 10 * 1024 * 1024),
      documentScanRequired: this.config.get<string>("DOCUMENT_SCAN_REQUIRED", "false") === "true",
      rateLimitRps: this.config.get<number>("RATE_LIMIT_RPS", 100),
      rateLimitBurst: this.config.get<number>("RATE_LIMIT_BURST", 200),
      // Public ingest endpoint, not an in-cluster name: trackers dial it over the mobile network.
      telemetryIngestHost: this.config.get<string>("TELEMETRY_INGEST_HOST", ""),
      deviceVerificationWindowMinutes: this.config.get<number>("DEVICE_VERIFICATION_WINDOW_MINUTES", 30),
      deviceVerificationSweepSeconds: this.config.get<number>("DEVICE_VERIFICATION_SWEEP_SECONDS", 60),
      deviceCatalogCacheSeconds: this.config.get<number>("DEVICE_CATALOG_CACHE_SECONDS", 300),
      // Same variable as the tracking heartbeat so both call a device online at the same moment.
      deviceOnlineThresholdSeconds: Number(this.config.get("TRACKING_STATUS_TIMEOUT_SECONDS", 600)),
      // Judged per field: one misread destination prices the trip wrongly.
      waybillConfidenceThreshold: this.config.get<number>("WAYBILL_CONFIDENCE_THRESHOLD", 0.8),
      waybillExtractionStallMinutes: this.config.get<number>("WAYBILL_EXTRACTION_STALL_MINUTES", 15),
    };
  }

  get trackerProxy() {
    return {
      // Installers get a rotating enrolment port and the device check moves trackers to a pool port.
      enabled: this.config.get<string>("TRACKER_PROXY_ENABLED", "false") === "true",
      // Traccar's own GT06 port; a catalogue model on it (or on none) goes through the proxy.
      directPort: Number(this.config.get("TRACKER_PROXY_DIRECT_PORT", 5023)),
      // Shared secret the host proxy sends with each connection report.
      token: this.config.get<string>("TRACKER_PROXY_TOKEN", ""),
    };
  }

  /** Values the platform fills into tracker setup commands, and the checks that keep trackers on FleetPro MTN SIMs. */
  get trackerSetup() {
    const list = (key: string, fallback: string) =>
      this.config.get<string>(key, fallback).split(",").map((v) => v.trim()).filter(Boolean);
    const mode = this.config.get<string>("TRACKER_CARRIER_CHECK", "log");
    const range = (prefix: string, recommended: number, min: number, max: number) => ({
      recommended: Number(this.config.get(`${prefix}_RECOMMENDED`, recommended)),
      min: Number(this.config.get(`${prefix}_MIN`, min)),
      max: Number(this.config.get(`${prefix}_MAX`, max)),
    });
    const ranges = {
      interval_moving: { ...range("TRACKER_INTERVAL_MOVING", 5, 5, 60), unit: "seconds" as const },
      interval_parked: { ...range("TRACKER_INTERVAL_PARKED", 300, 60, 3600), unit: "seconds" as const },
      heartbeat_minutes: { ...range("TRACKER_HEARTBEAT", 3, 1, 10), unit: "minutes" as const },
    };
    return {
      ranges,
      intervalMovingSeconds: ranges.interval_moving.recommended,
      intervalParkedSeconds: ranges.interval_parked.recommended,
      heartbeatMinutes: ranges.heartbeat_minutes.recommended,
      apn: this.config.get<string>("TRACKER_APN", "web.gprs.mtnnigeria.net"),
      allowedApns: list("TRACKER_ALLOWED_APNS", "web.gprs.mtnnigeria.net"),
      allowedMcc: String(this.config.get<string>("TRACKER_ALLOWED_MCC", "621")).trim(),
      allowedMncs: list("TRACKER_ALLOWED_MNC", "30"),
      iccidPrefix: this.config.get<string>("TRACKER_ICCID_PREFIX", "8923401"),
      carrierCheck: (mode === "off" || mode === "enforce" ? mode : "log") as "off" | "log" | "enforce",
    };
  }

  get traccar() {
    return {
      baseUrl: this.config.get<string>("TRACCAR_BASE_URL", ""),
      serviceEmail: this.config.get<string>("TRACCAR_SERVICE_EMAIL", ""),
      servicePassword: this.config.get<string>("TRACCAR_SERVICE_PASSWORD", ""),
    };
  }

  get dispatch() {
    return {
      serviceUrl: this.config.get<string>("DISPATCH_SERVICE_URL", "http://dispatch-service:3005"),
    };
  }

  get drivers() {
    return {
      // Meta only opens a conversation with an approved template, so the opt-in must be one.
      whatsappOptInTemplate: this.config.get<string>("DRIVER_WHATSAPP_OPT_IN_TEMPLATE", "driver_opt_in_request"),
      whatsappOptInLanguage: this.config.get<string>("DRIVER_WHATSAPP_OPT_IN_LANGUAGE", "en"),
      // Off by default: its inputs are incomplete until driver-facing hardware exists.
      fatigueEnabled: this.config.get<string>("DRIVER_FATIGUE_ENABLED", "false") === "true",
    };
  }

  get overview() {
    return {
      trackingServiceUrl: this.config.get<string>("TRACKING_SERVICE_URL", "http://tracking-service:3004"),
      notificationServiceUrl: this.config.get<string>("NOTIFICATION_SERVICE_URL", "http://notification-service:3003"),
      alertThresholdHours: this.config.get<number>("CONFIG_ALERT_THRESHOLD_HOURS", 24),
      // A stale fix says where a vehicle was, not that it is working.
      positionFreshnessMinutes: this.config.get<number>("OVERVIEW_POSITION_FRESHNESS_MINUTES", 60),
      cacheTtlSeconds: this.config.get<number>("OVERVIEW_CACHE_TTL_SECONDS", 30),
    };
  }

  get roadSpeed() {
    return {
      // Used where OpenStreetMap has no posted limit (most Nigerian roads); "town" is a GHSL built-up area.
      highwayOpenKph: Number(this.config.get("ROAD_LIMIT_HIGHWAY_OPEN_KPH", 80)),
      highwayTownKph: Number(this.config.get("ROAD_LIMIT_HIGHWAY_TOWN_KPH", 40)),
      mainOpenKph: Number(this.config.get("ROAD_LIMIT_MAIN_OPEN_KPH", 60)),
      mainTownKph: Number(this.config.get("ROAD_LIMIT_MAIN_TOWN_KPH", 40)),
      minorKph: Number(this.config.get("ROAD_LIMIT_MINOR_KPH", 40)),
      // Two breaches this close are needed, so one GPS spike raises nothing.
      confirmWithinSeconds: Number(this.config.get("ROAD_SPEEDING_CONFIRM_WITHIN_SECONDS", 120)),
      alertCooldownMinutes: Number(this.config.get("ROAD_SPEEDING_COOLDOWN_MINUTES", 15)),
    };
  }

  get valhallaUrl(): string {
    return this.config.get<string>("VALHALLA_URL", "http://valhalla:8002");
  }

  /** On: harsh cornering comes from tracking's road-matched detections and the GPS-only estimate stops. */
  get valhallaCorneringEnabled(): boolean {
    return this.config.get<string>("VALHALLA_CORNERING_ENABLED", "false") === "true";
  }

  get routeDeviation() {
    return {
      bufferMeters: Number(this.config.get("ROUTE_DEVIATION_BUFFER_METERS", 100)),
      confirmFixes: Number(this.config.get("ROUTE_DEVIATION_CONFIRM_FIXES", 2)),
    };
  }

  get liveTracking() {
    return {
      frameIntervalMs: this.config.get<number>("LIVE_TRACKING_FRAME_INTERVAL_MS", 5000),
      // Same heartbeat as tracking so every view calls a device offline at the same moment.
      offlineAfterMinutes: Number(this.config.get("TRACKING_STATUS_TIMEOUT_SECONDS", 600)) / 60,
      sweepIntervalSeconds: this.config.get<number>("LIVE_TRACKING_SWEEP_INTERVAL_SECONDS", 30),
    };
  }

  get mobileApp() {
    return {
      minVersion: this.config.get<string>("MOBILE_MIN_VERSION", ""),
      latestVersion: this.config.get<string>("MOBILE_LATEST_VERSION", ""),
      storeUrls: {
        android: this.config.get<string>("MOBILE_STORE_URL_ANDROID", ""),
        ios: this.config.get<string>("MOBILE_STORE_URL_IOS", ""),
      },
    };
  }

  get installerApp() {
    return {
      minVersion: this.config.get<string>("INSTALLER_MOBILE_MIN_VERSION", ""),
      latestVersion: this.config.get<string>("INSTALLER_MOBILE_LATEST_VERSION", ""),
      storeUrls: {
        android: this.config.get<string>("INSTALLER_MOBILE_STORE_URL_ANDROID", ""),
        ios: this.config.get<string>("INSTALLER_MOBILE_STORE_URL_IOS", ""),
      },
    };
  }

  /** Addresses or CIDR ranges that are never blocked. */
  get ipBlockAllowlist(): string[] {
    return this.list("IP_BLOCK_ALLOWLIST");
  }

  get audit() {
    return {
      // Empty trusts no forwarding header, so the peer address is recorded as-is.
      trustedProxies: this.list("AUDIT_TRUSTED_PROXIES"),
      // The gateway must overwrite this header, never append to it.
      clientIpHeader: this.config.get<string>("AUDIT_CLIENT_IP_HEADER", "x-forwarded-for"),
    };
  }

  get ai() {
    return {
      timeoutMs: this.config.get<number>("AI_REQUEST_TIMEOUT_MS", 20000),
    };
  }

  get redis() {
    return {
      // Safe in dev: the idempotency guard falls back to memory without Redis.
      enabled: this.config.get<string>("REDIS_ENABLED", "true") !== "false",
      host: this.config.get<string>("REDIS_HOST", "localhost"),
      port: this.config.get<number>("REDIS_PORT", 6379),
      password: this.config.get<string>("REDIS_PASSWORD", "") || undefined,
      tls: this.config.get<string>("REDIS_TLS", "false") === "true",
      keyPrefix: this.config.get<string>("REDIS_KEY_PREFIX", "truckmoov:"),
      idempotencyTtlSeconds: this.config.get<number>("IDEMPOTENCY_TTL_SECONDS", 86400),
    };
  }

  get nats() {
    return {
      url: this.config.get<string>("NATS_URL", "nats://localhost:4222"),
      user: this.config.get<string>("NATS_USER", ""),
      password: this.config.get<string>("NATS_PASSWORD", ""),
    };
  }

  get mailbox() {
    return {
      // Off so a local run never connects to tenants' real mail servers.
      syncEnabled: this.config.get<string>("MAILBOX_SYNC_ENABLED", "false") === "true",
      syncIntervalSeconds: this.config.get<number>("MAILBOX_SYNC_INTERVAL_SECONDS", 300),
      // IDLE holds a socket per mailbox for the process lifetime, so it is opt-in and capped.
      idleEnabled: this.config.get<string>("MAILBOX_IDLE_ENABLED", "false") === "true",
      maxIdleConnections: this.config.get<number>("MAILBOX_MAX_IDLE_CONNECTIONS", 200),
    };
  }

  get realtime() {
    return {
      port: this.config.get<number>("REALTIME_PORT", 3006),
      maxConnections: this.config.get<number>("REALTIME_MAX_CONNECTIONS", 2000),
      // CORS does not cover a WebSocket handshake; empty refuses every cross-origin socket.
      allowedOrigins: this.list("CORS_ALLOWED_ORIGINS"),
      // Must stay under terminationGracePeriodSeconds.
      drainSeconds: this.config.get<number>("REALTIME_DRAIN_SECONDS", 10),
      // Sockets without an Origin (mobile) need an App Check token; unset refuses them all.
      appCheck: this.appCheck,
    };
  }

  /** Firebase App Check for the mobile app; unset refuses every token. */
  get appCheck() {
    return {
      projectNumber: this.config.get<string>("FIREBASE_PROJECT_NUMBER", "").trim(),
      appIds: this.list("APP_CHECK_APP_IDS"),
    };
  }

  /** Unset providers answer "unavailable" so a missing credential never reads as a passed check. */
  get kyb() {
    return {
      qoreid: {
        baseUrl: this.config.get<string>("QOREID_BASE_URL", "https://api.qoreid.com"),
        clientId: this.config.get<string>("QOREID_CLIENT_ID", ""),
        secret: this.config.get<string>("QOREID_SECRET", ""),
      },
      dojah: {
        baseUrl: this.config.get<string>("DOJAH_BASE_URL", "https://api.dojah.io"),
        appId: this.config.get<string>("DOJAH_APP_ID", ""),
        secretKey: this.config.get<string>("DOJAH_SECRET_KEY", ""),
      },
    };
  }

  /** Widget keys for the liveness check; a provider without its keys never leads it. */
  get liveness() {
    return {
      dojah: {
        publicKey: this.config.get<string>("DOJAH_PUBLIC_KEY", ""),
        widgetId: this.config.get<string>("DOJAH_LIVENESS_WIDGET_ID", ""),
        webhookSecret: this.config.get<string>("DOJAH_WEBHOOK_SECRET", ""),
      },
      qoreid: {
        productCode: this.config.get<string>("QOREID_LIVENESS_PRODUCT", "liveness_nin") || "liveness_nin",
        webhookSecret: this.config.get<string>("QOREID_WEBHOOK_SECRET", ""),
      },
    };
  }

  get kyc() {
    const providerOrder = [...new Set(this.list("KYC_PROVIDER_ORDER").map((name) => name.toLowerCase()))];
    const intervalMs = this.bounded("KYC_SWEEP_INTERVAL_MS", 30_000, 5_000, 600_000);

    return {
      providerOrder,
      providerTimeoutMs: this.bounded("KYC_PROVIDER_TIMEOUT_MS", 10_000, 1_000, 60_000),
      sweep: {
        intervalMs,
        firstDelayMs: Math.min(intervalMs, 15_000),
        batchSize: this.bounded("KYC_SWEEP_BATCH_SIZE", 25, 1, 500),
        // One attempt is a 60 s read plus a registry round: the lease must outlast it.
        leaseMs: this.bounded("KYC_LEASE_MS", 300_000, 30_000, 600_000),
      },
    };
  }

  // Out-of-range values fall back (setTimeout and SQL limits would not), warned once per setting.
  private bounded(name: string, fallback: number, min: number, max: number): number {
    const raw = this.config.get<string>(name, String(fallback));
    const value = Number(raw);
    if (Number.isFinite(value) && value >= min && value <= max) {
      return Math.floor(value);
    }

    if (!this.warnedSettings.has(name)) {
      this.warnedSettings.add(name);
      console.warn(
        `[AppConfigService] WARNING: ${name}=${raw} is not between ${min} and ${max}; using ${fallback}`,
      );
    }
    return fallback;
  }

  private list(name: string): string[] {
    return this.config
      .get<string>(name, "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  /** Unset means no extraction is attempted; an extraction never decides on its own. */
  get documentExtraction() {
    return {
      serviceUrl: this.config.get<string>("DOC_EXTRACTOR_URL", ""),
    };
  }

  get persistence() {
    return {
      backend: this.config.get("PERSISTENCE_BACKEND", "mikro-orm"),
    };
  }

  get security() {
    const raw = this.config.get<string>("SECRET_ENCRYPTION_KEY", "");
    if (!raw) return { secretEncryptionKey: null as Buffer | null };

    const key = Buffer.from(raw, "base64");
    // Fail at boot rather than deep inside the cipher.
    if (key.length !== 32) {
      throw new Error("SECRET_ENCRYPTION_KEY must decode to exactly 32 bytes (base64 AES-256 key)");
    }
    return { secretEncryptionKey: key };
  }

  /** `id:base64key,...` for ID and KYC files; the first key encrypts, all decrypt. */
  get documentEncryptionKeys(): string {
    return this.config.get<string>("DOCUMENT_ENCRYPTION_KEYS", "");
  }

  get mtn() {
    return {
      // No preprod fallback: a missing value must not point production at MTN's test catalogue.
      baseUrl: this.config.get<string>("MTN_API_BASE_URL", ""),
      apiKey: this.config.get<string>("MTN_X_API_KEY", ""),
      nodeId: this.config.get<string>("MTN_M2M_NODE_ID", ""),
      countryCode: this.config.get<string>("MTN_COUNTRY_CODE", "NGA"),
      productMatch: this.config.get<string>("MTN_M2M_PRODUCT_MATCH", "m2m|machine"),
      timeoutMs: this.config.get<number>("MTN_API_TIMEOUT_MS", 15_000),
      bundleSyncEnabled: this.config.get<string>("MTN_BUNDLE_SYNC_ENABLED", "true") === "true",
      bundleSyncIntervalMinutes: this.config.get<number>("MTN_BUNDLE_SYNC_INTERVAL_MINUTES", 360),
    };
  }

  get objectStorage() {
    return {
      provider: this.config.get<string>("OBJECT_STORAGE_PROVIDER", "wasabi"),
      region: this.config.get<string>("OBJECT_STORAGE_REGION", "us-east-1"),
      endpoint: this.config.get<string>("OBJECT_STORAGE_ENDPOINT", "https://s3.us-east-1.wasabisys.com"),
      bucket: this.config.get<string>("OBJECT_STORAGE_BUCKET", "truckmoov-dev"),
      publicBucket: this.config.get<string>("OBJECT_STORAGE_PUBLIC_BUCKET", ""),
      accessKey: this.config.get<string>("OBJECT_STORAGE_ACCESS_KEY", ""),
      secretKey: this.config.get<string>("OBJECT_STORAGE_SECRET_KEY", ""),
      forcePathStyle: this.config.get<string>("OBJECT_STORAGE_FORCE_PATH_STYLE", "false") === "true",
      publicBaseUrl: this.config.get<string>("OBJECT_STORAGE_PUBLIC_BASE_URL", ""),
      prefix: this.config.get<string>("OBJECT_STORAGE_PREFIX", ""),
    };
  }

  get app() {
    const frontendUrl = this.config.get<string>("FRONTEND_URL", "http://localhost:3000");
    return {
      frontendUrl,
      // Chosen by who receives the email, never by the caller or a request header.
      tenantAppUrl: this.config.get<string>("TENANT_APP_URL", frontendUrl),
      adminAppUrl: this.config.get<string>("ADMIN_APP_URL", frontendUrl),
      installerAppUrl: this.config.get<string>("INSTALLER_APP_URL", frontendUrl),
      emailVerificationPath: this.config.get<string>("EMAIL_VERIFICATION_PATH", "/auth/verify-email"),
      inviteAcceptPath: this.config.get<string>("INVITE_ACCEPT_PATH", "/auth/invite"),
      /** Where the PIN reset email points; the app opens it and reads the token query parameter. */
      pinResetLink: this.config.get<string>("PIN_RESET_LINK", "fleetpro://reset-pin"),
      installerPinResetLink: this.config.get<string>("INSTALLER_PIN_RESET_LINK", "fleetproinstaller://reset-pin"),
      env: this.config.get<NodeEnv>("NODE_ENV", NodeEnv.Development),
    };
  }

  /** Auth alone holds the signing key; LEGACY_TOKENS_ACCEPTED=true also accepts old shared-secret tokens. */
  get identity() {
    const legacyAccepted = this.config.get<string>("LEGACY_TOKENS_ACCEPTED", "false") === "true";
    return {
      signingKey: this.config.get<string>("USER_TOKEN_SIGNING_KEY", ""),
      publicKeys: this.config.get<string>("USER_TOKEN_PUBLIC_KEYS", ""),
      legacySecret: legacyAccepted ? this.config.get<string>("JWT_SECRET", "replace-me") : "",
      // The dev secret stands in for the projected service tokens outside the cluster only.
      serviceTokenDir: this.config.get<string>("SERVICE_TOKEN_DIR", "/var/run/secrets/truckmoov/service-tokens"),
      serviceAuthDevSecret: this.config.get<string>("SERVICE_AUTH_DEV_SECRET", ""),
    };
  }

  /** Only an explicit "log" turns this off, so a missing setting never leaves a service open. */
  get portalEnforced(): boolean {
    return this.config.get<string>("PORTAL_ENFORCEMENT", "enforce") !== "log";
  }

  /** Only an explicit "log" turns this off. */
  get permissionsEnforced(): boolean {
    return this.config.get<string>("PERMISSION_ENFORCEMENT", "enforce") !== "log";
  }

  /** Off until the admin portal has the code step, or every admin is locked out. */
  get adminTwoFactorRequired(): boolean {
    return this.config.get<string>("ADMIN_TWO_FACTOR", "optional") === "required";
  }

  get eventSigningSecret(): string {
    return this.config.get<string>("EVENT_SIGNING_SECRET", "");
  }

  get eventAcceptUnsigned(): boolean {
    return this.config.get<string>("EVENT_ACCEPT_UNSIGNED", "false") === "true";
  }

  get auth() {
    return {
      jwtSecret: this.config.get<string>("JWT_SECRET", "replace-me"),
      // A label rotated with JWT_SECRET, safe to log. Never log anything derived from the secret.
      jwtKeyId: this.config.get<string>("JWT_KEY_ID", "unset"),
      // Strict by default to throttle credential stuffing without per-deployment tuning.
      loginRateLimitRps: this.config.get<number>("LOGIN_RATE_LIMIT_RPS", 0.2),
      loginRateLimitBurst: this.config.get<number>("LOGIN_RATE_LIMIT_BURST", 10),
      // Sign-in answers go out on multiples of this, so their timing can't tell whether the account exists. Set above p95.
      loginMinResponseMs: Number(this.config.get<string>("LOGIN_MIN_RESPONSE_MS", "500")),
      // Per IP: one applicant makes ~25 calls and a NAT puts several behind one address.
      onboardingRateLimitRps: this.config.get<number>("ONBOARDING_RATE_LIMIT_RPS", 2),
      onboardingRateLimitBurst: this.config.get<number>("ONBOARDING_RATE_LIMIT_BURST", 120),
      // Per IP, for the calls whose answer says an email is taken: 60 in 10 minutes.
      emailCheckRateLimitRps: this.config.get<number>("EMAIL_CHECK_RATE_LIMIT_RPS", 0.1),
      emailCheckRateLimitBurst: this.config.get<number>("EMAIL_CHECK_RATE_LIMIT_BURST", 60),
      // In-cluster defaults, not localhost: an unset variable must not quietly disable these checks.
      serviceUrl: this.config.get<string>("AUTH_SERVICE_URL", "http://auth-service:3001"),
      fleetServiceUrl: this.config.get<string>("FLEET_SERVICE_URL", "http://fleet-service:3002"),
      trackingServiceUrl: this.config.get<string>("TRACKING_SERVICE_URL", "http://tracking-service:3004"),
      notificationServiceUrl: this.config.get<string>("NOTIFICATION_SERVICE_URL", "http://notification-service:3003"),
      // Outlives the draft link so support can still recover an abandoned application.
      onboardingRetentionDays: this.config.get<number>("ONBOARDING_RETENTION_DAYS", 90),
      // Worst case only: the suspension event invalidates the cache sooner.
      tenantStatusCacheSeconds: this.config.get<number>("TENANT_STATUS_CACHE_SECONDS", 30),
    };
  }

  get superadmin() {
    return {
      email: this.config.get<string>("SUPERADMIN_EMAIL", ""),
      password: this.config.get<string>("SUPERADMIN_PASSWORD", ""),
      fullName: this.config.get<string>("SUPERADMIN_FULL_NAME", "Truckmoov Super Admin"),
      tenantId: this.config.get<string>("SUPERADMIN_TENANT_ID", "system"),
    };
  }

  get sentry() {
    return {
      dsn: this.config.get<string>("SENTRY_DSN", ""),
      environment: this.config.get<string>("SENTRY_ENVIRONMENT", this.app.env),
    };
  }

  get payment() {
    return {
      paystackBaseUrl: this.config.get<string>("PAYSTACK_BASE_URL", "https://api.paystack.co"),
      paystackSecretKey: this.config.get<string>("PAYSTACK_SECRET_KEY", ""),
      // Settles server-side instead of at Paystack; set false to take real money.
      demoMode: this.config.get<string>("PAYMENT_DEMO_MODE", "true") === "true",
      // "stub" routes device orders through a staff-driven fake provider, for exercising every payment state.
      deviceOrderProvider: this.config.get<string>("DEVICE_ORDER_PAYMENT_PROVIDER", "default"),
    };
  }
}
