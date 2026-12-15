import { Inject, Injectable, Optional } from '@nestjs/common';
import { FeatureFlagsService } from './feature-flags.service';

export const DUPLICATE_CHECKS_FLAG = 'duplicate_vehicle_checks';

/** Whether a plate twice on one application, or one file on two applications, is refused. ID numbers, CAC, TIN and names stay unique regardless. */
@Injectable()
export class DuplicateChecks {
  constructor(@Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  async enabled(): Promise<boolean> {
    return !this.flags || this.flags.isOn(DUPLICATE_CHECKS_FLAG);
  }
}
