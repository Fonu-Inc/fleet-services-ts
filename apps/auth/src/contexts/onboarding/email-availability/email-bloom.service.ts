import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { AppConfigService } from '@shared/config';
import { EMAIL_BITSET, type EmailBitset } from './email-bitset';
import { BLOOM_BITS, bloomPositions } from './email-bloom';
import { TAKEN_EMAIL_SOURCE, type TakenEmailSource } from './taken-email-source';

// One bit past the filter, set once every email is in. It vanishes with the filter when Redis is emptied.
const LOADED = BLOOM_BITS;
const LOAD_BATCH = 500;

/**
 * Prefilter for "is this email taken": "no" is certain, "yes" must be confirmed against the database.
 * Each email is added as it is saved; the database is read in full only when Redis holds no filter.
 * Any failure answers "maybe".
 */
@Injectable()
export class EmailBloomService implements OnModuleInit {
  private readonly logger = new Logger(EmailBloomService.name);
  private readonly bitset: EmailBitset | null;
  private missedAdd = false;

  constructor(
    @Optional() @Inject(EMAIL_BITSET) bitset: EmailBitset | null,
    @Inject(TAKEN_EMAIL_SOURCE) private readonly source: TakenEmailSource,
    @Inject(AppConfigService) config: AppConfigService,
  ) {
    this.bitset = config.persistence.backend === 'in-memory' ? null : bitset;
  }

  /** Any read loads the filter when Redis has none. */
  onModuleInit(): void {
    void this.mightContain('');
  }

  async mightContain(email: string): Promise<boolean> {
    const { bitset } = this;
    if (!bitset) return true;
    return orFallback(async () => {
      const [loaded, ...bits] = await bitset.read([LOADED, ...bloomPositions(email)]);
      if (loaded && !this.missedAdd) return bits.every(Boolean);
      void this.load(bitset);
      return true;
    }, true, (error) => this.logger.warn(`email_bloom_read_failed:${errorMessage(error)}`));
  }

  /** Call before the email is saved: a crash in between then leaves a harmless "maybe", never a wrong "no". */
  async add(email: string): Promise<void> {
    if (!this.bitset) return;
    await orFallback(() => this.bitset!.set(bloomPositions(email.trim().toLowerCase())), undefined, (error) => {
      this.missedAdd = true;
      this.logger.warn(`email_bloom_write_failed:${errorMessage(error)}`);
    });
  }

  private async load(bitset: EmailBitset): Promise<void> {
    await orFallback(async () => {
      if (!(await bitset.claimLoad())) return;
      this.missedAdd = false;
      const emails = await this.source.all();
      for (let i = 0; i < emails.length; i += LOAD_BATCH) {
        await bitset.set(emails.slice(i, i + LOAD_BATCH).flatMap((email) => bloomPositions(email)));
      }
      await bitset.set([LOADED]);
      this.logger.log(`email_bloom_loaded:${emails.length}`);
    }, undefined, (error) => {
      this.missedAdd = true;
      this.logger.warn(`email_bloom_load_failed:${errorMessage(error)}`);
    });
  }
}
