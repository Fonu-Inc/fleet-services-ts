import { Controller, ForbiddenException, HttpCode, Inject, Param, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { LivenessSessions } from '@auth/kyc';
import { ApiErrorResponse } from './dto/api-error.dto';

type WebhookRequest = RawBodyRequest<{ headers: Record<string, string | string[] | undefined>; body?: unknown }>;

@ApiTags('KYC')
@Portals('public')
@Controller('kyc/liveness/webhooks')
export class KycLivenessWebhooksController {
  constructor(@Inject(LivenessSessions) private readonly liveness: LivenessSessions) {}

  @Post(':provider')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Liveness provider webhook (no auth)',
    description: 'Dojah (x-dojah-signature) or QoreID (x-verifyme-signature) results, matched to a session by reference whichever provider leads now.',
  })
  @ApiOkResponse({ description: '{ received: true }' })
  @ApiErrorResponse(403, 'Unknown provider or invalid signature')
  async receive(@Param('provider') provider: string, @Req() req: WebhookRequest) {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const outcome = await this.liveness.receiveWebhook(provider, raw, req.headers);
    if (outcome === 'invalid') throw new ForbiddenException('Invalid webhook signature');
    return { received: true };
  }
}
