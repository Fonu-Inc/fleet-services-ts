export const EMAIL_BITSET = Symbol('EMAIL_BITSET');

export interface EmailBitset {
  set(positions: number[]): Promise<void>;
  read(positions: number[]): Promise<boolean[]>;
  /** True for one caller at a time across every copy of the service. */
  claimLoad(): Promise<boolean>;
}
