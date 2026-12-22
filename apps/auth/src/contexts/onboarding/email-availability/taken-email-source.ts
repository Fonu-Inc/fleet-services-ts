import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

export const TAKEN_EMAIL_SOURCE = Symbol('TAKEN_EMAIL_SOURCE');

export interface TakenEmailSource {
  /** Lower-cased emails of every account and application. */
  all(): Promise<string[]>;
}

@Injectable()
export class MikroTakenEmailSource implements TakenEmailSource {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async all(): Promise<string[]> {
    const orm = await getAuthOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<Array<{ email: string }>>(
      `select lower(email) as email from auth_users
       union
       select lower(business_email) as email from onboarding_applications`,
    );
    return rows.map((row) => row.email);
  }
}
