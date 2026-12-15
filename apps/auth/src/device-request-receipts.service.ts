import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { emailButton, emailDetails, emailLayout, emailParagraph, MailerService } from '@shared/mailer';
import { errorMessage } from '@shared/errors';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { requestedDevices } from './contexts/device-partner/domain/device-request-notice';
import { MikroDeviceSetupRequestRepository, type RequestAwaitingAlert } from './mikro-device-setup-request.repository';

export const DEVICE_REQUEST_RECEIPT_LOCK_ID = 8_246_113_070_053;
const TICK_MS = 60 * 1000;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const DEVICE_REQUEST_RECEIVED_TEMPLATE = emailLayout({
  title: "We've received your device request",
  preheader: 'Device request {{reference}} is with our team for review.',
  body: [
    emailParagraph("We've received your device request and it's being reviewed."),
    '{{details}}',
    emailParagraph("We'll email you when it's approved and ready to book installation."),
  ].join('\n'),
});

export function deviceRequestReceipt(r: RequestAwaitingAlert & { requestingEmail: string }) {
  const rows: Array<[string, string]> = [['Reference', r.referenceNumber], ['Devices', requestedDevices(r)]];
  if (r.pickupLocationName) rows.push(['Pickup point', r.pickupLocationName]);
  return {
    to: r.requestingEmail,
    subject: `We've received your device request ${r.referenceNumber}`,
    kind: 'device_request_received',
    dedupeKey: `device_request_received:${r.id}`,
    template: DEVICE_REQUEST_RECEIVED_TEMPLATE,
    variables: {
      reference: escapeHtml(r.referenceNumber),
      details: emailDetails(rows.map(([label, value]) => [label, escapeHtml(value)])),
    },
  };
}

export const DEVICE_REQUEST_READY_TEMPLATE = emailLayout({
  title: 'Choose your installation date',
  preheader: 'Device request {{reference}} is approved. Pick a date and time for installation.',
  body: [
    emailParagraph('Your device request is approved and your devices are reserved for you.'),
    '{{details}}',
    emailParagraph('Choose a date and time slot so we can send an installer.'),
    emailButton('Choose installation date', '{{url}}'),
  ].join('\n'),
});

export function deviceRequestReadyToBook(r: RequestAwaitingAlert & { requestingEmail: string }, appUrl: string) {
  const rows: Array<[string, string]> = [['Reference', r.referenceNumber], ['Devices', requestedDevices(r)]];
  if (r.pickupLocationName) rows.push(['Pickup point', r.pickupLocationName]);
  const url = new URL(`/devices/requests?request=${encodeURIComponent(r.id)}`, appUrl).toString();
  return {
    to: r.requestingEmail,
    subject: `Choose an installation date for ${r.referenceNumber}`,
    kind: 'device_request_ready_to_book',
    dedupeKey: `device_request_ready_to_book:${r.id}`,
    template: DEVICE_REQUEST_READY_TEMPLATE,
    variables: {
      reference: escapeHtml(r.referenceNumber),
      details: emailDetails(rows.map(([label, value]) => [label, escapeHtml(value)])),
      url: escapeHtml(url),
    },
  };
}

/** Emails each new device request's requester a receipt, and again once it is ready to book. */
@Injectable()
export class DeviceRequestReceiptsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceRequestReceiptsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MikroDeviceSetupRequestRepository) private readonly repo: MikroDeviceSetupRequestRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    this.timer = setInterval(() => void sweepSafely(this.logger, 'device_request_receipts', () => this.run()), TICK_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<number> {
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, DEVICE_REQUEST_RECEIPT_LOCK_ID, async () => {
      let sent = 0;
      for (const r of await this.repo.claimForReceipt()) {
        if (!r.requestingEmail) continue;
        await this.mailer.send(deviceRequestReceipt({ ...r, requestingEmail: r.requestingEmail }))
          .then(() => { sent += 1; })
          .catch((error: unknown) => this.logger.warn(`device_request_receipt_failed:${r.id}:${errorMessage(error)}`));
      }
      for (const r of await this.repo.claimForBookingPrompt()) {
        if (!r.requestingEmail) continue;
        await this.mailer.send(deviceRequestReadyToBook({ ...r, requestingEmail: r.requestingEmail }, this.config.app.tenantAppUrl))
          .then(() => { sent += 1; })
          .catch((error: unknown) => this.logger.warn(`device_request_booking_prompt_failed:${r.id}:${errorMessage(error)}`));
      }
      return sent;
    });
    return result.acquired ? result.value : 0;
  }
}
