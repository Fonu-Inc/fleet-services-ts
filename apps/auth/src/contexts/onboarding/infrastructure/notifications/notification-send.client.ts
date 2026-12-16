import { Inject, Injectable } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, SYSTEM_TENANT_ID, createServiceCaller } from '@shared/identity';

export type NotificationSendRequest = {
  channel: 'email' | 'sms';
  to: string;
  subject?: string;
  body: string;
  contentType: 'text' | 'html';
  notificationType: string;
  otp?: string;
  dedupeKey?: string;
  /** Recorded on the usage row only; the send itself stays a platform send. */
  usage?: { tenantId?: string | null; subjectType?: string; subjectId?: string };
};

export type NotificationSendResult = { messageId: string | null; status: string | null; providerMessageId: string | null };

/** One synchronous send through notification for a message somebody is waiting on. Never retried here. */
@Injectable()
export class NotificationSendClient {
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  async send(request: NotificationSendRequest): Promise<NotificationSendResult> {
    const headers = this.caller.headers('notification', { tenantId: SYSTEM_TENANT_ID });
    if (!headers) throw new Error('notification_send_unauthenticated');
    const baseUrl = this.config.auth.notificationServiceUrl.replace(/\/+$/, '');
    const response = await axios.post<{ message?: string; data?: { message_id?: string; status?: string; provider_message_id?: string } }>(
      `${baseUrl}/notify/internal/send`,
      {
        channel: request.channel,
        to: request.to,
        subject: request.subject,
        body: request.body,
        content_type: request.contentType,
        notification_type: request.notificationType,
        otp: request.otp,
        dedupe_key: request.dedupeKey,
        usage_tenant_id: request.usage?.tenantId ?? undefined,
        subject_type: request.usage?.subjectType,
        subject_id: request.usage?.subjectId,
      },
      { headers, timeout: 12_000, validateStatus: () => true },
    );
    if (response.status !== 200) {
      throw new Error(`notification_send_${response.status}:${response.data?.message ?? 'no message'}`);
    }
    const data = response.data?.data;
    return { messageId: data?.message_id || null, status: data?.status || null, providerMessageId: data?.provider_message_id || null };
  }
}
