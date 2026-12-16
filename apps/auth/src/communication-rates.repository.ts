/** The channels a tenant is charged for; each maps onto a wallet ledger category. */
export const COMMUNICATION_CHANNELS = [
  'sms',
  'whatsapp',
  'voice',
  'ai',
  'iot_sim',
] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

/** How a rate is applied: per event, or once a month per active unit (IoT SIMs). */
export const RATE_UNITS = ['per_message', 'per_minute', 'recurring_monthly'] as const;
export type RateUnit = (typeof RATE_UNITS)[number];

export const CHANNEL_UNITS: Record<CommunicationChannel, RateUnit> = {
  sms: 'per_message',
  whatsapp: 'per_message',
  voice: 'per_minute',
  ai: 'per_message',
  iot_sim: 'recurring_monthly',
};

/** A rate from a point in time. Rows are append-only so a past debit is explained by the rate live then. */
export type CommunicationRate = {
  id: string;
  channel: CommunicationChannel;
  unit: RateUnit;
  /** Kobo per unit. Fractional Naira is expected — a sub-Naira SMS is plausible. */
  rateKobo: number;
  enabled: boolean;
  description: string;
  effectiveFrom: string;
  createdBy: string | null;
};

export interface CommunicationRatesRepository {
  /** The rate live at a moment, for pricing a debit that happened then. */
  findEffective(channel: CommunicationChannel, at: Date): Promise<CommunicationRate | null>;
  /** The rate live now, for every channel. What the screen renders. */
  findCurrent(): Promise<CommunicationRate[]>;
  /** Every rate a channel has ever had, newest first. Explains an old invoice. */
  findHistory(channel: CommunicationChannel): Promise<CommunicationRate[]>;
  append(rate: CommunicationRate): Promise<void>;
}

export const COMMUNICATION_RATES_REPOSITORY = Symbol('COMMUNICATION_RATES_REPOSITORY');

/** The price itself is the platform admin's to set; only a positive whole number of kobo is refused otherwise. */
export class RateOutOfBoundsError extends Error {
  constructor(channel: CommunicationChannel, rateKobo: number) {
    super(`${channel} rate of ${rateKobo / 100} must be more than zero, in whole kobo`);
  }
}

export class ChannelDisabledError extends Error {
  constructor(channel: CommunicationChannel) {
    super(`The ${channel} channel is disabled`);
  }
}

export function assertRateWithinBounds(channel: CommunicationChannel, rateKobo: number): void {
  if (!Number.isInteger(rateKobo) || rateKobo < 1) {
    throw new RateOutOfBoundsError(channel, rateKobo);
  }
}
