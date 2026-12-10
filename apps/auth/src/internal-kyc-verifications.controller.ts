import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import {
  KYC_SUBJECT_TYPES,
  KYB_VERIFICATION_CHECKS,
  KycVerifications,
  maskIdentifier,
  type KycStoredCheckResult,
  type KycVerification,
} from '@auth/kyc';
import { InternalServiceGuard } from './internal-service.guard';
import { OpenKycVerificationDto } from './dto/open-kyc-verification.dto';

/** Postgres rejects anything else as a uuid, which would be a 500 rather than a miss. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verification for other services: open one, then read its progress.
 *
 * Only `KYC_ALLOWED_CALLERS` may call, and every refusal is a 404 — an outsider
 * must not learn from a 401 that the route, or a verification id, exists.
 */
@ApiExcludeController()
@Portals('service')
@UseGuards(InternalServiceGuard)
@Controller('internal/kyc/verifications')
export class InternalKycVerificationsController {
  constructor(
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
  ) {}

  @Post()
  async open(@Body() dto: OpenKycVerificationDto) {
    const problem = shapeProblem(dto) ?? inputProblem(dto);
    if (problem) throw new BadRequestException(problem);

    const verification = await this.verifications.start(
      {
        subjectType: dto.subjectType,
        subjectId: dto.subjectId,
        checks: dto.checks ?? [],
        organizationName: dto.organizationName ?? null,
        contactFullName: dto.contactFullName ?? null,
        rcNumber: dto.rcNumber ?? null,
        taxIdentificationNumber: dto.taxIdentificationNumber ?? null,
        identificationType: dto.identificationType ?? null,
        identificationNumber: dto.identificationNumber ?? null,
        vehicles: (dto.vehicles ?? []).map((vehicle) => ({
          registrationNumber: vehicle.registrationNumber,
          chassisNumber: vehicle.chassisNumber ?? null,
          expectedOwnerName: vehicle.expectedOwnerName,
        })),
        identificationDocument: dto.identificationDocument ?? null,
      },
      // No key means "the live one, or a fresh one"; the subject id would replay its first verification forever.
      dto.idempotencyKey,
    );

    // Not awaited: the caller should not wait for a vendor, and the sweep is the backstop.
    this.verifications.kick(verification.id);

    return {
      status: true,
      message: 'success',
      data: present(verification, []),
    };
  }

  @Get(':id')
  async status(@Param('id') id: string) {
    const found = UUID.test(id) ? await this.verifications.find(id) : null;
    if (!found) throw new NotFoundException();

    return {
      status: true,
      message: 'success',
      data: present(found.verification, found.results),
    };
  }

}

/** The DTO's required fields, restated: the global pipe does not run under vitest. */
export function shapeProblem(dto: OpenKycVerificationDto): string | null {
  if (!(KYC_SUBJECT_TYPES as readonly string[]).includes(dto.subjectType)) {
    return 'subjectType is not a verification subject';
  }
  if (!dto.subjectId?.trim()) return 'subjectId is required';
  if (!Array.isArray(dto.checks)) return 'checks must be an array';
  if (dto.checks.some((check) => !KYB_VERIFICATION_CHECKS.includes(check))) {
    return 'checks must be registry checks';
  }
  return null;
}

/** A check the caller asked for without the inputs it needs can never be answered. */
export function inputProblem(dto: OpenKycVerificationDto): string | null {
  const checks = dto.checks ?? [];

  if (checks.includes('cac_registration') && !(dto.rcNumber && dto.organizationName)) {
    return 'cac_registration needs rcNumber and organizationName';
  }
  if (
    checks.includes('tax_identification') &&
    !(dto.taxIdentificationNumber && dto.organizationName)
  ) {
    return 'tax_identification needs taxIdentificationNumber and organizationName';
  }
  if (checks.includes('identity')) {
    if (!dto.identificationType) return 'identity needs identificationType';
    if (!dto.identificationNumber && !dto.identificationDocument) {
      return 'identity needs identificationNumber or identificationDocument';
    }
  }
  if (
    checks.includes('vehicle_registration') &&
    (dto.vehicles ?? []).length === 0
  ) {
    return 'vehicle_registration needs at least one vehicle';
  }

  return null;
}

/** The caller knows what it sent; the tail is all this route echoes back. */
function present(
  verification: KycVerification,
  results: readonly KycStoredCheckResult[],
) {
  return {
    verificationId: verification.id,
    subjectType: verification.subjectType,
    subjectId: verification.subjectId,
    state: verification.state,
    checks: verification.checks,
    ocrOutcome: verification.ocrOutcome,
    contradiction: verification.contradiction,
    identifiers: {
      rcNumber: maskOrNull(verification.rcNumber),
      taxIdentificationNumber: maskOrNull(
        verification.taxIdentificationNumber,
      ),
      identificationType: verification.identificationType,
      identificationNumber: maskOrNull(
        verification.identificationNumber?.value ?? null,
      ),
    },
    vehicles: verification.vehicles.map((vehicle) => ({
      registrationNumber: maskIdentifier(vehicle.registrationNumber),
    })),
    results: results.map((result) => ({
      check: result.check,
      reference: maskIdentifier(result.reference),
      verdict: result.verdict,
      provider: result.provider,
      summary: result.summary,
      failureReason: result.failureReason,
      checkedAt: result.checkedAt,
    })),
    attempts: verification.attempts,
    deliveryAttempts: verification.deliveryAttempts,
    deliveredAt: verification.deliveredAt,
    createdAt: verification.createdAt,
    updatedAt: verification.updatedAt,
  };
}

function maskOrNull(value: string | null): string | null {
  return value ? maskIdentifier(value) : null;
}
