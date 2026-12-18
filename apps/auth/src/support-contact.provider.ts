import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { MailerService, SUPPORT_EMAIL, type SupportContactSource } from '@shared/mailer';
import { SYSTEM_SETTINGS_REPOSITORY, type SystemSettingsRepository } from './system-settings.repository';

export type SupportContact = { email: string; phone: string | null };

const CACHE_MS = 60_000;

/** The support contact set in admin Support Preferences, for emails and PDFs. */
@Injectable()
export class SupportContactProvider implements SupportContactSource, OnModuleInit {
  private readonly logger = new Logger(SupportContactProvider.name);
  private cached: { value: SupportContact; at: number } | null = null;

  constructor(
    @Inject(SYSTEM_SETTINGS_REPOSITORY) private readonly settings: SystemSettingsRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  onModuleInit(): void {
    this.mailer.useSupportContacts(this);
  }

  async get(): Promise<SupportContact> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.value;
    try {
      const settings = await this.settings.get();
      const value = {
        email: settings?.supportEmail?.trim() || SUPPORT_EMAIL,
        phone: settings?.support?.phone?.trim() || null,
      };
      this.cached = { value, at: Date.now() };
      return value;
    } catch (error) {
      this.logger.warn(`support_contact_unavailable:${error instanceof Error ? error.message : 'unknown'}`);
      return this.cached?.value ?? { email: SUPPORT_EMAIL, phone: null };
    }
  }

  async supportEmail(): Promise<string> {
    return (await this.get()).email;
  }
}
