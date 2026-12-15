import { Inject, Injectable } from '@nestjs/common';
import { NotificationSendClient } from '@auth/onboarding/infrastructure/notifications/notification-send.client';
import type { DeviceSmsResult, DeviceSmsSender } from '@auth/installation/domain/ports/device-sms-sender.port';

@Injectable()
export class NotificationDeviceSmsSender implements DeviceSmsSender {
  constructor(@Inject(NotificationSendClient) private readonly client: NotificationSendClient) {}

  send(simNumber: string, text: string): Promise<DeviceSmsResult> {
    return this.client.send({ channel: 'sms', to: simNumber, body: text, contentType: 'text', notificationType: 'device_setup_command' });
  }
}
