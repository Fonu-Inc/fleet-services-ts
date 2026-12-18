import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { errorMessage, orFallback } from "@shared/errors";
import { MailerService, type SupportContactSource } from "@shared/mailer";

const CACHE_MS = 5 * 60_000;
const RETRY_MS = 30_000;

/** The admin-set support email from auth, for fleet emails. Keeps the last answer when auth is unreachable. */
@Injectable()
export class SupportContactReader implements SupportContactSource, OnModuleInit {
  private readonly logger = new Logger(SupportContactReader.name);
  private cached: { email: string | null; at: number } | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  onModuleInit(): void {
    this.mailer.useSupportContacts(this);
  }

  async supportEmail(): Promise<string | null> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.email;
    const email = await orFallback(async () => {
      const response = await axios.get<{ data?: { email?: string | null } }>(
        `${this.config.auth.serviceUrl}/auth/onboarding/support-contacts`,
        { timeout: 2000, validateStatus: () => true },
      );
      return response.status === 200 ? response.data?.data?.email?.trim() || null : undefined;
    }, undefined, (error) => this.logger.warn(`support_contact_lookup_failed:${errorMessage(error)}`));
    if (email === undefined) {
      const last = this.cached?.email ?? null;
      this.cached = { email: last, at: Date.now() - CACHE_MS + RETRY_MS };
      return last;
    }
    this.cached = { email, at: Date.now() };
    return email;
  }
}
