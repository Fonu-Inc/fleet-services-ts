import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DuplicateChecks } from '../../../../duplicate-checks';
import { errorMessage, orFallback } from '@shared/errors';
import { ObjectStorageService } from '@shared/object-storage';
import {
  IDENTITY_CLAIM_REPOSITORY,
  type IdentityClaimRepository,
} from '@auth/onboarding/domain/identity-claim.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  SYSTEM_GENERATED_DOCUMENT_TYPES,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ApplicationNotFoundError,
  assertApplicationEditable,
} from '@auth/onboarding/domain/onboarding-application.support';
import { enforceIdentityClaims } from './support/enforce-identity-claims';
import { loadApplicationView } from './support/load-application-view';
import { touchApplication } from './support/touch-application';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';

@Injectable()
export class DeleteOnboardingApplicationDocumentUseCase {
  private readonly logger = new Logger(
    DeleteOnboardingApplicationDocumentUseCase.name,
  );

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(ObjectStorageService)
    private readonly objectStorage: ObjectStorageService,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(IDENTITY_CLAIM_REPOSITORY)
    private readonly identityClaims: IdentityClaimRepository,
    @Optional() @Inject(DuplicateChecks) private readonly duplicates?: DuplicateChecks,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    documentId: string;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const document = await this.applications.findDocumentById(input.documentId);
    if (!document || document.applicationId !== application.id) {
      throw new ApplicationNotFoundError();
    }
    if (SYSTEM_GENERATED_DOCUMENT_TYPES.includes(document.documentType)) {
      throw new ApplicationNotFoundError();
    }

    await this.applications.deleteDocument(document.id);

    await orFallback(
      () => this.objectStorage.deleteObject(document.fileKey, 'private'),
      undefined,
      (error) => this.logger.warn(`Failed to delete onboarding document object ${document.fileKey}: ${errorMessage(error)}`),
    );

    const documents = await this.applications.findDocumentsByApplicationId(
      application.id,
    );

    await enforceIdentityClaims(this.identityClaims, this.applications, application, undefined, this.duplicates);
    await touchApplication(this.applications, application);

    return {
      status: true,
      message: 'Document removed',
      data: await loadApplicationView(this.applications, application),
    };
  }
}
