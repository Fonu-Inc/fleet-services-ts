export type PartnerJobAlertKind = 'declined' | 'no_installer' | 'problem';

export type PartnerJobAlert = {
  kind: PartnerJobAlertKind;
  orderId: string;
  orderNumber: string;
  title: string;
  body: string;
  /** Makes the same event push once. */
  stamp: string;
};

/** Pushes job events to the phone of the device partner whose stock the job installs. Never throws. */
export interface PartnerJobAlerts {
  send(alert: PartnerJobAlert): Promise<void>;
}

export const PARTNER_JOB_ALERTS = Symbol('PARTNER_JOB_ALERTS');
