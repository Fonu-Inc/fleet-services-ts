import type { EmailBitset } from './email-bitset';

const KEY = 'onboarding:taken-emails';
const LOAD_CLAIM_KEY = 'onboarding:taken-emails:loading';
const LOAD_CLAIM_SECONDS = 60;

interface BitPipeline {
  setbit(key: string, offset: number, value: 0 | 1): BitPipeline;
  getbit(key: string, offset: number): BitPipeline;
  exec(): Promise<Array<[Error | null, unknown]> | null>;
}

export interface BitRedis {
  pipeline(): BitPipeline;
  set(key: string, value: string, ex: 'EX', seconds: number, nx: 'NX'): Promise<unknown>;
}

/** One bitset in Redis, so every auth replica reads and fills the same filter. */
export class RedisEmailBitset implements EmailBitset {
  constructor(private readonly redis: BitRedis) {}

  async set(positions: number[]): Promise<void> {
    if (positions.length === 0) return;
    const pipeline = this.redis.pipeline();
    for (const position of positions) pipeline.setbit(KEY, position, 1);
    await this.run(pipeline);
  }

  async read(positions: number[]): Promise<boolean[]> {
    const pipeline = this.redis.pipeline();
    for (const position of positions) pipeline.getbit(KEY, position);
    return (await this.run(pipeline)).map(([, bit]) => bit === 1);
  }

  async claimLoad(): Promise<boolean> {
    return (await this.redis.set(LOAD_CLAIM_KEY, '1', 'EX', LOAD_CLAIM_SECONDS, 'NX')) === 'OK';
  }

  private async run(pipeline: BitPipeline): Promise<Array<[Error | null, unknown]>> {
    const results = await pipeline.exec();
    if (!results) throw new Error('redis pipeline returned nothing');
    const failed = results.find(([error]) => error);
    if (failed?.[0]) throw failed[0];
    return results;
  }
}
