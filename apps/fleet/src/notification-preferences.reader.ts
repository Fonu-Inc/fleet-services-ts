import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";

type Recipient = { email?: string | null; preferences?: Record<string, boolean> };

/** The tenant users' own notification switches, as auth holds them. */
@Injectable()
export class NotificationPreferencesReader {
  private readonly logger = new Logger(NotificationPreferencesReader.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  /**
   * Whether the tenant user with this email turned the switch off. An address
   * that is no user's, or auth being unreachable, counts as not opted out.
   */
  async optedOut(tenantId: string, email: string, preference: string): Promise<boolean> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return false;
    try {
      const response = await axios.get<{ data?: Recipient[] }>(
        `${this.config.auth.serviceUrl}/auth/internal/notification-recipients`,
        { headers, timeout: 3000, validateStatus: () => true },
      );
      if (response.status !== 200) return false;
      const wanted = email.trim().toLowerCase();
      const user = (response.data?.data ?? []).find((r) => r.email?.trim().toLowerCase() === wanted);
      return user?.preferences?.[preference] === false;
    } catch (error) {
      this.logger.warn(`notification_preferences_lookup_failed:${error instanceof Error ? error.message : "unknown"}`);
      return false;
    }
  }
}
