import { Body, Controller, Get, Headers, Inject, Param, Post, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsInt, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { checkDeviceRequestStockInput, parseStockSelections } from '@shared/devices';
import { Portals } from '@shared/access';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';

export class StockReviewDto {
  @IsString() @IsNotEmpty() @MaxLength(64) requestId!: string;
  @IsString() @IsNotEmpty() @MaxLength(255) modelId!: string;
  @IsArray() mix!: unknown[];
  @IsBoolean() waitForRemainder!: boolean;
}

export class StockReviewRequestDto {
  @IsString() @IsNotEmpty() @MaxLength(255) modelId!: string;
  @IsInt() quantity!: number;
  @IsString() @IsNotEmpty() @MaxLength(2000) useCase!: string;
  @IsArray() selections!: unknown[];
}

/** Fleet's setup requests read and record stock state here instead of in auth's tables. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/device-stock')
export class InternalDeviceStockController {
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository,
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
  ) {}

  /** Auth owns the catalogue and the stock rules, so fleet asks here before it saves a setup request. */
  @Post('reviews/preview')
  async previewReview(@Body() body: StockReviewRequestDto, @Headers() headers: IncomingHeaders) {
    await this.fleetOnly(headers);
    const input = { ...checkDeviceRequestStockInput(body.modelId, body.quantity, body.useCase), selections: parseStockSelections(body.selections) };
    return { status: true, message: 'success', data: await this.stock.reviewDeviceRequest(input) };
  }

  @Post('reviews')
  async recordReview(@Body() body: StockReviewDto, @Headers() headers: IncomingHeaders) {
    await this.fleetOnly(headers);
    await this.stock.recordReview(body);
    return { status: true, message: 'Stock review recorded', data: { requestId: body.requestId } };
  }

  @Get('requests/:id/managed')
  async managed(@Param('id') id: string, @Headers() headers: IncomingHeaders) {
    await this.fleetOnly(headers);
    return { status: true, message: 'success', data: { managed: await this.stock.managed(id) } };
  }

  private async fleetOnly(headers: IncomingHeaders) {
    if (!(await this.callers.serviceFor(headers, ['fleet']))) throw new UnauthorizedException('Invalid service token');
  }
}
