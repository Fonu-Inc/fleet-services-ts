import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { errorMessage, orFallback } from "@shared/errors";

export type NotificationRecipient = { id?: string; email?: string | null; role?: string; preferences?: Record<string, boolean>; drivingInsightsFrequency?: string };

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
    const wanted = email.trim().toLowerCase();
    const user = (await this.recipients(tenantId)).find((r) => r.email?.trim().toLowerCase() === wanted);
    return user?.preferences?.[preference] === false;
  }

  /** The tenant's active users, optionally only these roles; empty when auth cannot answer. */
  async recipients(tenantId: string, roles?: string[]): Promise<NotificationRecipient[]> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return [];
    return orFallback(async () => {
      const response = await axios.get<{ data?: NotificationRecipient[] }>(
        `${this.config.auth.serviceUrl}/auth/internal/notification-recipients`,
        { headers, timeout: 3000, validateStatus: () => true, params: roles ? { roles: roles.join(",") } : undefined },
      );
      if (response.status !== 200) return [];
      return response.data?.data ?? [];
    }, [], (error) => this.logger.warn(`notification_preferences_lookup_failed:${errorMessage(error)}`));
  }
}
