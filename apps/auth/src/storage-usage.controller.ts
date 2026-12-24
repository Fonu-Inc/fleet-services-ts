import { Controller, ForbiddenException, Get, Headers, Inject, NotFoundException } from '@nestjs/common';
import { ApiBearerAuth, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { isOwnerOperatorLedOrganisation, Role } from '@shared/rbac';
import { rethrowActorError } from './base.controller';
import { BillingActorResolver } from './billing-actor';
import { bearerToken } from './billing-controller.support';
import { TenantStorageUsageResponse } from './dto/storage-usage.dto';
import { FLEET_STORAGE_KEYS, FleetStorageClient } from './fleet-storage.client';
import { StorageQuotaService } from './storage-quota.service';
import { BYTES_PER_GB, type StorageUsage } from './storage-usage.repository';
import { LICENCE_PERIOD_REPOSITORY, type LicencePeriodRepository } from '@auth/onboarding/domain/licence-period.repository';
import { M2M_LICENSE_PLAN_REPOSITORY, type M2mLicensePlanRepository } from '@auth/onboarding/domain/m2m-license-plan.repository';
import { KYC_DOCUMENT_REPOSITORY, type KycDocumentRepository } from './tenant-kyc-document.repository';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';

@ApiTags('Storage')
@ApiBearerAuth()
@Portals('tenant')
@OnResource('tenant.organization')
@Controller('storage')
export class StorageUsageController {
  constructor(
    @Inject(BillingActorResolver) private readonly actors: BillingActorResolver,
    @Inject(StorageQuotaService) private readonly quota: StorageQuotaService,
    @Inject(KYC_DOCUMENT_REPOSITORY) private readonly kycDocuments: KycDocumentRepository,
    @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboarding: TenantOnboardingRepository,
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(FleetStorageClient) private readonly fleetStorage: FleetStorageClient,
  ) {}

  @Get('usage')
  @ApiOperation({
    summary: 'Storage used against the plan limit, broken out by category',
    description:
      'usedBytes is the sum of every category: fleet files (PODs, waybills, compliance) as fleet counts them now, KYC documents, and other files (logos, ticket attachments, fetched email). When fleet cannot be reached its categories read null and its last reported total is used. ' +
      'enforcedUsedBytes is the stored counter new uploads are checked against, so it decides whether uploads are blocked.',
  })
  @ApiOkResponse({ type: TenantStorageUsageResponse })
  @ApiNotFoundResponse({ description: "Owner operator inside another company: storage is the company's" })
  async usage(@Headers('authorization') authorization?: string) {
    const actor = await this.actors.resolve(bearerToken(authorization)).catch((error: unknown) => {
      rethrowActorError(error);
      throw error;
    });
    if (actor.role !== Role.ENTERPRISE_ADMIN && actor.role !== Role.OWNER_OPERATOR) {
      throw new ForbiddenException('Only an admin or owner operator can view storage usage');
    }

    const [onboarding, report, kycDocs, plan, fleet] = await Promise.all([
      this.onboarding.findByTenantId(actor.tenantId),
      this.quota.report(actor.tenantId),
      this.kycDocuments.findAllByTenantId(actor.tenantId),
      this.subscribedPlan(actor.tenantId),
      this.fleetStorage.categories(actor.tenantId),
    ]);
    if (actor.role === Role.OWNER_OPERATOR && !isOwnerOperatorLedOrganisation(onboarding?.organizationType)) {
      throw new NotFoundException('Not found');
    }

    const kyc = { files: kycDocs.length, bytes: kycDocs.reduce((sum, doc) => sum + (doc.fileSize ?? 0), 0) };
    const counted = (source: StorageUsage['source']) =>
      report.breakdown.find((row) => row.source === source)?.bytesUsed ?? 0;
    const otherBytes = counted('media') + counted('mailbox') + counted('support_tickets');
    const fleetCategories = FLEET_STORAGE_KEYS.map((key) => {
      const found = fleet?.find((category) => category.key === key);
      return { key, files: found?.files ?? null, bytes: found ? found.bytes ?? 0 : null, unsizedFiles: found?.unsizedFiles ?? 0 };
    });
    const fleetBytes = fleet
      ? fleetCategories.reduce((sum, category) => sum + (category.bytes ?? 0), 0)
      : counted('fleet_documents');

    return {
      status: true,
      message: 'success',
      data: {
        usedBytes: fleetBytes + kyc.bytes + otherBytes,
        enforcedUsedBytes: report.usedBytes,
        planName: plan?.name ?? null,
        limitBytes: report.limitGb === null ? null : report.limitGb * BYTES_PER_GB,
        kyc,
        categories: [
          ...fleetCategories,
          { key: 'kyc', files: kyc.files, bytes: kyc.bytes, unsizedFiles: 0 },
          { key: 'other', files: null, bytes: otherBytes, unsizedFiles: 0 },
        ],
      },
    };
  }

  /** Named after the subscription Billing shows, not the legacy tier the quota still reads. */
  private async subscribedPlan(tenantId: string) {
    const period = await this.periods.findActiveByTenant(tenantId);
    return period ? this.plans.findByCode(period.planCode) : null;
  }
}
